"""0017 persist equal-priority member slot order.

四模式策略值随槽位对换后，同 priority 的成员还需保留提交时的相对顺序。原表只有
(priority, id)，随机 id 会把同层成员的显示位置排回旧序。新增 position 为主排序
之后的显式槽位序；迁移把既有行按它们原本的 (priority, id) 顺序回填，不改变旧
配置的语义或呈现。

Revision ID: 0017
Revises: 0016
Create Date: 2026-12-29
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "model_targets",
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
    )
    bind = op.get_bind()
    targets = sa.table(
        "model_targets",
        sa.column("id", sa.String),
        sa.column("public_model_id", sa.String),
        sa.column("priority", sa.Integer),
        sa.column("position", sa.Integer),
    )
    rows = bind.execute(
        sa.select(targets.c.id, targets.c.public_model_id)
        .order_by(targets.c.public_model_id, targets.c.priority, targets.c.id)
    ).all()
    slot = 0
    previous_public = None
    for row in rows:
        if row.public_model_id != previous_public:
            previous_public = row.public_model_id
            slot = 0
        bind.execute(targets.update().where(targets.c.id == row.id).values(position=slot))
        slot += 1


def downgrade() -> None:
    with op.batch_alter_table("model_targets") as batch_op:
        batch_op.drop_column("position")
