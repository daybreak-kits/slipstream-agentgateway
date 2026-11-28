"""0005 configurable periodic job interval.

The usage-pull and cooldown-rerender jobs share one interval. Move it from an
environment-only value (60 s) onto the settings row so operators can tune it
from 运营设置 (default 10 s, range 5-300 s). Existing databases start at 10 s.

Revision ID: 0005
Revises: 0004
Create Date: 2026-11-28
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "settings",
        sa.Column("job_interval_seconds", sa.Integer(), nullable=False, server_default="10"),
    )


def downgrade() -> None:
    op.drop_column("settings", "job_interval_seconds")
