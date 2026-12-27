"""0015 连接密钥软删墓碑：名称唯一只约束非 deleted 行（审计 A05）.

删除密钥保留 id/user_id/name 供迟到用量归属与历史日志识别；被软删的行
不再占用每用户 50 把配额或默认序号，也可以被重签的同名密钥复用。

Revision ID: 0015
Revises: 0014
Create Date: 2026-12-28
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None

TABLE = "api_keys"
CONSTRAINT = "uq_api_keys_user_name"
LIVE_PREDICATE = sa.text("status != 'deleted'")


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "sqlite":
        with op.batch_alter_table(TABLE, recreate="always") as batch_op:
            batch_op.drop_constraint(CONSTRAINT, type_="unique")
    else:
        op.drop_constraint(CONSTRAINT, TABLE, type_="unique")
    op.create_index(
        CONSTRAINT,
        TABLE,
        ["user_id", "name"],
        unique=True,
        sqlite_where=LIVE_PREDICATE,
        postgresql_where=LIVE_PREDICATE,
    )


def downgrade() -> None:
    op.drop_index(CONSTRAINT, table_name=TABLE)
    bind = op.get_bind()
    if bind.dialect.name == "sqlite":
        with op.batch_alter_table(TABLE, recreate="always") as batch_op:
            batch_op.create_unique_constraint(CONSTRAINT, ["user_id", "name"])
    else:
        op.create_unique_constraint(CONSTRAINT, TABLE, ["user_id", "name"])
