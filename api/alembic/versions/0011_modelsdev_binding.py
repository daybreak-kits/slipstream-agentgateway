"""0011 upstream model manual models.dev binding.

models.dev 的条目名不一定和上游模型名对得上（供应商常给标准模型名加前后缀），
精确/大小写/去 vendor 前缀三阶段匹配会落空。操作员可以在快照里自己搜到正确
条目并绑定，绑定之后每次兑入都按这一条来，而不是继续按名字猜。

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-05
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "upstream_models",
        sa.Column(
            "modelsdev_provider",
            sa.String(length=64),
            nullable=False,
            server_default=sa.text("''"),
        ),
    )
    op.add_column(
        "upstream_models",
        sa.Column(
            "modelsdev_model",
            sa.String(length=255),
            nullable=False,
            server_default=sa.text("''"),
        ),
    )


def downgrade() -> None:
    op.drop_column("upstream_models", "modelsdev_model")
    op.drop_column("upstream_models", "modelsdev_provider")
