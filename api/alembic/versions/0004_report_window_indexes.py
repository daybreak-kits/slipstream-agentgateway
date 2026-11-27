"""0004 report window indexes: two covering indexes for the dashboard scans.

W6 ticket 71 measured the dashboard on the 1M-event baseline: every card read
the same seven-day window by table scan (233k rows, ~5 µs/row) and the
quantile blocks sorted that window once per calibre, which is why one overview
request took ~20 s and the four-card burst ~25 s. Ticket 71 folded the repeated
scans into one aggregate plus one sort per column; this revision gives those
scans an index that carries every column they read, so the window is read from
the index and needs no table lookup:

* `ix_gateway_usage_events_report_window` - the counters aggregate (requests,
  tokens, cache sums, http_status), the latency quantile sorts on duration_ms /
  time_to_first_token_ms, the heatmap token matrix and the per-minute
  active_minutes/peaks scan. Before: ~1.2 s table scan per pass (5 ranked
  passes + 4 COUNTs on the overview). After: ~50 ms aggregate, ~115 ms sort.
* `ix_gateway_usage_events_window_money` - prices.margin_report's two
  per-currency GROUP BY sums and aggregates._active_currencies' DISTINCT reads
  (fx_missing). Before: ~1.2 s per money scan, ~2.5 s for the currency
  DISTINCT pair. After: ~48 ms / ~40 ms.

Both are plain b-tree indexes with the same definition on SQLite and
PostgreSQL, so the revision has no dialect-specific DDL beyond the guard. They
cost ~62 MB and ~41 MB on the 1M-event baseline (1110 MB -> 1213 MB); the wide
timeseries index that would have covered the grouped series was measured at
+255 MB for a 3x win and is deliberately NOT here - the report cache absorbs
that cold path instead.

Revision ID: 0004
Revises: 0003
Create Date: 2026-11-27
"""

from __future__ import annotations

from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None

#: (name, table, columns, which read it serves). Keep in step with the
#: declarations in l04_repo.orm.GatewayUsageEventORM.__table_args__.
REPORT_INDEXES: tuple[tuple[str, str, tuple[str, ...], str], ...] = (
    (
        "ix_gateway_usage_events_report_window",
        "gateway_usage_events",
        (
            "started_at_ms",
            "input_tokens",
            "output_tokens",
            "cache_read_tokens",
            "cache_write_tokens",
            "http_status",
            "duration_ms",
            "time_to_first_token_ms",
        ),
        "报表窗口覆盖索引：overview 的计数聚合与延迟分位排序、latency 的两个分位块、"
        "heatmap 的令牌矩阵、timeseries 的分钟峰值/活跃分钟扫描。",
    ),
    (
        "ix_gateway_usage_events_window_money",
        "gateway_usage_events",
        (
            "started_at_ms",
            "charge_currency",
            "charge_amount_micro",
            "charge_status",
            "cost_currency",
            "cost_amount_micro",
            "cost_status",
        ),
        "金额覆盖索引：prices.margin_report 的按币种两个求和、aggregates._active_currencies "
        "的两个 DISTINCT（fx_missing 判定），以及 overview 金额卡。",
    ),
)


def _create_report_indexes() -> None:
    for name, table, columns, _serves in REPORT_INDEXES:
        op.create_index(name, table, list(columns))


def _drop_report_indexes() -> None:
    for name, table, _columns, _serves in REPORT_INDEXES:
        op.drop_index(name, table_name=table)


def upgrade() -> None:
    bind = op.get_bind()
    dialect = bind.dialect.name
    if dialect not in ("sqlite", "postgresql"):
        raise RuntimeError(f"报表窗口索引不支持数据库方言：{dialect}")
    _create_report_indexes()


def downgrade() -> None:
    bind = op.get_bind()
    dialect = bind.dialect.name
    if dialect not in ("sqlite", "postgresql"):
        raise RuntimeError(f"报表窗口索引不支持数据库方言：{dialect}")
    _drop_report_indexes()
