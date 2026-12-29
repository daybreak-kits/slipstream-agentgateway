"""0020 add independent managed MCP service drafts and version snapshots (ticket 03).

受管 MCP 服务从 settings.mcp_json / 策略批次 / 基座网关配置中独立出来：新表只存
来源引用、受批来源模板校验后的非敏感参数、期望启停状态（新登记默认 disabled）、
乐观锁版本与操作者。没有 cmd/args/env/secret 列；秘密绑定留给 ticket 04 的独立
加密表。降级会删除两张新表及其数据（不触碰 settings、策略或历史配置版本）。

Revision ID: 0020
Revises: 0019
Create Date: 2026-12-29
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Legacy data-migration tests (0018/0019) rewind only alembic_version and replay
    # up to their own revision while newer tables already exist. Keep this DDL
    # additive/idempotent so that such version replay does not fail on existing tables.
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    if "mcp_services" not in existing:
        op.create_table(
            "mcp_services",
            sa.Column("id", sa.String(length=64), primary_key=True),
            sa.Column("name", sa.String(length=255), nullable=False),
            sa.Column("description", sa.Text(), nullable=False, server_default=""),
            sa.Column("source_id", sa.String(length=128), nullable=False),
            sa.Column("source_version", sa.String(length=128), nullable=False),
            sa.Column("params_json", sa.Text(), nullable=False, server_default="{}"),
            sa.Column(
                "desired_state", sa.String(length=16), nullable=False, server_default="disabled"
            ),
            sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("created_by", sa.String(length=128), nullable=False, server_default=""),
            sa.Column("updated_by", sa.String(length=128), nullable=False, server_default=""),
            sa.Column("created_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
            sa.Column("updated_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
            sa.UniqueConstraint("name", name="uq_mcp_services_name"),
        )
    if "mcp_service_versions" not in existing:
        op.create_table(
            "mcp_service_versions",
            sa.Column("id", sa.String(length=64), primary_key=True),
            sa.Column(
                "service_id",
                sa.String(length=64),
                sa.ForeignKey("mcp_services.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("version", sa.Integer(), nullable=False),
            sa.Column("name", sa.String(length=255), nullable=False),
            sa.Column("description", sa.Text(), nullable=False, server_default=""),
            sa.Column("source_id", sa.String(length=128), nullable=False),
            sa.Column("source_version", sa.String(length=128), nullable=False),
            sa.Column("params_json", sa.Text(), nullable=False, server_default="{}"),
            sa.Column(
                "desired_state", sa.String(length=16), nullable=False, server_default="disabled"
            ),
            sa.Column("changed_by", sa.String(length=128), nullable=False, server_default=""),
            sa.Column("created_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
            sa.UniqueConstraint(
                "service_id", "version", name="uq_mcp_service_versions_service_version"
            ),
        )
    indexes = {
        item["name"] for item in sa.inspect(op.get_bind()).get_indexes("mcp_service_versions")
    }
    if "ix_mcp_service_versions_service_id" not in indexes:
        op.create_index(
            "ix_mcp_service_versions_service_id", "mcp_service_versions", ["service_id"]
        )


def downgrade() -> None:
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    if "mcp_service_versions" in existing:
        indexes = {
            item["name"] for item in sa.inspect(op.get_bind()).get_indexes("mcp_service_versions")
        }
        if "ix_mcp_service_versions_service_id" in indexes:
            op.drop_index("ix_mcp_service_versions_service_id", table_name="mcp_service_versions")
        op.drop_table("mcp_service_versions")
    if "mcp_services" in existing:
        op.drop_table("mcp_services")
