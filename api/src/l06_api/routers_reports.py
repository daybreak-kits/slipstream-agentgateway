"""Dashboard report routes (v2): overview, latency, timeseries, heatmap, flow.

Contract highlights (all require reports:read; money fields pass through the
money-visibility middleware, so a caller without billing:cost/billing:spend
gets responses with the keys absent rather than null):

* GET /api/v1/reports/overview   - legacy flat summary + latency block + error/active minutes
* GET /api/v1/reports/latency    - paired p50/p75/p95/p99 + W4-F all-sample p50/p75/p95,
  chat-type events only (ticket 180)
* GET /api/v1/reports/timeseries - range/bucket/dimension/metric(s)/topN + members
* GET /api/v1/reports/heatmap    - 7d weekday×hour or 30d/365d date×hour matrix
* GET /api/v1/reports/flow       - five stages user→key→model→upstream model→upstream

Every aggregate is computed in SQL (ADR-022): GROUP BY over the usage-event
window, percentiles via ORDER BY + OFFSET position reads - no route loads the
window's event rows into Python. Range keys are today/24h/7d/30d/365d; bucket
boundaries follow settings.timezone (default Asia/Shanghai). Money is
integer micro in the report currency.

latency/timeseries/heatmap/flow also accept an explicit millisecond window via
the optional from_ms/to_ms query pair (dashboard 本周/本月/自定义): both given
overrides the range enum and one alone or an invalid pair is a 422. For
timeseries/heatmap/flow neither param keeps the enum behaviour byte-identical;
latency since W4-F reports the all-time calibre instead (0=全时段, payload
"range" reads "all") so the log page can omit the window and stay aligned with
/api/v1/logs. See window_override.
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import now_ms
from l04_repo.repository import get_settings_row
from l05_service import aggregates, auth, prices, rbac, report_cache, user_tree
from l05_service.prices import margin_report
from l06_api.deps import (
    ensure_window_pair,
    require,
    session_of,
    window_override,
)
from l06_api.report_schemas import (
    FlowReportOut,
    HeatmapReportOut,
    LatencyReportOut,
    ReportsOverviewOut,
    TimeseriesReportOut,
)

router = APIRouter(tags=["reports"])

LOGGER = logging.getLogger("slipstream.reports")


def _cache_key(
    session: Session,
    route: str,
    principal: auth.Principal,
    visible: frozenset[str] | None,
    **params: object,
) -> tuple[object, ...]:
    """One report cache key: route, login id, scope, parameters and market context.

    W6 ticket 71: the key carries the login's user id (two customers must never
    read each other's numbers) and the fingerprint of the resolved user scope,
    so a permission change that widens or narrows the subtree misses instead of
    replaying a stale slice. R07: the active report currency and a digest of
    every effective FX rate enter every report key (including overview.previous),
    so converted money can never be replayed after a currency or rate change.
    """
    row = get_settings_row(session)
    currency, fx_digest = report_cache.market_key(
        prices.report_currency_of(row), prices.usd_rates(row)
    )
    return report_cache.make_key(
        route,
        principal.admin_id,
        report_cache.scope_key(visible),
        {**params, "report_currency": currency, "fx_digest": fx_digest},
    )


#: W13 ticket 106: the dashboard asks the overview for an explicit millisecond
#: window built from the browser's `now`, so an unrounded key would differ on
#: every request and the cache would never hit. Rounding both endpoints down to
#: the minute puts every request inside the same minute on one entry; the
#: trade-off is that a hit may replay numbers computed for a window up to one
#: minute away (the numbers are at most a minute stale). Invalidation is
#: unchanged: entries still only disappear when a usage pull clears the cache.
_KEY_QUANTUM_MS = 60_000


def _key_minute(value: int) -> int:
    """A window endpoint rounded down to the minute - for the cache key only."""
    return int(value) // _KEY_QUANTUM_MS * _KEY_QUANTUM_MS


_RANGES_MS = {"7d": 7 * 86_400_000, "30d": 30 * 86_400_000, "90d": 90 * 86_400_000}
_HEATMAP_RANGES = ("7d", "30d", "365d")


def _window(range_key: str, to_ms: int) -> tuple[int, int]:
    """Legacy fixed-width window for /trend (kept byte-compatible with v1)."""
    span = _RANGES_MS.get(range_key)
    if span is None:
        span = _RANGES_MS["30d"]
    return to_ms - span, to_ms


def _range_window(range_key: str, to_ms: int, tz) -> tuple[int, int, str]:
    return aggregates.resolve_range(range_key, tz, at_ms=to_ms)


_AUTO_HOUR_SPAN_MS = 48 * 3_600_000


def _echo_range(range_key: str) -> str:
    """Normalise an enum range key for the response model's Literal echo.

    resolve_range accepts the key case-insensitively; the payload echo (and the
    generated TS contract) uses the canonical lower-case form.
    """
    return (range_key or "").strip().lower()


def _timezone(session: Session, tz: str):
    """Explicit tz wins and is validated; omitted tz follows settings.timezone."""
    if tz:
        return aggregates.resolve_timezone(tz)
    return aggregates.report_timezone(session)


def _require_metric_permission(principal: auth.Principal, metric: str) -> None:
    """An explicit money metric is a 403 without its field permission."""
    canonical = aggregates.canonical_metric(metric)
    if canonical == "cost_micro":
        rbac.require_permission(principal.permissions, "billing:cost")
    elif canonical == "charge_micro":
        rbac.require_permission(principal.permissions, "billing:spend")


def _validate_metric(metric: str) -> None:
    if (metric or "").strip().lower() not in aggregates.METRIC_ALIASES:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "指标不支持：只能选 requests / tokens / input_tokens / output_tokens / cost / spend",
            details={"metric": metric},
        )


def _parse_metrics(metrics: str, metric: str) -> list[str]:
    """Series list for /timeseries: `metrics=a,b` wins, else the singular `metric`.

    Unknown names are 422 with the offending input; duplicates collapse while
    preserving order so cost_micro,charge_micro,cost_micro stays two series.
    """
    raw = (metrics or "").strip()
    if not raw:
        _validate_metric(metric)
        return [aggregates.canonical_metric(metric)]
    series: list[str] = []
    for token in raw.split(","):
        name = token.strip()
        if not name:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                "指标不支持：只能选 requests / tokens / input_tokens / "
                "output_tokens / cost / spend",
                details={"metric": token},
            )
        _validate_metric(name)
        canonical = aggregates.canonical_metric(name)
        if canonical not in series:
            series.append(canonical)
    return series


def _overview_period(
    session: Session, *, from_ms: int, to_ms: int, visible: frozenset[str] | None
) -> dict:
    """One window of overview numbers: the current period or the comparison one.

    W13 ticket 98: the comparison is only meaningful if both periods are
    measured the same way, so the aggregate, the money books and the latency
    calibre all come from this one function.
    """
    # W6 ticket 71: one bundle, three scans - counters, latency calibres and the
    # legacy flat quantiles share the same window pass.
    bundle = aggregates.overview_bundle(session, from_ms=from_ms, to_ms=to_ms, visible_ids=visible)
    stats = bundle["stats"]
    flat = bundle["flat"]

    # Money must follow the SAME window as the request counters (the dashboard
    # labels this card "today"); the books also own currency normalisation, so
    # delegate instead of summing raw rows in mixed currencies.
    money = margin_report(session, from_ms, to_ms, visible)
    report_currency = money["report_currency"]
    native = money["by_currency"].get(report_currency, {"charge_micro": 0, "cost_micro": 0})
    charge = money["report_currency_charge_micro"]
    cost = money["report_currency_cost_micro"]
    money_scope = "converted"
    if charge is None or cost is None:
        # Some currency has no fx snapshot yet: show the report-currency books only,
        # and say so, so the card does not pass itself off as a full total.
        charge, cost = native["charge_micro"], native["cost_micro"]
        money_scope = "report_currency_only"
    return {
        "requests": stats["requests"],
        "error_count": stats["error_count"],
        "active_minutes": stats["active_minutes"],
        # input_tokens folds cache into input (input = net + cache); the cache
        # sums below let the frontend derive net input = input_tokens
        # - cache_read_tokens - cache_write_tokens (GLOSSARY §5).
        "input_tokens": stats["input_tokens"],
        "output_tokens": stats["output_tokens"],
        "cache_read_tokens": stats["cache_read_tokens"],
        "cache_write_tokens": stats["cache_write_tokens"],
        "charge_micro": charge,
        "cost_micro": cost,
        "margin_micro": charge - cost,
        "currency": report_currency,
        "money_scope": money_scope,
        "fx_missing": money["fx_missing"],
        "latency_p50_ms": flat["latency_p50_ms"],
        "latency_p95_ms": flat["latency_p95_ms"],
        "ttft_p50_ms": flat["ttft_p50_ms"],
        "latency": bundle["latency"],
        "estimate_note": aggregates.ESTIMATE_NOTE,
    }


def _previous_window(from_ms: int, to_ms: int) -> tuple[int, int] | None:
    """The equal-length window right before [from_ms, to_ms): [start - span, start).

    W13 ticket 98: presets and custom windows share this one rule - the window's
    length decides, not how the window was chosen (handover §7.1). Two window
    shapes have no earlier equal-length window and therefore no comparison:

    * the documented all-time default (from_ms = to_ms = 0) has no length;
    * a window starting so early that start - span falls before the epoch has
      no earlier data to compare against.
    """
    start = int(from_ms)
    end = int(to_ms)
    if start <= 0 or end <= 0:
        return None
    span = end - start
    if span <= 0:
        return None
    earlier = start - span
    if earlier < 0:
        return None
    return earlier, start


def _previous_figures(
    session: Session,
    *,
    from_ms: int,
    to_ms: int,
    visible: frozenset[str] | None,
    principal: auth.Principal,
) -> dict:
    """The comparison window's numbers, cached under its own window key.

    Keying the entry by the comparison window itself (not by the requested one)
    lets several current windows share one earlier window: the presets drift by
    seconds while the earlier window stays put until the next usage pull. A
    cache write failure must not fail the card - the numbers are still returned,
    that one period is just not cached (handover §7.1).
    """
    # The comparison window derives from the requested one, so it is rounded the
    # same way: every request inside one minute shares this entry too.
    cache_key = _cache_key(
        session,
        "reports.overview.previous",
        principal,
        visible,
        from_ms=_key_minute(from_ms),
        to_ms=_key_minute(to_ms),
    )
    cached = report_cache.get(cache_key)
    if cached is not None:
        return cached
    figures = _overview_period(session, from_ms=from_ms, to_ms=to_ms, visible=visible)
    try:
        report_cache.put(cache_key, figures)
    except Exception:  # noqa: BLE001 - a cache write must never fail the report
        LOGGER.warning("overview comparison period could not be cached", exc_info=True)
    return figures


@router.get("/api/v1/reports/overview", response_model=ReportsOverviewOut)
def overview(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("reports:read")),
    from_ms: int = 0,
    to_ms: int = 0,
) -> dict:
    """Top-line numbers: requests, errors, active minutes, tokens, money, latency.

    Token口径: input_tokens is the cache-folded figure (input = net + cache),
    so net input derives as input_tokens - cache_read_tokens - cache_write_tokens
    (GLOSSARY §5); cache_read_tokens/cache_write_tokens share the same window
    and filters as input_tokens/output_tokens.

    W6 ticket 16: an explicit positive from_ms/to_ms pair obeys the same shared
    366-day cap as the other report routes; the 0 = beginning/now defaults are
    not a custom window and stay untouched.

    W13 ticket 98: the response also carries the comparison period - the
    equal-length window right before this one, [from_ms - span, from_ms). Its
    numbers arrive in `previous` (same shape, same money books, same latency
    calibre); `previous_from_ms`/`previous_to_ms` name that window so the card
    can say which period it compares against (spec 6.8). The all-time default
    (0/0) has no length and therefore no comparison period, and a comparison
    window without any usage event is empty as well - no estimated numbers.
    """
    ensure_window_pair(from_ms, to_ms)
    visible = user_tree.visible_ids(session, principal)
    # The key rounds the window to the minute (W13 ticket 106, see _key_minute);
    # the numbers are computed for the window actually asked for, so a hit can
    # be up to one minute old - never more, and the pull still clears the cache.
    cache_key = _cache_key(
        session,
        "reports.overview",
        principal,
        visible,
        from_ms=_key_minute(from_ms),
        to_ms=_key_minute(to_ms),
    )
    cached = report_cache.get(cache_key)
    if cached is not None:
        return cached
    payload = _overview_period(session, from_ms=from_ms, to_ms=to_ms, visible=visible)
    # W13 ticket 98: the comparison period is the equal-length window right
    # before this one. Both periods come out of _overview_period, so the card
    # compares like with like; the all-time default has no such window.
    window = _previous_window(from_ms, to_ms)
    payload["previous"] = None
    payload["previous_from_ms"] = None
    payload["previous_to_ms"] = None
    if window is not None:
        previous_from, previous_to = window
        payload["previous_from_ms"] = previous_from
        payload["previous_to_ms"] = previous_to
        figures = _previous_figures(
            session,
            from_ms=previous_from,
            to_ms=previous_to,
            visible=visible,
            principal=principal,
        )
        # An earlier window without a single usage event has nothing to compare
        # against: show no comparison row instead of a zero we did not measure.
        payload["previous"] = figures if figures["requests"] > 0 else None
    return report_cache.put(cache_key, payload)


@router.get("/api/v1/reports/latency", response_model=LatencyReportOut)
def latency(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("reports:read")),
    range: str = "",
    from_ms: int | None = None,
    to_ms: int | None = None,
    tz: str = "",
) -> dict:
    """TTFT/TOTAL quantiles over one window in two calibres (W4-F).

    ``ttft``/``total`` stay the legacy paired blocks (ttft > 0 AND duration > 0,
    p50/p75/p95/p99; non-streaming requests never enter); ``all`` is the W4-F
    addition - the same window with no pairing filter, p50/p75/p95 - which the
    log page uses to anchor its latency semantic colour (DESIGN.md 第 13 节).
    Below five samples each calibre nulls its own quantiles independently.

    票 180：每个分位（含 overview 的扁平值）只统计 chat 类型（白名单）——只有上游模型行
    的 model_type 明确为 chat 的事件才进分位；embedding、rerank、image_generation、
    audio_tts 等其它类型，以及判不出类型的事件，一律不进；被排除的样本数不统计也不展示。

    Window resolution: an explicit from_ms/to_ms pair overrides the range enum
    with payload "range" reading "custom"; exactly one of the pair is still a
    422; giving neither is now the all-time calibre (0=全时段, payload "range"
    reads "all") instead of the old 7d enum default, so the log page can omit
    the window and stay aligned with /api/v1/logs. An explicit range=... keeps
    the enum behaviour. See window_override.
    """
    zone = _timezone(session, tz)
    override = window_override(from_ms, to_ms)
    visible = user_tree.visible_ids(session, principal)
    cache_key = _cache_key(
        session,
        "reports.latency",
        principal,
        visible,
        range=range,
        from_ms=from_ms,
        to_ms=to_ms,
        tz=tz,
    )
    cached = report_cache.get(cache_key)
    if cached is not None:
        return cached
    if override is not None:
        window_from, window_to, range_key = override[0], override[1], "custom"
    elif range:
        range_key = _echo_range(range)
        window_from, window_to, _bucket = _range_window(range_key, now_ms(), zone)
    else:
        window_from, window_to, range_key = 0, 0, "all"
    payload = {
        "range": range_key,
        "from_ms": window_from,
        "to_ms": window_to,
        "timezone": str(zone),
        **aggregates.latency_report(
            session,
            from_ms=window_from,
            to_ms=window_to,
            visible_ids=visible,
        ),
        "estimate_note": aggregates.ESTIMATE_NOTE,
    }
    return report_cache.put(cache_key, payload)


@router.get(
    "/api/v1/reports/timeseries",
    response_model=TimeseriesReportOut,
    response_model_exclude_none=True,
)
def timeseries(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("reports:read")),
    range: str = "7d",
    bucket: str = "auto",
    dimension: str = "combo",
    metric: str = "requests",
    metrics: str = "",
    top_n: int = 10,
    from_ms: int | None = None,
    to_ms: int | None = None,
    tz: str = "",
) -> dict:
    """Bucketed series split by 综合模型/上游模型/上游渠道, with member totals.

    `metrics=cost_micro,charge_micro` returns both series in one payload
    (points[].values maps each member to {metric: value}, members carry
    totals per series); the singular `metric` keeps the flat legacy shape.

    An explicit from_ms/to_ms pair (epoch ms) overrides the range enum; with
    bucket=auto a span <= 48h picks hour buckets and anything longer picks
    day buckets, while an explicit bucket parameter keeps winning over both.
    Payload "range" reads "custom" for an explicit window. See window_override.

    totals always carries every key (shape stable across metric combinations);
    token口径: input_tokens is the cache-folded figure (input = net + cache), so
    net input derives as input_tokens - cache_read_tokens - cache_write_tokens
    (GLOSSARY §5); the cache sums share the same window and filters. totals also
    carries the single-minute peaks peak_rpm/peak_tpm (GLOSSARY §5 「最高峰」).
    """
    series = _parse_metrics(metrics, metric)
    for name in series:
        _require_metric_permission(principal, name)
    if dimension in ("upstream", "channel") and "upstreams:read" not in principal.permissions:
        # W10 ticket 44: splitting by an upstream dimension is an upstream read.
        raise AppError(
            ErrorCode.FORBIDDEN,
            "没有上游权限，不能按上游维度查看报表",
            details={"dimension": dimension},
        )
    zone = _timezone(session, tz)
    visible = user_tree.visible_ids(session, principal)
    cache_key = _cache_key(
        session,
        "reports.timeseries",
        principal,
        visible,
        range=range,
        bucket=bucket,
        dimension=dimension,
        metric=metric,
        metrics=metrics,
        top_n=top_n,
        from_ms=from_ms,
        to_ms=to_ms,
        tz=tz,
    )
    cached = report_cache.get(cache_key)
    if cached is not None:
        return cached
    bucket_param = (bucket or "").strip().lower()
    override = window_override(from_ms, to_ms)
    if override is not None:
        window_from, window_to = override
        range_key = "custom"
        auto_bucket = "hour" if window_to - window_from <= _AUTO_HOUR_SPAN_MS else "day"
    else:
        range_key = _echo_range(range)
        window_from, window_to, auto_bucket = _range_window(range_key, now_ms(), zone)
    bucket_key = auto_bucket if bucket_param in ("", "auto") else bucket
    if bucket_key not in aggregates.BUCKET_KEYS:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "分桶方式不支持：只能选 auto、hour 或 day",
            details={"bucket": bucket},
        )
    if override is None and bucket_key == "hour" and range_key == "365d":
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "365 天范围不支持按小时分桶：请把 bucket 改成 day 或 auto",
            details={"range": range, "bucket": bucket_key},
        )
    payload = aggregates.build_timeseries(
        session,
        range_key=range_key,
        from_ms=window_from,
        to_ms=window_to,
        bucket=bucket_key,
        dimension=dimension,
        metric=metric,
        top_n=top_n,
        tz=zone,
        metrics=series if len(series) > 1 else None,
        visible_ids=visible,
    )
    return report_cache.put(cache_key, payload)


@router.get("/api/v1/reports/heatmap", response_model=HeatmapReportOut)
def heatmap(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("reports:read")),
    range: str = "7d",
    metric: str = "tokens",
    from_ms: int | None = None,
    to_ms: int | None = None,
    tz: str = "",
) -> dict:
    """7d weekday×hour or 30d/365d date×hour matrix for tokens/cost/spend.

    An explicit from_ms/to_ms pair (epoch ms) overrides the range enum: a span
    <= 7 days keeps the 7-row weekday×hour layout, longer spans use date×hour
    with one row per covered local day (the 30d/365d shape); max/total and the
    metric rules are unchanged. Payload "range" reads "custom" then.
    See window_override.
    """
    _validate_metric(metric)
    _require_metric_permission(principal, metric)
    zone = _timezone(session, tz)
    visible = user_tree.visible_ids(session, principal)
    cache_key = _cache_key(
        session,
        "reports.heatmap",
        principal,
        visible,
        range=range,
        metric=metric,
        from_ms=from_ms,
        to_ms=to_ms,
        tz=tz,
    )
    cached = report_cache.get(cache_key)
    if cached is not None:
        return cached
    override = window_override(from_ms, to_ms)
    if override is not None:
        window_from, window_to = override
        range_key = "custom"
    else:
        if range not in _HEATMAP_RANGES:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"热力图范围不支持：只能选 {_HEATMAP_RANGES}",
                details={"range": range},
            )
        window_from, window_to, _bucket = _range_window(range, now_ms(), zone)
        range_key = range
    payload = aggregates.build_heatmap(
        session,
        from_ms=window_from,
        to_ms=window_to,
        range_key=range_key,
        metric=metric,
        tz=zone,
        visible_ids=visible,
    )
    return report_cache.put(cache_key, payload)


@router.get("/api/v1/reports/flow", response_model=FlowReportOut)
def flow(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("reports:read")),
    range: str = "",
    metric: str = "requests",
    from_ms: int | None = None,
    to_ms: int | None = None,
    tz: str = "",
    collapse: str = "",
    focus: str = "",
    q: str = "",
    top_n: int = 0,
) -> dict:
    """Five-stage Sankey: 用户 → 连接密钥 → 公开模型 → 上游模型 → 上游.

    Omitting range keeps the v1 all-time behaviour; passing one of the five range
    keys restricts it. Requests/tokens are conserved on every edge; spend is on
    the user edge and cost on the channel edge so totals appear once.

    An explicit from_ms/to_ms pair (epoch ms) overrides the range enum and
    restricts the link aggregation to that window; the all-time default only
    survives when neither param is given. Payload "range" reads "custom" for
    an explicit window. See window_override.

    W6 ticket 17 adds optional narrowing for production-scale graphs; all three
    default to blank/0 and keep the payload byte-identical (collapse golden):

    * focus=<node id> - keep that node's ancestor+descendant chain;
    * q=<text> - keep every label (case-insensitive) match's chain;
    * top_n=<n> - per stage keep the top-n nodes by metric value and fold the
      tail into other:<stage> aggregate nodes (0=off, negative is a 422).
    """
    if metric not in ("requests", "tokens"):
        metric = "requests"
    hidden = [part.strip() for part in collapse.split(",") if part.strip()]
    unknown = [stage for stage in hidden if stage not in aggregates.FLOW_STAGE_IDS]
    if unknown:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "collapse 含未知阶段",
            details={"collapse": unknown, "allowed": list(aggregates.FLOW_STAGE_IDS)},
        )
    hidden = list(dict.fromkeys(hidden))
    if "upstreams:read" not in principal.permissions:
        # W10 ticket 44 / ADR-019 注记: a customer's sankey stops at the public
        # model - the upstream model and channel stages are upstream facts.
        hidden = list(dict.fromkeys([*hidden, "upstream", "channel"]))
    if len(hidden) > len(aggregates.FLOW_STAGE_IDS) - 2:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "collapse 后至少保留 2 个阶段",
            details={"collapse": hidden},
        )
    if top_n < 0:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "top_n 必须为不小于 0 的整数",
            details={"top_n": top_n},
        )
    zone = _timezone(session, tz)
    visible = user_tree.visible_ids(session, principal)
    cache_key = _cache_key(
        session,
        "reports.flow",
        principal,
        visible,
        range=range,
        metric=metric,
        from_ms=from_ms,
        to_ms=to_ms,
        tz=tz,
        # The effective collapse list: a caller without upstreams:read always
        # loses those two stages, so the permission enters the key through it.
        collapse=",".join(hidden),
        focus=focus,
        q=q,
        top_n=top_n,
    )
    cached = report_cache.get(cache_key)
    if cached is not None:
        return cached
    override = window_override(from_ms, to_ms)
    if override is not None:
        window_from, window_to = override
        range_key = "custom"
    elif range:
        range_key = _echo_range(range)
        window_from, window_to, _bucket = _range_window(range_key, now_ms(), zone)
    else:
        window_from, window_to, range_key = 0, now_ms() + 1, ""
    payload = aggregates.build_flow(
        session,
        from_ms=window_from,
        to_ms=window_to,
        metric=metric,
        collapse=hidden or None,
        focus=focus,
        q=q,
        top_n=top_n,
        visible_ids=visible,
    )
    payload["range"] = range_key or "all"
    payload["from_ms"] = window_from
    payload["to_ms"] = window_to
    payload["timezone"] = str(zone)
    return report_cache.put(cache_key, payload)
