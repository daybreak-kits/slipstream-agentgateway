"""Administrator-defined public MCPs hosted by agentgateway.

The control plane only validates and persists configuration here. Calls,
sessions, federation and authorization enforcement happen in AG; this module's
ext_authz predicate only reports whether a shared Slipstream API key currently
has the live mcp:use grant.
"""

from __future__ import annotations

import json
import re
import secrets as pysecrets
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from l01_core.errors import AppError
from l01_core.timeutil import now_ms
from l04_repo.orm import McpPublicORM, McpPublicToolORM, McpUpstreamORM
from l05_service import audit, mcp_consumer, mcp_upstreams
from l05_service.concurrency import claim_version

_NAME = re.compile(r"^[a-z0-9][a-z0-9-]{1,47}$")
_RESERVED = frozenset({"services", "upstreams", "health", "healthz", "admin", "new", "sse"})
_ENTITY = "mcp_public"
_MAX_TOOLS = 128


def _text(raw: Any, label: str, *, required: bool = False, max_len: int = 256) -> str:
    if raw is None:
        raw = ""
    if not isinstance(raw, str):
        raise mcp_upstreams.UpstreamError(f"{label}格式无效")
    value = raw.strip()
    if required and not value:
        raise mcp_upstreams.UpstreamError(f"请填写{label}")
    if len(value) > max_len or any(ord(ch) < 32 and ch not in "\n\t" for ch in value):
        raise mcp_upstreams.UpstreamError(f"{label}超过长度限制或包含无效字符")
    return value


def _name(raw: Any) -> str:
    value = _text(raw, "公开 MCP 名称", required=True, max_len=48)
    if not _NAME.fullmatch(value) or value in _RESERVED:
        raise mcp_upstreams.UpstreamError(
            "公开 MCP 名称需为 2–48 位小写字母、数字或连字符，以字母或数字开头且不能使用保留名称"
        )
    return value


def _members(session: Session, raw: Any) -> list[tuple[McpUpstreamORM, str, str]]:
    if not isinstance(raw, list) or not raw or len(raw) > _MAX_TOOLS:
        raise mcp_upstreams.UpstreamError("请至少选择一个上游工具，最多 128 个")
    seen: set[tuple[str, str]] = set()
    result: list[tuple[McpUpstreamORM, str, str]] = []
    for item in raw:
        if not isinstance(item, dict):
            raise mcp_upstreams.UpstreamError("工具选择格式无效")
        upstream_id = item.get("upstream_id")
        tool_name = item.get("tool_name")
        if not isinstance(upstream_id, str) or not isinstance(tool_name, str):
            raise mcp_upstreams.UpstreamError("工具选择格式无效")
        key = (upstream_id, tool_name)
        if key in seen:
            raise mcp_upstreams.UpstreamError("不能重复选择同一个工具")
        seen.add(key)
        row = session.get(McpUpstreamORM, upstream_id)
        if row is None:
            raise mcp_upstreams.UpstreamError("选择的上游 MCP 不存在")
        known = {str(tool.get("name")) for tool in mcp_upstreams._tools(row)}
        if tool_name not in known:
            raise mcp_upstreams.UpstreamError("选择的工具不在该上游的已知工具列表中，请先测试连接")
        result.append((row, tool_name, upstream_id))
    return result


def _exposed(
    row: McpPublicORM, members: list[McpPublicToolORM], names: dict[str, str]
) -> list[dict[str, str]]:
    distinct = {member.upstream_id for member in members}
    prefixed = len(distinct) > 1
    return [
        {
            "upstream_id": member.upstream_id,
            "upstream_name": names.get(member.upstream_id, ""),
            "tool_name": member.tool_name,
            "exposed_name": (
                names.get(member.upstream_id, "") + "_" + member.tool_name
                if prefixed
                else member.tool_name
            ),
        }
        for member in members
    ]


def _public(session: Session, row: McpPublicORM) -> dict[str, Any]:
    members = list(
        session.scalars(
            select(McpPublicToolORM)
            .where(McpPublicToolORM.public_id == row.id)
            .order_by(McpPublicToolORM.position, McpPublicToolORM.id)
        ).all()
    )
    upstream_ids = {member.upstream_id for member in members}
    names = (
        {
            item.id: item.service_name
            for item in session.scalars(
                select(McpUpstreamORM).where(McpUpstreamORM.id.in_(upstream_ids))
            ).all()
        }
        if upstream_ids
        else {}
    )
    return {
        "id": row.id,
        "name": row.name,
        "display_name": row.display_name,
        "description": row.description,
        "enabled": bool(row.enabled),
        "version": row.version,
        "endpoint_path": "/mcp/" + row.name,
        "tools": _exposed(row, members, names),
        "created_by": row.created_by,
        "updated_by": row.updated_by,
        "created_at_ms": row.created_at_ms,
        "updated_at_ms": row.updated_at_ms,
    }


def list_publics(session: Session) -> dict[str, Any]:
    rows = list(
        session.scalars(
            select(McpPublicORM).order_by(McpPublicORM.created_at_ms, McpPublicORM.id)
        ).all()
    )
    return {"items": [_public(session, row) for row in rows], "total": len(rows)}


def get_public(session: Session, public_id: str) -> dict[str, Any]:
    row = session.get(McpPublicORM, public_id)
    if row is None:
        raise mcp_upstreams.UpstreamError("公开 MCP 不存在", 404)
    return _public(session, row)


def _audit(session: Session, actor: str, action: str, row: McpPublicORM) -> None:
    audit.write_audit(
        session,
        actor=actor,
        action=action,
        entity_type=_ENTITY,
        entity_id=row.id,
        detail_json=json.dumps(
            {"name": row.name, "enabled": bool(row.enabled)}, ensure_ascii=False
        ),
    )


def _commit(session: Session, *, conflict: bool = False) -> None:
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        raise mcp_upstreams.UpstreamError(
            "公开 MCP 已被其他操作修改或名称重复，请刷新后重试", 409
        ) from None


def create_public(session: Session, actor: str, payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise mcp_upstreams.UpstreamError("配置格式无效")
    name = _name(payload.get("name") or payload.get("service_name"))
    if (
        session.scalars(select(McpPublicORM.id).where(McpPublicORM.name == name)).first()
        is not None
    ):
        raise mcp_upstreams.UpstreamError("该公开 MCP 名称已被使用", 409)
    display = _text(payload.get("display_name") or name, "显示名称", max_len=128)
    description = _text(payload.get("description"), "说明", max_len=1024)
    enabled = payload.get("enabled", False)
    if not isinstance(enabled, bool):
        raise mcp_upstreams.UpstreamError("启用状态格式无效")
    members = _members(session, payload.get("tools"))
    stamp = now_ms()
    row = McpPublicORM(
        id="pub_" + pysecrets.token_hex(12),
        name=name,
        display_name=display,
        description=description,
        enabled=enabled,
        version=1,
        created_by=actor,
        updated_by=actor,
        created_at_ms=stamp,
        updated_at_ms=stamp,
    )
    session.add(row)
    session.flush()
    for pos, (_, tool_name, upstream_id) in enumerate(members):
        session.add(
            McpPublicToolORM(
                public_id=row.id, upstream_id=upstream_id, tool_name=tool_name, position=pos
            )
        )
    _audit(session, actor, "create", row)
    _commit(session)
    session.refresh(row)
    return _public(session, row)


def update_public(
    session: Session, actor: str, public_id: str, payload: dict[str, Any]
) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise mcp_upstreams.UpstreamError("配置格式无效")
    row = session.get(McpPublicORM, public_id)
    if row is None:
        raise mcp_upstreams.UpstreamError("公开 MCP 不存在", 404)
    expected = payload.get("version")
    if isinstance(expected, bool) or not isinstance(expected, int) or expected < 1:
        raise mcp_upstreams.UpstreamError("缺少有效的版本号，请刷新后重试")
    if expected != row.version:
        raise mcp_upstreams.UpstreamError("公开 MCP 已被其他操作修改，请刷新后重试", 409)
    try:
        claim_version(session, row, expected, entity=_ENTITY)
    except AppError:
        session.rollback()
        raise mcp_upstreams.UpstreamError("公开 MCP 已被其他操作修改，请刷新后重试", 409) from None
    if "display_name" in payload:
        row.display_name = _text(payload.get("display_name") or row.name, "显示名称", max_len=128)
    if "description" in payload:
        row.description = _text(payload.get("description"), "说明", max_len=1024)
    if "enabled" in payload:
        if not isinstance(payload.get("enabled"), bool):
            raise mcp_upstreams.UpstreamError("启用状态格式无效")
        row.enabled = payload["enabled"]
    if "tools" in payload:
        members = _members(session, payload.get("tools"))
        session.execute(delete(McpPublicToolORM).where(McpPublicToolORM.public_id == row.id))
        for pos, (_, tool_name, upstream_id) in enumerate(members):
            session.add(
                McpPublicToolORM(
                    public_id=row.id, upstream_id=upstream_id, tool_name=tool_name, position=pos
                )
            )
    row.updated_by = actor
    row.updated_at_ms = now_ms()
    _audit(session, actor, "update", row)
    _commit(session)
    return _public(session, row)


def delete_public(session: Session, actor: str, public_id: str, version: int | None) -> None:
    row = session.get(McpPublicORM, public_id)
    if row is None:
        raise mcp_upstreams.UpstreamError("公开 MCP 不存在", 404)
    if isinstance(version, bool) or not isinstance(version, int) or version < 1:
        raise mcp_upstreams.UpstreamError("缺少有效的版本号，请刷新后重试")
    if version != row.version:
        raise mcp_upstreams.UpstreamError("公开 MCP 已被其他操作修改，请刷新后重试", 409)
    try:
        claim_version(session, row, version, entity=_ENTITY)
    except AppError:
        session.rollback()
        raise mcp_upstreams.UpstreamError("公开 MCP 已被其他操作修改，请刷新后重试", 409) from None
    session.execute(delete(McpPublicToolORM).where(McpPublicToolORM.public_id == row.id))
    _audit(session, actor, "delete", row)
    session.delete(row)
    _commit(session)


def authorize_shared_key(
    session: Session, authorization_values: list[str] | tuple[str, ...]
) -> int:
    """Return 200/401/403 for the gateway's per-request extAuthz hook.

    No cache and no secrets in responses. Shared Slipstream API keys authorize
    both model and MCP traffic; MCP additionally requires the owner's current
    role to hold mcp:use. Key revocation and role changes therefore take effect
    on the next request without modifying the AG artifact.
    """
    try:
        principal = mcp_consumer.authenticate_client_key(session, authorization_values)
        mcp_consumer.require_use_permission(session, principal)
        return 200
    except mcp_consumer.McpConsumerError as exc:
        return exc.status_code if exc.status_code in (401, 403) else 403
