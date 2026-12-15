"""Usage-log search: query parsing, filters, paging and row assembly.

The route layer owns HTTP parameter parsing and the response envelope; this
module owns what a log search means (tokens, visibility, sorting, row facts).
"""

from __future__ import annotations

import json
from dataclasses import dataclass

from sqlalchemy import and_, case, func, select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l02_domain.validation import provider_base_id
from l04_repo.orm import (
    ApiKeyORM,
    GatewayUsageEventORM,
    ModelTargetORM,
    PublicModelORM,
    UpstreamModelORM,
    UpstreamORM,
    UsageEventPayloadORM,
    UserORM,
)
from l04_repo.paging import CappedCount, capped_count, fetch_page
from l05_service import auth, log_facts, log_query, user_tree
from l05_service.attempts import AttemptChainSummary, attempt_summaries
from l05_service.log_result import RESULT_KINDS

_MIN_GENERATION_MS = 100

#: 票 175：上游错误体在诊断附件（attributes_json）里的键。渲染层的访问日志表达式
#: 写的也是这个键；服务层不许导入适配器（S2 守卫），两侧一致由单元测试锁定。
ERROR_BODY_ATTR = "upstream_error_body"


def error_bodies(session: Session, event_ids: list[str]) -> dict[str, str]:
    """失败请求的上游错误体，按批从诊断附件里取（一次查询，不逐行加载）。

    附件里的正文是适配器入库前已经脱敏并截断到 8 KB 的明文，这里只负责取出；
    没有取到（成功请求、旧数据、正文开关关闭前的行）不返回键。
    """
    if not event_ids:
        return {}
    rows = session.execute(
        select(UsageEventPayloadORM.event_id, UsageEventPayloadORM.payload).where(
            UsageEventPayloadORM.event_id.in_(event_ids)
        )
    ).all()
    bodies: dict[str, str] = {}
    for event_id, payload in rows:
        attrs = log_facts.raw_of(payload).get("attributes_json")
        if isinstance(attrs, str):
            try:
                attrs = json.loads(attrs)
            except ValueError:
                continue
        if not isinstance(attrs, dict):
            continue
        body = attrs.get(ERROR_BODY_ATTR)
        if isinstance(body, str) and body:
            bodies[event_id] = body
    return bodies


def _throughput_tps(row: GatewayUsageEventORM, *, is_stream: bool) -> float | None:
    """Output speed (tokens/s) over the generating window, streamed requests only.

    Non-streaming calls carry no first-token mark, so their "generation window"
    cannot be isolated from queueing; the old system leaves them blank and so do we.
    """
    output = row.output_tokens or 0
    duration = row.duration_ms or 0
    ttft = row.time_to_first_token_ms or 0
    if not is_stream or output <= 0 or duration <= 0 or ttft <= 0:
        return None
    window = duration - ttft
    if window < _MIN_GENERATION_MS:
        return None
    return round(output * 1000.0 / window, 2)


def _identity_tables_for_rows(
    session: Session, rows: list[GatewayUsageEventORM]
) -> dict[str, tuple[str, str, str]]:
    """Identity for the selected rows only (v1 loaded both tables whole)."""
    key_ids = {row.api_key_id for row in rows if row.api_key_id}
    keys_by_id = (
        {key.id: key for key in session.scalars(select(ApiKeyORM).where(ApiKeyORM.id.in_(key_ids)))}
        if key_ids
        else {}
    )
    user_ids = {key.user_id for key in keys_by_id.values() if key.user_id}
    users_by_id = (
        {user.id: user for user in session.scalars(select(UserORM).where(UserORM.id.in_(user_ids)))}
        if user_ids
        else {}
    )
    return {
        row.event_id: log_facts.identity_of(row.api_key_id, keys_by_id, users_by_id) for row in rows
    }


def _model_reference_maps(session: Session):
    """The small reference tables, read whole exactly like the v1 endpoint.

    The event's access point is stored as the upstream id ("ups…", and
    "ups…#seq" when keys expand into several providers), so the page needs the
    id→name map too to show a channel name instead of an opaque id.
    """
    upstream_ids_by_name = {row.name: row.id for row in session.scalars(select(UpstreamModelORM))}
    public_ids_by_name = {row.name: row.id for row in session.scalars(select(PublicModelORM))}
    priorities = {
        (row.public_model_id, row.upstream_model_id): row.priority
        for row in session.scalars(select(ModelTargetORM))
    }
    upstream_names_by_id = {row.id: row.name for row in session.scalars(select(UpstreamORM))}
    return upstream_ids_by_name, public_ids_by_name, priorities, upstream_names_by_id


def _log_page_items(
    session: Session,
    rows: list[GatewayUsageEventORM],
    *,
    identities: dict[str, tuple[str, str, str]] | None = None,
) -> list[dict]:
    """Assemble items for the selected page only; money is lazy."""
    if not rows:
        return []
    if identities is None:
        identities = _identity_tables_for_rows(session, rows)
    (
        upstream_ids_by_name,
        public_ids_by_name,
        priorities,
        upstream_names_by_id,
    ) = _model_reference_maps(session)
    # Ticket 04: one grouped request_attempts read for the whole page (never N+1).
    attempts_by_key = attempt_summaries(session, [row.correlation_key for row in rows])
    # 票 175：上游错误体只对失败行有意义，按页一次性取（附件表另一次查询）。
    bodies = error_bodies(session, [row.event_id for row in rows if (row.http_status or 0) >= 400])
    items = []
    for row in rows:
        public_id = public_ids_by_name.get(row.public_model, "")
        upstream_id = upstream_ids_by_name.get(row.upstream_model, "")
        attempts = attempts_by_key.get(row.correlation_key or "")
        items.append(
            log_item(
                row,
                identity=identities[row.event_id],
                upstream_model_id=upstream_id,
                target_priority=priorities.get((public_id, upstream_id)) if public_id else None,
                cost_micro=row.cost_amount_micro,
                charge_micro=row.charge_amount_micro,
                currency=(row.charge_currency or row.cost_currency or ""),
                attempts=attempts,
                provider_name=upstream_names_by_id.get(
                    provider_base_id(row.upstream_name or ""), ""
                ),
                upstream_error_body=bodies.get(row.event_id, ""),
            )
        )
    return items


def log_item(
    row: GatewayUsageEventORM,
    *,
    identity: tuple[str, str, str],
    upstream_model_id: str,
    target_priority: int | None,
    cost_micro: int | None,
    charge_micro: int | None,
    currency: str,
    attempts: AttemptChainSummary | None = None,
    provider_name: str = "",
    upstream_error_body: str = "",
) -> dict:
    """One record as the UI consumes it; the drawer reuses this exact shape.

    Every product fact is a neutral column (ADR-029): requested model, streaming,
    error text and the payload flag were normalized by the adapter at ingest.
    The one exception is the upstream error body (ticket 175): it rides the
    diagnostic attachment (no new table), so the caller batch-loads it and hands
    the decoded text in here.
    """
    user_id, user_name, api_key_label = identity
    stream = log_facts.stream_verdict(row)
    error = row.error or ""
    # W13 ticket 101 (ADR-053): the stored result class; empty means "not classified".
    result_kind = row.result_kind or ""
    # Ticket 04: the error field is the normalized log text only. The row also
    # carries the last failed attempt's facts; the console composes any fallback
    # wording so the service layer does not own UI copy.
    failure = attempts.last_failure if attempts is not None else None
    margin = (
        charge_micro - cost_micro if charge_micro is not None and cost_micro is not None else None
    )
    return {
        "event_id": row.event_id,
        # Cross-log/attempt-chain join key (ADR-028); empty on old rows or when
        # the adapter had no telemetry for the request.
        "correlation_key": row.correlation_key or "",
        "started_at_ms": row.started_at_ms,
        "completed_at_ms": row.completed_at_ms,
        "duration_ms": row.duration_ms,
        "time_to_first_token_ms": row.time_to_first_token_ms,
        "http_status": row.http_status,
        "public_model": row.public_model,
        # The model the client asked for, normalized by the adapter; blank on
        # rows that cannot answer, never backfilled from the recorded models.
        "requested_model": row.requested_model or "",
        # Request-side upstream model (ticket 53): differs from upstream_model
        # when routing/transforms changed the served model; the console's
        # 「模型不一致」 badge reads this pair.
        "request_upstream_model": row.request_upstream_model or "",
        "upstream_model": row.upstream_model,
        "upstream_model_id": upstream_model_id,
        "target_priority": target_priority,
        # The access point: the channel name when the stored id resolves, else the
        # stored value verbatim (old rows carried names, key-expanded ones "id#seq").
        "provider": provider_name or row.upstream_name,
        "user_id": user_id,
        "user_name": user_name,
        "api_key_id": row.api_key_id or "",
        "api_key_label": api_key_label,
        "input_tokens": row.input_tokens,
        "output_tokens": row.output_tokens,
        "total_tokens": row.total_tokens,
        "cache_read_tokens": row.cache_read_tokens,
        "cache_write_tokens": row.cache_write_tokens,
        "cache_ratio": log_facts.cache_ratio(row),
        "throughput_tps": _throughput_tps(row, is_stream=stream),
        "is_stream": stream,
        # The same predicate as the has_error filter and the status counts
        # (log_query.is_failed_row): error text, result class, or http_status >= 400.
        # A classified failure counts even without text on the event row, and a
        # 4xx/5xx counts even when the adapter stored no text at all.
        "has_error": log_query.is_failed_row(
            http_status=row.http_status, error=error, result_kind=result_kind
        ),
        "result_kind": result_kind,
        "has_payload": bool(row.has_payload),
        "error": error,
        # 票 175：上游返回了什么（脱敏、截断到 8 KB 的明文）；空串表示没取到。
        "upstream_error_body": upstream_error_body,
        "attempts_count": attempts.count if attempts is not None else 0,
        "has_attempts": attempts is not None and attempts.count > 0,
        "last_failure_status": failure.status_code if failure is not None else None,
        "last_failure_error_type": failure.error_type if failure is not None else "",
        "last_failure_error_message": failure.error_message if failure is not None else "",
        "cost_micro": cost_micro,
        "margin_micro": margin,
        "charge_micro": charge_micro,
        "currency": currency,
        "estimate": True,
    }


def _log_join(selectable, *, identity: bool, cost: bool = False, charge: bool = False):
    """Attach the joins a filter or an ORDER BY needs; every join is 1:1 on a key.

    cost/charge are accepted for call-site compatibility: since W2 both groups
    are columns on the event row, so no money join exists anymore.
    """
    if identity:
        selectable = selectable.outerjoin(
            ApiKeyORM, ApiKeyORM.id == GatewayUsageEventORM.api_key_id
        ).outerjoin(UserORM, UserORM.id == ApiKeyORM.user_id)
    return selectable


#: Sort keys the log list accepts; nulls sort as the empty value, unpriced last.
LOG_SORTS = {
    "started_at": GatewayUsageEventORM.started_at_ms,
    "duration_ms": func.coalesce(GatewayUsageEventORM.duration_ms, 0),
    "total_tokens": func.coalesce(GatewayUsageEventORM.total_tokens, 0),
    "cost_micro": func.coalesce(GatewayUsageEventORM.cost_amount_micro, -1),
    "charge_micro": func.coalesce(GatewayUsageEventORM.charge_amount_micro, -1),
}


@dataclass(frozen=True, slots=True)
class LogPage:
    items: list[dict]
    count: CappedCount
    has_more: bool
    # The status control's numbers ride on the page (ticket 147): in the default
    # view they share the page's own count instead of a second 10,001-row walk.
    status_counts: LogStatusCounts | None = None


def search_logs(
    session: Session,
    principal: auth.Principal,
    *,
    query: str,
    from_ms: int,
    to_ms: int,
    has_error: bool | None,
    key: str,
    descending: bool,
    limit: int,
    off: int,
    result_kind: str = "",
) -> LogPage:
    """Search the usage-event reference table for one page of UI rows."""
    # Ordering by money leaks relative amounts even when the keys are stripped.
    if key == "cost_micro" and "billing:cost" not in principal.permissions:
        raise AppError(ErrorCode.FORBIDDEN, "没有成本权限，不能按成本排序")
    if key == "charge_micro" and "billing:spend" not in principal.permissions:
        raise AppError(ErrorCode.FORBIDDEN, "没有花费权限，不能按花费排序")
    parsed = log_query.parse_log_query(query)
    # The list's result_kind parameter speaks the same vocabulary as result:.
    for kind in log_query.parse_result_kind(result_kind):
        if kind not in parsed.result_kinds:
            parsed.result_kinds.append(kind)
    clauses, needs_identity = log_query.filter_clauses(
        parsed, from_ms=from_ms, to_ms=to_ms, has_error=has_error
    )
    # Auth failures have their own permission and view (GET /api/v1/auth-failures).
    # Keeping them out of the usage stream also keeps its total and billing
    # filters honest; the append-only row is still retained for audit.
    clauses = [*clauses, GatewayUsageEventORM.is_auth_failure.is_(False)]
    # W10 ticket 44: a customer reads only its own branch's traffic.
    scope = user_tree.event_scope_condition(user_tree.visible_ids(session, principal))
    if scope is not None:
        clauses = [*clauses, scope]
    if parsed.keywords:
        clauses = [
            *clauses,
            *log_query.keyword_filter_clauses(
                parsed.keywords, dialect=session.get_bind().dialect.name
            ),
        ]
    count_stmt = _log_join(select(GatewayUsageEventORM.event_id), identity=needs_identity).where(
        *clauses
    )
    # Usage events are the reference big table: count stops at TOTAL_CAP.
    count = capped_count(session, count_stmt)
    # Ticket 147: unless the request itself carries a status/result condition,
    # the list's clauses ARE the counts view's base clauses, so the status
    # control is measured from this one count. A request that does carry one has
    # two legitimate bases (its own total and the "only this option" numbers), so
    # the dimension-dropped count runs there and only there.
    status_counts = (
        _status_counts(session, clauses, needs_identity, count)
        if not parsed.statuses and not parsed.result_kinds and has_error is None
        else status_filter_counts(session, principal, query=query, from_ms=from_ms, to_ms=to_ms)
    )
    page_stmt = _log_join(select(GatewayUsageEventORM), identity=needs_identity)
    # Python's stable sort reverses only the primary key: rows tying on it keep
    # the v1 baseline order (started_at desc, event_id desc). Money/token sorts
    # must keep that exact tie-break or the parity oracle drifts.
    primary = LOG_SORTS[key]
    if key == "started_at":
        page_stmt = page_stmt.where(*clauses).order_by(
            primary.desc() if descending else primary.asc(),
            (
                GatewayUsageEventORM.event_id.desc()
                if descending
                else GatewayUsageEventORM.event_id.asc()
            ),
        )
    else:
        page_stmt = page_stmt.where(*clauses).order_by(
            primary.desc() if descending else primary.asc(),
            GatewayUsageEventORM.started_at_ms.desc(),
            GatewayUsageEventORM.event_id.desc(),
        )
    rows, has_more = fetch_page(session, page_stmt, limit=limit, offset=off)
    return LogPage(
        items=_log_page_items(session, rows),
        count=count,
        has_more=has_more,
        status_counts=status_counts,
    )


@dataclass(frozen=True, slots=True)
class LogStatusCounts:
    """Hit counts for the log list's status control, before wire naming.

    total is the "all" option; by_option maps each status/result option value to
    its own hit count. The route layer renames the total bucket, so this module
    stays free of wire vocabulary.
    """

    total: int
    by_option: dict[str, int]


def status_filter_counts(
    session: Session,
    principal: auth.Principal,
    *,
    query: str,
    from_ms: int,
    to_ms: int,
) -> LogStatusCounts | None:
    """Per-option hit counts for the log status control (W13 ticket 103).

    The console's status control is ONE dimension: it offers response-status
    classes and result classes in the same dropdown, so both kinds of condition
    are dropped while every other filter (keyword, window, visibility scope)
    stays applied - each number is what the list returns when that option alone
    is chosen (ADR-053 / spec 6.7). One aggregate query computes all options; the
    usage-event table is the reference big table, so a total at the 10000 cap
    means the numbers were not measured and None is returned instead of
    estimates (spec 6.7).
    """
    parsed = log_query.parse_log_query(query)
    parsed.statuses = []
    parsed.result_kinds = []
    clauses, needs_identity = log_query.filter_clauses(
        parsed, from_ms=from_ms, to_ms=to_ms, has_error=None
    )
    # Auth failures have their own view; the usage stream never counts them.
    clauses = [*clauses, GatewayUsageEventORM.is_auth_failure.is_(False)]
    scope = user_tree.event_scope_condition(user_tree.visible_ids(session, principal))
    if scope is not None:
        clauses = [*clauses, scope]
    if parsed.keywords:
        clauses = [
            *clauses,
            *log_query.keyword_filter_clauses(
                parsed.keywords, dialect=session.get_bind().dialect.name
            ),
        ]
    count_stmt = _log_join(select(GatewayUsageEventORM.event_id), identity=needs_identity).where(
        *clauses
    )
    return _status_counts(session, clauses, needs_identity, capped_count(session, count_stmt))


def _status_counts(
    session: Session,
    clauses: list,
    needs_identity: bool,
    count: CappedCount,
) -> LogStatusCounts | None:
    """One row of per-option sums over the clauses, plus the base total that measured them."""
    if count.capped:
        return None
    http_status = func.coalesce(GatewayUsageEventORM.http_status, 0)
    # Same predicate as the list's has_error filter and the row field, so the
    # status control's error/ok numbers agree with what the list returns.
    expressions = {
        "error": func.sum(case((log_query.failed_request_clause(), 1), else_=0)),
        "ok": func.sum(case((log_query.succeeded_request_clause(), 1), else_=0)),
        "2xx": func.sum(case((and_(http_status >= 200, http_status < 300), 1), else_=0)),
        "4xx": func.sum(case((and_(http_status >= 400, http_status < 500), 1), else_=0)),
        "5xx": func.sum(case((and_(http_status >= 500, http_status < 600), 1), else_=0)),
        **{
            kind: func.sum(case((GatewayUsageEventORM.result_kind == kind, 1), else_=0))
            for kind in RESULT_KINDS
        },
    }
    statement = _log_join(
        select(*[expression.label(name) for name, expression in expressions.items()]),
        identity=needs_identity,
    ).where(*clauses)
    row = session.execute(statement).one()
    return LogStatusCounts(
        total=count.total,
        by_option={name: int(row._mapping[name] or 0) for name in expressions},
    )
