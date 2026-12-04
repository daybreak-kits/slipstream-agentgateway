"""Upstream model / public model / model-target routes (ticket 10).

One page, two tabs (old catalog): an upstream model is the technical record
(type, type source, parameters, cost, markup, availability); a public model is
the alias operators hand out (members, strategy, priority/weight, availability).

Availability is evaluated from the availability_rules table (ADR-004):
enabled=False is 关闭 (manual, long-term); an active ban or cooldown is 冷却 or
closed; the API returns the unified availability.state from availability.evaluate.
cooldown_until_ms is a projection of the rules, never interpreted here. Daily/
weekly/monthly periodic cooldowns remain supported at the rule layer (the console
does not expose a schedule editor). Cost/markup keys are omitted entirely for
principals without billing:cost, so the console cannot render the numbers even by
accident (spec :104-105).
"""

from __future__ import annotations

import json

from fastapi import APIRouter, Depends
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.ids import new_id
from l01_core.timeutil import now_ms
from l03_adapters.spi import DataPlaneAdapter
from l04_repo.orm import (
    AuditLogORM,
    ModelTargetORM,
    PublicModelORM,
    UpstreamModelORM,
    UpstreamORM,
)
from l04_repo.repository import (
    PUBLIC_MODEL_REPO,
    UPSTREAM_MODEL_REPO,
)
from l05_service import auto_public, crud, models_dev, pricing, rbac, usage_ingest
from l05_service.availability import (
    PUBLIC_MODEL_COOLDOWN_MESSAGE,
    SCOPE_PUBLIC_MODEL,
    SCOPE_UPSTREAM_MODEL,
    AvailabilitySnapshot,
    ban_closed_ids,
    enable_model_availability,
    evaluate,
    release_model_cooldown,
    set_model_cooldown,
    validate_cooldown_until,
)
from l05_service.concurrency import batch_delete_refused, bump, require_version
from l05_service.model_params import (
    canonical_parameters,
    decode_parameters,
    validate_type_source,
)
from l05_service.rollout import save_and_apply
from l05_service.upstream_ops import unique_ids
from l06_api.deps import apply_queue_turn, get_adapter, page_params, require, session_of
from l06_api.list_models import ModelTargetOut, PublicModelOut, UpstreamModelOut
from l06_api.list_support import (
    ListEnvelope,
    envelope,
    exact_count,
    fetch_page,
    keyword_clause,
    order_by_stable,
    parse_sort,
)
from l06_api.responses.models import (
    ModelBatchResultOut,
    PublicModelPatchOut,
    UpstreamModelPatchOut,
)
from l06_api.schemas import (
    AdoptModelsDevBatchResult,
    AdoptModelsDevResult,
    ModelBulk,
    ModelsDevSnapshotStatus,
    PublicModelCreate,
    PublicModelPatch,
    UpstreamModelCreate,
    UpstreamModelPatch,
)

router = APIRouter(tags=["models"])

UPSTREAM_MODEL_SORTS = {
    "name": UpstreamModelORM.name,
    "created_at_ms": UpstreamModelORM.created_at_ms,
    "updated_at_ms": UpstreamModelORM.updated_at_ms,
}
PUBLIC_MODEL_SORTS = {
    "name": PublicModelORM.name,
    "created_at_ms": PublicModelORM.created_at_ms,
    "updated_at_ms": PublicModelORM.updated_at_ms,
}
MODEL_TARGET_SORTS = {"priority": ModelTargetORM.priority}


def _audit_adopt(session: Session, *, actor: str, entity_id: str, detail: str) -> None:
    session.add(
        AuditLogORM(
            id=new_id("aud"),
            actor=actor,
            action="adopt_modelsdev",
            entity_type="upstream_model",
            entity_id=entity_id,
            detail_json=detail,
            created_at_ms=now_ms(),
        )
    )


def _um_body(
    row: UpstreamModelORM,
    *,
    availability: AvailabilitySnapshot,
    upstream_name: str = "",
    target_count: int = 0,
) -> dict:
    state = availability.upstream_model_view(row)
    body = {
        "id": row.id,
        "upstream_id": row.upstream_id,
        "upstream_name": upstream_name,
        "name": row.name,
        "model_type": row.model_type,
        "model_type_source": row.model_type_source or "default",
        "parameters": decode_parameters(row.parameters_json),
        # W4-H: where the parameter block last came from ("manual" / "models.dev").
        "params_source": row.params_source or "manual",
        "enabled": row.enabled,
        "cooldown_until_ms": state.cooldown_until_ms,
        "availability": state.as_dict(),
        "target_count": target_count,
        "created_at_ms": row.created_at_ms,
        # Ticket 05 price book; Decimal travels as a string so no float ever
        # touches a price. These keys are removed for callers without
        # billing:cost by the central response filter, never turned into null.
        "cost_input_per_1m": pricing.micro_text(row.cost_input_per_1m_micro),
        "cost_output_per_1m": pricing.micro_text(row.cost_output_per_1m_micro),
        "cache_read_per_1m": pricing.micro_text(row.cache_read_per_1m_micro),
        "cache_write_per_1m": pricing.micro_text(row.cache_write_per_1m_micro),
        "markup": pricing.markup_text(row.markup_bp),
        # Optimistic-concurrency token (甲-3): every row of the list carries it.
        "version": row.version,
        "updated_at_ms": row.updated_at_ms,
    }
    return body


def _mt_body(
    row: ModelTargetORM,
    names: dict[str, tuple[str, str]],
    versions: dict[str, int],
    model_enabled: dict[str, bool] | None = None,
) -> dict:
    model_name, upstream_name = names.get(row.upstream_model_id, ("", ""))
    return {
        "id": row.id,
        "public_model_id": row.public_model_id,
        "upstream_model_id": row.upstream_model_id,
        "upstream_model_name": model_name,
        "upstream_name": upstream_name,
        "priority": row.priority,
        "weight": row.weight,
        "when": row.when_expr,
        "enabled": row.enabled,
        # 成员自己的 upstream model 是否还开着：关掉的成员不会进下发配置，
        # 控制台要能标出来，而不是等运行时才发现它不路由。
        "upstream_model_enabled": (
            True if model_enabled is None else model_enabled.get(row.upstream_model_id, True)
        ),
        # Members ride the public model's version (甲-3).
        "version": int(versions.get(row.public_model_id, 1)),
    }


def _pm_body(
    row: PublicModelORM,
    *,
    targets: list[ModelTargetORM],
    names: dict[str, tuple[str, str]],
    availability: AvailabilitySnapshot,
    model_enabled: dict[str, bool] | None = None,
) -> dict:
    state = availability.public_model_view(row)
    return {
        "id": row.id,
        "name": row.name,
        "routing_mode": row.routing_mode,
        "note": row.note,
        "enabled": row.enabled,
        "auto_generated": bool(row.auto_generated),
        "disabled_by_upstream": bool(row.disabled_by_upstream),
        "cooldown_until_ms": state.cooldown_until_ms,
        "availability": state.as_dict(),
        "target_count": len(targets),
        "targets": [
            _mt_body(target, names, {row.id: int(row.version or 1)}, model_enabled)
            for target in targets
        ],
        "created_at_ms": row.created_at_ms,
        # Members ride the public model's version (甲-3).
        "version": row.version,
        "updated_at_ms": row.updated_at_ms,
    }


def _model_enabled(session: Session) -> dict[str, bool]:
    """id → 上游模型当前是否启用；成员体用它标注「已关闭的成员不会下发」。"""
    return {
        model.id: bool(model.enabled) for model in session.scalars(select(UpstreamModelORM)).all()
    }


def _model_names(session: Session) -> dict[str, tuple[str, str]]:
    upstreams = {u.id: u.name for u in session.scalars(select(UpstreamORM)).all()}
    names: dict[str, tuple[str, str]] = {}
    for model in session.scalars(select(UpstreamModelORM)).all():
        names[model.id] = (model.name, upstreams.get(model.upstream_id, ""))
    return names


def _public_versions(session: Session) -> dict[str, int]:
    """member rows expose their public model's version (甲-3: 成员跟公开模型走)."""
    return {row.id: int(row.version or 1) for row in session.scalars(select(PublicModelORM)).all()}


def _um_names(session: Session, row: UpstreamModelORM) -> str:
    upstream = session.get(UpstreamORM, row.upstream_id)
    return upstream.name if upstream else ""


def _targets_by_public(
    session: Session, public_model_ids: list[str]
) -> dict[str, list[ModelTargetORM]]:
    grouped: dict[str, list[ModelTargetORM]] = {}
    if not public_model_ids:
        return grouped
    rows = session.scalars(
        select(ModelTargetORM).where(ModelTargetORM.public_model_id.in_(public_model_ids))
    ).all()
    for row in rows:
        grouped.setdefault(row.public_model_id, []).append(row)
    for items in grouped.values():
        items.sort(key=lambda target: (target.priority, target.id))
    return grouped


def _apply_cost_fields(row: UpstreamModelORM, payload) -> None:
    provided = payload.model_fields_set
    for field, column in (
        ("cost_input_per_1m", "cost_input_per_1m_micro"),
        ("cost_output_per_1m", "cost_output_per_1m_micro"),
        ("cache_read_per_1m", "cache_read_per_1m_micro"),
        ("cache_write_per_1m", "cache_write_per_1m_micro"),
    ):
        if field in provided:
            setattr(row, column, pricing.validate_cost(getattr(payload, field), field))
    if "markup" in provided:
        if payload.markup is None:
            raise AppError(ErrorCode.VALIDATION_ERROR, "markup 不能为空")
        row.markup_bp = pricing.validate_markup(payload.markup)


# ---------------------------------------------------------------- upstream models


@router.post(
    "/api/v1/upstream-models",
    response_model=UpstreamModelOut,
    status_code=201,
    dependencies=[Depends(require("billing:cost")), Depends(apply_queue_turn)],
)
def create_upstream_model(
    payload: UpstreamModelCreate,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstream_models:write")),
) -> dict:
    """Create a model; cost/markup ride the same payload, so the billing:cost gate
    mirrors the PATCH route (P2: symmetric write permission for price fields)."""
    row = crud.create_upstream_model(
        session,
        upstream_id=payload.upstream_id,
        name=payload.name,
        model_type=payload.model_type,
        model_type_source=payload.model_type_source,
        parameters=payload.parameters,
        enabled=payload.enabled,
        actor=principal.admin_id,
    )
    _apply_cost_fields(row, payload)
    save_and_apply(session, adapter, principal.username, reason="upstream-model-create")
    upstream_name = _um_names(session, row)
    return _um_body(
        row,
        upstream_name=upstream_name,
        availability=evaluate(session),
    )


@router.get(
    "/api/v1/upstream-models",
    response_model=ListEnvelope[UpstreamModelOut],
)
def list_upstream_models(
    session: Session = Depends(session_of),
    page_size: int = 50,
    offset: int = 0,
    q: str = "",
    sort: str = "",
    order: str = "",
    upstream_id: str = "",
    enabled: bool | None = None,
    priced: bool | None = None,
    model_type: str = "",
    principal=Depends(require("upstream_models:read")),
) -> ListEnvelope[UpstreamModelOut]:
    """Upstream models: q over model/upstream name, filters and server sorting.

    Filters: upstream_id、enabled、priced（是否配价）、model_type. Sort keys:
    name、created_at_ms、updated_at_ms (default created_at_ms.asc, id tie-break).
    Total is exact (configuration table). Without an explicit sort/order rows the
    console paints CLOSED (disabled, or banned here/on their upstream) are last.
    """
    limit, off = page_params(page_size, offset)
    key, descending = parse_sort(
        sort,
        allowed=UPSTREAM_MODEL_SORTS,
        default="created_at_ms",
        order=order,
    )
    statement = select(UpstreamModelORM).join(
        UpstreamORM, UpstreamORM.id == UpstreamModelORM.upstream_id
    )
    clause = keyword_clause([UpstreamModelORM.name, UpstreamORM.name], q)
    if clause is not None:
        statement = statement.where(clause)
    if upstream_id:
        statement = statement.where(UpstreamModelORM.upstream_id == upstream_id)
    if enabled is not None:
        statement = statement.where(UpstreamModelORM.enabled.is_(enabled))
    if priced is not None:
        statement = statement.where(
            UpstreamModelORM.cost_input_per_1m_micro.is_not(None)
            if priced
            else UpstreamModelORM.cost_input_per_1m_micro.is_(None)
        )
    if model_type:
        statement = statement.where(UpstreamModelORM.model_type == model_type)
    count = exact_count(session, statement)
    availability = evaluate(session)
    closed_models, _ = ban_closed_ids(availability)
    strict_sort = bool((sort or "").strip() or (order or "").strip())
    statement = order_by_stable(
        statement,
        column=UPSTREAM_MODEL_SORTS[key],
        descending=descending,
        tiebreak=UpstreamModelORM.id,
        closed_last=(
            None
            if strict_sort
            else or_(
                UpstreamModelORM.enabled.is_(False),
                UpstreamModelORM.id.in_(sorted(closed_models)),
            )
        ),
    )
    models, has_more = fetch_page(session, statement, limit=limit, offset=off)
    upstreams = {u.id: u for u in session.scalars(select(UpstreamORM)).all()}
    counts = {
        key_: int(value)
        for key_, value in session.execute(
            select(ModelTargetORM.upstream_model_id, func.count()).group_by(
                ModelTargetORM.upstream_model_id
            )
        ).all()
    }
    items: list[dict] = []
    for model in models:
        upstream = upstreams.get(model.upstream_id)
        items.append(
            _um_body(
                model,
                upstream_name=upstream.name if upstream else "",
                target_count=counts.get(model.id, 0),
                availability=availability,
            )
        )
    return ListEnvelope(**envelope(items, count=count, has_more=has_more, limit=limit, offset=off))


@router.get(
    "/api/v1/upstream-models/modelsdev-status",
    response_model=ModelsDevSnapshotStatus,
)
def modelsdev_status(
    session: Session = Depends(session_of),
    _principal=Depends(require("upstream_models:read")),
) -> dict:
    """Stored models.dev snapshot summary for the console toolbar.

    Returns counts + the newest fetched_at_ms (0 = 从未同步); no network call.
    """
    return models_dev.snapshot_status(session)


@router.get(
    "/api/v1/upstream-models/{upstream_model_id}",
    response_model=UpstreamModelOut,
)
def get_upstream_model(
    upstream_model_id: str,
    session: Session = Depends(session_of),
    _principal=Depends(require("upstream_models:read")),
) -> dict:
    """One upstream model — the detail page no longer pulls the whole list (甲-3)."""
    row = UPSTREAM_MODEL_REPO.get(session, upstream_model_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, f"上游模型不存在：{upstream_model_id}")
    target_count = int(
        session.scalar(
            select(func.count())
            .select_from(ModelTargetORM)
            .where(ModelTargetORM.upstream_model_id == row.id)
        )
        or 0
    )
    return _um_body(
        row,
        upstream_name=_um_names(session, row),
        target_count=target_count,
        availability=evaluate(session),
    )


@router.patch(
    "/api/v1/upstream-models/batch",
    response_model=ModelBatchResultOut,
    dependencies=[Depends(apply_queue_turn)],
)
def batch_upstream_models(
    payload: ModelBulk,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstream_models:write")),
) -> dict:
    result = _apply_batch(
        session,
        UPSTREAM_MODEL_REPO,
        kind="上游模型",
        ids=payload.ids,
        action=payload.action,
        cooldown_until_ms=payload.cooldown_until_ms,
        actor=principal.admin_id,
    )
    # 可用性批量写后立即下发（ticket 02 / W10 票 56：保存即生效）。
    save_and_apply(session, adapter, principal.username, reason=f"models-batch-{payload.action}")
    return result


@router.patch(
    "/api/v1/upstream-models/{upstream_model_id}",
    response_model=UpstreamModelPatchOut,
    dependencies=[Depends(require("billing:cost")), Depends(apply_queue_turn)],
)
def update_upstream_model(
    upstream_model_id: str,
    payload: UpstreamModelPatch,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstream_models:write")),
) -> dict:
    """Edit everything the old channel-model dialog edited.

    Declared after the static /batch route so "batch" is never captured as an id.
    Omitted fields stay untouched; an explicit null cost clears it (unpriced).
    """
    row = UPSTREAM_MODEL_REPO.get(session, upstream_model_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, f"上游模型不存在：{upstream_model_id}")
    require_version(row, payload.version, entity="上游模型")
    provided = payload.model_fields_set
    if "name" in provided:
        name = (payload.name or "").strip()
        if not name:
            raise AppError(ErrorCode.VALIDATION_ERROR, "模型名称不能为空")
        old_name = row.name
        row.name = name
        auto_public.rename_for_upstream_model(session, row, old_model_name=old_name)
    if "model_type" in provided:
        if payload.model_type is None:
            raise AppError(ErrorCode.VALIDATION_ERROR, "model_type 不能为空")
        row.model_type = crud.validate_model_type(payload.model_type)
    if "model_type_source" in provided:
        if payload.model_type_source is None:
            raise AppError(ErrorCode.VALIDATION_ERROR, "model_type_source 不能为空")
        row.model_type_source = validate_type_source(payload.model_type_source)
    if "parameters" in provided:
        canonical = canonical_parameters(payload.parameters)
        if canonical != row.parameters_json:
            # W4-H: a manual edit that actually changes the block reclaims the
            # source badge; a no-op save keeps it.
            row.parameters_json = canonical
            row.params_source = "manual"
    window_skip = None
    apply_reason = ""
    if "enabled" in provided:
        if payload.enabled is None:
            raise AppError(ErrorCode.VALIDATION_ERROR, "enabled 不能为空")
        row.enabled = payload.enabled
        # 直连公开模型跟着上游模型开关：否则关闭后公开模型仍显示启用，下发时
        # 却因为成员不可路由被静默丢掉。
        auto_public.sync_upstream_model_enabled(session, row)
        if payload.enabled:  # 启用=解除关闭+托管冷却；周期窗口内仅跳过当前窗口（GLOSSARY §3）
            window_skip = enable_model_availability(
                session, scope=SCOPE_UPSTREAM_MODEL, scope_id=row.id
            )
        apply_reason = "model-enable" if payload.enabled else "model-disable"
    if "cooldown_until_ms" in provided:
        if payload.cooldown_until_ms:
            set_model_cooldown(
                session,
                scope=SCOPE_UPSTREAM_MODEL,
                scope_id=row.id,
                until_ms=payload.cooldown_until_ms,
            )
            apply_reason = "model-cooldown"
        else:
            # 解除 (ticket 02): 删单次托管规则；命中周期窗口只跳过本窗口并保留规则。
            window_skip = release_model_cooldown(
                session, scope=SCOPE_UPSTREAM_MODEL, scope_id=row.id
            )
            apply_reason = "model-release"
    # Ticket 42: a price save re-prices that model's pending events, then the
    # save feedback reports the count and the deducted amount. Ticket 56 keeps
    # both in the same transaction as the rollout: a failed save rolls the
    # re-price back with everything else instead of deducting money for a
    # configuration that never took effect.
    price_fields = {
        "cost_input_per_1m",
        "cost_output_per_1m",
        "cache_read_per_1m",
        "cache_write_per_1m",
    }
    _apply_cost_fields(row, payload)
    reprice = None
    if provided & price_fields:
        reprice = usage_ingest.reprice_unpriced_events(session, [row])
    bump(row)
    reasons = [apply_reason] if apply_reason else []
    if reprice is not None and reprice.crossings:
        reasons.append(reprice.crossings.reason())
    # 写后立即下发（ticket 02 / W10 票 56），不等 job/人工 apply；余额越线合并为同一次。
    save_and_apply(
        session,
        adapter,
        principal.username,
        reason="+".join(reasons) or "upstream-model-patch",
    )
    availability = evaluate(session)
    upstream_name = _um_names(session, row)
    target_count = int(
        session.scalar(
            select(func.count())
            .select_from(ModelTargetORM)
            .where(ModelTargetORM.upstream_model_id == row.id)
        )
        or 0
    )
    body = _um_body(
        row,
        upstream_name=upstream_name,
        target_count=target_count,
        availability=availability,
    )
    body["window_skip"] = window_skip
    if reprice is not None:
        body["reprice"] = reprice.as_dict()
    return body


@router.delete(
    "/api/v1/upstream-models/{upstream_model_id}",
    status_code=204,
    dependencies=[Depends(apply_queue_turn)],
)
def delete_upstream_model(
    upstream_model_id: str,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstream_models:write")),
) -> None:
    crud.delete_upstream_model(session, upstream_model_id, actor=principal.admin_id)
    save_and_apply(session, adapter, principal.username, reason="upstream-model-delete")


# ----------------------------------------------------- W4-H models.dev adoption


@router.post(
    "/api/v1/upstream-models/adopt-modelsdev",
    response_model=AdoptModelsDevBatchResult,
    dependencies=[Depends(apply_queue_turn)],
)
def adopt_modelsdev_batch(
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstream_models:write")),
) -> dict:
    """Sync models.dev for EVERY upstream model: refresh the snapshot (best
    effort), then fill blank parameter/cost keys row by row (只填空，手改不覆盖).

    Declared before the parametrized routes so "adopt-modelsdev" is never
    captured as an id.
    """
    result = models_dev.adopt_all(session, actor=principal.admin_id)
    _audit_adopt(
        session,
        actor=principal.username or principal.admin_id,
        entity_id="batch",
        detail=json.dumps(
            {
                "refreshed": result["refreshed"],
                "filled_models": result["filled_models"],
                "filled_keys": result["filled_keys"],
                "no_match": result["no_match"],
            },
            ensure_ascii=False,
            sort_keys=True,
        ),
    )
    save_and_apply(session, adapter, principal.username, reason="modelsdev-adopt")
    return result


@router.post(
    "/api/v1/upstream-models/{upstream_model_id}/adopt-modelsdev",
    response_model=AdoptModelsDevResult,
    dependencies=[Depends(apply_queue_turn)],
)
def adopt_modelsdev_one(
    upstream_model_id: str,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstream_models:write")),
) -> dict:
    """Fill ONE upstream model's blank keys from models.dev (编辑弹窗按钮)."""
    row = UPSTREAM_MODEL_REPO.get(session, upstream_model_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, f"上游模型不存在：{upstream_model_id}")
    result = models_dev.adopt_model(session, row)
    _audit_adopt(
        session,
        actor=principal.username or principal.admin_id,
        entity_id=row.id,
        detail=json.dumps(
            {"matched": result["matched"], "filled": result["filled"]},
            ensure_ascii=False,
            sort_keys=True,
        ),
    )
    save_and_apply(session, adapter, principal.username, reason="modelsdev-adopt-one")
    return result


# ------------------------------------------------------------------ public models


@router.post(
    "/api/v1/public-models",
    response_model=PublicModelOut,
    status_code=201,
    dependencies=[Depends(apply_queue_turn)],
)
def create_public_model(
    payload: PublicModelCreate,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("public_models:write")),
) -> dict:
    row = crud.create_public_model(
        session,
        name=payload.name,
        note=payload.note,
        routing_mode=payload.routing_mode,
        actor=principal.admin_id,
    )
    if not payload.enabled:
        row.enabled = False
    if payload.targets:
        crud.replace_public_model_targets(
            session,
            row.id,
            [draft.model_dump() for draft in payload.targets],
            actor=principal.admin_id,
        )
    save_and_apply(session, adapter, principal.username, reason="public-model-create")
    targets = sorted(
        session.scalars(
            select(ModelTargetORM).where(ModelTargetORM.public_model_id == row.id)
        ).all(),
        key=lambda target: (target.priority, target.id),
    )
    return _pm_body(
        row,
        targets=targets,
        names=_model_names(session),
        availability=evaluate(session),
        model_enabled=_model_enabled(session),
    )


@router.get(
    "/api/v1/public-models",
    response_model=ListEnvelope[PublicModelOut],
)
def list_public_models(
    session: Session = Depends(session_of),
    page_size: int = 50,
    offset: int = 0,
    q: str = "",
    sort: str = "",
    order: str = "",
    enabled: bool | None = None,
    auto_generated: bool | None = None,
    with_targets: bool = True,
    principal=Depends(require("public_models:read")),
) -> ListEnvelope[PublicModelOut]:
    """Public models: q over name/note, enabled/auto_generated filters, server sort.

    Sort keys: name、created_at_ms、updated_at_ms (default created_at_ms.asc,
    id tie-break). Total is exact (configuration table). Without an explicit
    sort/order rows the console paints CLOSED (disabled, or banned) are last.
    """
    limit, off = page_params(page_size, offset)
    key, descending = parse_sort(
        sort,
        allowed=PUBLIC_MODEL_SORTS,
        default="created_at_ms",
        order=order,
    )
    statement = select(PublicModelORM)
    clause = keyword_clause([PublicModelORM.name, PublicModelORM.note], q)
    if clause is not None:
        statement = statement.where(clause)
    if enabled is not None:
        statement = statement.where(PublicModelORM.enabled.is_(enabled))
    if auto_generated is not None:
        statement = statement.where(PublicModelORM.auto_generated.is_(auto_generated))
    count = exact_count(session, statement)
    availability = evaluate(session)
    _, closed_public = ban_closed_ids(availability)
    strict_sort = bool((sort or "").strip() or (order or "").strip())
    statement = order_by_stable(
        statement,
        column=PUBLIC_MODEL_SORTS[key],
        descending=descending,
        tiebreak=PublicModelORM.id,
        closed_last=(
            None
            if strict_sort
            else or_(
                PublicModelORM.enabled.is_(False),
                PublicModelORM.id.in_(sorted(closed_public)),
            )
        ),
    )
    models, has_more = fetch_page(session, statement, limit=limit, offset=off)
    names = _model_names(session)
    model_enabled = _model_enabled(session)
    targets = _targets_by_public(session, [model.id for model in models]) if with_targets else {}
    items = [
        _pm_body(
            model,
            targets=targets.get(model.id, []),
            names=names,
            availability=availability,
            model_enabled=model_enabled,
        )
        for model in models
    ]
    return ListEnvelope(**envelope(items, count=count, has_more=has_more, limit=limit, offset=off))


@router.get("/api/v1/public-models/{public_model_id}", response_model=PublicModelOut)
def get_public_model(
    public_model_id: str,
    session: Session = Depends(session_of),
    _principal=Depends(require("public_models:read")),
) -> dict:
    """One public model with its members and availability (甲-3 detail endpoint)."""
    row = PUBLIC_MODEL_REPO.get(session, public_model_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, f"公开模型不存在：{public_model_id}")
    return _pm_body(
        row,
        targets=_targets_by_public(session, [row.id]).get(row.id, []),
        names=_model_names(session),
        availability=evaluate(session),
        model_enabled=_model_enabled(session),
    )


@router.patch(
    "/api/v1/public-models/batch",
    response_model=ModelBatchResultOut,
    dependencies=[Depends(apply_queue_turn)],
)
def batch_public_models(
    payload: ModelBulk,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("public_models:write")),
) -> dict:
    result = _apply_batch(
        session,
        PUBLIC_MODEL_REPO,
        kind="公开模型",
        ids=payload.ids,
        action=payload.action,
        cooldown_until_ms=payload.cooldown_until_ms,
        actor=principal.admin_id,
        allow_cooldown=False,
        cooldown_error=PUBLIC_MODEL_COOLDOWN_MESSAGE,
    )
    save_and_apply(session, adapter, principal.username, reason=f"models-batch-{payload.action}")
    return result


@router.patch(
    "/api/v1/public-models/{public_model_id}",
    response_model=PublicModelPatchOut,
    dependencies=[Depends(apply_queue_turn)],
)
def update_public_model(
    public_model_id: str,
    payload: PublicModelPatch,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("public_models:write")),
) -> dict:
    """One atomic save: basic fields, routing_mode, enabled and (optional) members.

    Ticket 12: targets rides this PATCH, so the console can never half-save (basic
    fields landed, members did not). The member-write grant is required only when
    targets is part of the request; the final member state is validated and the
    whole save is committed once, so a rejected request rolls everything back. The
    old PUT .../targets endpoint is gone with no alias.
    """
    row = PUBLIC_MODEL_REPO.get(session, public_model_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, f"公开模型不存在：{public_model_id}")
    require_version(row, payload.version, entity="公开模型")
    provided = payload.model_fields_set
    if "targets" in provided:
        # Replacing the routing plan needs its own grant, independent of the
        # alias-edit public_models:write gate above (spec §5).
        rbac.require_permission(principal.permissions, "model_targets:write")
    if "cooldown_until_ms" in provided:
        # 冷却只属于上游模型（ADR-025 / ticket 02）：明确拒绝而不是静默忽略。
        raise AppError(ErrorCode.VALIDATION_ERROR, PUBLIC_MODEL_COOLDOWN_MESSAGE)
    if "name" in provided:
        name = (payload.name or "").strip()
        if not name:
            raise AppError(ErrorCode.VALIDATION_ERROR, "公开模型名称不能为空")
        if name != row.name:
            crud.ensure_unique_name(session, PublicModelORM, name)
            row.name = name
    if "routing_mode" in provided:
        if payload.routing_mode is None:
            raise AppError(ErrorCode.VALIDATION_ERROR, "routing_mode 不能为空")
        # With members in the same save the incoming list is the final state to
        # validate; without it the existing rows must still fit the new mode.
        crud.set_public_model_routing_mode(
            session,
            row,
            payload.routing_mode,
            validate_members="targets" not in provided,
        )
    if "note" in provided:
        row.note = payload.note or ""
    window_skip = None
    apply_reason = ""
    if "enabled" in provided:
        if payload.enabled is None:
            raise AppError(ErrorCode.VALIDATION_ERROR, "enabled 不能为空")
        row.enabled = payload.enabled
        # 操作员显式开关过这一行，连带关系就结束了：之后上游模型的开关不再改它。
        row.disabled_by_upstream = False
        if payload.enabled:  # 启用=解除关闭，遗留窗口只跳过当前窗口（GLOSSARY §3）
            window_skip = enable_model_availability(
                session, scope=SCOPE_PUBLIC_MODEL, scope_id=row.id
            )
        apply_reason = "model-enable" if payload.enabled else "model-disable"
    if "targets" in provided:
        drafts = (
            [] if payload.targets is None else [draft.model_dump() for draft in payload.targets]
        )
        # require_members: the final state must keep at least one member.
        crud.replace_public_model_targets(
            session,
            row.id,
            drafts,
            actor=principal.admin_id,
            require_members=True,
        )
    bump(row)
    # 写后立即下发（ticket 02 / W10 票 56：保存即生效）。
    save_and_apply(
        session, adapter, principal.username, reason=apply_reason or "public-model-patch"
    )
    targets = _targets_by_public(session, [row.id]).get(row.id, [])
    body = _pm_body(
        row,
        targets=targets,
        names=_model_names(session),
        availability=evaluate(session),
        model_enabled=_model_enabled(session),
    )
    body["window_skip"] = window_skip
    return body


@router.delete(
    "/api/v1/public-models/{public_model_id}",
    status_code=204,
    dependencies=[Depends(apply_queue_turn)],
)
def delete_public_model(
    public_model_id: str,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("public_models:write")),
) -> None:
    crud.delete_public_model(session, public_model_id, actor=principal.admin_id)
    save_and_apply(session, adapter, principal.username, reason="public-model-delete")


# ------------------------------------------------------------------ model targets


@router.get("/api/v1/model-targets", response_model=ListEnvelope[ModelTargetOut])
def list_model_targets(
    session: Session = Depends(session_of),
    page_size: int = 50,
    offset: int = 0,
    q: str = "",
    sort: str = "",
    order: str = "",
    public_model_id: str = "",
    principal=Depends(require("model_targets:read")),
) -> ListEnvelope[ModelTargetOut]:
    """Routing members: q over public/upstream model name, filter public_model_id.

    Sort key: priority (default priority.asc, id tie-break). Total is exact.
    """
    limit, off = page_params(page_size, offset)
    key, descending = parse_sort(
        sort,
        allowed=MODEL_TARGET_SORTS,
        default="priority",
        order=order,
    )
    statement = (
        select(ModelTargetORM)
        .join(PublicModelORM, PublicModelORM.id == ModelTargetORM.public_model_id)
        .join(UpstreamModelORM, UpstreamModelORM.id == ModelTargetORM.upstream_model_id)
    )
    clause = keyword_clause([PublicModelORM.name, UpstreamModelORM.name], q)
    if clause is not None:
        statement = statement.where(clause)
    if public_model_id:
        statement = statement.where(ModelTargetORM.public_model_id == public_model_id)
    count = exact_count(session, statement)
    statement = order_by_stable(
        statement,
        column=MODEL_TARGET_SORTS[key],
        descending=descending,
        tiebreak=ModelTargetORM.id,
    )
    rows, has_more = fetch_page(session, statement, limit=limit, offset=off)
    names = _model_names(session)
    model_enabled = _model_enabled(session)
    versions = _public_versions(session)
    items = [_mt_body(row, names, versions, model_enabled) for row in rows]
    return ListEnvelope(**envelope(items, count=count, has_more=has_more, limit=limit, offset=off))


def _row_scope(row: UpstreamModelORM | PublicModelORM) -> str:
    if isinstance(row, UpstreamModelORM):
        return SCOPE_UPSTREAM_MODEL
    return SCOPE_PUBLIC_MODEL


def _release_row_cooldown(session: Session, row: UpstreamModelORM | PublicModelORM) -> None:
    release_model_cooldown(session, scope=_row_scope(row), scope_id=row.id)


def _apply_batch(
    session: Session,
    repo,
    *,
    kind: str,
    ids: list[str],
    action: str,
    cooldown_until_ms: int | None = None,
    actor: str = "",
    allow_cooldown: bool = True,
    cooldown_error: str = "成员没有冷却语义；请对上游模型设置冷却",
) -> dict:
    """Shared availability/delete batch for the three model-family entities.

    Delete is all-or-nothing (ADR-027 修订注记): every id is checked first and
    one stale id or one hand-authored reference rejects the whole batch with a
    409 naming the rows, deleting nothing. Enable/disable/cooldown/release stay
    per-row (a mutual-exclusion conflict is a per-id failure, never an overall
    failure). `schedule` is not a batch action (periodic rules live on
    /api/v1/availability-rules), so it never even reaches this function.
    """
    changed: list[str] = []
    missing: list[str] = []
    failed: list[dict] = []
    # 启用落到周期冷却窗口内时逐行记下跳过的窗口（GLOSSARY §3），随结果带回。
    skipped_windows: list[dict] = []
    if action in {"cooldown", "release"} and not allow_cooldown:
        # The entity family has no cooldown semantics: fail loudly with the
        # family-specific explanation instead of writing nothing.
        raise AppError(ErrorCode.VALIDATION_ERROR, cooldown_error)
    deadline = 0
    if action == "cooldown":
        deadline = validate_cooldown_until(cooldown_until_ms)
        if not deadline:
            raise AppError(ErrorCode.VALIDATION_ERROR, "批量冷却必须提供 cooldown_until_ms")
    if action == "delete":
        for entity_id in unique_ids(ids):
            row = repo.get(session, entity_id)
            if row is None:
                missing.append(entity_id)
                continue
            if isinstance(row, UpstreamModelORM):
                blocker = crud.upstream_model_delete_blocker(session, entity_id)
                if blocker is not None:
                    failed.append(
                        {
                            "id": entity_id,
                            "name": row.name,
                            "code": blocker.code.value,
                            "message": blocker.message,
                            "details": blocker.details,
                        }
                    )
        if failed or missing:
            raise batch_delete_refused(kind, failed, missing)
    for entity_id in unique_ids(ids):
        row = repo.get(session, entity_id)
        if row is None:
            missing.append(entity_id)
            continue
        if action == "delete":
            if isinstance(row, UpstreamModelORM):
                crud.delete_upstream_model(session, entity_id, actor=actor)
            elif isinstance(row, PublicModelORM):
                crud.delete_public_model(session, entity_id, actor=actor)
            else:
                repo.delete(session, row)
            changed.append(entity_id)
            continue
        try:
            if action == "enable":
                row.enabled = True
                if isinstance(row, UpstreamModelORM):
                    auto_public.sync_upstream_model_enabled(session, row)
                elif isinstance(row, PublicModelORM):
                    # 操作员显式开关过这一行，连带关系结束。
                    row.disabled_by_upstream = False
                if allow_cooldown:
                    window_skip = enable_model_availability(
                        session, scope=_row_scope(row), scope_id=entity_id
                    )
                    if window_skip:
                        skipped_windows.append({"id": entity_id, **window_skip})
            elif action == "disable":
                row.enabled = False
                if isinstance(row, UpstreamModelORM):
                    auto_public.sync_upstream_model_enabled(session, row)
                elif isinstance(row, PublicModelORM):
                    row.disabled_by_upstream = False
                if allow_cooldown:
                    _release_row_cooldown(session, row)
            elif action == "cooldown":
                set_model_cooldown(
                    session,
                    scope=_row_scope(row),
                    scope_id=entity_id,
                    until_ms=deadline,
                )
            else:  # release
                _release_row_cooldown(session, row)
        except AppError as exc:
            # 409 conflict details ride along so the console can name the blocker.
            failed.append(
                {
                    "id": entity_id,
                    "code": exc.code.value,
                    "message": exc.message,
                    "details": exc.details,
                }
            )
            continue
        changed.append(entity_id)
    # No commit here: the caller's save_and_apply commits these writes together
    # with the archived revision, or rolls the whole save back (ticket 56).
    result = {"action": action, "changed": changed, "missing": missing, "failed": failed}
    if action == "enable":
        result["window_skipped"] = skipped_windows
    return result
