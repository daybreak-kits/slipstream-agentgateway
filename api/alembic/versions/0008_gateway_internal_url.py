"""0008 gateway internal access address on the settings row.

W10 ticket 02 lets operators pin the base URL platform backends dial for model
tests, playground runs and upstream model tests. Existing databases get an
empty value, which keeps the documented fallback chain: public access address,
then the deployment data_plane_base_url, then the adapter's local port.

Revision ID: 0008
Revises: 0007
Create Date: 2026-12-02
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "settings",
        sa.Column("gateway_internal_url", sa.String(length=512), nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_column("settings", "gateway_internal_url")
