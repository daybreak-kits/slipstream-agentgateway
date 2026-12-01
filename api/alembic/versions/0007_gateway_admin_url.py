"""0007 management API dial address on the settings row.

W10 ticket 01 separates the management API bind address (a deployment fact,
SLIPSTREAM_AG_ADMIN_ADDR) from the address the control plane dials. Operators
may set the dial base URL in 运营设置; existing databases get an empty value,
which means "use the deployment address, then a concrete bind address, then
127.0.0.1:15000".

Revision ID: 0007
Revises: 0006
Create Date: 2026-12-02
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "settings",
        sa.Column("gateway_admin_url", sa.String(length=512), nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_column("settings", "gateway_admin_url")
