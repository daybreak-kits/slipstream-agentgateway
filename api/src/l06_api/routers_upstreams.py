"""Upstream CRUD plus keys, probes, model discovery and transforms (ticket 09)."""

from __future__ import annotations

import json

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from l01_core.crypto import SecretBox
from l01_core.errors import AppError, ErrorCode
from l01_core.settings import get_settings
from l02_domain.transforms_codec import parse_transforms, transforms_to_json
from l03_adapters.spi import DataPlaneAdapter
from l04_repo.orm import UpstreamModelORM, UpstreamORM
from l05_service import auth, auto_public, crud, list_facets, model_test, upstream_ops
from l05_service.concurrency import claim_version
from l05_service.policy_store import prompt_injection_enabled
from l05_service.rollout import save_and_apply
from l06_api.deps import (
    DEFAULT_PAGE_SIZE,
    apply_queue_turn,
    get_adapter,
    page_params,
    require,
    session_of,
)
from l06_api.list_models import UpstreamOut
from l06_api.list_support import (
    FilterCountGroupOut,
    FilterCountsOut,
    ListEnvelope,
    envelope,
    exact_count,
    fetch_page,
    filter_counts_payload,
    order_by_stable,
    parse_sort,
)
from l06_api.responses.common import DeletedOut
from l06_api.responses.upstreams import (
    DiscoverModelsOut,
    ImportModelsResultOut,
    KeyBatchDeleteResultOut,
    KeyTestResultOut,
    ModelProbeResultOut,
    ModelTestResultsOut,
    TransformPreviewOut,
    TransformSampleResultOut,
    UpstreamBatchResultOut,
    UpstreamKeyListOut,
    UpstreamKeyOut,
    UpstreamTransformsResponseOut,
    UpstreamTransformsSavedOut,
)
from l06_api.schemas import (
    TransformSampleIn,
    UpstreamBatch,
    UpstreamCreate,
    UpstreamImportModels,
    UpstreamKeyBatchDelete,
    UpstreamKeyCreate,
    UpstreamKeyPatch,
    UpstreamKeyReplace,
    UpstreamKeyTestIn,
    UpstreamModelProbeIn,
    UpstreamPatch,
    UpstreamProbeIn,
)

router = APIRouter(prefix="/api/v1/upstreams", tags=["upstreams"])

UPSTREAM_SORTS = {
    "name": UpstreamORM.name,
    "created_at_ms": UpstreamORM.created_at_ms,
    "updated_at_ms": UpstreamORM.updated_at_ms,
}


def _secret_box() -> SecretBox:
    return SecretBox(get_settings().secret_key)


def _probe_summary(row) -> dict | None:
    if row is None:
        return None
    return {
        "kind": row.kind,
        "status": row.status,
        "http_status": row.http_status,
        "latency_ms": row.latency_ms,
        "model_count": row.model_count,
        "tested_at_ms": row.tested_at_ms,
    }


def _body(session: Session, upstream: UpstreamORM) -> dict:
    probe = upstream_ops.latest_probe(session, upstream.id)
    # ADR-026: keys live in the parent row. key_count reads keys_json, so
    # an un-migrated legacy database reports 0 and the console prompts for the
    # migration instead of pretending the retired mirror is a live key.
    key_count = upstream_ops.key_count(session, upstream)
    model_count = session.scalar(
        select(func.count())
        .select_from(UpstreamModelORM)
        .where(UpstreamModelORM.upstream_id == upstream.id)
    )
    return {
        "id": upstream.id,
        "name": upstream.name,
        "alias": upstream.alias,
        "base_url": upstream.base_url,
        "api_style": upstream.api_style,
        "api_style_source": upstream_ops.probe_source(session, upstream.id, upstream.api_style),
        "transforms": (json.loads(upstream.transforms_json) if upstream.transforms_json else None),
        "max_buffer_bytes": upstream.max_buffer_bytes,
        "has_api_key": key_count > 0,
        "enabled": upstream.enabled,
        "created_at_ms": upstream.created_at_ms,
        "key_count": key_count,
        "model_count": int(model_count or 0),
        "last_probe": _probe_summary(probe),
        # Optimistic-concurrency token for PATCH /api/v1/upstreams/{id} (甲-3).
        "version": upstream.version,
        "updated_at_ms": upstream.updated_at_ms,
    }


@router.post(
    "",
    response_model=UpstreamOut,
    status_code=201,
    dependencies=[Depends(require("upstreams:write")), Depends(apply_queue_turn)],
)
def create_upstream(
    payload: UpstreamCreate,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstreams:write")),
) -> dict:
    upstream = crud.create_upstream(
        session,
        base_url=payload.base_url,
        api_style=payload.api_style,
        api_key=payload.api_key,
        secret_box=_secret_box(),
        name=payload.name,
        alias=payload.alias,
        transforms=payload.transforms,
        max_buffer_bytes=payload.max_buffer_bytes,
        actor=principal.username,
    )
    save_and_apply(session, adapter, principal.username, reason="upstream-create")
    return _body(session, upstream)


@router.get(
    "",
    response_model=ListEnvelope[UpstreamOut],
    dependencies=[Depends(require("upstreams:read"))],
)
def list_upstreams(
    session: Session = Depends(session_of),
    page_size: int = DEFAULT_PAGE_SIZE,
    offset: int = 0,
    q: str = "",
    sort: str = "",
    order: str = "",
    enabled: bool | None = None,
) -> ListEnvelope[UpstreamOut]:
    """Upstream list: server paging, q over name/alias/base_url, enabled filter.

    Sort keys: name、created_at_ms、updated_at_ms (default created_at_ms.asc,
    id as the stable tie-break). Total is exact (configuration table). Without
    an explicit sort/order the disabled rows are listed last; an explicit sort
    is strict.
    """
    limit, off = page_params(page_size, offset)
    key, descending = parse_sort(
        sort,
        allowed=UPSTREAM_SORTS,
        default="created_at_ms",
        order=order,
    )
    strict_sort = bool((sort or "").strip() or (order or "").strip())
    statement = select(UpstreamORM).where(*list_facets.upstream_filters(q))
    if enabled is not None:
        statement = statement.where(UpstreamORM.enabled.is_(enabled))
    count = exact_count(session, statement)
    statement = order_by_stable(
        statement,
        column=UPSTREAM_SORTS[key],
        descending=descending,
        tiebreak=UpstreamORM.id,
        closed_last=None if strict_sort else UpstreamORM.enabled.is_(False),
    )
    rows, has_more = fetch_page(session, statement, limit=limit, offset=off)
    return ListEnvelope(
        **envelope(
            [_body(session, upstream) for upstream in rows],
            count=count,
            has_more=has_more,
            limit=limit,
            offset=off,
        )
    )


@router.get(
    "/filter-counts",
    response_model=FilterCountsOut,
    dependencies=[Depends(require("upstreams:read"))],
)
def upstream_filter_counts(
    session: Session = Depends(session_of),
    q: str = "",
) -> FilterCountsOut:
    """Per-status hit counts for the upstream list (W13 ticket 103).

    The counting SQL lives in l05_service.list_facets: q is the only other filter
    this list has, so it stays applied while the status condition is dropped.
    Declared before the parametrized routes so "filter-counts" is never read as an
    upstream id.
    """
    counts = list_facets.upstream_enabled_counts(session, q=q)
    return FilterCountsOut(
        groups=[
            FilterCountGroupOut(
                key="enabled", counts=filter_counts_payload(counts.total, counts.by_option)
            )
        ]
    )


@router.get(
    "/{upstream_id}/keys",
    response_model=UpstreamKeyListOut,
    dependencies=[Depends(require("upstreams:read"))],
)
def list_keys(upstream_id: str, session: Session = Depends(session_of)) -> dict:
    upstream = upstream_ops.get_upstream_or_404(session, upstream_id)
    return {
        "items": upstream_ops.list_keys(session, upstream),
        "limit": upstream_ops.MAX_UPSTREAM_KEYS,
    }


@router.post(
    "/{upstream_id}/keys",
    response_model=UpstreamKeyOut,
    status_code=201,
    dependencies=[Depends(require("upstreams:write")), Depends(apply_queue_turn)],
)
def add_key(
    upstream_id: str,
    payload: UpstreamKeyCreate,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstreams:write")),
) -> dict:
    upstream = upstream_ops.get_upstream_or_404(session, upstream_id)
    row = upstream_ops.add_key(
        session,
        upstream,
        label=payload.label,
        api_key=payload.api_key,
        secret_box=_secret_box(),
        actor=principal.username,
    )
    save_and_apply(session, adapter, principal.username, reason="upstream-key-add")
    return upstream_ops.key_view(row)


@router.post(
    "/{upstream_id}/keys/batch-delete",
    response_model=KeyBatchDeleteResultOut,
    dependencies=[Depends(require("upstreams:write")), Depends(apply_queue_turn)],
)
def batch_delete_keys(
    upstream_id: str,
    payload: UpstreamKeyBatchDelete,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstreams:write")),
) -> dict:
    """ADR-026 ② + ADR-027 修订注记: keys are equal peers, removal is all-or-nothing.

    A missing id or a set that would leave no key answers 409 CONFLICT and no key
    is deleted; the success response still reports every key as ok.
    """
    upstream = upstream_ops.get_upstream_or_404(session, upstream_id)
    result = upstream_ops.batch_delete_keys(
        session,
        upstream,
        ids=payload.ids,
        secret_box=_secret_box(),
        actor=principal.username,
    )
    save_and_apply(session, adapter, principal.username, reason="upstream-key-batch-delete")
    return {"upstream_id": upstream_id, **result}


@router.post(
    "/{upstream_id}/keys/test",
    response_model=KeyTestResultOut,
    dependencies=[Depends(require("upstreams:write"))],
)
def test_keys(
    upstream_id: str,
    payload: UpstreamKeyTestIn | None = None,
    session: Session = Depends(session_of),
    principal=Depends(require("upstreams:write")),
) -> dict:
    """ADR-026 ③: one minimal authenticated request per key row.

    W8 ticket 04: an absent body still tests every key (detail page), key_id
    tests one row (table row action) and keys tests the multi-select batch;
    all three share the service's probe loop. Outcomes land on each tested row
    (last_test_json / last_test_at_ms) and are returned in request order;
    network failures are outcomes, not raises.
    """
    # Explicit scope exclusivity: the console sends one shape, and silently
    # preferring one would hide a client bug. Raised as AppError (not a
    # Pydantic validator) so the 422 keeps the unified JSON error shape.
    if payload is not None and payload.key_id is not None and payload.keys is not None:
        raise AppError(ErrorCode.VALIDATION_ERROR, "key_id 与 keys 不能同时提供")
    key_ids: list[str] | None = None
    if payload is not None:
        if payload.keys is not None:
            key_ids = payload.keys
        elif payload.key_id is not None:
            key_ids = [payload.key_id]
    upstream = upstream_ops.get_upstream_or_404(session, upstream_id)
    result = upstream_ops.test_keys(
        session,
        upstream,
        secret_box=_secret_box(),
        api_style_override=payload.api_style if payload else None,
        key_ids=key_ids,
        actor=principal.username,
    )
    session.commit()
    return result


@router.post(
    "/{upstream_id}/keys/{key_id}/replace",
    response_model=UpstreamKeyOut,
    dependencies=[Depends(require("upstreams:write")), Depends(apply_queue_turn)],
)
def replace_key(
    upstream_id: str,
    key_id: str,
    payload: UpstreamKeyReplace,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstreams:write")),
) -> dict:
    """Replace one credential atomically so the upstream never has zero keys."""
    upstream = upstream_ops.get_upstream_or_404(session, upstream_id)
    row = upstream_ops.replace_key(
        session,
        upstream,
        key_id,
        label=payload.label,
        api_key=payload.api_key,
        secret_box=_secret_box(),
        actor=principal.username,
    )
    save_and_apply(session, adapter, principal.username, reason="upstream-key-replace")
    return upstream_ops.key_view(row)


@router.patch(
    "/{upstream_id}/keys/{key_id}",
    response_model=UpstreamKeyOut,
    dependencies=[Depends(require("upstreams:write")), Depends(apply_queue_turn)],
)
def patch_key(
    upstream_id: str,
    key_id: str,
    payload: UpstreamKeyPatch,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstreams:write")),
) -> dict:
    upstream = upstream_ops.get_upstream_or_404(session, upstream_id)
    fields = payload.model_dump(exclude_none=True)
    row = upstream_ops.update_key(
        session,
        upstream,
        key_id,
        label=fields.get("label"),
        secret_box=_secret_box(),
        actor=principal.username,
    )
    save_and_apply(session, adapter, principal.username, reason="upstream-key-patch")
    return upstream_ops.key_view(row)


@router.delete(
    "/{upstream_id}/keys/{key_id}",
    response_model=DeletedOut,
    dependencies=[Depends(require("upstreams:write")), Depends(apply_queue_turn)],
)
def delete_key(
    upstream_id: str,
    key_id: str,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstreams:write")),
) -> dict:
    upstream = upstream_ops.get_upstream_or_404(session, upstream_id)
    upstream_ops.delete_key(
        session,
        upstream,
        key_id,
        secret_box=_secret_box(),
        actor=principal.username,
    )
    save_and_apply(session, adapter, principal.username, reason="upstream-key-delete")
    return {"deleted": key_id}


@router.post(
    "/{upstream_id}/discover-models",
    response_model=DiscoverModelsOut,
    dependencies=[Depends(require("upstreams:write"))],
)
def discover_models(
    upstream_id: str,
    payload: UpstreamProbeIn | None = None,
    session: Session = Depends(session_of),
    principal=Depends(require("upstreams:write")),
) -> dict:
    upstream = upstream_ops.get_upstream_or_404(session, upstream_id)
    key_id = payload.key_id if payload else None
    result = upstream_ops.probe(
        session,
        upstream,
        kind="discover",
        key_id=key_id,
        secret_box=_secret_box(),
        api_style_override=payload.api_style if payload else None,
        actor=principal.username,
    )
    session.commit()
    return {"upstream_id": upstream_id, **result}


@router.post(
    "/{upstream_id}/import-models",
    response_model=ImportModelsResultOut,
    dependencies=[
        Depends(require("billing:cost")),
        Depends(require("upstreams:write")),
        Depends(apply_queue_turn),
    ],
)
def import_models(
    upstream_id: str,
    payload: UpstreamImportModels,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstreams:write")),
) -> dict:
    # 导入会立即对新建模型执行 models.dev 只填空兑入（可能写入进价），
    # 因此除渠道写权限外还需要成本写入口的同一权限键 billing:cost。
    upstream = upstream_ops.get_upstream_or_404(session, upstream_id)
    result = upstream_ops.import_models(
        session,
        upstream,
        names=payload.names,
        model_type=payload.model_type,
        actor=principal.username,
    )
    save_and_apply(session, adapter, principal.username, reason="upstream-models-import")
    return {"upstream_id": upstream_id, **result}


@router.post(
    "/{upstream_id}/models/probe",
    response_model=ModelProbeResultOut,
    dependencies=[Depends(require("upstream_models:write")), Depends(apply_queue_turn)],
)
def probe_models(
    upstream_id: str,
    payload: UpstreamModelProbeIn,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal: auth.Principal = Depends(require("upstream_models:write")),
) -> dict:
    """Test this upstream's models through the data plane (W9, ADR-036).

    The request goes to agentgateway under the auto-generated
    <upstream>/<model> public name using the operator's own first active key, so
    it is authenticated, routed, failover-capable and logged like a real call,
    and the operator pays for it. A missing key or an unfunded balance is a 409
    before anything is sent. Results are read back from those usage events; no
    private probe table is used.
    """
    upstream = upstream_ops.get_upstream_or_404(session, upstream_id)
    model_ids = list(payload.model_ids)
    if payload.model_id:
        model_ids.insert(0, payload.model_id)
    # W9 direct-call public rows are created lazily by model_test._public_names.
    # They must be in the active artifact before the HTTP test, otherwise the
    # gateway correctly answers 404 even though the model exists in the console.
    auto_public.ensure_for_upstream(session, upstream_id, actor=principal.username)
    save_and_apply(session, adapter, principal.username, reason="upstream-model-probe")
    result = model_test.test_upstream_models(
        session,
        upstream,
        model_ids=model_ids,
        adapter=adapter,
        operator_id=principal.admin_id,
    )
    session.commit()
    return result


@router.get(
    "/{upstream_id}/models/test-results",
    response_model=ModelTestResultsOut,
    dependencies=[Depends(require("upstream_models:read"))],
)
def model_test_results(
    upstream_id: str,
    model_id: str | None = None,
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("upstream_models:read")),
) -> dict:
    upstream = upstream_ops.get_upstream_or_404(session, upstream_id)
    return model_test.latest_test_results(
        session,
        upstream,
        model_ids=[model_id] if model_id else None,
        operator_id=principal.admin_id,
    )


@router.patch(
    "/batch",
    response_model=UpstreamBatchResultOut,
    dependencies=[Depends(require("upstreams:write")), Depends(apply_queue_turn)],
)
def batch_upstreams(
    payload: UpstreamBatch,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstreams:write")),
) -> dict:
    """Declared before PATCH /{upstream_id} so "batch" is never read as an id."""
    result = upstream_ops.batch_upstreams(
        session, ids=payload.ids, action=payload.action, actor=principal.username
    )
    save_and_apply(session, adapter, principal.username, reason=f"upstreams-batch-{payload.action}")
    return result


@router.delete(
    "/{upstream_id}",
    response_model=DeletedOut,
    dependencies=[Depends(require("upstreams:write")), Depends(apply_queue_turn)],
)
def delete_upstream(
    upstream_id: str,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstreams:write")),
) -> dict:
    upstream_ops.delete_upstream(session, upstream_id, actor=principal.username)
    save_and_apply(session, adapter, principal.username, reason="upstream-delete")
    return {"deleted": upstream_id}


@router.get(
    "/{upstream_id}", response_model=UpstreamOut, dependencies=[Depends(require("upstreams:read"))]
)
def get_upstream(upstream_id: str, session: Session = Depends(session_of)) -> dict:
    return _body(session, upstream_ops.get_upstream_or_404(session, upstream_id))


@router.patch(
    "/{upstream_id}",
    response_model=UpstreamOut,
    dependencies=[Depends(require("upstreams:write")), Depends(apply_queue_turn)],
)
def patch_upstream(
    upstream_id: str,
    payload: UpstreamPatch,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstreams:write")),
) -> dict:
    fields = payload.model_dump(exclude_none=True)
    # version is the precondition, never a stored column to setattr (甲-3).
    version = fields.pop("version", None)
    row = upstream_ops.get_upstream_or_404(session, upstream_id)
    claim_version(session, row, version, entity="上游")
    if "name" in fields:
        # ADR-023 #6 改名路径: an explicit non-blank name wins (duplicates are a
        # 422 like every other entity); blank/absent leaves the name untouched.
        # The host:port auto-name is a create-time fallback only, so a renamed
        # upstream never gets re-derived when base_url changes later.
        name = (fields.pop("name") or "").strip()
        if name and name != row.name:
            crud.ensure_unique_name(session, UpstreamORM, name)
            fields["name"] = name
    crud.update_upstream(
        session,
        upstream_id,
        fields=fields,
        secret_box=_secret_box(),
        actor=principal.username,
    )
    save_and_apply(session, adapter, principal.username, reason="upstream-patch")
    return _body(session, upstream_ops.get_upstream_or_404(session, upstream_id))


@router.get(
    "/{upstream_id}/transforms",
    response_model=UpstreamTransformsResponseOut,
    dependencies=[Depends(require("transforms:read"))],
)
def get_transforms(upstream_id: str, session: Session = Depends(session_of)) -> dict:
    upstream = upstream_ops.get_upstream_or_404(session, upstream_id)
    if not upstream.transforms_json:
        return {"upstream_id": upstream_id, "transforms": None}
    return {"upstream_id": upstream_id, "transforms": json.loads(upstream.transforms_json)}


@router.put(
    "/{upstream_id}/transforms",
    response_model=UpstreamTransformsSavedOut,
    dependencies=[Depends(require("transforms:write")), Depends(apply_queue_turn)],
)
def put_transforms(
    upstream_id: str,
    payload: dict,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("transforms:write")),
    version: int | None = None,
) -> dict:
    """Store structured rewrite rules; protected headers and bad ordering reject loudly."""
    upstream = upstream_ops.get_upstream_or_404(session, upstream_id)
    claim_version(session, upstream, version, entity="上游")
    # 票 214：上游保存入口的互斥判定（注入开启时拒收请求体改写）；判定与文案在
    # 改写编解码层，这里传注入状态与冲突位置（与策略保存入口同一句文案）。
    spec = parse_transforms(
        payload,
        injection_on=prompt_injection_enabled(session),
        location=f"上游 {upstream.name}（改写规则）",
    )
    canonical = crud.set_upstream_transforms(
        session, upstream_id, transforms=payload or None, actor=principal.username
    )
    # Rewrite rules live on the upstream row, so a manual transform save moves
    # its version too (甲-3).
    save_and_apply(session, adapter, principal.username, reason="upstream-transforms")
    return {
        "upstream_id": upstream_id,
        "stored": canonical,
        "parsed": transforms_to_json(spec),
    }


@router.post(
    "/{upstream_id}/transforms/preview",
    response_model=TransformPreviewOut,
    dependencies=[Depends(require("transforms:read"))],
)
def preview_transforms(
    upstream_id: str, payload: dict, adapter: DataPlaneAdapter = Depends(get_adapter)
) -> dict:
    """Compile in memory via the adapter port: before/after plus skip reasons and
    E9 notes (no store). The concrete compiler is adapter-private."""
    spec = parse_transforms(payload)
    preview = adapter.preview_transforms(spec)
    return {
        "upstream_id": upstream_id,
        "before": payload,
        "after": preview.after,
        "skipped": list(preview.skipped),
        "notes": list(preview.notes),
    }


@router.post(
    "/{upstream_id}/transforms/sample",
    response_model=TransformSampleResultOut,
    dependencies=[Depends(require("transforms:read"))],
)
def sample_transforms(
    upstream_id: str,
    payload: TransformSampleIn,
    adapter: DataPlaneAdapter = Depends(get_adapter),
) -> dict:
    """Replay the posted rules against pasted request/response samples (ticket 05).

    Non-destructive by construction: the rules go through the storage codec, then
    the adapter replays its own transform semantics in memory (ADR-029: the
    system layer keeps no replay implementation). The endpoint neither writes the
    store nor contacts an upstream. Response: before/after snapshots plus a
    field-level diff.
    """
    spec = parse_transforms(payload.transforms)
    result = adapter.replay_transform_sample(
        spec,
        request=payload.request.model_dump(),
        response=payload.response.model_dump(),
    )
    return {
        "upstream_id": upstream_id,
        "before": result.before,
        "after": result.after,
        "diff": [dict(item) for item in result.diff],
    }
