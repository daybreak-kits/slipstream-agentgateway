"""0019 retire legacy raw MCP storage into an inert tombstone (ticket 02).

旧版本的 settings.mcp_json 可以包含任意 stdio 命令/参数/环境变量与远端地址。
Ticket 02 关闭旧裸 MCP 通道后，这些值既不是策略文档也不再进入基座网关配置。
升级时把这些行替换为不含任何旧值的停用墓碑（只保留 boolean legacy_present
供迁移排查），不迁移为受管服务、不执行任何东西。已迁移的墓碑重复执行保持不变；
policy_json / guardrail_json 与所有版本计数不改。降级无法恢复被清除的旧值，
只把墓碑列重置为空文档。

Revision ID: 0019
Revises: 0018
Create Date: 2026-12-29
"""

from __future__ import annotations

import json

import sqlalchemy as sa
from alembic import op

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None

_EMPTY_LEGACY = {"legacy_present": False, "port": None, "retired": True, "servers": []}


def _legacy_present(raw: str, parsed: object) -> bool:
    if isinstance(parsed, dict):
        allowed_empty = set(parsed) <= {"servers", "port"} and not parsed.get("servers")
        return not (allowed_empty and parsed.get("port") is None)
    return raw.strip() not in ("", "{}", "null", "[]")


def _tombstone(raw: str) -> str | None:
    """Return the tombstone JSON, or None when the row is already a tombstone."""
    try:
        parsed = json.loads(raw or "{}")
    except (TypeError, ValueError):
        parsed = raw
    if isinstance(parsed, dict) and parsed.get("retired") is True:
        return None
    payload = dict(_EMPTY_LEGACY)
    payload["legacy_present"] = _legacy_present(raw, parsed)
    return json.dumps(payload, ensure_ascii=False, sort_keys=True)


def _rows() -> list[tuple[int, str]]:
    table = sa.table(
        "settings",
        sa.column("id", sa.Integer),
        sa.column("mcp_json", sa.Text),
    )
    rows = op.get_bind().execute(sa.select(table.c.id, table.c.mcp_json)).all()
    return [(int(row.id), str(row.mcp_json or "{}")) for row in rows]


def _update(row_id: int, value: str) -> None:
    table = sa.table(
        "settings",
        sa.column("id", sa.Integer),
        sa.column("mcp_json", sa.Text),
    )
    op.get_bind().execute(table.update().where(table.c.id == row_id).values(mcp_json=value))


def upgrade() -> None:
    for row_id, raw in _rows():
        tombstone = _tombstone(raw)
        if tombstone is not None:
            _update(row_id, tombstone)


def downgrade() -> None:
    empty = json.dumps({"servers": [], "port": None}, ensure_ascii=False, sort_keys=True)
    for row_id, raw in _rows():
        try:
            parsed = json.loads(raw)
        except (TypeError, ValueError):
            continue
        if isinstance(parsed, dict) and parsed.get("retired") is True:
            _update(row_id, empty)
