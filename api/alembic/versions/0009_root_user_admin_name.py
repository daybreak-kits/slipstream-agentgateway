"""0009 root user display name: D -> Admin.

The root account's login name has always been `admin`; only the display name
changes. Update exactly the root row (no parent); a non-root user that happens
to be called `D` is left untouched, so the tree never gains a second root.

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-03
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        sa.text("UPDATE users SET name = 'Admin' WHERE name = 'D' AND parent_user_id IS NULL")
    )


def downgrade() -> None:
    op.execute(
        sa.text("UPDATE users SET name = 'D' WHERE name = 'Admin' AND parent_user_id IS NULL")
    )
