"""0012 log result classification (ADR-053).

一次请求为什么失败，按根因只有一个答案：超时、客户端断开、上游错误。日志事件表
加一列 result_kind 存下这个分类：入库时按 l05_service.log_result 的规则算好，
历史行由 api/scripts/backfill_log_result_kind.py 回填一次。查询侧只按存好的值筛，
不在查询时现算（请求尝试记录有保留期，且筛选要排在分页前面）。

索引与迁移 0004 的报告索引同一个理由：筛选是分类等值、排序是时间，所以分类在前
时间在后，一次筛选就是一段区间 seek，而不是扫整个时间窗。

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-06
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None

#: 结果分类 + 时间；与 l04_repo.orm 的同名声明必须一致。
RESULT_INDEX = "ix_gateway_usage_events_result_started"


def upgrade() -> None:
    op.add_column(
        "gateway_usage_events",
        sa.Column(
            "result_kind",
            sa.String(length=16),
            nullable=False,
            server_default=sa.text("''"),
        ),
    )
    op.create_index(RESULT_INDEX, "gateway_usage_events", ["result_kind", "started_at_ms"])


def downgrade() -> None:
    op.drop_index(RESULT_INDEX, table_name="gateway_usage_events")
    op.drop_column("gateway_usage_events", "result_kind")
