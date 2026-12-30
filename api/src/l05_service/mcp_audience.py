"""Managed MCP per-service audience: role/user allowlists and versioned edits (ticket 07).

The audience is either the default-open mode (every active account that currently
holds mcp:use) or a restricted allowlist stored in two independent association
tables: roles and users are a union, there are no deny entries, and an empty
restricted list grants nobody. Changing the audience is a single-service,
optimistic-locked management revision: it advances the service version and
snapshot pointer, carries secret bindings forward unchanged and writes a redacted
audit record. It never advances the runtime configuration revision, so an
already enabled/ready runtime instance stays ready, keeps its secret delivery and
is not restarted or reconfigured.

This module owns storage, validation, the admin projection/options and update
orchestration. Real-time allow/deny evaluation lives in one place only:
`l05_service.mcp_use.audience_allows`.
"""

from __future__ import annotations

import json
from typing import Any

from sqlalchemy import delete as sa_delete
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import now_ms
from l02_domain.mcp import MCP_USE_PERMISSION, McpAudienceMode, parse_audience_mode
from l03_adapters.spi import McpRuntimePort
from l04_repo.orm import (
    McpAudienceRoleORM,
    McpAudienceUserORM,
    McpServiceORM,
    UserORM,
)
from l05_service import mcp_revisions, mcp_secrets, mcp_services, rbac, roles
from l05_service.audit import require_actor, write_audit
from l05_service.concurrency import claim_version, require_version

USE_PERMISSION = MCP_USE_PERMISSION
#: Normalized (deduplicated) allowlist bounds; oversized lists reject atomically.
MAX_AUDIENCE_ROLES = 128
MAX_AUDIENCE_USERS = 1000
MAX_ROLE_KEY_LENGTH = 32
MAX_USER_ID_LENGTH = 64


def audience_mode_of(row: McpServiceORM) -> McpAudienceMode | None:
    """Persisted mode parsed through the shared domain vocabulary (fail closed)."""
    return parse_audience_mode(getattr(row, "audience_mode", None))


def current_audience_lists(session: Session, service_id: str) -> tuple[list[str], list[str]]:
    """Canonical (sorted, unique) persisted role keys and user IDs for one service."""
    role_keys = sorted(
        str(value)
        for value in session.scalars(
            select(McpAudienceRoleORM.role_key).where(McpAudienceRoleORM.service_id == service_id)
        ).all()
    )
    user_ids = sorted(
        str(value)
        for value in session.scalars(
            select(McpAudienceUserORM.user_id).where(McpAudienceUserORM.service_id == service_id)
        ).all()
    )
    return role_keys, user_ids


def clear_audience_lists(session: Session, service_id: str) -> tuple[list[str], list[str]]:
    """Revoke both allowlists atomically; returns the removed identifiers for callers."""
    role_keys, user_ids = current_audience_lists(session, service_id)
    session.execute(
        sa_delete(McpAudienceRoleORM).where(McpAudienceRoleORM.service_id == service_id)
    )
    session.execute(
        sa_delete(McpAudienceUserORM).where(McpAudienceUserORM.service_id == service_id)
    )
    return role_keys, user_ids


def _diagnostics(
    session: Session,
    *,
    role_keys: list[str],
    user_ids: list[str],
) -> dict[str, list[str]]:
    unknown_roles: list[str] = []
    roles_without_use: list[str] = []
    for role_key in role_keys:
        if not roles.role_exists(session, role_key):
            unknown_roles.append(role_key)
        elif USE_PERMISSION not in roles.permissions_for(session, role_key):
            roles_without_use.append(role_key)
    missing_users: list[str] = []
    inactive_users: list[str] = []
    users_without_use: list[str] = []
    found: dict[str, UserORM] = {}
    if user_ids:
        found = {
            user.id: user
            for user in session.scalars(select(UserORM).where(UserORM.id.in_(user_ids))).all()
        }
    permission_cache: dict[str, bool] = {}

    def role_has_use(role_key: str) -> bool:
        if role_key not in permission_cache:
            permission_cache[role_key] = USE_PERMISSION in roles.permissions_for(session, role_key)
        return permission_cache[role_key]

    for user_id in user_ids:
        user = found.get(user_id)
        if user is None:
            missing_users.append(user_id)
            continue
        if (user.status or "") != "active":
            inactive_users.append(user_id)
        effective_role = user.role or rbac.BUILTIN_ROLE_CUSTOMER
        if not role_has_use(effective_role):
            users_without_use.append(user_id)
    return {
        "unknown_roles": unknown_roles,
        "roles_without_use_permission": roles_without_use,
        "missing_users": missing_users,
        "inactive_users": inactive_users,
        "users_without_use_permission": users_without_use,
    }


def audience_payload(session: Session, row: McpServiceORM) -> dict[str, Any]:
    """Admin projection of the actual audience plus live denial diagnostics.

    Never includes secrets, binding material or parameters. Diagnostics are
    recomputed from current authority on every read so role permission changes,
    account status changes and dangling entries are visible immediately.
    """
    role_keys, user_ids = current_audience_lists(session, row.id)
    return {
        "audience_mode": str(getattr(row, "audience_mode", "") or ""),
        "audience_roles": role_keys,
        "audience_users": user_ids,
        "audience_diagnostics": _diagnostics(session, role_keys=role_keys, user_ids=user_ids),
    }


def audience_options(session: Session) -> dict[str, Any]:
    """Minimal read-only selector projection for mcp:manage without roles/users:read.

    Roles expose only key/name/builtin and whether the current grant set holds
    mcp:use. Users expose only id/name/username/effective role key/status and the
    same live use-permission flag; never passwords, hashes, balances, parent links,
    preferences, sessions or keys.
    """
    role_items: list[dict[str, Any]] = []
    for item in roles.list_roles(session):
        permissions = {str(value) for value in (item.get("permissions") or [])}
        role_items.append(
            {
                "key": str(item.get("key") or ""),
                "name": str(item.get("name") or ""),
                "builtin": bool(item.get("builtin")),
                "has_use_permission": USE_PERMISSION in permissions,
            }
        )
    permission_cache: dict[str, bool] = {}

    def role_has_use(role_key: str) -> bool:
        if role_key not in permission_cache:
            permission_cache[role_key] = USE_PERMISSION in roles.permissions_for(session, role_key)
        return permission_cache[role_key]

    users = session.scalars(
        select(UserORM).order_by(UserORM.username, UserORM.name, UserORM.id)
    ).all()
    user_items: list[dict[str, Any]] = []
    for user in users:
        effective_role = user.role or rbac.BUILTIN_ROLE_CUSTOMER
        user_items.append(
            {
                "id": str(user.id),
                "name": str(user.name or ""),
                "username": str(user.username or ""),
                "role": str(effective_role),
                "status": str(user.status or ""),
                "has_use_permission": role_has_use(effective_role),
            }
        )
    return {"roles": role_items, "users": user_items}


def _normalize_identifier_list(
    raw: Any,
    *,
    field: str,
    max_items: int,
    max_length: int,
    errors: dict[str, str],
) -> list[str]:
    if raw is None:
        return []
    if not isinstance(raw, (list, tuple)):
        errors[field] = "必须是一个标识列表"
        return []
    values: list[str] = []
    invalid = False
    for item in raw:
        if not isinstance(item, str) or item == "" or len(item) > max_length:
            invalid = True
            continue
        values.append(item)
    if invalid:
        errors[field] = f"列表包含非法标识；标识须为 1 至 {max_length} 个字符的字符串"
    normalized = sorted(set(values))
    if len(normalized) > max_items:
        errors[field] = f"一次最多允许 {max_items} 个对象；请减少清单后重试"
    return normalized


def _audit_detail(
    *,
    mode_before: str,
    mode_after: str,
    roles_before: list[str],
    roles_after: list[str],
    users_before: list[str],
    users_after: list[str],
    version_before: int,
    version_after: int,
    cleanup_complete: bool,
) -> str:
    return json.dumps(
        {
            "result": "success",
            "changed_fields": ["audience"],
            "cleanup_complete": cleanup_complete,
            "version_before": int(version_before),
            "version_after": int(version_after),
            "audience_mode_before": mode_before,
            "audience_mode_after": mode_after,
            "role_keys_before": roles_before,
            "role_keys_after": roles_after,
            "user_ids_before": users_before,
            "user_ids_after": users_after,
        },
        ensure_ascii=False,
        sort_keys=True,
    )


def update_audience(
    session: Session,
    runtime: McpRuntimePort,
    service_id: str,
    *,
    version: int,
    mode: str,
    role_keys: Any = None,
    user_ids: Any = None,
    actor: str,
) -> dict[str, Any]:
    """Replace one service's audience under an optimistic version lock.

    Only mcp:manage reaches this service function through the admin router. The
    whole change is one transaction: validation (unknown roles/users, invalid
    mode, oversized lists, default mode with a non-empty allowlist) rejects
    without partial writes; a stale version answers the standard 409 conflict
    and never overwrites the winner. Enabled services may change audience; only
    pending_delete is locked. Desired state, source, params, bindings and the
    runtime configuration revision are never altered by this operation.
    """
    actor = require_actor(actor, operation="修改 MCP 服务受众")
    row = session.get(McpServiceORM, service_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "MCP 服务草稿不存在")
    require_version(row, version, entity="MCP 服务草稿")
    if (row.cleanup_state or "none") == "pending_delete":
        mcp_services._raise_lifecycle_lock(
            row,
            int(version),
            reason="pending_delete",
            message="服务正在等待删除清理，不能修改受众。",
        )

    errors: dict[str, str] = {}
    raw_mode = mode.value if isinstance(mode, McpAudienceMode) else str(mode or "")
    parsed_mode = parse_audience_mode(raw_mode)
    if parsed_mode is None:
        errors["mode"] = "受众模式必须是 all_active_users 或 restricted"
    normalized_roles = _normalize_identifier_list(
        role_keys,
        field="role_keys",
        max_items=MAX_AUDIENCE_ROLES,
        max_length=MAX_ROLE_KEY_LENGTH,
        errors=errors,
    )
    normalized_users = _normalize_identifier_list(
        user_ids,
        field="user_ids",
        max_items=MAX_AUDIENCE_USERS,
        max_length=MAX_USER_ID_LENGTH,
        errors=errors,
    )
    if "role_keys" not in errors:
        unknown_roles = [
            role_key for role_key in normalized_roles if not roles.role_exists(session, role_key)
        ]
        if unknown_roles:
            errors["role_keys"] = "角色不存在或已删除：" + "、".join(unknown_roles[:5])
    if "user_ids" not in errors and normalized_users:
        existing_users = set(
            session.scalars(select(UserORM.id).where(UserORM.id.in_(normalized_users))).all()
        )
        missing_users = [user_id for user_id in normalized_users if user_id not in existing_users]
        if missing_users:
            errors["user_ids"] = "用户不存在或已删除：" + "、".join(missing_users[:5])
    if parsed_mode is McpAudienceMode.ALL_ACTIVE_USERS:
        if normalized_roles:
            errors["role_keys"] = "默认开放模式不允许附带受限角色清单；请清空清单或选择受限模式"
        if normalized_users:
            errors["user_ids"] = "默认开放模式不允许附带受限用户清单；请清空清单或选择受限模式"
    if errors:
        mcp_services._raise_field_errors("MCP 服务受众校验失败：请修正标记的字段后重试", errors)
    assert parsed_mode is not None

    roles_after = normalized_roles if parsed_mode is McpAudienceMode.RESTRICTED else []
    users_after = normalized_users if parsed_mode is McpAudienceMode.RESTRICTED else []
    roles_before, users_before = current_audience_lists(session, row.id)
    mode_before = str(getattr(row, "audience_mode", "") or "")
    previous_version = int(row.version or 1)
    stored_runtime_revision = int(getattr(row, "runtime_config_revision", 0) or 0)
    effective_runtime_revision = mcp_revisions.runtime_config_revision_for(row)
    cleanup_complete = (row.cleanup_state or "none") == "none"

    try:
        new_version = claim_version(session, row, int(version), entity="MCP 服务草稿")
        if stored_runtime_revision <= 0:
            # Materialize the legacy/fixture fallback before advancing version so
            # the old ready runtime report stays bound to the same revision.
            row.runtime_config_revision = effective_runtime_revision
        row.audience_mode = parsed_mode.value
        row.updated_by = actor
        stamp = int(row.updated_at_ms or now_ms())
        session.execute(
            sa_delete(McpAudienceRoleORM).where(McpAudienceRoleORM.service_id == row.id)
        )
        session.execute(
            sa_delete(McpAudienceUserORM).where(McpAudienceUserORM.service_id == row.id)
        )
        for role_key in roles_after:
            session.add(
                McpAudienceRoleORM(service_id=row.id, role_key=role_key, created_at_ms=stamp)
            )
        for user_id in users_after:
            session.add(McpAudienceUserORM(service_id=row.id, user_id=user_id, created_at_ms=stamp))
        mcp_services._add_snapshot(session, row, version=new_version, actor=actor, stamp=stamp)
        session.flush()
        mcp_secrets.carry_forward_bindings(
            session,
            service_id=row.id,
            from_service_version=previous_version,
            to_service_version=new_version,
        )
        write_audit(
            session,
            actor=actor,
            action="update_audience",
            entity_type="mcp_service",
            entity_id=row.id,
            detail_json=_audit_detail(
                mode_before=mode_before,
                mode_after=parsed_mode.value,
                roles_before=roles_before,
                roles_after=roles_after,
                users_before=users_before,
                users_after=users_after,
                version_before=previous_version,
                version_after=new_version,
                cleanup_complete=cleanup_complete,
            ),
        )
        session.commit()
    except IntegrityError:
        session.rollback()
        mcp_services._raise_field_errors(
            "MCP 服务受众校验失败：请重新加载后重试",
            {"audience": "角色或用户在校验后已被删除，请重新加载最新内容后重试"},
        )
    except Exception:
        session.rollback()
        raise
    final_version = int(row.version or new_version)
    catalog = mcp_services._safe_read_catalog(runtime)
    return mcp_services._present(
        session,
        runtime,
        row,
        catalog,
        mcp_secrets.binding_metadata(session, row.id, final_version),
    )


__all__ = [
    "MAX_AUDIENCE_ROLES",
    "MAX_AUDIENCE_USERS",
    "USE_PERMISSION",
    "audience_mode_of",
    "audience_options",
    "audience_payload",
    "clear_audience_lists",
    "current_audience_lists",
    "update_audience",
]
