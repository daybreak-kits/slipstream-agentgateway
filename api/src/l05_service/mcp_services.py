"""Managed MCP catalog, draft validation and write orchestration.

This module owns approved-source reads, shared create/edit field validation (including
metadata-only offline edits of already validated drafts), optimistic draft versions,
snapshots and audit details. New and edited drafts remain disabled until the separate
lifecycle service enables them. Secret binding writes delegate their storage and
encryption boundary to mcp_secrets; runtime preparation, consumption catalog and live
use authorization belong to mcp_lifecycle and mcp_use, not to this module.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, NoReturn

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.ids import new_id
from l01_core.settings import get_settings
from l01_core.timeutil import now_ms
from l02_domain.mcp import (
    McpApprovedSource,
    McpParamKind,
    McpParamSpec,
    McpRuntimeState,
    McpSecretSlotSpec,
    McpSourceAvailability,
    McpSourceCatalog,
)
from l03_adapters.spi import CAPABILITY_UNAVAILABLE_REASON, McpRuntimePort
from l04_repo.orm import McpServiceORM, McpServiceVersionORM
from l05_service import mcp_secrets
from l05_service.audit import require_actor, write_audit
from l05_service.concurrency import claim_version, require_version, version_conflict

MAX_NAME_LENGTH = 128
MAX_DESCRIPTION_LENGTH = 1024


def _safe_read_catalog(runtime: McpRuntimePort) -> McpSourceCatalog:
    """Read the runtime catalog boundary; failures degrade to a sanitized unavailable state."""
    try:
        catalog = runtime.source_catalog()
    except Exception:
        catalog = None
    if not isinstance(catalog, McpSourceCatalog):
        return McpSourceCatalog(
            state=McpRuntimeState(
                capability_enabled=False,
                available=False,
                runtime_id="unavailable",
                simulated=False,
                reason=CAPABILITY_UNAVAILABLE_REASON,
                observed_at_ms=now_ms(),
            ),
            sources=(),
        )
    return catalog


def _state_payload(state: McpRuntimeState) -> dict[str, Any]:
    enabled = bool(state.capability_enabled)
    return {
        "capability_enabled": enabled,
        "available": bool(state.available) and enabled,
        "runtime_id": state.runtime_id,
        "simulated": bool(state.simulated),
        "reason": state.reason,
        "observed_at_ms": int(state.observed_at_ms or 0),
    }


def _param_spec_payload(spec: McpParamSpec) -> dict[str, Any]:
    return {
        "key": spec.key,
        "label": spec.label,
        "kind": spec.kind.value,
        "required": bool(spec.required),
        "description": spec.description,
        "default": spec.default,
        "choices": list(spec.choices),
        "min_length": spec.min_length,
        "max_length": spec.max_length,
        "minimum": spec.minimum,
        "maximum": spec.maximum,
    }


def _secret_slot_payload(slot: McpSecretSlotSpec) -> dict[str, Any]:
    return {
        "key": slot.key,
        "label": slot.label,
        "description": slot.description,
        "required": bool(slot.required),
        "format": slot.format,
        "min_length": slot.min_length,
        "max_length": slot.max_length,
    }


def _source_payload(source: McpApprovedSource) -> dict[str, Any]:
    return {
        "source_id": source.source_id,
        "version": source.version,
        "kind": source.kind.value,
        "publisher": source.publisher,
        "digest": source.digest,
        "protection_level": source.protection_level,
        "availability": source.availability.value,
        "unavailable_reason": source.unavailable_reason,
        "param_schema": [_param_spec_payload(spec) for spec in source.param_schema],
        "secret_slots": [_secret_slot_payload(slot) for slot in source.secret_slots],
    }


def catalog_payload(runtime: McpRuntimePort) -> dict[str, Any]:
    """Approved sources currently published by the runtime, with capability state."""
    catalog = _safe_read_catalog(runtime)
    runtime_payload = _state_payload(catalog.state)
    if runtime_payload["capability_enabled"] and runtime_payload["available"]:
        sources = [_source_payload(source) for source in catalog.sources]
    else:
        sources = []
    return {"runtime": runtime_payload, "sources": sources, "total": len(sources)}


def _find_source(
    catalog: McpSourceCatalog, source_id: str, source_version: str
) -> McpApprovedSource | None:
    for source in catalog.sources:
        if source.source_id == source_id and source.version == source_version:
            return source
    return None


def _source_observation(
    catalog: McpSourceCatalog, source_id: str, source_version: str
) -> tuple[McpApprovedSource | None, str, str]:
    state = catalog.state
    if not state.capability_enabled or not state.available:
        return None, "unavailable", state.reason or CAPABILITY_UNAVAILABLE_REASON
    source = _find_source(catalog, source_id, source_version)
    if source is None:
        return (
            None,
            "unapproved",
            "当前草稿引用的来源版本已不在受控运行时批准目录中，请重新选择受批来源版本。",
        )
    if source.availability == McpSourceAvailability.AVAILABLE:
        return source, "available", ""
    return source, "unavailable", source.unavailable_reason or "来源当前不可用。"


def _params_from_row(row: McpServiceORM) -> dict[str, Any]:
    try:
        parsed = json.loads(row.params_json or "{}")
    except (TypeError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def draft_payload(
    row: McpServiceORM,
    catalog: McpSourceCatalog,
    secret_bindings: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    source, source_state, source_reason = _source_observation(
        catalog, row.source_id, row.source_version
    )
    return {
        "id": row.id,
        "name": row.name,
        "description": row.description or "",
        "source_id": row.source_id,
        "source_version": row.source_version,
        "source_kind": source.kind.value if source is not None else None,
        "source_publisher": source.publisher if source is not None else "",
        "source_digest": source.digest if source is not None else "",
        "source_protection_level": source.protection_level if source is not None else "",
        "source_state": source_state,
        "source_state_reason": source_reason,
        "params": _params_from_row(row),
        "desired_state": row.desired_state or "disabled",
        "version": int(row.version or 1),
        "created_by": row.created_by or "",
        "updated_by": row.updated_by or "",
        "created_at_ms": int(row.created_at_ms or 0),
        "updated_at_ms": int(row.updated_at_ms or 0),
        # Redacted metadata only: never plaintext, ciphertext, masks or hints.
        "secret_bindings": list(secret_bindings or []),
    }


def _present(
    session: Session,
    runtime: McpRuntimePort,
    row: McpServiceORM,
    catalog: McpSourceCatalog,
    secret_bindings: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Decorate the base draft projection with lifecycle and fresh-observation data."""
    from l05_service import mcp_lifecycle

    return mcp_lifecycle.build_service_payload(
        session, runtime, row, catalog, secret_bindings=secret_bindings
    )


def _raise_lifecycle_lock(row: McpServiceORM, version: int, *, reason: str, message: str) -> None:
    raise AppError(
        ErrorCode.CONFLICT,
        message,
        details={
            "entity": "MCP 服务",
            "id": row.id,
            "reason": reason,
            "latest_version": int(row.version or 1),
            "your_version": int(version),
            "updated_at_ms": int(row.updated_at_ms or 0),
        },
    )


def list_drafts(session: Session, runtime: McpRuntimePort) -> dict[str, Any]:
    catalog = _safe_read_catalog(runtime)
    rows = session.scalars(
        select(McpServiceORM).order_by(McpServiceORM.created_at_ms, McpServiceORM.id)
    ).all()
    items = [
        _present(
            session,
            runtime,
            row,
            catalog,
            mcp_secrets.binding_metadata(session, row.id, int(row.version or 1)),
        )
        for row in rows
    ]
    return {"items": items, "total": len(items)}


def get_draft(session: Session, runtime: McpRuntimePort, service_id: str) -> dict[str, Any]:
    row = session.get(McpServiceORM, service_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "MCP 服务草稿不存在")
    return _present(
        session,
        runtime,
        row,
        _safe_read_catalog(runtime),
        mcp_secrets.binding_metadata(session, row.id, int(row.version or 1)),
    )


def _raise_field_errors(summary: str, field_errors: dict[str, str]) -> None:
    raise AppError(
        ErrorCode.VALIDATION_ERROR,
        summary,
        details={
            "errors": [f"{field}：{reason}" for field, reason in field_errors.items()],
            "field_errors": field_errors,
        },
    )


def _validate_params(source: McpApprovedSource, raw: Any) -> tuple[dict[str, Any], dict[str, str]]:
    if not isinstance(raw, dict):
        return {}, {"params": "必须是非敏感参数对象"}
    errors: dict[str, str] = {}
    specs = {spec.key: spec for spec in source.param_schema}
    for key in sorted(raw):
        if key not in specs:
            errors[f"params.{key}"] = "模板未声明的参数，当前来源不接受该参数"
    normalized: dict[str, Any] = {}
    for spec in source.param_schema:
        field = f"params.{spec.key}"
        if spec.key not in raw:
            if spec.required:
                errors[field] = "必填参数缺失"
            elif spec.default is not None:
                normalized[spec.key] = spec.default
            continue
        value = raw[spec.key]
        if spec.kind == McpParamKind.STRING:
            if not isinstance(value, str):
                errors[field] = "必须是字符串"
                continue
            if spec.required and value.strip() == "":
                errors[field] = "必填参数不能为空"
                continue
            if spec.min_length is not None and len(value) < spec.min_length:
                errors[field] = f"长度不能少于 {spec.min_length} 个字符"
                continue
            if spec.max_length is not None and len(value) > spec.max_length:
                errors[field] = f"长度不能超过 {spec.max_length} 个字符"
                continue
            normalized[spec.key] = value
        elif spec.kind == McpParamKind.INTEGER:
            if isinstance(value, bool) or not isinstance(value, int):
                errors[field] = "必须是整数"
                continue
            if spec.minimum is not None and value < spec.minimum:
                errors[field] = f"不能小于 {spec.minimum}"
                continue
            if spec.maximum is not None and value > spec.maximum:
                errors[field] = f"不能大于 {spec.maximum}"
                continue
            normalized[spec.key] = value
        elif spec.kind == McpParamKind.BOOLEAN:
            if not isinstance(value, bool):
                errors[field] = "必须是布尔值"
                continue
            normalized[spec.key] = value
        elif spec.kind == McpParamKind.ENUM:
            if not isinstance(value, str):
                errors[field] = "必须是字符串选项"
                continue
            if value not in spec.choices:
                errors[field] = "不在允许的选项内"
                continue
            normalized[spec.key] = value
        else:
            errors[field] = "来源模板声明了不支持的参数类型"
    return normalized, errors


def _resolve_approved_source(
    catalog: McpSourceCatalog, source_id: str, source_version: str
) -> tuple[McpApprovedSource | None, dict[str, str]]:
    state = catalog.state
    if not state.capability_enabled or not state.available:
        return None, {"source_id": "受控运行时未启用或暂不可用，暂时不能引用来源版本"}
    if not any(source.source_id == source_id for source in catalog.sources):
        return None, {"source_id": "未知来源：当前批准来源目录中没有这个来源"}
    source = _find_source(catalog, source_id, source_version)
    if source is None:
        return None, {"source_version": "来源版本未批准或已撤销：请选择当前运行时批准目录中的版本"}
    return source, {}


def _clean_name(raw: str) -> str:
    return raw.strip()


def _clean_description(raw: str) -> str:
    return raw.strip()


@dataclass(frozen=True, slots=True)
class DraftCandidate:
    """Validated, normalized draft fields shared by create and update."""

    name: str
    description: str
    source_id: str
    source_version: str
    params: dict[str, Any]


def _params_semantic_key(value: Any) -> str | None:
    """Canonical JSON comparison: object order is ignored, bool and int stay distinct."""
    try:
        return json.dumps(
            value,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
        )
    except (TypeError, ValueError, OverflowError):
        return None


def _same_params(left: Any, right: Any) -> bool:
    if not isinstance(left, dict) or not isinstance(right, dict):
        return False
    left_key = _params_semantic_key(left)
    right_key = _params_semantic_key(right)
    return left_key is not None and left_key == right_key


def validate_draft_fields(
    catalog: McpSourceCatalog,
    *,
    name: str,
    description: str,
    source_id: str,
    source_version: str,
    params: Any,
    preserved: DraftCandidate | None = None,
) -> tuple[DraftCandidate | None, dict[str, str], bool]:
    """Pure field validation shared by draft create and update.

    Returns the normalized candidate, field errors and whether the source could be
    freshly verified. An existing draft may keep its previously validated source
    coordinates and non-sensitive parameters while the runtime/catalog is
    unavailable or the source is no longer approved; such an edit is explicitly
    unverified and remains a non-executing disabled draft. Changing source,
    version or any unverified parameter is rejected without partial writes.
    """
    cleaned_name = _clean_name(name)
    cleaned_description = _clean_description(description or "")
    cleaned_source_id = source_id.strip()
    cleaned_source_version = source_version.strip()
    errors: dict[str, str] = {}
    if not cleaned_name:
        errors["name"] = "服务名称不能为空"
    elif len(cleaned_name) > MAX_NAME_LENGTH:
        errors["name"] = f"服务名称不能超过 {MAX_NAME_LENGTH} 个字符"
    if len(cleaned_description) > MAX_DESCRIPTION_LENGTH:
        errors["description"] = f"说明不能超过 {MAX_DESCRIPTION_LENGTH} 个字符"
    if not cleaned_source_id:
        errors["source_id"] = "必须选择受控运行时批准的来源"
    if not cleaned_source_version:
        errors["source_version"] = "必须选择来源版本"

    source: McpApprovedSource | None = None
    source_errors: dict[str, str] = {}
    if cleaned_source_id and cleaned_source_version:
        source, source_errors = _resolve_approved_source(
            catalog, cleaned_source_id, cleaned_source_version
        )

    normalized: dict[str, Any] = {}
    verified = source is not None
    preserved_coordinates = bool(
        preserved is not None
        and cleaned_source_id == preserved.source_id
        and cleaned_source_version == preserved.source_version
    )
    if source is not None:
        normalized, param_errors = _validate_params(source, params)
        errors.update(param_errors)
    elif preserved is not None and preserved_coordinates and not source_errors:
        # Coordinates were supplied but resolution produced no bound error (only
        # possible for empty fields, already rejected above); fail closed on params.
        errors["source_id"] = "必须选择受控运行时批准的来源"
        if not isinstance(params, dict):
            errors["params"] = "必须是非敏感参数对象"
    elif preserved is not None and preserved_coordinates:
        # The prior draft already passed template validation. Unavailable or
        # revoked catalogs may carry only metadata changes with the exact stored
        # parameters; never claim this is a fresh approval or normalize new input.
        if not isinstance(params, dict):
            errors["params"] = "必须是非敏感参数对象"
            errors.update(source_errors)
        elif _same_params(params, preserved.params):
            normalized = dict(preserved.params)
        else:
            errors.update(source_errors)
            errors["params"] = "来源当前无法验证：只能保留已保存的非敏感参数，不能修改或新增参数"
    else:
        errors.update(source_errors)
        if not isinstance(params, dict):
            errors["params"] = "必须是非敏感参数对象"

    if errors:
        return None, errors, verified
    return (
        DraftCandidate(
            name=cleaned_name,
            description=cleaned_description,
            source_id=cleaned_source_id,
            source_version=cleaned_source_version,
            params=normalized,
        ),
        {},
        verified,
    )


def _ensure_unique_name(session: Session, name: str, *, exclude_id: str | None = None) -> None:
    statement = select(McpServiceORM).where(McpServiceORM.name == name)
    if exclude_id is not None:
        statement = statement.where(McpServiceORM.id != exclude_id)
    existing = session.scalars(statement).first()
    if existing is not None:
        raise AppError(
            ErrorCode.CONFLICT,
            f"MCP 服务名称已存在：{name}",
            details={
                "field": "name",
                "value": name,
                "entity": "MCP 服务草稿",
                "table": "mcp_services",
            },
        )


def _dump_params(params: dict[str, Any]) -> str:
    return json.dumps(params, ensure_ascii=False, sort_keys=True)


def _audit_detail(
    *,
    changed_fields: list[str],
    source_id: str,
    source_version: str,
    cleanup_complete: bool | None = None,
) -> str:
    detail: dict[str, Any] = {
        "result": "success",
        "source_id": source_id,
        "source_version": source_version,
        "changed_fields": changed_fields,
    }
    if cleanup_complete is not None:
        detail["cleanup_complete"] = cleanup_complete
    return json.dumps(
        detail,
        ensure_ascii=False,
        sort_keys=True,
    )


def _add_snapshot(
    session: Session,
    row: McpServiceORM,
    *,
    version: int,
    actor: str,
    stamp: int,
) -> None:
    session.add(
        McpServiceVersionORM(
            id=new_id("mcpv_"),
            service_id=row.id,
            version=version,
            name=row.name,
            description=row.description or "",
            source_id=row.source_id,
            source_version=row.source_version,
            params_json=row.params_json,
            desired_state=row.desired_state,
            audience_mode=row.audience_mode or "all_active_users",
            changed_by=actor,
            created_at_ms=stamp,
        )
    )


def create_draft(
    session: Session,
    runtime: McpRuntimePort,
    *,
    name: str,
    description: str,
    source_id: str,
    source_version: str,
    params: Any,
    actor: str,
) -> dict[str, Any]:
    """Validate against the live approved catalog and persist a disabled draft v1."""
    actor = require_actor(actor, operation="登记 MCP 服务草稿")
    catalog = _safe_read_catalog(runtime)
    candidate, errors, _verified = validate_draft_fields(
        catalog,
        name=name,
        description=description or "",
        source_id=source_id,
        source_version=source_version,
        params=params,
    )
    if errors:
        _raise_field_errors("MCP 服务草稿校验失败：请修正标记的字段后重试", errors)
    assert candidate is not None
    _ensure_unique_name(session, candidate.name)
    stamp = now_ms()
    row = McpServiceORM(
        id=new_id("mcp_"),
        name=candidate.name,
        description=candidate.description,
        source_id=candidate.source_id,
        source_version=candidate.source_version,
        params_json=_dump_params(candidate.params),
        audience_mode="all_active_users",
        runtime_config_revision=1,
        desired_state="disabled",
        version=1,
        created_by=actor,
        updated_by=actor,
        created_at_ms=stamp,
        updated_at_ms=stamp,
    )
    session.add(row)
    _add_snapshot(session, row, version=1, actor=actor, stamp=stamp)
    write_audit(
        session,
        actor=actor,
        action="create",
        entity_type="mcp_service",
        entity_id=row.id,
        detail_json=_audit_detail(
            changed_fields=["name", "description", "source", "params"],
            source_id=candidate.source_id,
            source_version=candidate.source_version,
        ),
    )
    session.commit()
    return _present(session, runtime, row, catalog, [])


def update_draft(
    session: Session,
    runtime: McpRuntimePort,
    service_id: str,
    *,
    version: int,
    name: str | None = None,
    description: str | None = None,
    source_id: str | None = None,
    source_version: str | None = None,
    params: Any = None,
    actor: str,
) -> dict[str, Any]:
    """Version-guarded draft edit; only admin fields advance the draft version."""
    actor = require_actor(actor, operation="修改 MCP 服务草稿")
    row = session.get(McpServiceORM, service_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "MCP 服务草稿不存在")
    require_version(row, version, entity="MCP 服务草稿")
    if (row.desired_state or "disabled") == "enabled":
        _raise_lifecycle_lock(
            row,
            version,
            reason="service_enabled",
            message="服务已启用，不能直接修改草稿；请先停用并等待运行时确认清理后再编辑。",
        )
    if (row.cleanup_state or "none") == "pending_delete":
        _raise_lifecycle_lock(
            row,
            version,
            reason="pending_delete",
            message="服务正在等待删除清理，不能修改草稿。",
        )
    if all(value is None for value in (name, description, source_id, source_version, params)):
        _raise_field_errors("没有可保存的修改", {"request": "至少提供一个要修改的字段"})
    catalog = _safe_read_catalog(runtime)
    stored = DraftCandidate(
        name=row.name,
        description=row.description or "",
        source_id=row.source_id,
        source_version=row.source_version,
        params=_params_from_row(row),
    )
    raw_params = params if params is not None else stored.params
    candidate, errors, _verified = validate_draft_fields(
        catalog,
        name=name if name is not None else row.name,
        description=description if description is not None else row.description or "",
        source_id=source_id if source_id is not None else row.source_id,
        source_version=source_version if source_version is not None else row.source_version,
        params=raw_params,
        preserved=stored,
    )
    if errors:
        _raise_field_errors("MCP 服务草稿校验失败：请修正标记的字段后重试", errors)
    assert candidate is not None
    candidate_name = candidate.name
    candidate_description = candidate.description
    candidate_source_id = candidate.source_id
    candidate_source_version = candidate.source_version
    normalized = candidate.params
    _ensure_unique_name(session, candidate_name, exclude_id=row.id)
    old_params = _params_from_row(row)
    old_name = row.name
    old_description = row.description or ""
    old_source_id = row.source_id
    old_source_version = row.source_version
    changed_fields: list[str] = []
    if candidate_name != old_name:
        changed_fields.append("name")
    if candidate_description != old_description:
        changed_fields.append("description")
    if candidate_source_id != old_source_id or candidate_source_version != old_source_version:
        changed_fields.append("source")
    if normalized != old_params:
        changed_fields.append("params")
    previous_version = int(row.version or 1)
    new_version = claim_version(session, row, version, entity="MCP 服务草稿")
    stamp = int(row.updated_at_ms or now_ms())
    row.name = candidate_name
    row.description = candidate_description
    row.source_id = candidate_source_id
    row.source_version = candidate_source_version
    row.params_json = _dump_params(normalized)
    row.desired_state = "disabled"
    row.updated_by = actor
    _add_snapshot(session, row, version=new_version, actor=actor, stamp=stamp)
    if candidate_source_id == old_source_id and candidate_source_version == old_source_version:
        # Same source coordinates: the snapshot insert must exist before repointing the FK.
        session.flush()
        mcp_secrets.carry_forward_bindings(
            session,
            service_id=row.id,
            from_service_version=previous_version,
            to_service_version=new_version,
        )
    else:
        # Changing source coordinates is a service-wide semantic unbind: retire every
        # still-active credential in this PATCH transaction, including active rows left
        # on skipped historical snapshots by pre-fix versions. The new snapshot stays empty.
        revoked_bindings = mcp_secrets.tombstone_service_bindings(
            session,
            service_id=row.id,
            actor=actor,
            stamp=stamp,
        )
        for revoked in revoked_bindings:
            _write_secret_audit(
                session,
                actor=actor,
                service_id=row.id,
                action="revoke_secret",
                slot_key=revoked.slot_key,
                operation="revoke",
                binding_version=revoked.binding_version,
                version_id=revoked.version_id,
                stamp=stamp,
                reason="source_changed",
                snapshot_version=revoked.service_version,
                source_id=revoked.source_id,
                source_version=revoked.source_version,
            )
        if revoked_bindings:
            # One source-switch PATCH is one binding mutation fence regardless of how many
            # slots or historical snapshots were cleaned. Increment in SQL so a concurrent
            # secret write's revision bump is never overwritten by stale ORM state.
            session.execute(
                update(McpServiceORM)
                .where(McpServiceORM.id == row.id, McpServiceORM.version == new_version)
                .values(binding_revision=McpServiceORM.binding_revision + 1)
                .execution_options(synchronize_session=False)
            )
    write_audit(
        session,
        actor=actor,
        action="update",
        entity_type="mcp_service",
        entity_id=row.id,
        detail_json=_audit_detail(
            changed_fields=changed_fields,
            source_id=candidate_source_id,
            source_version=candidate_source_version,
            cleanup_complete=(row.cleanup_state or "none") == "none",
        ),
    )
    session.commit()
    return _present(
        session,
        runtime,
        row,
        catalog,
        mcp_secrets.binding_metadata(session, row.id, int(row.version or 1)),
    )


# ---------------------------------------------------------------- secret bindings (ticket 04)

_SECRET_ACTIONS = frozenset({"set", "replace", "revoke"})
_MAX_SECRET_CHANGES = 32


def _change_mapping(raw: Any) -> dict[str, Any] | None:
    if isinstance(raw, dict):
        return raw
    dump = getattr(raw, "model_dump", None)
    if callable(dump):
        dumped = dump()
        return dumped if isinstance(dumped, dict) else None
    return None


def _lock_draft_for_secret_write(session: Session, service_id: str, expected_version: int) -> bool:
    """Serialize secret writes on the draft row without advancing its draft version.

    The UPDATE takes the row write lock on PostgreSQL and the database write lock on
    SQLite. Every binding mutation also increments binding_revision: the enable
    lifecycle captures that fence and its final atomic claim fails if any replace or
    revoke committed after the secrets were resolved. If another save advanced the
    draft version meanwhile, the version predicate matches zero rows and the caller
    answers 409.
    """
    statement = (
        update(McpServiceORM)
        .where(McpServiceORM.id == service_id, McpServiceORM.version == int(expected_version))
        .values(
            updated_at_ms=McpServiceORM.updated_at_ms,
            binding_revision=McpServiceORM.binding_revision + 1,
        )
        .execution_options(synchronize_session=False)
    )
    with session.no_autoflush:
        result = session.execute(statement)
    return int(getattr(result, "rowcount", 0) or 0) == 1


def _fail_binding_conflict(
    session: Session,
    *,
    service_id: str,
    slot_key: str,
    reason: str,
    message: str,
    your_version: int | None,
    latest_version: int | None,
    updated_at_ms: int,
) -> NoReturn:
    session.rollback()
    raise AppError(
        ErrorCode.CONFLICT,
        message,
        details={
            "entity": "MCP 服务秘密绑定",
            "id": service_id,
            "slot_key": slot_key,
            "reason": reason,
            "your_version": your_version,
            "latest_binding_version": latest_version,
            "updated_at_ms": int(updated_at_ms or 0),
        },
    )


def _write_secret_audit(
    session: Session,
    *,
    actor: str,
    service_id: str,
    action: str,
    slot_key: str,
    operation: str,
    binding_version: int,
    version_id: str,
    stamp: int,
    reason: str | None = None,
    snapshot_version: int | None = None,
    source_id: str | None = None,
    source_version: str | None = None,
) -> None:
    payload: dict[str, Any] = {
        "result": "success",
        "slot_key": slot_key,
        "operation": operation,
        "binding_version": int(binding_version),
        "version_id": version_id,
        "updated_at_ms": int(stamp),
    }
    if reason is not None:
        payload["reason"] = reason
    if snapshot_version is not None:
        payload["service_version"] = int(snapshot_version)
    if source_id is not None:
        payload["source_id"] = source_id
    if source_version is not None:
        payload["source_version"] = source_version
    detail = json.dumps(payload, ensure_ascii=False, sort_keys=True)
    if action == "set_secret":
        write_audit(
            session,
            actor=actor,
            action="set_secret",
            entity_type="mcp_service",
            entity_id=service_id,
            detail_json=detail,
        )
    elif action == "replace_secret":
        write_audit(
            session,
            actor=actor,
            action="replace_secret",
            entity_type="mcp_service",
            entity_id=service_id,
            detail_json=detail,
        )
    else:
        write_audit(
            session,
            actor=actor,
            action="revoke_secret",
            entity_type="mcp_service",
            entity_id=service_id,
            detail_json=detail,
        )


def apply_secret_binding_changes(
    session: Session,
    runtime: McpRuntimePort,
    service_id: str,
    *,
    version: int,
    changes: Any,
    actor: str,
    master_key: str | None = None,
) -> dict[str, Any]:
    """Atomically set, replace or revoke declared secret bindings on a draft snapshot.

    Every explicit action is validated before a single draft-row lock and the
    independent per-binding version checks. Any validation error or version
    conflict leaves all stored values, metadata, and audit rows unchanged.
    Writing a secret never advances the draft version and never returns its value.
    """
    actor = require_actor(actor, operation="修改 MCP 服务秘密绑定")
    key_material = get_settings().secret_key if master_key is None else master_key
    row = session.get(McpServiceORM, service_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "MCP 服务草稿不存在")
    require_version(row, version, entity="MCP 服务草稿")
    if (row.desired_state or "disabled") == "enabled":
        _raise_lifecycle_lock(
            row,
            version,
            reason="service_enabled",
            message="服务已启用，请先停用并等待运行时确认清理后再修改秘密绑定。",
        )
    if (row.cleanup_state or "none") == "pending_delete":
        _raise_lifecycle_lock(
            row,
            version,
            reason="pending_delete",
            message="服务正在等待删除清理，不能再修改秘密绑定。",
        )
    if not isinstance(changes, list) or not changes:
        _raise_field_errors(
            "MCP 服务秘密绑定校验失败：请修正标记的字段后重试",
            {"secret_bindings": "至少提供一个秘密绑定变更"},
        )
    if len(changes) > _MAX_SECRET_CHANGES:
        _raise_field_errors(
            "MCP 服务秘密绑定校验失败：请修正标记的字段后重试",
            {"secret_bindings": f"一次最多提交 {_MAX_SECRET_CHANGES} 个秘密绑定变更"},
        )

    errors: dict[str, str] = {}
    parsed: list[dict[str, Any]] = []
    for index, raw in enumerate(changes):
        mapping = _change_mapping(raw)
        if mapping is None:
            errors[f"secret_bindings[{index}]"] = "每个秘密绑定变更必须是对象"
            continue
        slot_key = mapping.get("slot_key")
        action = mapping.get("action")
        value = mapping.get("value")
        expected = mapping.get("expected_binding_version")
        slot_ok = isinstance(slot_key, str) and slot_key.strip() != "" and len(slot_key) <= 128
        if not slot_ok:
            errors[f"secret_bindings[{index}].slot_key"] = "槽位标识不合法"
            slot_key = None
        if action not in _SECRET_ACTIONS:
            errors[f"secret_bindings[{index}].action"] = "操作必须是 set、replace 或 revoke"
            action = None
        expected_ok = expected is None or (
            isinstance(expected, int) and not isinstance(expected, bool) and expected >= 1
        )
        if not expected_ok:
            errors[f"secret_bindings[{index}].expected_binding_version"] = (
                "绑定版本必须是正整数或省略"
            )
            expected = None
        parsed.append(
            {
                "index": index,
                "slot_key": slot_key,
                "action": action,
                "value": value,
                "expected": expected,
                "expected_ok": expected_ok,
            }
        )

    seen: set[str] = set()
    for item in parsed:
        slot_key = item["slot_key"]
        if slot_key is None:
            continue
        if slot_key in seen:
            errors[f"secret_bindings[{item['index']}].slot_key"] = (
                "同一请求不能重复变更同一秘密槽位"
            )
        seen.add(slot_key)

    needs_source = any(item["action"] in ("set", "replace") for item in parsed)
    catalog = _safe_read_catalog(runtime)
    source: McpApprovedSource | None = None
    if needs_source:
        source, source_errors = _resolve_approved_source(catalog, row.source_id, row.source_version)
        errors.update(source_errors)
    declared = {slot.key: slot for slot in source.secret_slots} if source is not None else {}

    for item in parsed:
        index = item["index"]
        slot_key = item["slot_key"]
        action = item["action"]
        if slot_key is None or action is None:
            continue
        expected = item["expected"]
        if action in ("set", "replace"):
            loc: str | None = None
            if source is not None:
                spec = declared.get(slot_key)
                if spec is None:
                    errors.setdefault(
                        f"secret_bindings[{index}].slot_key",
                        "当前批准来源模板未声明该秘密槽位",
                    )
                else:
                    loc = f"secret_bindings.{slot_key}"
                    reason = mcp_secrets.validate_secret_value(spec, item["value"])
                    if reason is not None:
                        errors[f"{loc}.value"] = reason
            base = loc or f"secret_bindings[{index}]"
            if action == "set":
                if expected is not None and item["expected_ok"]:
                    errors.setdefault(
                        f"{base}.expected_binding_version",
                        "设置新绑定不应提供已有绑定版本",
                    )
            elif expected is None and item["expected_ok"]:
                errors.setdefault(
                    f"{base}.expected_binding_version", "替换绑定必须提供当前绑定版本"
                )
        else:
            if item["value"] is not None:
                errors.setdefault(f"secret_bindings[{index}].value", "撤销操作不接受秘密值")
            if expected is None and item["expected_ok"]:
                errors.setdefault(
                    f"secret_bindings[{index}].expected_binding_version",
                    "撤销绑定必须提供当前绑定版本",
                )

    if errors:
        _raise_field_errors("MCP 服务秘密绑定校验失败：请修正标记的字段后重试", errors)

    expected_draft_version = int(version)
    if not _lock_draft_for_secret_write(session, service_id, expected_draft_version):
        session.rollback()
        latest = session.get(McpServiceORM, service_id)
        if latest is None:
            raise AppError(ErrorCode.NOT_FOUND, "MCP 服务草稿不存在")
        raise version_conflict(
            entity="MCP 服务草稿",
            entity_id=service_id,
            your_version=expected_draft_version,
            latest_version=int(latest.version or 1),
            updated_at_ms=int(latest.updated_at_ms or 0),
        )

    snapshot_version = int(row.version or 1)
    slot_rows = mcp_secrets.load_slot_rows(
        session, service_id=row.id, service_version=snapshot_version
    )
    active = {key: value for key, value in slot_rows.items() if value.revoked_at_ms is None}

    for item in parsed:
        slot_key = item["slot_key"]
        action = item["action"]
        expected = item["expected"]
        current = active.get(slot_key)
        if action == "set":
            if current is not None:
                latest_version = int(current.version or 0)
                stamp_ms = int(current.updated_at_ms or 0)
                _fail_binding_conflict(
                    session,
                    service_id=row.id,
                    slot_key=slot_key,
                    reason="already_set",
                    message="该秘密槽位已设置，请改用显式替换绑定",
                    your_version=None,
                    latest_version=latest_version,
                    updated_at_ms=stamp_ms,
                )
        elif action in ("replace", "revoke"):
            if current is None:
                _fail_binding_conflict(
                    session,
                    service_id=row.id,
                    slot_key=slot_key,
                    reason="not_set",
                    message="该秘密槽位尚未设置或已被撤销，这次没有生效；请重新加载后重试",
                    your_version=expected,
                    latest_version=None,
                    updated_at_ms=0,
                )
            latest_version = int(current.version or 0)
            stamp_ms = int(current.updated_at_ms or 0)
            if latest_version != int(expected):
                _fail_binding_conflict(
                    session,
                    service_id=row.id,
                    slot_key=slot_key,
                    reason="version_mismatch",
                    message="秘密绑定已被他人更新，这次没有生效；请重新加载最新内容后重试",
                    your_version=int(expected),
                    latest_version=latest_version,
                    updated_at_ms=stamp_ms,
                )
            if action == "replace" and (
                current.source_id != row.source_id
                or current.source_version != row.source_version
                or slot_key not in declared
            ):
                _fail_binding_conflict(
                    session,
                    service_id=row.id,
                    slot_key=slot_key,
                    reason="stale_binding",
                    message="秘密绑定与当前来源模板不一致，这次没有生效；请重新设置或撤销该绑定",
                    your_version=int(expected),
                    latest_version=latest_version,
                    updated_at_ms=stamp_ms,
                )

    stamp = now_ms()
    for item in parsed:
        slot_key = item["slot_key"]
        action = item["action"]
        if action == "set":
            bound = mcp_secrets.set_binding(
                session,
                service=row,
                slot_key=slot_key,
                plaintext=item["value"],
                existing=slot_rows.get(slot_key),
                actor=actor,
                stamp=stamp,
                master_key=key_material,
            )
            audit_version = int(bound.version or 0)
            audit_tag = bound.version_id
            _write_secret_audit(
                session,
                actor=actor,
                service_id=row.id,
                action="set_secret",
                slot_key=slot_key,
                operation="set",
                binding_version=audit_version,
                version_id=audit_tag,
                stamp=stamp,
            )
        elif action == "replace":
            bound = mcp_secrets.replace_binding(
                row=active[slot_key],
                plaintext=item["value"],
                actor=actor,
                stamp=stamp,
                master_key=key_material,
            )
            audit_version = int(bound.version or 0)
            audit_tag = bound.version_id
            _write_secret_audit(
                session,
                actor=actor,
                service_id=row.id,
                action="replace_secret",
                slot_key=slot_key,
                operation="replace",
                binding_version=audit_version,
                version_id=audit_tag,
                stamp=stamp,
            )
        else:
            revoked = active[slot_key]
            old_tag = revoked.version_id
            old_version = mcp_secrets.revoke_binding(row=revoked, actor=actor, stamp=stamp)
            _write_secret_audit(
                session,
                actor=actor,
                service_id=row.id,
                action="revoke_secret",
                slot_key=slot_key,
                operation="revoke",
                binding_version=old_version,
                version_id=old_tag,
                stamp=stamp,
            )
    session.commit()
    return _present(
        session,
        runtime,
        row,
        catalog,
        mcp_secrets.binding_metadata(session, row.id, snapshot_version),
    )
