"""0026 add AG-hosted public MCPs and their explicitly exposed upstream tools.

Revision ID: 0026
Revises: 0025
Create Date: 2026-12-31
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0026"
down_revision = "0025"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Historical data-migration tests rewind alembic_version and replay forward;
    # do not recreate the active public exposure tables or indexes when present.
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    if {"mcp_publics", "mcp_public_tools"} <= existing:
        return
    op.create_table(
        "mcp_publics",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("name", sa.String(64), nullable=False),
        sa.Column("display_name", sa.String(128), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("created_by", sa.String(128), nullable=False, server_default=""),
        sa.Column("updated_by", sa.String(128), nullable=False, server_default=""),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("updated_at_ms", sa.BigInteger(), nullable=False, server_default="0"),
        sa.UniqueConstraint("name", name="uq_mcp_publics_name"),
        sa.CheckConstraint("version > 0", name="ck_mcp_publics_version"),
    )
    op.create_table(
        "mcp_public_tools",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column(
            "public_id",
            sa.String(64),
            sa.ForeignKey("mcp_publics.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "upstream_id",
            sa.String(64),
            sa.ForeignKey("mcp_upstreams.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("tool_name", sa.String(256), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
        sa.UniqueConstraint(
            "public_id", "upstream_id", "tool_name", name="uq_mcp_public_tools_member"
        ),
    )
    op.create_index("ix_mcp_public_tools_public_id", "mcp_public_tools", ["public_id"])
    op.create_index("ix_mcp_public_tools_upstream_id", "mcp_public_tools", ["upstream_id"])


def downgrade() -> None:
    op.drop_index("ix_mcp_public_tools_upstream_id", table_name="mcp_public_tools")
    op.drop_index("ix_mcp_public_tools_public_id", table_name="mcp_public_tools")
    op.drop_table("mcp_public_tools")
    op.drop_table("mcp_publics")
