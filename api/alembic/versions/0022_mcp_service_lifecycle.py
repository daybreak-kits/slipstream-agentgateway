"""0022 add lifecycle cleanup/instance bookkeeping to managed MCP services (ticket 05).

在独立 mcp_services 主记录上增加非敏感生命周期簿记：期望停用后的清理状态与运行时实例
引用（都是平台观察/状态，不是授权事实源）。不新增秘密、明文、命令、参数或环境列，不改动
mcp_secret_bindings / mcp_service_versions / 角色 / 设置 / 历史 MCP 墓碑。降级只移除本迁移
新增的列，既有草稿与清理状态记录随列删除，不恢复任何已撤销凭据。

同时增加 binding_revision（秘密绑定写入栅栏）、lifecycle_token 与
lifecycle_started_at_ms（操作所有权/崩溃接管租约）以及 runtime_generation（运行时代际
所有权令牌）：均为非敏感簿记，不保存任何秘密。

Revision ID: 0022
Revises: 0021
Create Date: 2026-12-29
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = {col["name"] for col in sa.inspect(op.get_bind()).get_columns("mcp_services")}
    if "cleanup_state" not in columns:
        op.add_column(
            "mcp_services",
            sa.Column(
                "cleanup_state",
                sa.String(length=24),
                nullable=False,
                server_default="none",
            ),
        )
    if "runtime_instance_ref" not in columns:
        op.add_column(
            "mcp_services",
            sa.Column(
                "runtime_instance_ref",
                sa.String(length=128),
                nullable=False,
                server_default="",
            ),
        )
    if "binding_revision" not in columns:
        op.add_column(
            "mcp_services",
            sa.Column(
                "binding_revision",
                sa.Integer(),
                nullable=False,
                server_default="0",
            ),
        )
    if "lifecycle_token" not in columns:
        op.add_column(
            "mcp_services",
            sa.Column(
                "lifecycle_token",
                sa.String(length=64),
                nullable=False,
                server_default="",
            ),
        )
    if "lifecycle_started_at_ms" not in columns:
        op.add_column(
            "mcp_services",
            sa.Column(
                "lifecycle_started_at_ms",
                sa.BigInteger(),
                nullable=False,
                server_default="0",
            ),
        )
    if "runtime_generation" not in columns:
        op.add_column(
            "mcp_services",
            sa.Column(
                "runtime_generation",
                sa.String(length=64),
                nullable=False,
                server_default="",
            ),
        )


def downgrade() -> None:
    columns = {col["name"] for col in sa.inspect(op.get_bind()).get_columns("mcp_services")}
    with op.batch_alter_table("mcp_services") as batch_op:
        if "runtime_generation" in columns:
            batch_op.drop_column("runtime_generation")
        if "lifecycle_started_at_ms" in columns:
            batch_op.drop_column("lifecycle_started_at_ms")
        if "lifecycle_token" in columns:
            batch_op.drop_column("lifecycle_token")
        if "binding_revision" in columns:
            batch_op.drop_column("binding_revision")
        if "runtime_instance_ref" in columns:
            batch_op.drop_column("runtime_instance_ref")
        if "cleanup_state" in columns:
            batch_op.drop_column("cleanup_state")
