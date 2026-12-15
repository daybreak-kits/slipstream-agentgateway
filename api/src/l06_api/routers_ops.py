"""Operational routes: log search and playground SSE proxy."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, TypeAlias

import httpx
from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from sqlalchemy import ColumnElement, select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from l01_core.errors import AppError, ErrorCode
from l01_core.settings import Settings, get_settings
from l02_domain.validation import provider_base_id
from l03_adapters.spi import DataPlaneAdapter
from l04_repo.orm import (
    GatewayUsageEventORM,
    ModelTargetORM,
    PublicModelORM,
    UpstreamModelORM,
    UpstreamORM,
)
from l04_repo.paging import capped_count
from l05_service import auth, log_facts, log_query, log_search, user_tree
from l05_service.attempts import (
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
    FilterCountGroupOut,
    FilterCountsOut,
    ListEnvelope,
    envelope,
    fetch_page,
    filter_counts_payload,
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
    result_kind: str = "",
    page_size: int = 50,
    offset: int = 0,
) -> ListEnvelope[LogItemOut]:
    """Log search with field tokens + free-text keyword (all AND-combined).

    Tokens: model:x upstream:x user:x key:x status:200|4xx|5xx
    result:timeout|client_abort|upstream_error latency>ms latency<ms ttft>ms
    cache>pct; anything else is a keyword matched as a continuous character
    fragment over the indexed event text and the raw attachment (ticket 46; the
    removed stream: token is now plain text). result_kind is the same filter as
    the dropdown sends (W13 ticket 101, ADR-053); has_error true is the "all
    errors" option: the same predicate as the row field has_error (error text,
    result class, or http_status >= 400), so it covers all three result classes
    and 4xx/5xx rows that carry no adapter text.
    Malformed tokens are 422, never 500. Rows carry the merged columns the UI
    renders: identity (user + masked key), streaming flag, throughput, cache
    ratio, cost/charge/margin and the error text. The usage-event table is the
    reference big table: the total stops at 10000 and total_capped is true
    beyond that.
    """
    limit, off = page_params(page_size, offset)
    # q is the unified keyword parameter; query keeps the ticket-46 token syntax.
    query = " ".join(part for part in (query, q) if part).strip()
    key, descending = parse_sort(
        sort,
        allowed=log_search.LOG_SORTS,
        default="started_at",
        order=order,
        default_descending=True,
    )
    page = log_search.search_logs(
        session,
        principal,
        query=query,
        from_ms=from_ms,
        to_ms=to_ms,
        has_error=has_error,
        key=key,
        descending=descending,
        limit=limit,
        off=off,
        result_kind=result_kind,
    )
    return ListEnvelope(
        **envelope(page.items, count=page.count, has_more=page.has_more, limit=limit, offset=off)
    )


@router.get("/api/v1/logs/filter-counts", response_model=FilterCountsOut)
def log_filter_counts(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("logs:read")),
    query: str = "",
    q: str = "",
    from_ms: int = 0,
    to_ms: int = 0,
) -> FilterCountsOut:
    """Per-option hit counts for the log status control (W13 ticket 103).

    Response status and result class are one dimension in the console, so both of
    their query conditions are dropped while the keyword, the window and the
    visibility scope stay applied. The usage-event table is the reference big
    table: once its total hits the 10000 cap the numbers are not measured and
    groups is empty, so the console hides them instead of showing a zero it did
    not measure (spec 6.7). The error/ok numbers use the same predicate as the
    list's has_error filter and the row field (W13 ticket 101), so they agree
    with what the list returns for has_error true/false.
    """
    query = " ".join(part for part in (query, q) if part).strip()
    counts = log_search.status_filter_counts(
        session, principal, query=query, from_ms=from_ms, to_ms=to_ms
    )
    if counts is None:
        return FilterCountsOut(groups=[])
    return FilterCountsOut(
        groups=[
            FilterCountGroupOut(
                key="status", counts=filter_counts_payload(counts.total, counts.by_option)
            )
        ]
    )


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
    provider_name = session.scalar(
        select(UpstreamORM.name).where(UpstreamORM.id == provider_base_id(row.upstream_name or ""))
    )
    return log_search.log_item(
        row,
        identity=log_facts.identity_of(row.api_key_id, keys_by_id, users_by_id),
        upstream_model_id=umodel.id if umodel is not None else "",
        target_priority=target.priority if target is not None else None,
        cost_micro=row.cost_amount_micro,
        charge_micro=row.charge_amount_micro,
        currency=(row.charge_currency or row.cost_currency or ""),
        attempts=attempts,
        provider_name=provider_name or "",
        # 票 175：上游错误体在诊断附件里（不新增表），单行也走同一条取出路径。
        upstream_error_body=log_search.error_bodies(session, [event_id]).get(event_id, ""),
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
