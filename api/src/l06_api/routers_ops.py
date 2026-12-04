"""Operational routes: log search and playground SSE proxy."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, TypeAlias

import httpx
from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from sqlalchemy import ColumnElement, func, select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from l01_core.errors import AppError, ErrorCode
from l01_core.settings import Settings, get_settings
from l03_adapters.spi import DataPlaneAdapter
from l04_repo.orm import (
    ApiKeyORM,
    GatewayUsageEventORM,
    ModelTargetORM,
    PublicModelORM,
    UpstreamModelORM,
    UserORM,
)
from l04_repo.paging import capped_count
from l05_service import auth, log_facts, log_query, user_tree
from l05_service.attempts import (
    AttemptChainSummary,
    attempt_summaries,
    attempts_for_event,
    resolve_attempt_upstream_facts,
)
from l05_service.gateway_addresses import internal_base_url
from l05_service.models_dev import user_model_parameters
from l05_service.testing_access import operator_test_credentials
from l06_api.deps import get_adapter, page_params, require, session_of
from l06_api.list_models import AuthFailureOut, LogItemOut
from l06_api.list_support import (
    ListEnvelope,
    envelope,
    fetch_page,
    order_by_stable,
    parse_sort,
)
from l06_api.playground import (
    REGISTERED_OUTPUT_CAP_FIELDS,
    PlaygroundRequest,
    relay_body,
)
from l06_api.schemas import (
    LogAttemptOut,
    LogAttemptsOut,
    LogQuerySyntaxOut,
    LogQueryTokenOut,
)

if TYPE_CHECKING:
    from pydantic import BaseModel

    # PlaygroundRequest is a create_model() product, so mypy cannot use the
    # runtime variable as an annotation. The checker sees BaseModel; FastAPI
    # resolves the runtime name to the real request model (validation and the
    # OpenAPI schema are unchanged).
    PlaygroundBody: TypeAlias = BaseModel
else:
    PlaygroundBody = PlaygroundRequest


router = APIRouter(tags=["ops"])


# ---------------------------------------------------------------- logs


# Below this generation window the upstream buffered the whole answer and
# flushed it at once; 152 tokens / 5ms would read as a fake 30k t/s. Old UI rule.
_MIN_GENERATION_MS = 100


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
    """The three small reference tables, read whole exactly like the v1 endpoint."""
    upstream_ids_by_name = {row.name: row.id for row in session.scalars(select(UpstreamModelORM))}
    public_ids_by_name = {row.name: row.id for row in session.scalars(select(PublicModelORM))}
    priorities = {
        (row.public_model_id, row.upstream_model_id): row.priority
        for row in session.scalars(select(ModelTargetORM))
    }
    return upstream_ids_by_name, public_ids_by_name, priorities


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
    upstream_ids_by_name, public_ids_by_name, priorities = _model_reference_maps(session)
    # Ticket 04: one grouped request_attempts read for the whole page (never N+1).
    attempts_by_key = attempt_summaries(session, [row.correlation_key for row in rows])
    items = []
    for row in rows:
        public_id = public_ids_by_name.get(row.public_model, "")
        upstream_id = upstream_ids_by_name.get(row.upstream_model, "")
        attempts = attempts_by_key.get(row.correlation_key or "")
        items.append(
            _log_item(
                row,
                identity=identities[row.event_id],
                upstream_model_id=upstream_id,
                target_priority=priorities.get((public_id, upstream_id)) if public_id else None,
                cost_micro=row.cost_amount_micro,
                charge_micro=row.charge_amount_micro,
                currency=(row.charge_currency or row.cost_currency or ""),
                attempts=attempts,
            )
        )
    return items


def _log_item(
    row: GatewayUsageEventORM,
    *,
    identity: tuple[str, str, str],
    upstream_model_id: str,
    target_priority: int | None,
    cost_micro: int | None,
    charge_micro: int | None,
    currency: str,
    attempts: AttemptChainSummary | None = None,
) -> dict:
    """One record as the UI consumes it; the drawer reuses this exact shape.

    Every fact is a neutral column (ADR-029): requested model, streaming,
    error text and the payload flag were normalized by the adapter at ingest,
    so nothing here reads the raw diagnostic attachment.
    """
    user_id, user_name, api_key_label = identity
    stream = log_facts.stream_verdict(row)
    error = row.error or ""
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
        "provider": row.upstream_name,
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
        "has_error": bool(error),
        "has_payload": bool(row.has_payload),
        "error": error,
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
_LOG_SORTS = {
    "started_at": GatewayUsageEventORM.started_at_ms,
    "duration_ms": func.coalesce(GatewayUsageEventORM.duration_ms, 0),
    "total_tokens": func.coalesce(GatewayUsageEventORM.total_tokens, 0),
    "cost_micro": func.coalesce(GatewayUsageEventORM.cost_amount_micro, -1),
    "charge_micro": func.coalesce(GatewayUsageEventORM.charge_amount_micro, -1),
}


@router.get("/api/v1/logs", response_model=ListEnvelope[LogItemOut])
def search_logs(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("logs:read")),
    query: str = "",
    q: str = "",
    from_ms: int = 0,
    to_ms: int = 0,
    sort: str = "",
    order: str = "",
    has_error: bool | None = None,
    page_size: int = 50,
    offset: int = 0,
) -> ListEnvelope[LogItemOut]:
    """Log search with field tokens + free-text keyword (all AND-combined).

    Tokens: model:x upstream:x user:x key:x status:200|4xx|5xx latency>ms
    latency<ms ttft>ms cache>pct; anything else is a keyword matched as a
    continuous character fragment over the indexed event text and the raw
    attachment (ticket 46; the removed stream: token is now plain text).
    Malformed tokens are 422, never 500. Rows carry the merged columns the UI
    renders: identity (user + masked key), streaming flag, throughput, cache
    ratio, cost/charge/margin and the error text. The usage-event table is the
    reference big table: the total stops at 10000 and total_capped is true
    beyond that.
    """
    limit, off = page_params(page_size, offset)
    # q is the unified keyword parameter; query keeps the ticket-46 token syntax.
    query = " ".join(part for part in (query, q) if part).strip()
    parsed = log_query.parse_log_query(query)
    key, descending = parse_sort(
        sort,
        allowed=_LOG_SORTS,
        default="started_at",
        order=order,
        default_descending=True,
    )
    # Ordering by money leaks relative amounts even when the keys are stripped.
    if key == "cost_micro" and "billing:cost" not in principal.permissions:
        raise AppError(ErrorCode.FORBIDDEN, "没有成本权限，不能按成本排序")
    if key == "charge_micro" and "billing:spend" not in principal.permissions:
        raise AppError(ErrorCode.FORBIDDEN, "没有花费权限，不能按花费排序")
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
    page_stmt = _log_join(select(GatewayUsageEventORM), identity=needs_identity)
    # Python's stable sort reverses only the primary key: rows tying on it keep
    # the v1 baseline order (started_at desc, event_id desc). Money/token sorts
    # must keep that exact tie-break or the parity oracle drifts.
    if key == "started_at":
        page_stmt = order_by_stable(
            page_stmt.where(*clauses),
            column=_LOG_SORTS[key],
            descending=descending,
            tiebreak=GatewayUsageEventORM.event_id,
        )
    else:
        primary = _LOG_SORTS[key]
        page_stmt = page_stmt.where(*clauses).order_by(
            primary.desc() if descending else primary.asc(),
            GatewayUsageEventORM.started_at_ms.desc(),
            GatewayUsageEventORM.event_id.desc(),
        )
    rows, has_more = fetch_page(session, page_stmt, limit=limit, offset=off)
    items = _log_page_items(session, rows)
    return ListEnvelope(**envelope(items, count=count, has_more=has_more, limit=limit, offset=off))


@router.get("/api/v1/auth-failures", response_model=ListEnvelope[AuthFailureOut])
def list_auth_failures(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("auth_failures:read")),
    from_ms: int = 0,
    to_ms: int = 0,
    page_size: int = 50,
    offset: int = 0,
) -> ListEnvelope[AuthFailureOut]:
    """Gateway client-key authentication failures, newest first.

    These rows exist in AG's request log but never entered routing: there is no
    model, user, token or money fact. They are a security audit stream, not a
    usage stream, and require the dedicated auth_failures:read permission.
    """
    limit, off = page_params(page_size, offset)
    clauses: list[ColumnElement[bool]] = [GatewayUsageEventORM.is_auth_failure.is_(True)]
    if from_ms:
        clauses.append(GatewayUsageEventORM.started_at_ms >= from_ms)
    if to_ms:
        clauses.append(GatewayUsageEventORM.started_at_ms < to_ms)
    count_stmt = select(GatewayUsageEventORM.event_id).where(*clauses)
    count = capped_count(session, count_stmt)
    stmt = (
        select(GatewayUsageEventORM)
        .where(*clauses)
        .order_by(
            GatewayUsageEventORM.started_at_ms.desc(),
            GatewayUsageEventORM.event_id.desc(),
        )
    )
    rows, has_more = fetch_page(session, stmt, limit=limit, offset=off)
    items = [
        AuthFailureOut(
            event_id=row.event_id,
            started_at_ms=row.started_at_ms,
            completed_at_ms=row.completed_at_ms,
            duration_ms=row.duration_ms,
            http_status=row.http_status,
            source_addr=row.source_addr or "",
            http_method=row.http_method or "",
            http_path=row.http_path or "",
            user_agent_name=row.user_agent_name or "",
            error=row.error or "",
            trace_id=row.correlation_key or "",
        )
        for row in rows
    ]
    return ListEnvelope(**envelope(items, count=count, has_more=has_more, limit=limit, offset=off))


@router.get("/api/v1/logs/query-syntax", response_model=LogQuerySyntaxOut)
def log_query_syntax(
    principal: auth.Principal = Depends(require("logs:read")),
) -> LogQuerySyntaxOut:
    """Canonical query token catalog; keeps the help dialog and parser in sync."""
    return LogQuerySyntaxOut(
        tokens=[
            LogQueryTokenOut(token=spec.token, meaning=spec.meaning, example=spec.example)
            for spec in log_query.query_token_specs()
        ]
    )


@router.get(
    "/api/v1/logs/{event_id}/attempts",
    response_model=LogAttemptsOut,
    # The bare "model" field is the upstream model: the money middleware treats
    # it as an upstream fact and drops it without upstreams:read (ticket 44).
    openapi_extra={"x-attempt-upstream": True},
)
def log_attempts(
    event_id: str,
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("logs:read")),
) -> LogAttemptsOut:
    """Normalized upstream attempts for one request log (ADR-028).

    Empty attempts are a normal answer (old log or adapter without telemetry);
    only a missing log row is 404. Upstream names are resolved here so the
    adapter-specific upstream_ref never leaks into the console's display logic.
    """
    resolved = attempts_for_event(session, event_id)
    row = session.get(GatewayUsageEventORM, event_id)
    if resolved is None or row is None:
        raise AppError(ErrorCode.NOT_FOUND, f"日志条目不存在：{event_id}")
    user_tree.assert_event_visible(session, principal, row, label="日志")
    correlation_key, rows = resolved
    facts = resolve_attempt_upstream_facts(session, [row.upstream_ref for row in rows])
    return LogAttemptsOut(
        event_id=event_id,
        correlation_key=correlation_key,
        attempts=[
            LogAttemptOut(
                attempt=row.attempt_no,
                upstream_id=facts[row.upstream_ref or ""].upstream_id,
                upstream_name=facts[row.upstream_ref or ""].upstream_name,
                upstream_key_seq=facts[row.upstream_ref or ""].upstream_key_seq,
                model=row.model or "",
                status_code=row.status_code,
                error_type=row.error_type or "",
                error_message=row.error_message or "",
                duration_ms=row.duration_ms,
                outcome=row.outcome or "",
                started_at_ms=row.started_at_ms,
            )
            for row in rows
        ],
    )


@router.get("/api/v1/logs/{event_id}", response_model=LogItemOut)
def log_detail(
    event_id: str,
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("logs:read")),
) -> dict:
    """Full record for the drawer; money obeys the same field filter as the list.

    The response carries neutral facts only (ADR-029): the raw wire row stays a
    diagnostic attachment in the table and request/response bodies are served
    through the adapter's log-payload port.
    """
    row = session.get(GatewayUsageEventORM, event_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, f"日志条目不存在：{event_id}")
    user_tree.assert_event_visible(session, principal, row, label="日志")
    keys_by_id, users_by_id = log_facts.identity_tables(session)
    public = session.scalar(select(PublicModelORM).where(PublicModelORM.name == row.public_model))
    umodel = session.scalar(
        select(UpstreamModelORM).where(UpstreamModelORM.name == row.upstream_model)
    )
    target = (
        session.scalar(
            select(ModelTargetORM).where(
                ModelTargetORM.public_model_id == public.id,
                ModelTargetORM.upstream_model_id == umodel.id,
            )
        )
        if public is not None and umodel is not None
        else None
    )
    # Same attempts facts as the list so the drawer does not drop them once the
    # detail payload replaces the selected list row.
    attempts = attempt_summaries(session, [row.correlation_key or ""]).get(
        row.correlation_key or ""
    )
    return _log_item(
        row,
        identity=log_facts.identity_of(row.api_key_id, keys_by_id, users_by_id),
        upstream_model_id=umodel.id if umodel is not None else "",
        target_priority=target.priority if target is not None else None,
        cost_micro=row.cost_amount_micro,
        charge_micro=row.charge_amount_micro,
        currency=(row.charge_currency or row.cost_currency or ""),
        attempts=attempts,
    )


# ---------------------------------------------------------------- playground


def _registered_max_output_tokens(session: Session, model: str) -> int | None:
    """所选模型（公开模型名）登记的 max_output_tokens；未登记/未声明返回 None.

    单一事实源就是 GET /api/v1/my/models 背后的成员合并逻辑：用户平台按「只填空」
    合并成员参数，前端面板看到的登记值与此处一致，不会各算各的。0 = 未声明，
    用户平台无值可依，per-model 校验跳过（schema 静态上限仍兜底），前端回退
    安全默认并在 UI 如实标注。
    """
    for item in user_model_parameters(session):
        if item["name"] == model:
            return item["parameters"]["max_output_tokens"] or None
    return None


def _prepare_playground_stream(
    session: Session,
    # PlaygroundRequest is a create_model() product, which mypy cannot use as an
    # annotation; the route keeps the validated model instance.
    payload: Any,
    adapter: DataPlaneAdapter,
    settings: Settings,
    operator_id: str,
) -> tuple[str, str, str]:
    """All blocking pre-stream work, on one worker thread (W10 ticket 35).

    The registered output-cap lookup, the operator's key/balance gate and the
    AES-GCM decrypt used to run inside an async route, i.e. on the single event
    loop: one person using the playground froze every other admin request until
    the database was done. This is an ordinary function so the route can hand
    it to run_in_threadpool.

    ADR-036: the call goes out with the operator's own first active key, so the
    data plane bills the person who clicked and no hidden account is involved.

    It returns plain values only: the SQLAlchemy session is used on this one
    thread and is never touched after the call returns.

    W10 ticket 02: the base URL is the resolved internal access address
    (setting -> public address -> deployment data plane -> adapter local port),
    not the deployment-only contract.base_url().

    Returns (operator key plaintext, chat endpoint path, internal base URL).
    """
    # Ticket 19: the registered max_output_tokens is the backend backstop for
    # the output token cap; the frontend inline hint is the first layer.
    registered = _registered_max_output_tokens(session, payload.model)
    if registered is not None:
        for field in REGISTERED_OUTPUT_CAP_FIELDS:
            value = getattr(payload, field)
            if value is not None and value > registered:
                raise AppError(
                    ErrorCode.VALIDATION_ERROR,
                    f"{field} 超过所选模型登记的最大输出词元 {registered}",
                    details={"model": payload.model, "field": field, "registered": registered},
                )
    _key, plaintext = operator_test_credentials(session, operator_id)
    contract = adapter.client_contract()
    endpoint = contract.endpoint_for("chat.completions")
    if endpoint is None:
        raise AppError(
            ErrorCode.CONFLICT,
            "当前基座网关没有提供模型试验所需的对话端点",
            details={"adapter": settings.data_plane_adapter},
        )
    return plaintext, endpoint.path, internal_base_url(session, contract)


@router.post("/api/v1/playground/stream", dependencies=[Depends(require("playground:use"))])
async def playground_stream(
    payload: PlaygroundBody,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal: auth.Principal = Depends(require("playground:use")),
) -> StreamingResponse:
    """SSE pass-through to the configured data plane via its client contract.

    The relay address and chat endpoint are adapter client-contract facts
    (ADR-029 ticket 04): the endpoint is looked up by its neutral purpose key
    and the URL is contract-owned, so this router never hardcodes a data-plane
    port or path. ADR-036: the operator's own first active key pays for the
    call; its plaintext is decrypted per request and never persisted.
    """
    # W10 ticket 35: DB reads/writes and the decrypt are blocking; run them off
    # the event loop so a stream request cannot freeze /api/v1/health or any
    # other admin call. One threadpool hop does the whole preparation.
    plaintext, endpoint_path, base_url = await run_in_threadpool(
        _prepare_playground_stream,
        session,
        payload,
        adapter,
        get_settings(),
        principal.admin_id,
    )

    # W9: open the data-plane request BEFORE constructing the StreamingResponse.
    # Previously an upstream 401/404/503 was relayed as a successful 200 SSE with
    # an empty body, so the browser showed a fake empty answer. Now non-2xx
    # responses become a real control-plane error and the UI can show it.
    body = relay_body(payload)
    headers = {"Authorization": "Bearer " + plaintext, "Content-Type": "application/json"}
    # Async I/O is mandatory here: this is an async route on the single event
    # loop. The old sync httpx.Client.send(stream=True) blocked the loop until
    # the upstream sent response headers; a slow first token (~295s observed on
    # a real upstream) froze every other admin request for the whole wait.
    client = httpx.AsyncClient(timeout=300)
    try:
        upstream = await client.send(
            client.build_request("POST", base_url + endpoint_path, json=body, headers=headers),
            stream=True,
        )
    except httpx.HTTPError as exc:
        await client.aclose()
        raise AppError(
            ErrorCode.DATA_PLANE_UNAVAILABLE,
            f"基座网关不可达：{exc}",
            details={"endpoint": endpoint_path},
        ) from exc

    if upstream.status_code < 200 or upstream.status_code >= 300:
        raw = await upstream.aread()
        await upstream.aclose()
        await client.aclose()
        text = raw.decode("utf-8", errors="replace")[:800]
        message = "基座网关拒绝了模型试验请求"
        try:
            parsed = __import__("json").loads(text)
            error = parsed.get("error") if isinstance(parsed, dict) else None
            if isinstance(error, dict) and error.get("message"):
                message += f"：{error['message']}"
            elif isinstance(parsed, dict) and parsed.get("message"):
                message += f"：{parsed['message']}"
            else:
                message += f"：HTTP {upstream.status_code}"
        except Exception:
            if text:
                message += f"：HTTP {upstream.status_code}，{text}"
            else:
                message += f"：HTTP {upstream.status_code}"
        raise AppError(
            ErrorCode.DATA_PLANE_UNAVAILABLE,
            message,
            details={"upstream_status": upstream.status_code, "endpoint": endpoint_path},
        )

    content_type = upstream.headers.get("content-type", "text/event-stream")

    async def relay():
        try:
            async for chunk in upstream.aiter_text():
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(relay(), media_type=content_type)
