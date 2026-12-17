"""Log query syntax: one token table, one parsed predicate, one indexed matcher.

The HTTP layer only reads the query string and turns AppError into the shared
422 envelope. Token semantics live here: parsing and the SQL pushdown clauses
are all driven by the same ParsedLogQuery.

Bare keywords are continuous character fragments, case-insensitively, over the
usage-event text columns and the raw attachment. The index behind them is
dialect-specific (ticket 46, migration 0002):

- SQLite: FTS5 trigram tables over the same columns (MATCH for fragments of
  three or more characters; shorter fragments fall back to LIKE because the
  trigram tokenizer cannot index them).
- PostgreSQL: pg_trgm GIN indexes over the same columns, queried with ILIKE so
  the index is usable for fragments of three or more characters.

Keep EVENT_SEARCH_COLUMNS in step with the column list in
alembic/versions/0002_log_search_indexes.py.

The exported token catalog is also the source for the console's query-syntax
help; the frontend must not keep a second copy of this list.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from dataclasses import field as dc_field
from decimal import ROUND_CEILING, Decimal

from sqlalchemy import (
    Integer,
    Text,
    and_,
    case,
    column,
    func,
    literal,
    not_,
    or_,
    select,
    table,
    text,
)

from l01_core.errors import AppError, ErrorCode
from l04_repo.orm import ApiKeyORM, GatewayUsageEventORM, UsageEventPayloadORM, UserORM
from l05_service.log_result import RESULT_KINDS


@dataclass(frozen=True, slots=True)
class QueryTokenSpec:
    """One documented query token, used by the help endpoint."""

    token: str
    meaning: str
    example: str


QUERY_TOKEN_SPECS = (
    QueryTokenSpec("model:glm", "匹配公开模型或上游模型名", "model:glm-5.3"),
    QueryTokenSpec("upstream:zai", "匹配上游标识（provider）或上游模型名", "upstream:zai"),
    QueryTokenSpec("user:alice", "匹配用户 ID 或用户名称", "user:alice"),
    QueryTokenSpec(
        "key:WXYZ",
        "匹配密钥后缀（列表里的 sk-...WXYZ）或密钥 ID",
        "key:WXYZ",
    ),
    QueryTokenSpec("status:200", "精确 HTTP 状态码", "status:200"),
    QueryTokenSpec("status:5xx", "按状态码段筛选（1xx 至 5xx）", "status:5xx"),
    QueryTokenSpec("result:timeout", "只看超时的请求（结果分类）", "result:timeout"),
    QueryTokenSpec(
        "result:client_abort",
        "只看调用方在拿到最终响应前断开的请求（结果分类）",
        "result:client_abort",
    ),
    QueryTokenSpec(
        "result:upstream_error",
        "只看上游报错或拒绝的请求（结果分类）",
        "result:upstream_error",
    ),
    QueryTokenSpec(
        "billing:unpriced",
        "只看成本或收费状态仍为待补价的请求（原待补价清单）",
        "billing:unpriced",
    ),
    QueryTokenSpec("latency>500", "总耗时大于 N 毫秒", "latency>500"),
    QueryTokenSpec("latency<200", "总耗时小于 N 毫秒（0 耗时不匹配）", "latency<200"),
    QueryTokenSpec("ttft>300", "首字时间大于 N 毫秒", "ttft>300"),
    QueryTokenSpec("cache>30", "缓存命中比例大于 N%（0 至 100）", "cache>30"),
)


def query_token_specs() -> list[QueryTokenSpec]:
    return list(QUERY_TOKEN_SPECS)


#: Usage-event text columns covered by the full-text index (ticket 46).
#: Migration 0002 creates the SQLite FTS5 columns and the PostgreSQL GIN
#: indexes over exactly this set.
EVENT_SEARCH_COLUMNS = (
    GatewayUsageEventORM.event_id,
    GatewayUsageEventORM.requested_model,
    GatewayUsageEventORM.public_model,
    GatewayUsageEventORM.request_upstream_model,
    GatewayUsageEventORM.upstream_model,
    GatewayUsageEventORM.upstream_name,
    GatewayUsageEventORM.api_key_id,
    GatewayUsageEventORM.api_key_name,
    GatewayUsageEventORM.error,
    GatewayUsageEventORM.correlation_key,
)

#: Lightweight handles to the FTS5 tables migration 0002 creates. They are not
#: part of Base.metadata: SQLite owns them and Alembic created them with raw DDL.
_EVENT_FTS = table("usage_event_fts", column("event_id"))
_PAYLOAD_FTS = table("usage_payload_fts", column("event_id"))

#: The trigram tokenizer (SQLite) and pg_trgm need at least three characters to
#: use the index. Shorter fragments still match correctly through a scan.
_TRIGRAM_MIN_CHARS = 3


@dataclass(slots=True)
class ParsedLogQuery:
    """Parsed query string: field tokens are AND-combined, everything else is a keyword."""

    models: list[str] = dc_field(default_factory=list)
    upstreams: list[str] = dc_field(default_factory=list)
    users: list[str] = dc_field(default_factory=list)
    keys: list[str] = dc_field(default_factory=list)
    statuses: list[tuple[int, int]] = dc_field(default_factory=list)
    #: 结果分类（ADR-053）：同一个字段的多个值之间是或。
    result_kinds: list[str] = dc_field(default_factory=list)
    billing_unpriced: bool = False
    min_latency: int = 0
    max_latency: int = 0
    min_ttft: int = 0
    min_cache_ratio: float = -1.0
    keywords: list[str] = dc_field(default_factory=list)


_STATUS_TOKEN = re.compile(r"^([1-5])(\d\d|xx)$")
_COUNT_TOKEN = re.compile(r"^\d+$")
_RATIO_TOKEN = re.compile(r"^\d+(?:\.\d+)?$")


def _query_bad(token: str, hint: str) -> AppError:
    """A malformed query token is the caller's fault: 422 with the offending token."""
    return AppError(
        ErrorCode.VALIDATION_ERROR,
        f"查询语法错误：{token}；{hint}",
        details={"token": token},
    )


def _count_after(token: str, prefix: str) -> int:
    value = token[len(prefix) :]
    if not _COUNT_TOKEN.match(value):
        raise _query_bad(token, f"{prefix} 后需要非负整数（毫秒）")
    return int(value)


def _ratio_after(token: str, prefix: str) -> float:
    value = token[len(prefix) :]
    if not _RATIO_TOKEN.match(value) or float(value) > 100:
        raise _query_bad(token, f"{prefix} 后需要 0-100 的百分比")
    return float(value)


def parse_log_query(query: str) -> ParsedLogQuery:
    """Validate the free-text query; bad values return 422 instead of a 500 later."""
    parsed = ParsedLogQuery()
    for token in (query or "").split():
        for prefix, bucket in (
            ("model:", parsed.models),
            ("upstream:", parsed.upstreams),
            ("user:", parsed.users),
            ("key:", parsed.keys),
        ):
            if not token.startswith(prefix):
                continue
            value = token[len(prefix) :].strip().lower()
            if not value:
                raise _query_bad(token, f"{prefix[:-1]} 后需要关键词")
            bucket.append(value)
            break
        else:
            if token == "billing:unpriced":
                parsed.billing_unpriced = True
            elif token.startswith("status:"):
                value = token[len("status:") :]
                match = _STATUS_TOKEN.match(value)
                if match is None:
                    raise _query_bad(token, "状态码需为 200 这类三位码，或 5xx 这类区间")
                if match.group(2) == "xx":
                    floor = int(match.group(1)) * 100
                    parsed.statuses.append((floor, floor + 100))
                else:
                    code = int(value)
                    parsed.statuses.append((code, code + 1))
            elif token.startswith("result:"):
                value = token[len("result:") :].strip().lower()
                if value not in RESULT_KINDS:
                    raise _query_bad(token, "结果分类需为 timeout、client_abort 或 upstream_error")
                parsed.result_kinds.append(value)
            elif token.startswith("latency>"):
                parsed.min_latency = _count_after(token, "latency>")
            elif token.startswith("latency<"):
                parsed.max_latency = _count_after(token, "latency<")
            elif token.startswith("ttft>"):
                parsed.min_ttft = _count_after(token, "ttft>")
            elif token.startswith("cache>"):
                parsed.min_cache_ratio = _ratio_after(token, "cache>")
            else:
                parsed.keywords.append(token.lower())
    return parsed


def parse_result_kind(value: str) -> list[str]:
    """The log list's result_kind parameter: empty, or one of the three classes.

    Same vocabulary as the result: token, so an unknown value is the same 422 shape
    instead of an empty page. Comma-separated values are OR-combined like repeated
    result: tokens; the console sends one value from its dropdown.
    """
    kinds: list[str] = []
    for item in (value or "").split(","):
        kind = item.strip().lower()
        if not kind:
            continue
        if kind not in RESULT_KINDS:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"结果分类需为 {'、'.join(RESULT_KINDS)}：{item.strip()}",
                details={"parameter": "result_kind", "value": item.strip()},
            )
        kinds.append(kind)
    return kinds


def _fts_phrase(keyword: str) -> str:
    """One literal FTS5 phrase; a double quote inside is escaped by doubling."""
    return '"' + keyword.replace('"', '""') + '"'


def _sqlite_fts_clause(keyword: str):
    """Event ids whose indexed event text or attachment contains the fragment."""
    phrase = _fts_phrase(keyword)
    event_hits = select(_EVENT_FTS.c.event_id).where(
        text("usage_event_fts MATCH :event_keyword").bindparams(event_keyword=phrase)
    )
    payload_hits = select(_PAYLOAD_FTS.c.event_id).where(
        text("usage_payload_fts MATCH :payload_keyword").bindparams(payload_keyword=phrase)
    )
    return or_(
        GatewayUsageEventORM.event_id.in_(event_hits),
        GatewayUsageEventORM.event_id.in_(payload_hits),
    )


def _like_pattern(keyword: str) -> str:
    """Lower-cased contains pattern; LIKE wildcards in the keyword are escaped."""
    escaped = keyword.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _like_contains(expression, token: str):
    """Portable case-insensitive substring test used below the trigram limit."""
    return func.lower(func.coalesce(expression, "")).like(_like_pattern(token), escape="\\")


def _ilike_contains(expression, token: str):
    """PostgreSQL ILIKE: the pg_trgm GIN index on the bare column can serve it."""
    return expression.ilike(_like_pattern(token), escape="\\")


def _payload_text(dialect: str):
    """The raw attachment as searchable text (JSONB needs an explicit cast)."""
    payload = UsageEventPayloadORM.payload
    return func.cast(payload, Text) if dialect == "postgresql" else payload


def _sqlite_payload_scan_clause(keyword: str):
    r"""Attachment fragment below the trigram limit, over the decoded JSON values.

    SQLAlchemy stores non-ASCII JSON as \uXXXX escapes on SQLite, so a plain
    LIKE on the column would miss Chinese text; json_tree exposes the decoded
    keys and values (the same text the FTS trigger indexes).
    """
    pattern = _like_pattern(keyword)
    hits = text(
        "SELECT usage_event_payloads.event_id FROM usage_event_payloads "
        "WHERE EXISTS ("
        "SELECT 1 FROM json_tree(usage_event_payloads.payload) "
        "WHERE lower(coalesce(key, '') || ' ' || coalesce(value, '')) "
        "LIKE :payload_pattern ESCAPE '\\'"
        ")"
    ).bindparams(payload_pattern=pattern)
    return GatewayUsageEventORM.event_id.in_(hits)


def _scan_keyword_clause(keyword: str, dialect: str):
    """Sub-trigram fragment: the index cannot answer, a scan still can.

    The attachment lives in another table, so it is reached through an IN
    subquery instead of joining it into the outer statement (a bare column
    reference would add usage_event_payloads to the FROM list and duplicate
    every event).
    """
    if dialect == "postgresql":
        event_matches = [
            _ilike_contains(column_expr, keyword) for column_expr in EVENT_SEARCH_COLUMNS
        ]
        payload_hits = select(UsageEventPayloadORM.event_id).where(
            _ilike_contains(_payload_text(dialect), keyword)
        )
        return or_(*event_matches, GatewayUsageEventORM.event_id.in_(payload_hits))
    event_matches = [_like_contains(column_expr, keyword) for column_expr in EVENT_SEARCH_COLUMNS]
    return or_(*event_matches, _sqlite_payload_scan_clause(keyword))


def keyword_filter_clauses(keywords: list[str], *, dialect: str) -> list:
    """One AND clause per bare keyword, matched as a continuous character fragment.

    The same predicate must hold on both supported dialects: SQLite asks the
    FTS5 trigram tables with MATCH, PostgreSQL asks pg_trgm with ILIKE. Short
    fragments use the portable LIKE/ILIKE form on both.
    """
    clauses: list = []
    for keyword in keywords:
        if dialect == "postgresql":
            clauses.append(_scan_keyword_clause(keyword, dialect))
        elif dialect == "sqlite":
            if len(keyword) >= _TRIGRAM_MIN_CHARS:
                clauses.append(_sqlite_fts_clause(keyword))
            else:
                clauses.append(_scan_keyword_clause(keyword, dialect))
        else:
            raise RuntimeError(f"日志全文检索不支持数据库方言：{dialect}")
    return clauses


def _masked_key_label_expr():
    """SQL twin of client_keys.mask_of, blank when the key row is gone."""
    return case(
        (ApiKeyORM.id.is_(None), literal("")),
        else_=(
            func.coalesce(ApiKeyORM.prefix, "")
            .concat("...")
            .concat(func.coalesce(ApiKeyORM.key_suffix, ""))
        ),
    )


def _cache_min_clause(min_ratio: float):
    """cache>N compares the SAME rounded value the row field displays.

    log_facts.cache_ratio_tenths() computes floor(cache*1000/denominator + 0.5)
    for the display (cache = read + write, half away from zero, ticket 190).
    The integer expression below is that same tenths value rendered in SQL:
    SQLite and PostgreSQL both truncate integer division identically, so the
    filter and the displayed percentage cannot disagree on a tie. The parity
    suite (test_logs_sql_parity) and the cache>N tie case pin the equivalence.
    """
    cached = func.coalesce(GatewayUsageEventORM.cache_read_tokens, 0) + func.coalesce(
        GatewayUsageEventORM.cache_write_tokens, 0
    )
    prompt = func.coalesce(GatewayUsageEventORM.input_tokens, 0)
    denominator = func.nullif(prompt + func.cast(cached > prompt, Integer) * cached, 0)
    rounded_tenths = (cached * 2000 + denominator) / (2 * denominator)
    threshold = int((Decimal(str(min_ratio)) * 10).to_integral_value(rounding=ROUND_CEILING))
    return and_(cached > 0, rounded_tenths >= threshold)


#: 失败请求口径（票 191，维护者 2026-12-17 裁定）：HTTP 状态不在 200–299 即失败；
#: 票面的用例另外点名 206 Partial Content 计入失败（只交付了部分响应，不是完整
#: 成功）。看板、日志行字段、日志筛选与状态计数都从这一对定义出发；计费仍只按
#: http_status == 200 计（billing.md §6），那是另一件事。
FAILED_STATUS_FLOOR = 200
FAILED_STATUS_CEILING = 300
PARTIAL_CONTENT_STATUS = 206


def _failed_status_condition(status):
    """The single definition, as a SQL expression over any status column.

    Status outside 200 至 299 is failed, and the ticket's case additionally
    counts 206 Partial Content as failed (a partial response is not a complete
    success).

    failed_request_clause() feeds it the ORM column, failed_request_sql() feeds a
    lightweight alias for the raw-SQL report aggregates, so the board and the log
    page are renderings of this one expression (ticket 191).
    """
    return or_(
        status < FAILED_STATUS_FLOOR,
        status >= FAILED_STATUS_CEILING,
        status == PARTIAL_CONTENT_STATUS,
    )


def failed_request_clause():
    """The one SQL definition of "failed request": status outside 200 至 299, or 206.

    Ruling 2026-12-17 (ticket 191): a request whose HTTP status is not 2xx is a
    failed request; the ticket's case names 206 as failed too (partial content,
    not a complete success). A 200 response whose stream broke keeps its error
    text but is not counted as failed; 304 is failed. has_error, the has_error
    filter, the status counts and the dashboard's error_count all derive from
    this predicate (ticket 101 introduced the single-predicate rule, this ticket
    replaced the predicate itself).
    """
    status = func.coalesce(GatewayUsageEventORM.http_status, 0)
    return _failed_status_condition(status)


def succeeded_request_clause():
    """Exact complement of failed_request_clause() over the same NOT NULL columns."""
    status = func.coalesce(GatewayUsageEventORM.http_status, 0)
    return not_(_failed_status_condition(status))


def is_failed_row(*, http_status: int | None) -> bool:
    """Python twin of failed_request_clause() for one already-loaded row.

    log_item() reports the response field has_error with this, so "has_error=true
    as a filter" and "has_error in the row" are the same predicate by
    construction; a row with NULL http_status (only possible outside the current
    schema) reads as status 0, exactly like the SQL coalesce — and 0 is outside
    200 至 299, so it counts as failed.
    """
    status = int(http_status or 0)
    return (
        status < FAILED_STATUS_FLOOR
        or status >= FAILED_STATUS_CEILING
        or status == PARTIAL_CONTENT_STATUS
    )


def failed_request_sql(alias: str = "e") -> str:
    """SQL twin of failed_request_clause() for the raw-SQL report aggregates.

    aggregates._ERROR_COUNT_SQL interpolates this text, so the dashboard's
    error_count is built from the same definition as the log predicate instead
    of carrying its own "http_status <> 200" (ticket 191). The parity test
    compares this SQL path with is_failed_row() on every seeded row.
    """
    status = func.coalesce(table(alias, column("http_status")).c.http_status, 0)
    compiled = _failed_status_condition(status).compile(compile_kwargs={"literal_binds": True})
    return f"({compiled})"


def filter_clauses(
    parsed: ParsedLogQuery,
    *,
    from_ms: int,
    to_ms: int,
    has_error: bool | None,
) -> tuple[list, bool]:
    """WHERE clauses for every token; also reports whether identity joins are needed."""
    clauses: list = []
    for token in parsed.models:
        clauses.append(
            or_(
                _like_contains(GatewayUsageEventORM.public_model, token),
                _like_contains(GatewayUsageEventORM.upstream_model, token),
            )
        )
    for token in parsed.upstreams:
        clauses.append(
            or_(
                _like_contains(GatewayUsageEventORM.upstream_name, token),
                _like_contains(GatewayUsageEventORM.upstream_model, token),
            )
        )
    for token in parsed.users:
        clauses.append(
            or_(
                _like_contains(UserORM.name, token),
                _like_contains(ApiKeyORM.user_id, token),
            )
        )
    for token in parsed.keys:
        clauses.append(
            or_(
                _like_contains(_masked_key_label_expr(), token),
                _like_contains(GatewayUsageEventORM.api_key_id, token),
                _like_contains(ApiKeyORM.user_id, token),
            )
        )
    needs_identity = bool(parsed.users or parsed.keys)
    if parsed.result_kinds:
        clauses.append(GatewayUsageEventORM.result_kind.in_(parsed.result_kinds))
    if parsed.statuses:
        status = func.coalesce(GatewayUsageEventORM.http_status, 0)
        clauses.append(
            or_(*[and_(status >= floor, status < ceiling) for floor, ceiling in parsed.statuses])
        )
    if parsed.billing_unpriced:
        clauses.append(
            or_(
                GatewayUsageEventORM.cost_status == "unpriced",
                GatewayUsageEventORM.charge_status == "unpriced",
            )
        )
    duration = func.coalesce(GatewayUsageEventORM.duration_ms, 0)
    if parsed.min_latency:
        clauses.append(duration > parsed.min_latency)
    if parsed.max_latency:
        clauses.append(and_(duration > 0, duration < parsed.max_latency))
    if parsed.min_ttft:
        ttft = func.coalesce(GatewayUsageEventORM.time_to_first_token_ms, 0)
        clauses.append(ttft > parsed.min_ttft)
    if parsed.min_cache_ratio >= 0:
        clauses.append(_cache_min_clause(parsed.min_cache_ratio))
    # Failed-request filter (tickets 53 + 101 + 191): one predicate, shared with
    # the response field has_error (log_item -> is_failed_row) and the status
    # counts (log_search.status_filter_counts). A status outside 200–299 counts
    # even without adapter text; a 200 row keeps its error text but is not a
    # failed request.
    if has_error is True:
        clauses.append(failed_request_clause())
    elif has_error is False:
        clauses.append(succeeded_request_clause())
    if from_ms:
        clauses.append(GatewayUsageEventORM.started_at_ms >= from_ms)
    if to_ms:
        clauses.append(GatewayUsageEventORM.started_at_ms < to_ms)
    return clauses, needs_identity
