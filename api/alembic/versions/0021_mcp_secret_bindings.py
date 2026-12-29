"""0021 add independent write-only encrypted MCP secret bindings (ticket 04).

秘密绑定独立于 mcp_services 与只追加版本快照：每行按草稿快照版本与来源模板声明的
槽位唯一，使用域隔离密钥与行上下文 AAD 的 AES-256-GCM 密文，另存完整强度不可逆
版本标识、每绑定乐观锁版本与操作者/时间。没有明文、可逆掩码、命令行或环境列。
复合外键指向 mcp_service_versions(service_id, version) 并随服务/快照级联清理。

Revision ID: 0021
Revises: 0020
Create Date: 2026-12-29
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Keep version-replay tests additive/idempotent when the table already exists.
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    if "mcp_secret_bindings" not in existing:
        op.create_table(
            "mcp_secret_bindings",
            sa.Column("id", sa.String(length=64), primary_key=True),
            sa.Column("service_id", sa.String(length=64), nullable=False),
            sa.Column("service_version", sa.Integer(), nullable=False),
            sa.Column("slot_key", sa.String(length=128), nullable=False),
            sa.Column("source_id", sa.String(length=128), nullable=False),
            sa.Column("source_version", sa.String(length=128), nullable=False),
            sa.Column("ciphertext", sa.Text(), nullable=False, server_default=""),
            sa.Column("crypto_version", sa.String(length=32), nullable=False, server_default="v1"),
            sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("version_id", sa.String(length=128), nullable=False, server_default=""),
            sa.Column("revoked_at_ms", sa.BigInteger(), nullable=True),
            sa.Column("created_by", sa.String(length=128), nullable=False, server_default=""),
            sa.Column("updated_by", sa.String(length=128), nullable=False, server_default=""),
            sa.Column("created_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
            sa.Column("updated_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
            sa.UniqueConstraint(
                "service_id",
                "service_version",
                "slot_key",
                name="uq_mcp_secret_bindings_service_version_slot",
            ),
            sa.ForeignKeyConstraint(
                ["service_id", "service_version"],
                ["mcp_service_versions.service_id", "mcp_service_versions.version"],
                ondelete="CASCADE",
                name="fk_mcp_secret_bindings_snapshot",
            ),
        )
    indexes = {
        item["name"] for item in sa.inspect(op.get_bind()).get_indexes("mcp_secret_bindings")
    }
    if "ix_mcp_secret_bindings_service_id" not in indexes:
        op.create_index("ix_mcp_secret_bindings_service_id", "mcp_secret_bindings", ["service_id"])


def downgrade() -> None:
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    if "mcp_secret_bindings" in existing:
        indexes = {
            item["name"] for item in sa.inspect(op.get_bind()).get_indexes("mcp_secret_bindings")
        }
        if "ix_mcp_secret_bindings_service_id" in indexes:
            op.drop_index("ix_mcp_secret_bindings_service_id", table_name="mcp_secret_bindings")
        op.drop_table("mcp_secret_bindings")
