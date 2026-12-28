"""Apply an upstream-model PATCH and price-field edits.

The route layer validates the HTTP payload and triggers the rollout; this
module owns the row mutations, availability side effects and re-pricing.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l04_repo.orm import UpstreamModelORM
from l05_service import auto_public, crud, models_dev, pricing, usage_ingest
from l05_service.availability import (
    SCOPE_UPSTREAM_MODEL,
    release_model_cooldown,
    set_model_cooldown,
)
from l05_service.concurrency import claim_version
from l05_service.model_enablement import set_model_enabled
from l05_service.model_params import canonical_parameters, validate_type_source
from l05_service.usage_ingest import RepriceResult


@dataclass(frozen=True, slots=True)
class UpstreamModelEdit:
    """One partial edit; fields keeps omitted vs explicit-null semantics."""

    fields: frozenset[str]
    version: int | None = None
    name: str | None = None
    model_type: str | None = None
    model_type_source: str | None = None
    parameters: dict | None = None
    params_source: str | None = None
    modelsdev_provider: str | None = None
    modelsdev_model: str | None = None
    enabled: bool | None = None
    cooldown_until_ms: int | None = None
    cost_input_per_1m: Decimal | None = None
    cost_output_per_1m: Decimal | None = None
    cache_read_per_1m: Decimal | None = None
    cache_write_per_1m: Decimal | None = None
    markup: Decimal | None = None


@dataclass(frozen=True, slots=True)
class UpstreamModelUpdate:
    row: UpstreamModelORM
    window_skip: dict | None
    reprice: RepriceResult | None
    apply_reason: str


def apply_cost_fields(
    row: UpstreamModelORM,
    edit: UpstreamModelEdit,
) -> None:
    """Apply the provided price/markup fields with the shared validators."""
    for field, column in (
        ("cost_input_per_1m", "cost_input_per_1m_micro"),
        ("cost_output_per_1m", "cost_output_per_1m_micro"),
        ("cache_read_per_1m", "cache_read_per_1m_micro"),
        ("cache_write_per_1m", "cache_write_per_1m_micro"),
    ):
        if field in edit.fields:
            setattr(row, column, pricing.validate_cost(getattr(edit, field), field))
    if "markup" in edit.fields:
        if edit.markup is None:
            raise AppError(ErrorCode.VALIDATION_ERROR, "markup 不能为空")
        row.markup_bp = pricing.validate_markup(edit.markup)


def update_upstream_model(
    session: Session,
    upstream_model_id: str,
    edit: UpstreamModelEdit,
) -> UpstreamModelUpdate:
    """Edit everything the old channel-model dialog edited.

    Omitted fields stay untouched; an explicit null cost clears it (unpriced).
    """
    row = crud.UPSTREAM_MODEL_REPO.get(session, upstream_model_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, f"上游模型不存在：{upstream_model_id}")
    provided = edit.fields
    # Validate the new manual-save fields BEFORE claim_version or any mutation:
    # an invalid binding/source must not bump the version or persist partially.
    binding_update: tuple[str, str] | None = None
    if "modelsdev_provider" in provided or "modelsdev_model" in provided:
        provider = edit.modelsdev_provider or ""
        model = edit.modelsdev_model or ""
        if bool(provider) != bool(model):
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                "models.dev 绑定 provider 与 model 必须同时填写或同时留空",
            )
        if provider and model and not models_dev.snapshot_has_entry(provider, model):
            raise AppError(
                ErrorCode.NOT_FOUND,
                f"models.dev 快照里没有该条目：{provider}/{model}",
            )
        binding_update = (provider, model)
    if "params_source" in provided:
        if edit.params_source not in ("manual", "models.dev"):
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                "params_source 只接受 manual 或 models.dev",
            )
        if "parameters" not in provided:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                "params_source 需与 parameters 同时提交",
            )
    claim_version(session, row, edit.version, entity="上游模型")
    if "name" in provided:
        name = (edit.name or "").strip()
        if not name:
            raise AppError(ErrorCode.VALIDATION_ERROR, "模型名称不能为空")
        old_name = row.name
        row.name = name
        auto_public.rename_for_upstream_model(session, row, old_model_name=old_name)
    if "model_type" in provided:
        if edit.model_type is None:
            raise AppError(ErrorCode.VALIDATION_ERROR, "model_type 不能为空")
        row.model_type = crud.validate_model_type(edit.model_type)
    if "model_type_source" in provided:
        if edit.model_type_source is None:
            raise AppError(ErrorCode.VALIDATION_ERROR, "model_type_source 不能为空")
        row.model_type_source = validate_type_source(edit.model_type_source)
    if "parameters" in provided:
        canonical = canonical_parameters(edit.parameters)
        if canonical != row.parameters_json:
            # W4-H: changing the block defaults to manual unless the payload
            # explicitly carries the source badge (e.g. a draft preview save).
            row.parameters_json = canonical
            row.params_source = (
                edit.params_source if "params_source" in provided else "manual"
            ) or "manual"
        elif "params_source" in provided:
            # An explicit source with parameters (even equal) is intentional.
            row.params_source = edit.params_source or "manual"
    if binding_update is not None:
        row.modelsdev_provider, row.modelsdev_model = binding_update
    window_skip = None
    apply_reason = ""
    if "enabled" in provided:
        if edit.enabled is None:
            raise AppError(ErrorCode.VALIDATION_ERROR, "enabled 不能为空")
        # 单条、批量、公开模型整页保存共用这一条写路径（W11 票 85 ①）：
        # 连带公开模型、window_skip 提示与版本推进都在 set_model_enabled 里。
        # 版本已在入口由 claim_version 原子占用；这里只做启停业务与连带更新。
        window_skip = set_model_enabled(session, row, edit.enabled, bump_version=False)
        apply_reason = "model-enable" if edit.enabled else "model-disable"
    if "cooldown_until_ms" in provided:
        if edit.cooldown_until_ms:
            set_model_cooldown(
                session,
                scope=SCOPE_UPSTREAM_MODEL,
                scope_id=row.id,
                until_ms=edit.cooldown_until_ms,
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
        "markup",
    }
    apply_cost_fields(row, edit)
    reprice = None
    if provided & price_fields:
        reprice = usage_ingest.reprice_unpriced_events(session, [row])
    return UpstreamModelUpdate(
        row=row, window_skip=window_skip, reprice=reprice, apply_reason=apply_reason
    )
