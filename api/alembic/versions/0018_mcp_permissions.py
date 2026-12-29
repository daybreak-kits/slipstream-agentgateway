"""0018 grant mcp:use to existing custom roles (ticket 01).

新 MCP 权限切片把使用能力默认授予所有目标活跃账号。内置三角形的默认集合由代码
定义与启动同步负责；这里一次性为升级前已存在的自定义角色补上 mcp:use，保留原有
权限键，按集合去重，重复执行不会重复追加。降级时只从自定义角色移除这个键。

Revision ID: 0018
Revises: 0017
Create Date: 2026-12-29
"""

from __future__ import annotations

import json

import sqlalchemy as sa
from alembic import op

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None

MCP_USE = "mcp:use"


def _custom_roles() -> list[tuple[str, str]]:
    bind = op.get_bind()
    roles = sa.table(
        "admin_roles",
        sa.column("id", sa.String),
        sa.column("builtin", sa.Boolean),
        sa.column("permissions_json", sa.Text),
    )
    rows = bind.execute(
        sa.select(roles.c.id, roles.c.permissions_json).where(roles.c.builtin.is_(False))
    ).all()
    return [(row.id, row.permissions_json) for row in rows]


def _update_permissions(role_id: str, permissions_json: str) -> None:
    roles = sa.table(
        "admin_roles",
        sa.column("id", sa.String),
        sa.column("permissions_json", sa.Text),
    )
    op.get_bind().execute(
        roles.update().where(roles.c.id == role_id).values(permissions_json=permissions_json)
    )


def _grant_mcp_use_to_custom_roles() -> None:
    for role_id, raw in _custom_roles():
        try:
            data = json.loads(raw or "[]")
        except (TypeError, ValueError):
            continue
        if not isinstance(data, list):
            continue
        keys = {str(item) for item in data} | {MCP_USE}
        updated = json.dumps(sorted(keys))
        if updated != raw:
            _update_permissions(role_id, updated)


def _remove_mcp_use_from_custom_roles() -> None:
    for role_id, raw in _custom_roles():
        try:
            data = json.loads(raw or "[]")
        except (TypeError, ValueError):
            continue
        if not isinstance(data, list):
            continue
        remaining = [item for item in data if str(item) != MCP_USE]
        if len(remaining) == len(data):
            continue
        updated = json.dumps(sorted({str(item) for item in remaining}))
        _update_permissions(role_id, updated)


def upgrade() -> None:
    _grant_mcp_use_to_custom_roles()


def downgrade() -> None:
    _remove_mcp_use_from_custom_roles()
