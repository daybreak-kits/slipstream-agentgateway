"""0013 幂等键表（票 172，ADR-033 修订注记）.

维护者 2026-12-14 裁定：充值、退款、调账、重置密钥四类非幂等写必须带幂等键，
重复提交返回第一次的结果，不能重复记账。ADR-033 原来写的「不建接口幂等键表，
重复提交由唯一约束拦下」按这一裁定改判，本迁移建那张表。

表只存一次写的结果存根：按（操作者，键）唯一，24 小时后过期。过期的行在下一
次写入时顺手删掉，所以表的规模由 24 小时内的写量封顶，不需要后台任务。

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-15
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None

TABLE = "idempotency_keys"
TTL_INDEX = "ix_idempotency_keys_expires"


def upgrade() -> None:
    op.create_table(
        TABLE,
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column(
            "actor_id",
            sa.String(length=64),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("key", sa.String(length=128), nullable=False),
        sa.Column("operation", sa.String(length=64), nullable=False),
        sa.Column("fingerprint", sa.String(length=64), nullable=False),
        sa.Column("response_json", sa.Text(), nullable=False, server_default=sa.text("''")),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False, server_default=sa.text("0")),
        sa.Column("expires_at_ms", sa.BigInteger(), nullable=False, server_default=sa.text("0")),
        sa.UniqueConstraint("actor_id", "key", name="uq_idempotency_keys_actor_key"),
    )
    op.create_index(TTL_INDEX, TABLE, ["expires_at_ms"])


def downgrade() -> None:
    op.drop_index(TTL_INDEX, table_name=TABLE)
    op.drop_table(TABLE)
