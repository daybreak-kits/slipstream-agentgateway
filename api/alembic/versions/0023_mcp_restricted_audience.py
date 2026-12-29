"""0023 add managed MCP audience mode, allowlist tables and runtime config revision (ticket 07).

在独立 MCP 域为每个受管服务增加：
- `audience_mode`：默认 `all_active_users`（所有活跃且当前拥有 mcp:use 的账号），
  或 `restricted`（受限允许清单，按角色与用户取并集，空清单无人获准；未知值失败关闭）；
- `runtime_config_revision`：真正交付给受控运行时的配置修订。存量行升级时回填为当前
  `version`，因此升级前已启用就绪的实例仍保持就绪；此后只有启用成功等真实运行时配置
  变更推进它，仅受众编辑只推进管理 `version` 与快照，不会让旧运行时报告失配，也不
  会重新注入秘密或重启实例；
- 两张独立允许清单关联表 `mcp_audience_roles` / `mcp_audience_users`：仅存服务与角色键/
  用户 ID，随服务/角色/用户删除级联清理；没有 deny 项、秘密、参数或可执行内容。
同时给 `mcp_service_versions` 增加 `audience_mode` 以便按版本重建受众模式。不改角色定义、
用户、设置、旧 MCP 墓碑、审计表或基座网关配置版本。降级只移除本迁移新增的列和表。

Revision ID: 0023
Revises: 0022
Create Date: 2026-12-30
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    service_columns = {col["name"] for col in inspector.get_columns("mcp_services")}
    if "audience_mode" not in service_columns:
        op.add_column(
            "mcp_services",
            sa.Column(
                "audience_mode",
                sa.String(length=24),
                nullable=False,
                server_default="all_active_users",
            ),
        )
    if "runtime_config_revision" not in service_columns:
        op.add_column(
            "mcp_services",
            sa.Column(
                "runtime_config_revision",
                sa.Integer(),
                nullable=False,
                server_default="0",
            ),
        )
    # Existing rows keep their current runtime-visible configuration revision:
    # every pre-07 management version was also the runtime config revision.
    op.get_bind().execute(
        sa.text(
            "UPDATE mcp_services SET runtime_config_revision = version "
            "WHERE runtime_config_revision = 0"
        )
    )
    version_columns = {col["name"] for col in inspector.get_columns("mcp_service_versions")}
    if "audience_mode" not in version_columns:
        op.add_column(
            "mcp_service_versions",
            sa.Column(
                "audience_mode",
                sa.String(length=24),
                nullable=False,
                server_default="all_active_users",
            ),
        )
    tables = set(inspector.get_table_names())
    if "mcp_audience_roles" not in tables:
        op.create_table(
            "mcp_audience_roles",
            sa.Column("service_id", sa.String(length=64), primary_key=True),
            sa.Column("role_key", sa.String(length=32), primary_key=True),
            sa.Column("created_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
            sa.ForeignKeyConstraint(
                ["service_id"],
                ["mcp_services.id"],
                ondelete="CASCADE",
                name="fk_mcp_audience_roles_service",
            ),
            sa.ForeignKeyConstraint(
                ["role_key"],
                ["admin_roles.key"],
                ondelete="CASCADE",
                name="fk_mcp_audience_roles_role",
            ),
        )
    if "mcp_audience_users" not in tables:
        op.create_table(
            "mcp_audience_users",
            sa.Column("service_id", sa.String(length=64), primary_key=True),
            sa.Column("user_id", sa.String(length=64), primary_key=True),
            sa.Column("created_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
            sa.ForeignKeyConstraint(
                ["service_id"],
                ["mcp_services.id"],
                ondelete="CASCADE",
                name="fk_mcp_audience_users_service",
            ),
            sa.ForeignKeyConstraint(
                ["user_id"],
                ["users.id"],
                ondelete="CASCADE",
                name="fk_mcp_audience_users_user",
            ),
        )


def downgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    tables = set(inspector.get_table_names())
    if "mcp_audience_users" in tables:
        op.drop_table("mcp_audience_users")
    if "mcp_audience_roles" in tables:
        op.drop_table("mcp_audience_roles")
    version_columns = {col["name"] for col in inspector.get_columns("mcp_service_versions")}
    with op.batch_alter_table("mcp_service_versions") as batch_op:
        if "audience_mode" in version_columns:
            batch_op.drop_column("audience_mode")
    service_columns = {col["name"] for col in inspector.get_columns("mcp_services")}
    with op.batch_alter_table("mcp_services") as batch_op:
        if "runtime_config_revision" in service_columns:
            batch_op.drop_column("runtime_config_revision")
        if "audience_mode" in service_columns:
            batch_op.drop_column("audience_mode")
