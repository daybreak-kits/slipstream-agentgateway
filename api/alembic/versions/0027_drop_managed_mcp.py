"""0027 drop five retired self-hosted managed MCP tables.

AG now hosts public MCP routes; the only surviving MCP tables are the admin
upstream registry (mcp_upstreams) and public exposure map (mcp_publics/tools).
Downgrade recreates empty legacy tables for migration replay only; dropped
draft/binding rows cannot be restored by schema rollback.

Revision ID: 0027
Revises: 0026
Create Date: 2026-12-31
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None

LEGACY = (
    "mcp_audience_users",
    "mcp_audience_roles",
    "mcp_secret_bindings",
    "mcp_service_versions",
    "mcp_services",
)


def upgrade() -> None:
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    for table in LEGACY:
        if table in existing:
            op.drop_table(table)


def downgrade() -> None:
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    if "mcp_services" not in existing:
        op.create_table(
            "mcp_services",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("name", sa.String(255), nullable=False),
            sa.Column("description", sa.Text(), nullable=False, server_default=""),
            sa.Column("source_id", sa.String(128), nullable=False),
            sa.Column("source_version", sa.String(128), nullable=False),
            sa.Column("params_json", sa.Text(), nullable=False, server_default="{}"),
            sa.Column(
                "audience_mode", sa.String(24), nullable=False, server_default="all_active_users"
            ),
            sa.Column("runtime_config_revision", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("desired_state", sa.String(16), nullable=False, server_default="disabled"),
            sa.Column("cleanup_state", sa.String(24), nullable=False, server_default="none"),
            sa.Column("runtime_instance_ref", sa.String(128), nullable=False, server_default=""),
            sa.Column("runtime_generation", sa.String(64), nullable=False, server_default=""),
            sa.Column("binding_revision", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("lifecycle_token", sa.String(64), nullable=False, server_default=""),
            sa.Column(
                "lifecycle_started_at_ms", sa.BigInteger(), nullable=False, server_default="0"
            ),
            sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("created_by", sa.String(128), nullable=False, server_default=""),
            sa.Column("updated_by", sa.String(128), nullable=False, server_default=""),
            sa.Column("created_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
            sa.Column("updated_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
            sa.UniqueConstraint("name", name="uq_mcp_services_name"),
            sa.CheckConstraint(
                "audience_mode IN ('all_active_users', 'restricted')",
                name="ck_mcp_services_audience_mode_valid",
            ),
            sa.CheckConstraint("version >= 1", name="ck_mcp_services_version_positive"),
            sa.CheckConstraint(
                "binding_revision >= 0", name="ck_mcp_services_binding_revision_nonnegative"
            ),
            sa.CheckConstraint(
                "runtime_config_revision >= 0",
                name="ck_mcp_services_runtime_config_revision_nonnegative",
            ),
            sa.CheckConstraint(
                "lifecycle_started_at_ms >= 0",
                name="ck_mcp_services_lifecycle_started_at_ms_nonnegative",
            ),
            sa.CheckConstraint(
                "desired_state IN ('disabled', 'enabled')",
                name="ck_mcp_services_desired_state_valid",
            ),
            sa.CheckConstraint(
                "cleanup_state IN ('none', 'pending_recycle', 'pending_delete')",
                name="ck_mcp_services_cleanup_state_valid",
            ),
        )
    if "mcp_service_versions" not in existing:
        op.create_table(
            "mcp_service_versions",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column(
                "service_id",
                sa.String(64),
                sa.ForeignKey("mcp_services.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("version", sa.Integer(), nullable=False),
            sa.Column("name", sa.String(255), nullable=False),
            sa.Column("description", sa.Text(), nullable=False, server_default=""),
            sa.Column("source_id", sa.String(128), nullable=False),
            sa.Column("source_version", sa.String(128), nullable=False),
            sa.Column("params_json", sa.Text(), nullable=False, server_default="{}"),
            sa.Column("desired_state", sa.String(16), nullable=False, server_default="disabled"),
            sa.Column(
                "audience_mode", sa.String(24), nullable=False, server_default="all_active_users"
            ),
            sa.Column("changed_by", sa.String(128), nullable=False, server_default=""),
            sa.Column("created_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
            sa.UniqueConstraint(
                "service_id", "version", name="uq_mcp_service_versions_service_version"
            ),
            sa.CheckConstraint("version >= 1", name="ck_mcp_service_versions_version_positive"),
            sa.CheckConstraint(
                "desired_state IN ('disabled', 'enabled')",
                name="ck_mcp_service_versions_desired_state_valid",
            ),
            sa.CheckConstraint(
                "audience_mode IN ('all_active_users', 'restricted')",
                name="ck_mcp_service_versions_audience_mode_valid",
            ),
        )
        op.create_index(
            "ix_mcp_service_versions_service_id", "mcp_service_versions", ["service_id"]
        )
    if "mcp_secret_bindings" not in existing:
        op.create_table(
            "mcp_secret_bindings",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("service_id", sa.String(64), nullable=False),
            sa.Column("service_version", sa.Integer(), nullable=False),
            sa.Column("slot_key", sa.String(128), nullable=False),
            sa.Column("source_id", sa.String(128), nullable=False),
            sa.Column("source_version", sa.String(128), nullable=False),
            sa.Column("ciphertext", sa.Text(), nullable=False, server_default=""),
            sa.Column("crypto_version", sa.String(32), nullable=False, server_default="v1"),
            sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("version_id", sa.String(128), nullable=False, server_default=""),
            sa.Column("revoked_at_ms", sa.BigInteger(), nullable=True),
            sa.Column("created_by", sa.String(128), nullable=False, server_default=""),
            sa.Column("updated_by", sa.String(128), nullable=False, server_default=""),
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
        op.create_index("ix_mcp_secret_bindings_service_id", "mcp_secret_bindings", ["service_id"])
    if "mcp_audience_roles" not in existing:
        op.create_table(
            "mcp_audience_roles",
            sa.Column("service_id", sa.String(64), primary_key=True),
            sa.Column("role_key", sa.String(32), primary_key=True),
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
    if "mcp_audience_users" not in existing:
        op.create_table(
            "mcp_audience_users",
            sa.Column("service_id", sa.String(64), primary_key=True),
            sa.Column("user_id", sa.String(64), primary_key=True),
            sa.Column("created_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
            sa.ForeignKeyConstraint(
                ["service_id"],
                ["mcp_services.id"],
                ondelete="CASCADE",
                name="fk_mcp_audience_users_service",
            ),
            sa.ForeignKeyConstraint(
                ["user_id"], ["users.id"], ondelete="CASCADE", name="fk_mcp_audience_users_user"
            ),
        )
