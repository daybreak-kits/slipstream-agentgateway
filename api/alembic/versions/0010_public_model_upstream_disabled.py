"""0010 public model follows its upstream model's enabled state.

关闭上游模型时，它的直连公开模型（auto_generated、名字为 <上游>/<模型>、且
只有一个成员指向该模型）要一起关闭，避免「控制台显示启用、下发配置里被静默
丢弃」。disabled_by_upstream 记住这次关闭是连带写下的，上游模型重新启用时只
恢复这一类，操作员手动关闭的保持关闭。

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-03
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "public_models",
        sa.Column(
            "disabled_by_upstream",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
    )


def downgrade() -> None:
    op.drop_column("public_models", "disabled_by_upstream")
