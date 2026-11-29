"""0006 auth-failure audit columns on gateway usage events.

AG writes a request_logs row for client-key authentication failures (401,
plain-text "api key authentication failure"), but those rows have no model,
key or user and were indistinguishable from ordinary usage failures. The
console needs a dedicated auth-failure audit stream; this migration marks the
historical rows and adds the request-source columns the adapter now normalizes.

Revision ID: 0006
Revises: 0005
Create Date: 2026-11-29
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "gateway_usage_events",
        sa.Column("is_auth_failure", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column(
        "gateway_usage_events",
        sa.Column("source_addr", sa.String(length=64), nullable=False, server_default=""),
    )
    op.add_column(
        "gateway_usage_events",
        sa.Column("http_path", sa.String(length=255), nullable=False, server_default=""),
    )
    op.add_column(
        "gateway_usage_events",
        sa.Column("http_method", sa.String(length=16), nullable=False, server_default=""),
    )
    op.add_column(
        "gateway_usage_events",
        sa.Column("user_agent_name", sa.String(length=255), nullable=False, server_default=""),
    )
    op.create_index(
        "ix_gateway_usage_events_auth_started",
        "gateway_usage_events",
        ["is_auth_failure", "started_at_ms"],
        unique=False,
    )
    op.execute(
        sa.text(
            "UPDATE gateway_usage_events SET is_auth_failure = TRUE "
            "WHERE http_status = 401 AND api_key_id IS NULL "
            "AND error LIKE 'api key authentication failure:%'"
        )
    )


def downgrade() -> None:
    op.drop_index("ix_gateway_usage_events_auth_started", table_name="gateway_usage_events")
    op.drop_column("gateway_usage_events", "user_agent_name")
    op.drop_column("gateway_usage_events", "http_method")
    op.drop_column("gateway_usage_events", "http_path")
    op.drop_column("gateway_usage_events", "source_addr")
    op.drop_column("gateway_usage_events", "is_auth_failure")
