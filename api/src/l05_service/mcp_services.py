"""Admin catalog and disabled-draft service for managed MCP (ticket 03).

This module is the single place where approved-source membership, template parameter
validation, optimistic draft versions and audit details are enforced. Drafts are
always disabled here; enabling, secret values, consumption and runtime preparation
belong to later tickets and are deliberately absent.
"""

from __future__ import annotations

import json
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.ids import new_id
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
from l05_service.audit import require_actor, write_audit
from l05_service.concurrency import claim_version, require_version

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


def draft_payload(row: McpServiceORM, catalog: McpSourceCatalog) -> dict[str, Any]:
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
    }


def list_drafts(session: Session, runtime: McpRuntimePort) -> dict[str, Any]:
    catalog = _safe_read_catalog(runtime)
    rows = session.scalars(
        select(McpServiceORM).order_by(McpServiceORM.created_at_ms, McpServiceORM.id)
    ).all()
    items = [draft_payload(row, catalog) for row in rows]
    return {"items": items, "total": len(items)}


def get_draft(session: Session, runtime: McpRuntimePort, service_id: str) -> dict[str, Any]:
    row = session.get(McpServiceORM, service_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "MCP 服务草稿不存在")
    return draft_payload(row, _safe_read_catalog(runtime))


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


def _audit_detail(*, changed_fields: list[str], source_id: str, source_version: str) -> str:
    return json.dumps(
        {
            "result": "success",
            "source_id": source_id,
            "source_version": source_version,
            "changed_fields": changed_fields,
        },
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
    if not errors or (cleaned_source_id and cleaned_source_version):
        if cleaned_source_id and cleaned_source_version:
            source, source_errors = _resolve_approved_source(
                catalog, cleaned_source_id, cleaned_source_version
            )
            errors.update(source_errors)
    normalized: dict[str, Any] = {}
    if source is not None:
        normalized, param_errors = _validate_params(source, params)
        errors.update(param_errors)
    elif not isinstance(params, dict):
        errors["params"] = "必须是非敏感参数对象"
    if errors:
        _raise_field_errors("MCP 服务草稿校验失败：请修正标记的字段后重试", errors)
    assert source is not None
    _ensure_unique_name(session, cleaned_name)
    stamp = now_ms()
    row = McpServiceORM(
        id=new_id("mcp_"),
        name=cleaned_name,
        description=cleaned_description,
        source_id=cleaned_source_id,
        source_version=cleaned_source_version,
        params_json=_dump_params(normalized),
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
            source_id=cleaned_source_id,
            source_version=cleaned_source_version,
        ),
    )
    session.commit()
    return draft_payload(row, catalog)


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
    if all(value is None for value in (name, description, source_id, source_version, params)):
        _raise_field_errors("没有可保存的修改", {"request": "至少提供一个要修改的字段"})
    catalog = _safe_read_catalog(runtime)
    candidate_name = _clean_name(name if name is not None else row.name)
    candidate_description = _clean_description(
        description if description is not None else row.description
    )
    candidate_source_id = (source_id if source_id is not None else row.source_id).strip()
    candidate_source_version = (
        source_version if source_version is not None else row.source_version
    ).strip()
    raw_params = params if params is not None else _params_from_row(row)
    errors: dict[str, str] = {}
    if not candidate_name:
        errors["name"] = "服务名称不能为空"
    elif len(candidate_name) > MAX_NAME_LENGTH:
        errors["name"] = f"服务名称不能超过 {MAX_NAME_LENGTH} 个字符"
    if len(candidate_description) > MAX_DESCRIPTION_LENGTH:
        errors["description"] = f"说明不能超过 {MAX_DESCRIPTION_LENGTH} 个字符"
    if not candidate_source_id:
        errors["source_id"] = "必须选择受控运行时批准的来源"
    if not candidate_source_version:
        errors["source_version"] = "必须选择来源版本"
    source: McpApprovedSource | None = None
    if candidate_source_id and candidate_source_version:
        source, source_errors = _resolve_approved_source(
            catalog, candidate_source_id, candidate_source_version
        )
        errors.update(source_errors)
    normalized: dict[str, Any] = {}
    if source is not None:
        normalized, param_errors = _validate_params(source, raw_params)
        errors.update(param_errors)
    elif not isinstance(raw_params, dict):
        errors["params"] = "必须是非敏感参数对象"
    if errors:
        _raise_field_errors("MCP 服务草稿校验失败：请修正标记的字段后重试", errors)
    assert source is not None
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
        ),
    )
    session.commit()
    return draft_payload(row, catalog)
