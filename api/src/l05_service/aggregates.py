"""Dashboard v2 aggregation helpers (ticket 12; SQL aggregation per ADR-022).

Every aggregate the dashboard shows is computed in SQL: GROUP BY over the
gateway_usage_events window joined to the two entry books. Percentile values
come out of one ROW_NUMBER pass per block (until W6 ticket 70 they were one
ORDER BY <col> LIMIT 1 OFFSET <rank-1> query per quantile, which re-sorted the
whole window for every rank) - never a whole result set sorted into Python, and
no route loads the window's event rows into a Python loop. The parity suite
(test_reports_sql_parity.py) replays the pre-ADR Python algorithm over the same
fixtures to pin the semantics:

* latency quantiles are nearest-rank (ceil(p/100*n)) over *paired* samples
  (TTFT > 0 and TOTAL > 0), and below MIN_PERCENTILE_SAMPLES every value is
  None rather than a misleading 0; the W4-F ``all`` block replays the same
  nearest-rank read over every window event with no pairing filter (p50/p75/p95
  only) so the log page can anchor semantic colour on the full calibre;
  **all three latency calibres count chat-type events only** (ticket 180):
  an event enters a quantile only when its upstream model row resolves and is
  not embedding/rerank - fast embedding and rerank traffic skews every rank,
  and an unresolvable type cannot prove it is chat; the flat overview quantiles
  follow the same filter. Excluded samples are not counted or shown;
* ranges are today/24h/7d/30d/365d and bucket boundaries follow the report
  timezone from settings.timezone (default Asia/Shanghai). SQLite strftime
  cannot apply IANA rules, so the SQL groups on integer keys of LOCAL wall
  time: started_at_ms plus a per-segment UTC-offset CASE (segments exact to the
  minute via bisection), then integer-divides - hour key = local_ms/3600000,
  day key = local_ms/86400000. Within a constant-offset zone (Asia/Shanghai
  included) the grouping is exact; a DST transition inside one hour bucket is
  the documented approximation;
* money is integer micro converted into the report currency through the latest
  fx snapshot with the shared round-half-up rule; a currency without a rate is
  excluded from the sum (contributes 0) and listed in fx_missing;
* error_count is rendered from the same definition the log page uses
  (l05_service.log_query.failed_request_clause(): HTTP status outside 200 至 299,
  ticket 191; a 200 whose stream broke keeps its error text but is not failed);
  active_minutes counts distinct LOCAL minutes that contain at least one event,
  failures included;
* peak_rpm / peak_tpm are the busiest single LOCAL minute's request count and
  token sum (GLOSSARY §5 「最高峰」): MAX over the per-minute GROUP BY, collapsed
  inside one SQL statement on the same minute key as active_minutes.

Cost/spend fields are never gated here - the routes run the finished payload
through the money-visibility middleware so a caller without billing:cost gets
responses with no cost keys at all (absence, not null).
"""

from __future__ import annotations

import math
from bisect import bisect_right
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, cast
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import bindparam, select, text
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import now_ms
from l02_domain.models import ModelType
from l04_repo.orm import ApiKeyORM, UserORM
from l04_repo.repository import get_settings_row
from l05_service import log_facts, log_query, prices

MIN_PERCENTILE_SAMPLES = 5
DEFAULT_TIMEZONE = "Asia/Shanghai"
RANGE_KEYS: tuple[str, ...] = ("today", "24h", "7d", "30d", "365d")
DIMENSION_KEYS: tuple[str, ...] = ("combo", "upstream", "channel")
BUCKET_KEYS: tuple[str, ...] = ("hour", "day")
METRIC_ALIASES = {
    "requests": "requests",
    "tokens": "tokens",
    "token": "tokens",
    "input_tokens": "input_tokens",
    "output_tokens": "output_tokens",
    "cost": "cost_micro",
    "cost_micro": "cost_micro",
    "spend": "charge_micro",
    "charge": "charge_micro",
    "charge_micro": "charge_micro",
}
_RANGE_DAYS = {"7d": 7, "30d": 30, "365d": 365}
_OTHER_PREFIX = "other:"
_FLOW_STAGES: tuple[tuple[str, str], ...] = (
    ("user", "用户"),
    ("key", "连接密钥"),
    ("model", "公开模型"),
    ("upstream", "上游模型"),
    ("channel", "上游"),
)
_STAGE_INDEX = {stage: index for index, (stage, _label) in enumerate(_FLOW_STAGES)}
FLOW_STAGE_IDS: tuple[str, ...] = tuple(stage for stage, _label in _FLOW_STAGES)
ESTIMATE_NOTE = "token amounts fold cache into input (stage B pending)"

_UNIT_MS = {"hour": 3_600_000, "day": 86_400_000}
_MINUTE_MS = 60_000

# Event table alias plus the model joins every name aggregate needs. Money,
# charge identity and statuses are columns on the event row since W2, so the
# cost/charge now live on the usage event itself (no joins, no fan-out).
_JOINS = """
LEFT JOIN public_models pm ON pm.id = e.public_model_id
LEFT JOIN upstream_models um ON um.id = e.upstream_model_id
LEFT JOIN upstreams us ON us.id = um.upstream_id
"""

# Dimension member labels, exactly the legacy _member_identity resolution:
# the event column wins, then the book's model row name, then the placeholder.
_MEMBER_EXPR = {
    "combo": "COALESCE(NULLIF(e.public_model, ''), NULLIF(pm.name, ''), '未命名')",
    "upstream": "COALESCE(NULLIF(e.upstream_model, ''), NULLIF(um.name, ''), '未命名')",
    "channel": "COALESCE(NULLIF(us.name, ''), NULLIF(e.upstream_name, ''), '未知上游')",
}
_MEMBER_PREFIX = {"combo": "model:", "upstream": "upstream:", "channel": "channel:"}

#: Ticket 191: the dashboard's failed-request count is the log page's definition,
#: rendered for raw SQL from log_query (no second predicate lives here).
_ERROR_COUNT_SQL = (
    f"COALESCE(SUM(CASE WHEN {log_query.failed_request_sql('e')} THEN 1 ELSE 0 END), 0)"
)
_AGG_FIELDS: tuple[str, ...] = (
    "requests",
    "input_tokens",
    "output_tokens",
    "tokens",
    "cost_micro",
    "charge_micro",
)
_METRIC_FIELDS = frozenset(_AGG_FIELDS)

#: SELECT order of the per-(bucket, member) sums in build_timeseries, after the
#: two key columns. Summed across every group they give the report totals, which
#: is why the separate totals scan is gone (W6 ticket 71).
_TIMESERIES_TOTAL_FIELDS: tuple[str, ...] = (
    "requests",
    "input_tokens",
    "output_tokens",
    "tokens",
    "cost_micro",
    "charge_micro",
    "cache_read_tokens",
    "cache_write_tokens",
    "error_count",
)

_QUANTILE_COLUMNS = frozenset({"duration_ms", "time_to_first_token_ms"})


def canonical_metric(metric: str) -> str:
    """Map a UI metric name (cost/spend/tokens) to its wire field."""
    return METRIC_ALIASES.get((metric or "").strip().lower(), "requests")


def resolve_timezone(name: str | None) -> ZoneInfo:
    """Validate an IANA zone; a bad explicit tz is a 422, not a silent UTC fallback."""
    try:
        return ZoneInfo((name or DEFAULT_TIMEZONE).strip() or DEFAULT_TIMEZONE)
    except (ZoneInfoNotFoundError, ValueError):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"时区无效：{name}（请填 IANA 时区，例如 Asia/Shanghai）",
            details={"timezone": name},
        ) from None


def report_timezone(session: Session) -> ZoneInfo:
    """Report timezone from the settings row, falling back to the default when bad."""
    name = get_settings_row(session).timezone or DEFAULT_TIMEZONE
    try:
        return resolve_timezone(name)
    except AppError:
        return ZoneInfo(DEFAULT_TIMEZONE)


def _local(ms: int, tz: ZoneInfo) -> datetime:
    return datetime.fromtimestamp(ms / 1000, tz=tz)


def _bucket_start(ms: int, bucket: str, tz: ZoneInfo) -> int:
    local = _local(ms, tz)
    if bucket == "hour":
        local = local.replace(minute=0, second=0, microsecond=0)
    else:
        local = local.replace(hour=0, minute=0, second=0, microsecond=0)
    return int(local.timestamp() * 1000)


def resolve_range(
    range_key: str, tz: ZoneInfo, *, at_ms: int | None = None
) -> tuple[int, int, str]:
    """Resolve a UI range into (from_ms, to_ms, bucket).

    today starts at local midnight; 24h is a rolling 24 hourly buckets
    (first bucket floor-aligned); day ranges cover N local days *including today*
    so a 7d chart always has seven day buckets, not six and two half days.
    """
    key = (range_key or "").strip().lower()
    if key not in RANGE_KEYS:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"时间范围不支持：只能选 {RANGE_KEYS}",
            details={"range": range_key},
        )
    now = int(at_ms if at_ms is not None else now_ms())
    local_now = _local(now, tz)
    if key == "today":
        start = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
        return int(start.timestamp() * 1000), now, "hour"
    if key == "24h":
        end_hour = local_now.replace(minute=0, second=0, microsecond=0)
        start = end_hour - timedelta(hours=23)
        return int(start.timestamp() * 1000), now, "hour"
    days = _RANGE_DAYS[key]
    start_day = local_now.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(
        days=days - 1
    )
    return int(start_day.timestamp() * 1000), now, "day"


def bucket_starts(from_ms: int, to_ms: int, bucket: str, tz: ZoneInfo) -> list[int]:
    """Every bucket start overlapping [from_ms, to_ms], local-time aligned."""
    if bucket not in BUCKET_KEYS:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"分桶方式不支持：只能选 {BUCKET_KEYS}",
            details={"bucket": bucket},
        )
    cursor = _bucket_start(from_ms, bucket, tz)
    starts: list[int] = []
    while cursor <= to_ms and len(starts) < 10_000:
        starts.append(cursor)
        local = _local(cursor, tz)
        advance = timedelta(hours=1) if bucket == "hour" else timedelta(days=1)
        cursor = int((local + advance).timestamp() * 1000)
    return starts


def bucket_label(start_ms: int, bucket: str, tz: ZoneInfo) -> str:
    local = _local(start_ms, tz)
    return local.strftime("%Y-%m-%d %H:00" if bucket == "hour" else "%Y-%m-%d")


# ---------------------------------------------------------------- SQL helpers

_INDEXED_ENGINES: set[int] = set()


def ensure_report_indexes(session: Session) -> None:
    """ADR-022 consequence: the window filter needs started_at_ms indexed.

    The ORM already declares the column with index=True; this IF NOT EXISTS is a
    belt-and-braces no-op for databases created before that. Runs once per
    engine (memoised) on the session's own connection, never a second one.
    """
    bind = session.get_bind()
    key = id(bind)
    if key in _INDEXED_ENGINES:
        return
    session.execute(
        text(
            "CREATE INDEX IF NOT EXISTS ix_gateway_usage_events_started_at_ms "
            "ON gateway_usage_events (started_at_ms)"
        )
    )
    _INDEXED_ENGINES.add(key)


def _offset_at(ms: int, tz: ZoneInfo) -> int:
    # ZoneInfo always attaches an offset; widen None away for the type checker.
    offset = cast(timedelta, _local(ms, tz).utcoffset())
    return int(offset.total_seconds() * 1000)


def _offset_segments(tz: ZoneInfo, from_ms: int, to_ms: int) -> list[tuple[int, int, int]]:
    """UTC-offset runs [start, end) covering [from_ms, to_ms], exact to the minute.

    Zones change offset at DST transitions; probing hourly and bisecting the
    hour down to the minute pins each segment boundary (tzdb transitions are
    minute-aligned). A constant-offset zone yields a single segment.
    """
    if to_ms <= from_ms:
        return [(from_ms, from_ms + 1, _offset_at(from_ms, tz))]
    segments: list[tuple[int, int, int]] = []
    start = from_ms
    current = _offset_at(from_ms, tz)
    cursor = from_ms
    while cursor < to_ms:
        nxt = min(cursor + 3_600_000, to_ms)
        if _offset_at(nxt, tz) != current:
            lo, hi = cursor, nxt
            while hi - lo > _MINUTE_MS:
                mid = (lo + hi) // 2 // _MINUTE_MS * _MINUTE_MS
                if _offset_at(mid, tz) == current:
                    lo = mid
                else:
                    hi = mid
            segments.append((start, hi, current))
            start, current = hi, _offset_at(hi, tz)
        cursor = nxt
    segments.append((start, to_ms + 1, current))
    return segments


def _local_ms_expr(segments: list[tuple[int, int, int]], column: str = "e.started_at_ms") -> str:
    """SQL for local wall-clock ms: started_at_ms plus a per-segment offset CASE.

    Segments are contiguous and ascending, so a >= chain picks the right offset;
    the offsets/boundaries are Python ints, safe to interpolate.
    """
    if len(segments) == 1:
        return f"({column} + {segments[0][2]})"
    whens = " ".join(f"WHEN {column} >= {end} THEN {offset}" for _s, end, offset in segments[:-1])
    return f"({column} + CASE {whens} ELSE {segments[-1][2]} END)"


def _active_currencies(
    session: Session,
    from_ms: int,
    to_ms: int,
    visible_ids: frozenset[str] | None = None,
) -> set[str]:
    """Currencies of in-window entries that carry a non-zero amount.

    Legacy fx_missing only fired for non-zero amounts (data.money returned 0
    before ever consulting the rate table), so zero/NULL amounts never flag.
    Scoped like every other report read: a customer must not learn which
    foreign currencies other branches bill in.
    """
    scope = _scope(visible_ids)
    params = _scope_params({"from_ms": from_ms, "to_ms": to_ms}, visible_ids)
    rows = _execute(
        session,
        "SELECT DISTINCT UPPER(TRIM(e.cost_currency)) FROM gateway_usage_events e"
        " WHERE e.started_at_ms >= :from_ms AND e.started_at_ms < :to_ms"
        " AND e.cost_amount_micro IS NOT NULL AND e.cost_amount_micro != 0"
        " AND TRIM(COALESCE(e.cost_currency, '')) != ''"
        f" AND {scope}"
        " UNION"
        " SELECT DISTINCT UPPER(TRIM(e.charge_currency)) FROM gateway_usage_events e"
        " WHERE e.started_at_ms >= :from_ms AND e.started_at_ms < :to_ms"
        " AND e.charge_amount_micro IS NOT NULL AND e.charge_amount_micro != 0"
        " AND TRIM(COALESCE(e.charge_currency, '')) != ''"
        f" AND {scope}",
        params,
        visible_ids,
    ).all()
    return {row[0] for row in rows}


def _money_case(
    amount_column: str, currency_column: str, params: dict, rates: dict[str, int]
) -> str:
    """SQL converting one entry's amount into report-currency micro.

    Mirrors money.convert + round_micro exactly for non-negative amounts:
    (amount * rate + MICRO/2) // MICRO with SQLite integer division. An empty
    or unknown currency yields 0 - the legacy `converted or 0` behaviour - and
    the caller surfaces it through fx_missing instead of guessing.
    """
    branches = []
    for index, code in enumerate(sorted(rates)):
        rate_key = f"fx_rate_{index}"
        cur_key = f"fx_cur_{index}"
        params[rate_key] = int(rates[code])
        params[cur_key] = code
        branches.append(
            f"WHEN UPPER(TRIM({currency_column})) = :{cur_key} "
            f"THEN (COALESCE({amount_column}, 0) * :{rate_key} + 500000) / 1000000"
        )
    return "CASE " + " ".join(branches) + " ELSE 0 END"


def _fx_missing(
    session: Session,
    from_ms: int,
    to_ms: int,
    rates: dict[str, int],
    visible_ids: frozenset[str] | None = None,
) -> list[str]:
    return sorted(
        code
        for code in _active_currencies(session, from_ms, to_ms, visible_ids)
        if code not in rates
    )


def _window_params(from_ms: int, to_ms: int) -> dict:
    return {"from_ms": int(from_ms), "to_ms": int(to_ms)}


# ------------------------------------------------------------ user scope
#
# W10 ticket 44 / ADR-019 注记 2026-11-24 第 1 条: a customer only ever reads
# its own traffic. Every report query therefore takes the principal's
# user_tree.visible_ids scope and folds it into the same WHERE clause. An event
# belongs to a user when it was charged to them (successful, billed requests) or
# when its client key belongs to them (failed requests never reach billing, so
# owner-of-key is the durable link). None means "every user" (unrestricted role).

_SCOPE_SQL = (
    "(e.charge_user_id IN :scope_user_ids"
    " OR e.api_key_id IN (SELECT k.id FROM api_keys k WHERE k.user_id IN :scope_user_ids))"
)


def _scope(visible_ids: frozenset[str] | None) -> str:
    """SQL predicate for the caller's user scope ("1=1" when unrestricted)."""
    if visible_ids is None:
        return "1=1"
    if not visible_ids:
        # A login with no user row (deleted while the session lived) sees nothing.
        return "1=0"
    return _SCOPE_SQL


def _scope_params(params: dict, visible_ids: frozenset[str] | None) -> dict:
    if visible_ids is None:
        return params
    return {**params, "scope_user_ids": sorted(visible_ids)}


def _execute(
    session: Session,
    sql: str,
    params: dict,
    visible_ids: frozenset[str] | None = None,
):
    """Run one text() statement, declaring the IN list as an expanding bind."""
    statement = text(sql)
    if visible_ids is not None:
        statement = statement.bindparams(bindparam("scope_user_ids", expanding=True))
    return session.execute(statement, params)


def _position_value(
    session: Session,
    column: str,
    where: str,
    params: dict,
    offset: int,
    visible_ids: frozenset[str] | None = None,
) -> int | None:
    """One ranked value via ORDER BY <col> LIMIT 1 OFFSET <k> (ADR-022 取位查询).

    Kept as the reference implementation for the quantile tests (the parity
    suite replays it to pin the values); the report path itself no longer calls
    it per quantile - see _ranked_values (W6 ticket 70).
    """
    if column not in _QUANTILE_COLUMNS:
        raise ValueError(f"column not allowed in quantile queries: {column}")
    row = _execute(
        session,
        f"SELECT e.{column} FROM gateway_usage_events e WHERE {where} "
        f"ORDER BY e.{column} LIMIT 1 OFFSET :rank",
        {**params, "rank": int(offset)},
        visible_ids,
    ).first()
    return None if row is None else int(row[0])


def _subset_values(
    session: Session,
    column: str,
    where: str,
    params: dict,
    subsets: dict[str, tuple[str, Iterable[int]]],
    visible_ids: frozenset[str] | None = None,
    joins: str = "",
) -> dict[str, dict[int, int | None]]:
    """Every requested rank of every calibre out of ONE sort of the window.

    W6 ticket 70 already read a whole quantile block out of one ROW_NUMBER pass,
    but the overview still ran one pass per calibre (paired / all-sample /
    ">0"), i.e. one sort over the same rows each time. One pass serves all of
    them: the window is sorted once by the column and every calibre carries a
    running count of its own rows, so the k-th row of a calibre is the row whose
    running count reaches k. Rows that tie share a value, so the unspecified
    intra-tie order cannot change a quantile, and the ORDER BY is the same one
    the per-calibre passes used (same NULL placement per dialect).

    ``subsets`` maps a name to ``(predicate, ranks)``; the predicate selects
    the rows a calibre counts over ("1=1" is the whole window). ``joins`` adds
    the FROM-side joins the predicates need (the chat-only filter joins the
    upstream model book). Returns ``{name: {rank: value}}`` with None for a NULL
    landing on a rank.
    """
    if column not in _QUANTILE_COLUMNS:
        raise ValueError(f"column not allowed in quantile queries: {column}")
    wanted: list[tuple[str, str, tuple[int, ...]]] = []
    for name, (predicate, ranks) in subsets.items():
        marks = tuple(sorted({int(rank) for rank in ranks if int(rank) >= 1}))
        if marks:
            wanted.append((name, predicate, marks))
    if not wanted:
        return {}
    frame = f"ORDER BY e.{column} ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW"
    columns: list[str] = []
    conditions: list[str] = []
    for index, (_name, predicate, marks) in enumerate(wanted):
        columns.append(
            f" SUM(CASE WHEN {predicate} THEN 1 ELSE 0 END) OVER ({frame}) AS rn_{index},"
            f" CASE WHEN {predicate} THEN 1 ELSE 0 END AS f_{index}"
        )
        joined = ", ".join(str(mark) for mark in marks)
        conditions.append(f"(f_{index} = 1 AND rn_{index} IN ({joined}))")
    rows = _execute(
        session,
        f"WITH ranked AS (SELECT e.{column} AS v,{','.join(columns)}"
        f" FROM gateway_usage_events e{joins} WHERE {where})"
        f" SELECT {', '.join(f'rn_{i}, f_{i}' for i in range(len(wanted)))}, v"
        f" FROM ranked WHERE {' OR '.join(conditions)}",
        params,
        visible_ids,
    ).all()
    out: dict[str, dict[int, int | None]] = {name: {} for name, _pred, _marks in wanted}
    for row in rows:
        value = None if row[-1] is None else int(row[-1])
        for index, (name, _predicate, _marks) in enumerate(wanted):
            if not row[index * 2 + 1]:
                continue
            out[name][int(row[index * 2])] = value
    return out


def _nearest_rank_offset(fraction: float, count: int) -> int | None:
    """OFFSET for the nearest-rank percentile; None when there are no samples."""
    if count <= 0:
        return None
    rank = max(1, math.ceil(fraction * count))
    return min(rank, count) - 1


def _rounded_index(fraction: float, count: int) -> int | None:
    """OFFSET for the legacy overview quantile (index = round(f * (n - 1)))."""
    if count <= 0:
        return None
    return min(count - 1, round(fraction * (count - 1)))


def _quantile_ranks(
    count: int, min_samples: int, fractions: Sequence[tuple[str, float]]
) -> dict[str, int]:
    """Nearest-rank 1-based ranks; empty when the block is below min_samples."""
    if int(count) < int(min_samples):
        return {}
    ranks: dict[str, int] = {}
    for name, fraction in fractions:
        offset = _nearest_rank_offset(fraction, count)
        if offset is not None:
            ranks[name] = offset + 1
    return ranks


def _rounded_ranks(count: int, fractions: Sequence[float]) -> dict[float, int]:
    """Legacy overview ranks (index = round(f * (n - 1))), 1-based."""
    ranks: dict[float, int] = {}
    for fraction in fractions:
        index = _rounded_index(fraction, count)
        if index is not None:
            ranks[fraction] = index + 1
    return ranks


#: One usage event is a *paired* latency sample only when both figures exist.
_PAIRED_PREDICATE = "e.time_to_first_token_ms > 0 AND e.duration_ms > 0"

#: 延迟分位只统计 chat 类型（票 180，维护者 2026-12-15 裁定：白名单，不是黑名单）。
#: embedding、rerank 极快又高频，混进分位会把首字延迟与请求耗时的各档拉得完全失真；
#: image_generation、audio_tts、video 等其它类型同理不该与对话模型的延迟混在一起。
#: 因此只有 model_type 明确为 chat 的成对样本参与计算，其它类型一律不进。
#: 类型取自上游模型表已有的 model_type 字段（l04_repo.orm.UpstreamModelORM，默认 chat）。
LATENCY_MODEL_TYPE: str = ModelType.CHAT.value
#: LEFT JOIN，所以关联不到上游模型行时 um.* 为 NULL、等值比较为 NULL 而非真：
#: 判定不出类型的事件被同一个谓词排除，不需要第二条条件。
_CHAT_MODEL_JOIN = " LEFT JOIN upstream_models um ON um.id = e.upstream_model_id"
_CHAT_ONLY_PREDICATE = f"um.model_type = '{LATENCY_MODEL_TYPE}'"

#: 输出速度的取样口径，与日志页的 `log_search._throughput_tps` 一致：
#: 只有流式请求才有「生成窗」（总耗时减首字耗时），非流式拿不到首字时刻，
#: 排队时间会混进分母。is_stream 为空时按 log_facts.stream_verdict 的规则
#: 用 ttft>0 兜底；生成窗短于 100ms 的样本不进（除以接近 0 的秒数没有意义）。
_SPEED_PREDICATE = (
    "(e.is_stream = TRUE OR (e.is_stream IS NULL AND e.time_to_first_token_ms > 0))"
    " AND e.output_tokens > 0"
    " AND e.time_to_first_token_ms > 0"
    " AND e.duration_ms - e.time_to_first_token_ms >= 100"
)


def _window_where(from_ms: int, to_ms: int, visible_ids: frozenset[str] | None) -> tuple[str, dict]:
    """Window predicate and bound params; to_ms=0 keeps the all-time calibre."""
    scope = _scope(visible_ids)
    params: dict = {}
    if int(to_ms or 0) > 0:
        params = {"from_ms": max(int(from_ms or 0), 0), "to_ms": int(to_ms)}
        window = f"e.started_at_ms >= :from_ms AND e.started_at_ms < :to_ms AND {scope}"
        return window, _scope_params(params, visible_ids)
    return scope, _scope_params(params, visible_ids)


# Nearest-rank quantile sets per block kind: the paired blocks keep the legacy
# p99 read, while the W4-F all-sample block only carries the p50/p75/p95 anchors
# the semantic colour needs (DESIGN.md 第 13 节).
_PAIRED_FRACTIONS: tuple[tuple[str, float], ...] = (
    ("p50_ms", 0.50),
    ("p75_ms", 0.75),
    ("p95_ms", 0.95),
    ("p99_ms", 0.99),
)
_ALL_FRACTIONS: tuple[tuple[str, float], ...] = (
    ("p50_ms", 0.50),
    ("p75_ms", 0.75),
    ("p95_ms", 0.95),
)


def overview_bundle(
    session: Session,
    *,
    from_ms: int,
    to_ms: int,
    min_samples: int = MIN_PERCENTILE_SAMPLES,
    visible_ids: frozenset[str] | None = None,
) -> dict:
    """Overview counters plus every latency calibre out of three window scans.

    W6 ticket 71 (dashboard budget): the overview route used to run thirteen
    scans over the same seven-day window - one counters aggregate, four
    COUNT(*)s and five ranked passes, plus the flat latency block. They are
    now:

    1. one aggregate scan for the counters *and* the sample counts (the same
       rows counted conditionally, instead of four separate COUNT passes);
    2. one ranked pass per column carrying a running count for all three
       calibres (all rows, paired rows, ">0" rows), so the paired, all-sample
       and legacy flat quantiles come out of a single sort each;
    3. nothing else.

    Every number is identical to the per-calibre queries it replaces; the
    parity suites replay the legacy position reads and the pure-Python
    reference over the same fixtures.

    The three latency calibres (paired, all-sample, legacy flat) count chat
    events only (ticket 180): the sample counts and both ranked passes share
    one chat-only window predicate, so embedding/rerank rows and events whose
    upstream model row does not resolve never reach a quantile, while the
    counters above stay unfiltered.
    """
    ensure_report_indexes(session)
    window, params = _window_where(from_ms, to_ms, visible_ids)
    (
        requests,
        input_tokens,
        output_tokens,
        cache_read,
        cache_write,
        error_count,
        active_minutes,
        paired_samples,
        duration_positive,
        ttft_positive,
        chat_samples,
        speed_samples,
        speed_tokens,
        speed_ms,
    ) = _execute(
        session,
        f"SELECT COUNT(*),"
        f" COALESCE(SUM(e.input_tokens), 0), COALESCE(SUM(e.output_tokens), 0),"
        f" COALESCE(SUM(e.cache_read_tokens), 0), COALESCE(SUM(e.cache_write_tokens), 0),"
        f" {_ERROR_COUNT_SQL},"
        f" COUNT(DISTINCT (e.started_at_ms) / {_MINUTE_MS}),"
        f" COALESCE(SUM(CASE WHEN {_CHAT_ONLY_PREDICATE} AND {_PAIRED_PREDICATE}"
        f" THEN 1 ELSE 0 END), 0),"
        f" COALESCE(SUM(CASE WHEN {_CHAT_ONLY_PREDICATE} AND e.duration_ms > 0"
        f" THEN 1 ELSE 0 END), 0),"
        f" COALESCE(SUM(CASE WHEN {_CHAT_ONLY_PREDICATE} AND e.time_to_first_token_ms > 0"
        f" THEN 1 ELSE 0 END), 0),"
        f" COALESCE(SUM(CASE WHEN {_CHAT_ONLY_PREDICATE} THEN 1 ELSE 0 END), 0),"
        f" COALESCE(SUM(CASE WHEN {_SPEED_PREDICATE} THEN 1 ELSE 0 END), 0),"
        f" COALESCE(SUM(CASE WHEN {_SPEED_PREDICATE} THEN e.output_tokens ELSE 0 END), 0),"
        f" COALESCE(SUM(CASE WHEN {_SPEED_PREDICATE}"
        f" THEN e.duration_ms - e.time_to_first_token_ms ELSE 0 END), 0)"
        f" FROM gateway_usage_events e{_CHAT_MODEL_JOIN} WHERE {window}",
        params,
        visible_ids,
    ).one()
    all_samples = int(requests)
    chat_total = int(chat_samples)
    paired = int(paired_samples)
    all_ranks = _quantile_ranks(chat_total, min_samples, _ALL_FRACTIONS)
    paired_ranks = _quantile_ranks(paired, min_samples, _PAIRED_FRACTIONS)
    flat_duration = _rounded_ranks(int(duration_positive), (0.5, 0.95))
    flat_ttft = _rounded_ranks(int(ttft_positive), (0.5,))
    # 三套口径共用同一个 chat-only 窗口：embedding / rerank 与判不出类型的事件
    # 在任何一套里都不出现（票 180）。
    latency_window = f"{window} AND {_CHAT_ONLY_PREDICATE}"
    durations = _subset_values(
        session,
        "duration_ms",
        latency_window,
        params,
        {
            "all": ("1=1", all_ranks.values()),
            "paired": (_PAIRED_PREDICATE, paired_ranks.values()),
            "positive": ("e.duration_ms > 0", flat_duration.values()),
        },
        visible_ids,
        _CHAT_MODEL_JOIN,
    )
    ttfts = _subset_values(
        session,
        "time_to_first_token_ms",
        latency_window,
        params,
        {
            "all": ("1=1", all_ranks.values()),
            "paired": (_PAIRED_PREDICATE, paired_ranks.values()),
            "positive": ("e.time_to_first_token_ms > 0", flat_ttft.values()),
        },
        visible_ids,
        _CHAT_MODEL_JOIN,
    )

    def block(
        samples: int,
        fractions: Sequence[tuple[str, float]],
        ranks: dict[str, int],
        values: dict[str, dict[int, int | None]],
        subset: str,
    ) -> dict:
        out: dict = {"samples": int(samples)}
        for name, _fraction in fractions:
            rank = ranks.get(name)
            out[name] = values.get(subset, {}).get(rank) if rank is not None else None
        return out

    def flat(value_ranks: dict[float, int], fraction: float, values, subset: str) -> int:
        rank = value_ranks.get(fraction)
        if rank is None:
            return 0
        value = values.get(subset, {}).get(rank)
        return 0 if value is None else int(value)

    return {
        "stats": {
            "requests": all_samples,
            "input_tokens": int(input_tokens),
            "output_tokens": int(output_tokens),
            # Same window/filter as input/output_tokens; the report input_tokens
            # is the cache-folded figure (input = net + cache), so the dashboard
            # derives net input as input_tokens - cache_read_tokens -
            # cache_write_tokens (GLOSSARY §5).
            "cache_read_tokens": int(cache_read),
            "cache_write_tokens": int(cache_write),
            "error_count": int(error_count),
            "active_minutes": int(active_minutes),
        },
        "latency": {
            "paired_samples": paired,
            "min_samples": int(min_samples),
            "ttft": block(paired, _PAIRED_FRACTIONS, paired_ranks, ttfts, "paired"),
            "total": block(paired, _PAIRED_FRACTIONS, paired_ranks, durations, "paired"),
            "all": {
                "samples": chat_total,
                "ttft": block(chat_total, _ALL_FRACTIONS, all_ranks, ttfts, "all"),
                "total": block(chat_total, _ALL_FRACTIONS, all_ranks, durations, "all"),
            },
            # 平均输出速度 = 区间内所有流式样本的输出词元总和 ÷ 生成秒数总和
            # （token 加权，不是每条 tps 的算术平均：慢请求词元少，算术平均会被
            # 大量短请求拉高）。分母为 0 时 tps 为 None，卡片写「样本不足」。
            "output_speed": {
                "samples": int(speed_samples),
                "tokens": int(speed_tokens),
                "generation_ms": int(speed_ms),
                "tps": (
                    round(int(speed_tokens) * 1000.0 / int(speed_ms), 2)
                    if int(speed_ms) > 0
                    else None
                ),
            },
        },
        "flat": {
            "latency_p50_ms": flat(flat_duration, 0.5, durations, "positive"),
            "latency_p95_ms": flat(flat_duration, 0.95, durations, "positive"),
            "ttft_p50_ms": flat(flat_ttft, 0.5, ttfts, "positive"),
        },
    }


def overview_stats(
    session: Session, *, from_ms: int, to_ms: int, visible_ids: frozenset[str] | None = None
) -> dict:
    """Overview counters, all in SQL (plus the latency block the card shows).

    The legacy route only filtered rows when to_ms was set (an argument-less
    call reports all time); money keeps flowing through prices.margin_report.
    active_minutes dedups epoch minutes - the overview route has no timezone
    parameter, and for fixed-offset report zones (Asia/Shanghai) the epoch and
    wall minute agree. W6 ticket 71: counters and the latency/quantile blocks
    now share three scans, so this is a thin view over overview_bundle.
    """
    bundle = overview_bundle(session, from_ms=from_ms, to_ms=to_ms, visible_ids=visible_ids)
    return {**bundle["stats"], "latency": bundle["latency"]}


def latency_report(
    session: Session,
    *,
    from_ms: int,
    to_ms: int,
    min_samples: int = MIN_PERCENTILE_SAMPLES,
    visible_ids: frozenset[str] | None = None,
) -> dict:
    """TTFT/TOTAL quantiles in two calibres: the legacy paired set and W4-F all.

    ``ttft``/``total`` are the paired blocks: a sample enters only when
    ttft > 0 AND duration > 0, so non-streaming requests (ttft = 0) never
    contaminate them; p50/p75/p95/p99 nearest-rank. ``all`` is the same window
    with NO pairing filter - every event feeds both columns, which is the
    calibre the log page's semantic colour anchors on (a non-streaming row has
    a real total duration even though its ttft is 0, so excluding it would
    skew the tone anchors); it carries p50/p75/p95 only. Each block applies the
    min_samples rule independently, and below it every quantile of that block
    is None rather than a misleading 0. All blocks count chat-type events only
    (ticket 180); the average output speed is not a quantile and keeps its own
    calibre.

    W6 ticket 71: every calibre of one column is ranked in a single sort
    (overview_bundle), so the two blocks cost two passes instead of four.
    """
    return overview_bundle(
        session,
        from_ms=from_ms,
        to_ms=to_ms,
        min_samples=min_samples,
        visible_ids=visible_ids,
    )["latency"]


def overview_flat_latency(
    session: Session, *, from_ms: int, to_ms: int, visible_ids: frozenset[str] | None = None
) -> dict:
    """latency_p50_ms / latency_p95_ms / ttft_p50_ms exactly as the legacy route."""
    return overview_bundle(session, from_ms=from_ms, to_ms=to_ms, visible_ids=visible_ids)["flat"]


# ---------------------------------------------------------------- timeseries


def _key_of_position(starts: list[int], bucket: str, tz: ZoneInfo) -> list[int]:
    """SQL group key of every bucket start (local wall units since epoch)."""
    return [(_offset_at(start, tz) + start) // _UNIT_MS[bucket] for start in starts]


def _position_of_key(keys: list[int], key: int) -> int:
    """Bucket position for a SQL group key; exact when zones are constant-offset.

    A DST transition inside one bucket can shift an event's key off its bucket's
    own key; clamping to the nearest lower bucket start keeps such events (the
    documented approximation) instead of dropping them.
    """
    index = bisect_right(keys, key) - 1
    return index if index >= 0 else 0


@dataclass(slots=True)
class _TimeseriesRows:
    series: list[str]
    primary: str
    starts: list[int]
    grouped: list[Any]
    minute_row: Any
    report_currency: str
    rates: Any


def _timeseries_query(
    session: Session,
    *,
    metric: str,
    metrics: list[str] | None,
    dimension: str,
    from_ms: int,
    to_ms: int,
    bucket: str,
    top_n: int,
    tz: ZoneInfo,
    visible_ids: frozenset[str] | None,
) -> _TimeseriesRows:
    """Validate the timeseries request and run the two SQL passes."""
    series = list(dict.fromkeys(metrics)) if metrics else [canonical_metric(metric)]
    # The first requested series drives ranking/share and the legacy scalar
    # fields; with the singular `metric` the canonical form stays the driver.
    primary = series[0]
    if not series or any(item not in _METRIC_FIELDS for item in series):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "指标不支持：只能选 requests / tokens / input_tokens / output_tokens / cost / spend",
            details={"metric": metrics or metric},
        )
    if dimension not in DIMENSION_KEYS:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"分组维度不支持：只能选 {DIMENSION_KEYS}",
            details={"dimension": dimension},
        )
    if top_n < 1 or top_n > 50:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "top_n 必须在 1 到 50 之间",
            details={"top_n": top_n},
        )
    ensure_report_indexes(session)
    starts = bucket_starts(from_ms, to_ms, bucket, tz)
    scope = _scope(visible_ids)
    params = _scope_params(_window_params(from_ms, to_ms), visible_ids)
    report_currency, rates = prices.fx_rates(session)
    cost_case = _money_case("e.cost_amount_micro", "e.cost_currency", params, rates)
    charge_case = _money_case("e.charge_amount_micro", "e.charge_currency", params, rates)
    member_expr = _MEMBER_EXPR[dimension]
    local_expr = _local_ms_expr(_offset_segments(tz, from_ms, to_ms))
    bucket_key_sql = f"({local_expr}) / {_UNIT_MS[bucket]}"
    grouped = _execute(
        session,
        f"SELECT {bucket_key_sql} AS bucket_key, {member_expr} AS member,"
        f" COUNT(*) AS requests,"
        f" COALESCE(SUM(e.input_tokens), 0) AS input_tokens,"
        f" COALESCE(SUM(e.output_tokens), 0) AS output_tokens,"
        f" COALESCE(SUM(e.input_tokens + e.output_tokens), 0) AS tokens,"
        f" COALESCE(SUM({cost_case}), 0) AS cost_micro,"
        f" COALESCE(SUM({charge_case}), 0) AS charge_micro,"
        f" COALESCE(SUM(e.cache_read_tokens), 0) AS cache_read_tokens,"
        f" COALESCE(SUM(e.cache_write_tokens), 0) AS cache_write_tokens,"
        f" {_ERROR_COUNT_SQL} AS error_count"
        f" FROM gateway_usage_events e {_JOINS}"
        f" WHERE e.started_at_ms >= :from_ms AND e.started_at_ms < :to_ms AND {scope}"
        f" GROUP BY {bucket_key_sql}, {member_expr}",
        params,
        visible_ids,
    ).all()
    # W6 ticket 71: the totals are the same window sums the removed totals scan
    # computed - every (bucket, member) row is summed exactly once, so the
    # partition is lossless (the LEFT JOINs are primary-key lookups and cannot
    # duplicate a row either). Only the minute aggregates stay their own pass:
    # single-minute peaks (GLOSSARY §5 「最高峰」) are MAX over the per-minute
    # GROUP BY collapsed inside SQL (ADR-022 - no minute rows reach Python), and
    # COUNT(*) of those groups IS the COUNT(DISTINCT local minute) active_minutes
    # used to read, on the same LOCAL minute key. peak_tpm sums the same token
    # figure as totals.tokens (folded input + output).
    minute_row = _execute(
        session,
        f"SELECT COUNT(*),"
        f" COALESCE(MAX(per_minute.minute_requests), 0),"
        f" COALESCE(MAX(per_minute.minute_tokens), 0)"
        f" FROM (SELECT COUNT(*) AS minute_requests,"
        f"  COALESCE(SUM(e.input_tokens + e.output_tokens), 0) AS minute_tokens"
        f"  FROM gateway_usage_events e"
        f"  WHERE e.started_at_ms >= :from_ms AND e.started_at_ms < :to_ms AND {scope}"
        f"  GROUP BY ({local_expr}) / {_MINUTE_MS}"
        f" ) AS per_minute",
        params,
        visible_ids,
    ).one()

    return _TimeseriesRows(
        series=series,
        primary=primary,
        starts=starts,
        grouped=grouped,
        minute_row=minute_row,
        report_currency=report_currency,
        rates=rates,
    )


def _timeseries_rank(
    grouped: list[Any],
    starts: list[int],
    *,
    bucket: str,
    tz: ZoneInfo,
    dimension: str,
    primary: str,
    top_n: int,
) -> tuple[
    dict[int, dict[str, dict[str, int]]],
    dict[str, dict[str, int]],
    dict[str, int],
    list[tuple[str, dict[str, int]]],
    list[tuple[str, dict[str, int]]],
    int,
]:
    """Fold SQL rows into buckets, rank members and fold the tail into other."""
    # bucket_groups[bucket_position][member] = per-field sums; member_agg folds across buckets.
    position_keys = _key_of_position(starts, bucket, tz)
    bucket_groups: dict[int, dict[str, dict[str, int]]] = {}
    member_agg: dict[str, dict[str, int]] = {}
    totals: dict[str, int] = dict.fromkeys(_TIMESERIES_TOTAL_FIELDS, 0)
    for row in grouped:
        position = _position_of_key(position_keys, int(row[0]))
        member = _MEMBER_PREFIX[dimension] + str(row[1])
        for offset, field in enumerate(_TIMESERIES_TOTAL_FIELDS, start=2):
            totals[field] += int(row[offset])
        row_values = {
            "requests": int(row[2]),
            "input_tokens": int(row[3]),
            "output_tokens": int(row[4]),
            "tokens": int(row[5]),
            "cost_micro": int(row[6]),
            "charge_micro": int(row[7]),
        }
        row_group = bucket_groups.setdefault(position, {}).setdefault(member, {})
        for field, value in row_values.items():
            row_group[field] = row_group.get(field, 0) + value
            agg = member_agg.setdefault(member, {})
            agg[field] = agg.get(field, 0) + value

    ranked = sorted(
        member_agg.items(),
        key=lambda item: (-item[1].get(primary, 0), item[0]),
    )
    selected = ranked[:top_n]
    folded = ranked[top_n:]
    other_id = _OTHER_PREFIX + dimension
    if folded:
        selected.append((other_id, {}))
        _fields = _AGG_FIELDS
        folded_ids = [member for member, _agg in folded]
        for field in _fields:
            member_agg[other_id] = member_agg.get(other_id, {})
            member_agg[other_id][field] = sum(agg.get(field, 0) for member, agg in folded)
        # The "other" series keeps its own per-bucket members (legacy folded the
        # per-bucket metric values, not the across-bucket totals).
        for position in list(bucket_groups):
            bucket_members = bucket_groups[position]
            bucket_entry = bucket_members.setdefault(other_id, {})
            for field in _fields:
                bucket_entry[field] = sum(
                    bucket_members.get(member, {}).get(field, 0) for member in folded_ids
                )
    total_metric = sum(agg.get(primary, 0) for _member, agg in ranked)

    return bucket_groups, member_agg, totals, selected, folded, total_metric


def build_timeseries(
    session: Session,
    *,
    range_key: str,
    from_ms: int,
    to_ms: int,
    bucket: str,
    dimension: str,
    metric: str,
    top_n: int,
    tz: ZoneInfo,
    metrics: list[str] | None = None,
    visible_ids: frozenset[str] | None = None,
) -> dict:
    """Bucketed series split by one dimension, aggregated in SQL (ADR-022).

    `metrics` extends the single `metric` with a comma list (cost_micro +
    charge_micro in one round trip); the first entry drives ranking, share and
    the legacy scalar fields so single-metric responses stay byte-compatible.
    """
    rows = _timeseries_query(
        session,
        metric=metric,
        metrics=metrics,
        dimension=dimension,
        from_ms=from_ms,
        to_ms=to_ms,
        bucket=bucket,
        top_n=top_n,
        tz=tz,
        visible_ids=visible_ids,
    )
    series = rows.series
    primary = rows.primary
    starts = rows.starts
    grouped = rows.grouped
    minute_row = rows.minute_row
    report_currency = rows.report_currency
    rates = rows.rates
    bucket_groups, member_agg, totals, selected, folded, total_metric = _timeseries_rank(
        grouped,
        starts,
        bucket=bucket,
        tz=tz,
        dimension=dimension,
        primary=primary,
        top_n=top_n,
    )
    other_id = _OTHER_PREFIX + dimension
    members: list[dict[str, Any]] = []
    for member_id, _agg in selected:
        label = f"其他（{len(folded)}）" if member_id == other_id else member_id.split(":", 1)[1]
        member_entry: dict[str, Any] = {
            "id": member_id,
            "label": label,
            "total": member_agg.get(member_id, {}).get(primary, 0),
            "share": (
                round(member_agg.get(member_id, {}).get(primary, 0) / total_metric, 6)
                if total_metric
                else 0.0
            ),
            "requests": member_agg.get(member_id, {}).get("requests", 0),
            "tokens": member_agg.get(member_id, {}).get("tokens", 0),
            "cost_micro": member_agg.get(member_id, {}).get("cost_micro", 0),
            "charge_micro": member_agg.get(member_id, {}).get("charge_micro", 0),
        }
        if len(series) > 1:
            member_entry["totals"] = {
                name: member_agg.get(member_id, {}).get(name, 0) for name in series
            }
        members.append(member_entry)

    member_ids: list[str] = [member["id"] for member in members]
    multi = len(series) > 1
    points = []
    for position, start in enumerate(starts):
        bucket_members = bucket_groups.get(position, {})
        # Multi-series values are nested per member; single-series stays flat.
        values: dict[str, Any]
        if multi:
            values = {
                member_id: {name: bucket_members.get(member_id, {}).get(name, 0) for name in series}
                for member_id in member_ids
            }
            total = sum(v[primary] for v in values.values())
        else:
            values = {
                member_id: bucket_members.get(member_id, {}).get(primary, 0)
                for member_id in member_ids
            }
            total = sum(values.values())
        points.append(
            {
                "bucket_start_ms": start,
                "label": bucket_label(start, bucket, tz),
                "total": total,
                "values": values,
            }
        )
    payload = {
        "range": range_key,
        "bucket": bucket,
        "dimension": dimension,
        "metric": primary,
        "metrics": series,
        "from_ms": from_ms,
        "to_ms": to_ms,
        "timezone": str(tz),
        "currency": report_currency,
        "points": points,
        "members": members,
        # totals always carries every key regardless of the requested series so
        # the payload shape stays stable; cache sums share the window/filter of
        # input_tokens, which is the cache-folded figure (input = net + cache,
        # net input = input_tokens - cache_read_tokens - cache_write_tokens,
        # GLOSSARY §5). peak_rpm/peak_tpm are the busiest LOCAL minute's
        # request/token totals (GLOSSARY §5 「最高峰」), 0 on an empty window.
        "totals": {
            "requests": totals["requests"],
            "input_tokens": totals["input_tokens"],
            "output_tokens": totals["output_tokens"],
            "cache_read_tokens": totals["cache_read_tokens"],
            "cache_write_tokens": totals["cache_write_tokens"],
            # Ticket 190: the window's cache hit rate uses the same backend
            # algorithm as the log row field (write included, half-up); the
            # dashboard card reads it instead of keeping a second frontend formula.
            "cache_ratio": log_facts.cache_ratio_of(
                totals["input_tokens"],
                totals["cache_read_tokens"],
                totals["cache_write_tokens"],
            ),
            "tokens": totals["tokens"],
            "cost_micro": totals["cost_micro"],
            "charge_micro": totals["charge_micro"],
            "error_count": totals["error_count"],
            "active_minutes": int(minute_row[0]),
            "peak_rpm": int(minute_row[1]),
            "peak_tpm": int(minute_row[2]),
        },
        "metric_total": total_metric,
        "folded_members": len(folded),
        "fx_missing": _fx_missing(session, from_ms, to_ms, rates, visible_ids),
        "estimate_note": ESTIMATE_NOTE,
    }
    return payload


# ------------------------------------------------------------------- heatmap


def build_heatmap(
    session: Session,
    *,
    from_ms: int,
    to_ms: int,
    range_key: str,
    metric: str,
    tz: ZoneInfo,
    visible_ids: frozenset[str] | None = None,
) -> dict:
    """Weekday×hour (7d) or date×hour (30d/365d) matrix in the report timezone.

    Arbitrary-window rule for range_key="custom" (dashboard 自定义区间): a span
    <= 7 days keeps the compact 7-row weekday×hour layout, longer spans use
    date×hour with one row per LOCAL calendar day covered by [from_ms, to_ms)
    (the 30d/365d shape, so a window from 03-01 12:00 to 03-10 12:00 has the
    ten rows 03-01..03-10); the "%m-%d" vs ISO label split still keys off the
    row count (<= 30 rows get short labels). max/total stay plain cell sums,
    independent of the mode. Weekday/date mapping and the SQL GROUP BY are
    shared with the enum branches - only the row inventory differs.
    """
    canonical = canonical_metric(metric)
    if canonical not in ("tokens", "cost_micro", "charge_micro"):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "热力图指标只支持 tokens、cost 或 spend",
            details={"metric": metric},
        )
    if range_key == "7d":
        mode = "weekday_hour"
    elif range_key in ("30d", "365d"):
        mode = "date_hour"
        days = _RANGE_DAYS[range_key]
    elif range_key == "custom":
        span = to_ms - from_ms
        if span <= 7 * _UNIT_MS["day"]:
            mode = "weekday_hour"
        else:
            mode = "date_hour"
            days = (_local(to_ms - 1, tz).date() - _local(from_ms, tz).date()).days + 1
    else:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "热力图范围只支持 7d、30d、365d 或 custom",
            details={"range": range_key},
        )
    if mode == "weekday_hour":
        row_keys = [str(day) for day in range(1, 8)]
        row_labels = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
    else:
        start_local = _local(from_ms, tz).replace(hour=0, minute=0, second=0, microsecond=0)
        row_keys, row_labels = [], []
        for offset in range(days):
            day = (start_local + timedelta(days=offset)).date()
            row_keys.append(day.isoformat())
            row_labels.append(day.strftime("%m-%d") if days <= 30 else day.isoformat())
    row_index = {key: index for index, key in enumerate(row_keys)}
    ensure_report_indexes(session)
    scope = _scope(visible_ids)
    params = _scope_params(_window_params(from_ms, to_ms), visible_ids)
    report_currency, rates = prices.fx_rates(session)
    joins = ""
    if canonical == "tokens":
        value_sql = "(e.input_tokens + e.output_tokens)"
    else:
        joins = _JOINS
        if canonical == "cost_micro":
            amount, currency = "e.cost_amount_micro", "e.cost_currency"
        else:
            amount, currency = "e.charge_amount_micro", "e.charge_currency"
        value_sql = _money_case(amount, currency, params, rates)
    local_expr = _local_ms_expr(_offset_segments(tz, from_ms, to_ms))
    rows = _execute(
        session,
        f"SELECT ({local_expr}) / 86400000 AS day_key,"
        f" (({local_expr}) / 3600000) % 24 AS hour_of_day,"
        f" COALESCE(SUM({value_sql}), 0) AS value"
        f" FROM gateway_usage_events e {joins}"
        f" WHERE e.started_at_ms >= :from_ms AND e.started_at_ms < :to_ms AND {scope}"
        " GROUP BY day_key, hour_of_day",
        params,
        visible_ids,
    ).all()
    matrix = [[0 for _hour in range(24)] for _row in row_keys]
    for day_key, hour_of_day, value in rows:
        row = _heatmap_row(mode, int(day_key), row_index)
        if row is not None:
            matrix[row][int(hour_of_day)] += int(value)
    return {
        "range": range_key,
        "mode": mode,
        "metric": canonical,
        "from_ms": from_ms,
        "to_ms": to_ms,
        "timezone": str(tz),
        "currency": report_currency,
        "columns": [{"key": str(hour), "label": f"{hour:02d}"} for hour in range(24)],
        "rows": [
            {"key": key, "label": label, "values": matrix[index]}
            for index, (key, label) in enumerate(zip(row_keys, row_labels, strict=False))
        ],
        "max": max((value for row in matrix for value in row), default=0),
        "total": sum(sum(row) for row in matrix),
        "fx_missing": (
            _fx_missing(session, from_ms, to_ms, rates, visible_ids)
            if canonical != "tokens"
            else []
        ),
        "estimate_note": ESTIMATE_NOTE,
    }


def _heatmap_row(mode: str, day_key: int, row_index: dict) -> int | None:
    """Matrix row for a local-epoch-day key: weekday (7d) or date (30d/365d)."""
    if mode == "weekday_hour":
        weekday = ((day_key + 3) % 7) + 1  # epoch day 0 was a Thursday
        return row_index.get(str(weekday))
    date = (datetime(1970, 1, 1) + timedelta(days=day_key)).date().isoformat()
    return row_index.get(date)


# ---------------------------------------------------------------------- flow


def _flow_adjacency(
    links: dict[tuple[str, str], dict[str, int]],
) -> tuple[dict[str, list[str]], dict[str, list[str]]]:
    out: dict[str, list[str]] = {}
    inn: dict[str, list[str]] = {}
    for source, target in links:
        out.setdefault(source, []).append(target)
        inn.setdefault(target, []).append(source)
    return out, inn


def _flow_closure(links: dict[tuple[str, str], dict[str, int]], seeds: set[str]) -> set[str]:
    """祖先 + 后代闭包（种子为空时闭包为空）。

    两个方向各自单向扩展：祖先只沿入边向上走、后代只沿出边向下走，
    不会从祖先继续探它的其他下游（否则闭包退化为整个连通分量）。
    """
    if not seeds:
        return set()
    out, inn = _flow_adjacency(links)
    closure = set(seeds)
    frontier = list(seeds)
    while frontier:
        node_id = frontier.pop()
        for neighbour in inn.get(node_id, ()):
            if neighbour not in closure:
                closure.add(neighbour)
                frontier.append(neighbour)
    frontier = list(seeds)
    while frontier:
        node_id = frontier.pop()
        for neighbour in out.get(node_id, ()):
            if neighbour not in closure:
                closure.add(neighbour)
                frontier.append(neighbour)
    return closure


def _flow_keep_subgraph(
    links: dict[tuple[str, str], dict[str, int]],
    node_meta: dict[str, dict],
    keep: set[str],
) -> tuple[dict[tuple[str, str], dict[str, int]], dict[str, dict]]:
    """只保留闭包内节点与其之间的聚合边；边值维持窗口聚合口径，不改写。"""
    kept_links = {pair: slot for pair, slot in links.items() if pair[0] in keep and pair[1] in keep}
    kept_meta = {node_id: meta for node_id, meta in node_meta.items() if node_id in keep}
    return kept_links, kept_meta


def _flow_fold_tail(
    links: dict[tuple[str, str], dict[str, int]],
    node_meta: dict[str, dict],
    node_values: dict[str, int],
    top_n: int,
    visible_stages: Sequence[str],
) -> tuple[dict[tuple[str, str], dict[str, int]], dict[str, dict]]:
    """top_n 折尾：每阶段按 (value desc, label asc, id asc) 保留前 n 个节点，
    其余折叠成 other:<stage> 聚合节点。折叠只重挂边的端点，每条路径贡献的
    边数不变，因此链路请求/词元与首末边的金额锚定全部守恒。"""
    by_stage: dict[str, list[str]] = {}
    for node_id, meta in node_meta.items():
        by_stage.setdefault(meta["stage"], []).append(node_id)
    remap: dict[str, str] = {}
    absorbed: dict[str, int] = {}
    for stage in visible_stages:
        stage_nodes = by_stage.get(stage, [])
        if len(stage_nodes) <= top_n:
            continue
        ranked = sorted(
            stage_nodes,
            key=lambda node_id: (
                -node_values.get(node_id, 0),
                node_meta[node_id]["label"],
                node_id,
            ),
        )
        dropped = ranked[top_n:]
        other_id = _OTHER_PREFIX + stage
        remap.update((node_id, other_id) for node_id in dropped)
        absorbed[other_id] = sum(node_values.get(node_id, 0) for node_id in dropped)
    if not absorbed:
        return links, node_meta
    folded: dict[tuple[str, str], dict[str, int]] = {}
    for (source, target), slot in links.items():
        pair = (remap.get(source, source), remap.get(target, target))
        merged = folded.setdefault(
            pair, {"requests": 0, "tokens": 0, "cost_micro": 0, "charge_micro": 0}
        )
        for field in ("requests", "tokens", "cost_micro", "charge_micro"):
            merged[field] += slot[field]
    kept_meta = {node_id: meta for node_id, meta in node_meta.items() if node_id not in remap}
    for other_id, value in absorbed.items():
        kept_meta[other_id] = {
            "id": other_id,
            "label": "其他",
            "stage": other_id[len(_OTHER_PREFIX) :],
        }
        node_values[other_id] = value
    return folded, kept_meta


def build_flow(
    session: Session,
    *,
    from_ms: int,
    to_ms: int,
    metric: str = "requests",
    collapse: Sequence[str] | None = None,
    focus: str = "",
    q: str = "",
    top_n: int = 0,
    visible_ids: frozenset[str] | None = None,
) -> dict:
    """Five-stage Sankey: 用户 -> 连接密钥 -> 公开模型 -> 上游模型 -> 上游.

    nodes stays a list of stable ids for chart wiring; readable labels and the
    stage live in node_meta. Requests and tokens ride every edge (conserved);
    spend is attached to the user edge and cost to the channel edge so each
    money total appears exactly once. The GROUP BY returns one row per distinct
    five-stage path; the four edges per path are folded in Python over that
    small aggregated set.

    A 'collapse' set hides stages by projecting every aggregated five-tuple
    path onto the visible stages: hidden stages are removed from the path and
    the remaining neighbours are linked in order, so nodes/edges stay
    conserved, charge anchors on the first visible edge, cost on the last, and
    totals fold the full path once. With no collapse the payload is the legacy
    five-stage output unchanged.

    W6 ticket 17 adds three optional narrowing params for production-scale
    graphs (tens of thousands of keys); every default/blank value is a no-op
    and keeps the wire output byte-identical (pinned by the collapse golden):

    * q: case-insensitive substring over node labels; the subgraph keeps every
      match plus its ancestor+descendant closure on the aggregated graph.
    * focus: a node id; same closure for that single node (an unknown id yields
      an empty subgraph; stages/totals stay window-wide either way).
    * top_n: per visible stage keep the top-n nodes by metric value and fold
      the tail into one synthetic ``other:<stage>`` node; folding only rehomes
      edge endpoints so per-path edge counts and money anchors are conserved.

    Order: collapse projection -> q -> focus -> top_n, so a search chain is
    never clipped by top_n. Edge values keep their aggregated window calibre
    inside the subgraph (identical to what the frontend highlight shows on the
    same data); totals always equal the full window.
    """
    canonical = canonical_metric(metric)
    if canonical not in ("requests", "tokens"):
        canonical = "requests"
    hidden = set(collapse or ())
    unknown = hidden - set(_STAGE_INDEX)
    if unknown:
        raise ValueError(f"未知的 flow 阶段：{', '.join(sorted(unknown))}")
    visible = [index for index in range(len(_FLOW_STAGES)) if _FLOW_STAGES[index][0] not in hidden]
    if len(visible) < 2:
        raise ValueError("collapse 后至少保留 2 个阶段")
    ensure_report_indexes(session)
    scope = _scope(visible_ids)
    params = _scope_params(_window_params(from_ms, to_ms), visible_ids)
    report_currency, rates = prices.fx_rates(session)
    cost_case = _money_case("e.cost_amount_micro", "e.cost_currency", params, rates)
    charge_case = _money_case("e.charge_amount_micro", "e.charge_currency", params, rates)
    model_expr = _MEMBER_EXPR["combo"]
    upstream_expr = _MEMBER_EXPR["upstream"]
    channel_expr = _MEMBER_EXPR["channel"]
    paths = _execute(
        session,
        f"SELECT e.charge_user_id AS user_id,"
        f" e.api_key_id AS key_id,"
        f" {model_expr} AS model_label,"
        f" {upstream_expr} AS upstream_label,"
        f" {channel_expr} AS channel_label,"
        f" COUNT(*) AS requests,"
        f" COALESCE(SUM(e.input_tokens + e.output_tokens), 0) AS tokens,"
        f" COALESCE(SUM({cost_case}), 0) AS cost_micro,"
        f" COALESCE(SUM({charge_case}), 0) AS charge_micro"
        f" FROM gateway_usage_events e {_JOINS}"
        f" WHERE e.started_at_ms >= :from_ms AND e.started_at_ms < :to_ms AND {scope}"
        " GROUP BY user_id, key_id, model_label, upstream_label, channel_label",
        params,
        visible_ids,
    ).all()
    users = {row.id: row.name for row in session.scalars(select(UserORM)).all()}
    keys: dict[str, str] = {}
    for row in session.scalars(select(ApiKeyORM)).all():
        suffix = row.key_suffix or ""
        prefix = row.prefix or "sk-"
        keys[row.id] = (prefix + "…" + suffix) if suffix else row.id

    links: dict[tuple[str, str], dict[str, int]] = {}
    node_meta: dict[str, dict] = {}
    node_values: dict[str, int] = {}
    totals = {"requests": 0, "tokens": 0, "cost_micro": 0, "charge_micro": 0}

    def node(node_id: str, label: str, stage: str) -> None:
        node_meta.setdefault(node_id, {"id": node_id, "label": label, "stage": stage})

    for row in paths:
        user_id = row[0]
        key_id = row[1]
        public_name = row[2]
        upstream_name = row[3]
        channel_name = row[4]
        requests = int(row[5])
        tokens = int(row[6])
        cost_micro = int(row[7])
        charge_micro = int(row[8])
        user_node = f"user:{user_id or 'anonymous'}"
        key_node = f"key:{key_id or 'none'}"
        model_node = f"model:{public_name}"
        upstream_node = f"umodel:{upstream_name}"
        channel_node = f"channel:{channel_name}"
        all_nodes = (user_node, key_node, model_node, upstream_node, channel_node)
        all_labels = (
            users.get(user_id, "未登录") if user_id else "未登录",
            keys.get(key_id, "无密钥") if key_id else "无密钥",
            public_name,
            upstream_name,
            channel_name,
        )
        # Path projection: hiding a stage reconnects the remaining stages; it
        # never drops or invents an edge. The aggregated five-tuple row is the
        # smallest unit a path has, so projection is exact and conserved.
        visible_pairs = [(index, all_nodes[index], all_labels[index]) for index in visible]
        for index, visible_id, label in visible_pairs:
            node(visible_id, label, _FLOW_STAGES[index][0])
        visible_nodes = [item[1] for item in visible_pairs]
        edges = tuple(zip(visible_nodes, visible_nodes[1:], strict=False))
        for position, (source, target) in enumerate(edges):
            slot = links.setdefault(
                (source, target),
                {"requests": 0, "tokens": 0, "cost_micro": 0, "charge_micro": 0},
            )
            slot["requests"] += requests
            slot["tokens"] += tokens
            if position == 0:
                slot["charge_micro"] += charge_micro
            if position == len(edges) - 1:
                slot["cost_micro"] += cost_micro
        totals["requests"] += requests
        totals["tokens"] += tokens
        totals["cost_micro"] += cost_micro
        totals["charge_micro"] += charge_micro
        step = requests if canonical == "requests" else tokens
        for visible_id in visible_nodes:
            node_values[visible_id] = node_values.get(visible_id, 0) + step

    # 词元分流只画对所选指标有贡献的链路：认证失败、失败/中止的请求是真实事件，
    # requests 口径仍计入；但它们没有任何词元，保留零值边会让 ECharts 画出天线，
    # 并把“未登录/无密钥/未命名/未知上游”这类未归因占位当成幽灵分流。
    # totals 仍在过滤前累计，故全量请求/金额口径不变；正词元的未归因历史流量照常展示。
    if canonical == "tokens":
        links = {pair: slot for pair, slot in links.items() if slot["tokens"] > 0}
        kept_nodes = {node_id for pair in links for node_id in pair}
        node_meta = {node_id: meta for node_id, meta in node_meta.items() if node_id in kept_nodes}
        node_values = {node_id: value for node_id, value in node_values.items() if node_id in kept_nodes}

    # W6 t17 可选收窄（q → focus → top_n）；三个参数全空时是 no-op，默认输出不变。
    needle = (q or "").strip().casefold()
    if needle:
        seeds = {
            node_id
            for node_id, meta in node_meta.items()
            if needle in str(meta["label"]).casefold()
        }
        links, node_meta = _flow_keep_subgraph(links, node_meta, _flow_closure(links, seeds))
    focus_id = (focus or "").strip()
    if focus_id:
        seeds = {focus_id} if focus_id in node_meta else set()
        links, node_meta = _flow_keep_subgraph(links, node_meta, _flow_closure(links, seeds))
    if top_n > 0:
        links, node_meta = _flow_fold_tail(
            links,
            node_meta,
            node_values,
            top_n,
            [_FLOW_STAGES[index][0] for index in visible],
        )

    link_rows = []
    for (source, target), slot in links.items():
        link_rows.append(
            {
                "source": source,
                "target": target,
                "requests": slot["requests"],
                "tokens": slot["tokens"],
                "cost_micro": slot["cost_micro"],
                "charge_micro": slot["charge_micro"],
                "value": slot["requests"] if canonical == "requests" else slot["tokens"],
            }
        )
    link_rows.sort(key=lambda row: (row["source"], row["target"]))
    nodes = sorted(
        node_meta,
        key=lambda node_id: (
            _STAGE_INDEX[node_meta[node_id]["stage"]],
            node_meta[node_id]["label"],
            node_id,
        ),
    )
    for node_id, meta in node_meta.items():
        meta["value"] = node_values.get(node_id, 0)
    return {
        "metric": canonical,
        "nodes": nodes,
        "node_meta": node_meta,
        "links": link_rows,
        "stages": [
            {"id": _FLOW_STAGES[index][0], "label": _FLOW_STAGES[index][1]} for index in visible
        ],
        "totals": totals,
        "currency": report_currency,
        "fx_missing": _fx_missing(session, from_ms, to_ms, rates, visible_ids),
        "estimate_note": ESTIMATE_NOTE,
    }
