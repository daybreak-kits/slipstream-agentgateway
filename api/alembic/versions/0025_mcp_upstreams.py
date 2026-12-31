"""0025 add the admin-configured MCP upstream registry.

Native HTTP and local stdio upstreams configured from the console use their
own table; deployment-approved mcp_services keep their existing lifecycle.
The internal upstream id is separate from the unique public service_name.

Revision ID: 0025
Revises: 0024
Create Date: 2026-12-31
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0025"
down_revision = "0024"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Earlier data-migration tests rewind only alembic_version and replay forward;
    # keep this table creation idempotent when the active registry already exists.
    if "mcp_upstreams" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "mcp_upstreams",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("service_name", sa.String(64), nullable=False),
        sa.Column("display_name", sa.String(128), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("transport", sa.String(16), nullable=False),
        sa.Column("config_json", sa.Text(), nullable=False, server_default="{}"),
        sa.Column("credentials_enc", sa.Text(), nullable=False, server_default=""),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column(
            "audience_mode", sa.String(24), nullable=False, server_default="all_active_users"
        ),
        sa.Column("audience_roles_json", sa.Text(), nullable=False, server_default="[]"),
        sa.Column("tools_json", sa.Text(), nullable=False, server_default="[]"),
        sa.Column("last_tested_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("last_error", sa.String(500), nullable=False, server_default=""),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("created_by", sa.String(128), nullable=False, server_default=""),
        sa.Column("updated_by", sa.String(128), nullable=False, server_default=""),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("updated_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
        sa.UniqueConstraint("service_name", name="uq_mcp_upstreams_service_name"),
        sa.CheckConstraint("transport IN ('http', 'stdio')", name="ck_mcp_upstreams_transport"),
        sa.CheckConstraint("version > 0", name="ck_mcp_upstreams_version"),
    )


def downgrade() -> None:
    op.drop_table("mcp_upstreams")
