"""0002 log full-text search: FTS5 on SQLite, pg_trgm + GIN on PostgreSQL.

Ticket 46 (search) and ticket 47 丙-2 (report indexes) share this revision. The
same logical objects on both dialects:

- SQLite: two external-content FTS5 tables over the usage event text columns and
  the raw attachment, with INSERT/UPDATE/DELETE triggers that keep the index in
  step with the source rows. The migration backfills rows that already exist.
- PostgreSQL: the built-in pg_trgm extension plus one GIN trigram index per
  searchable text column (and the attachment cast to text). GIN is maintained by
  the database itself, so no triggers exist here.

Creating pg_trgm needs privileges. When the migration account cannot create it,
the upgrade stops with a Chinese message that tells the operator to run
CREATE EXTENSION as a superuser first - it never silently skips the index and
leaves keyword search to fail at request time.

Revision ID: 0002
Revises: 0001
Create Date: 2026-11-26
"""

from __future__ import annotations

from alembic import op
from sqlalchemy.exc import DBAPIError

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

#: Event columns searched as continuous character fragments. Keep in step with
#: log_query.EVENT_SEARCH_COLUMNS: the SQLite FTS table and the PostgreSQL GIN
#: indexes must cover the same set.
EVENT_TEXT_COLUMNS = (
    "event_id",
    "requested_model",
    "public_model",
    "request_upstream_model",
    "upstream_model",
    "upstream_name",
    "api_key_id",
    "api_key_name",
    "error",
    "correlation_key",
)

EVENT_FTS_TABLE = "usage_event_fts"
PAYLOAD_FTS_TABLE = "usage_payload_fts"

#: Report-query indexes created by this same revision (W10 ticket 47 丙-2). They
#: share 0002 with the search index because ticket 46 and ticket 47 ship the
#: second migration together; the fourth element says which read each one serves
#: so a later ticket can tell whether it is still earning its write cost.
REPORT_INDEXES: tuple[tuple[str, str, tuple[str, ...], str], ...] = (
    (
        "ix_gateway_usage_events_charge_user_started",
        "gateway_usage_events",
        ("charge_user_id", "started_at_ms"),
        "我的花费：四路 GROUP BY 都按 started_at_ms 取窗口，作用域用户再按 charge_user_id "
        "取等式；复合索引让每个可见用户各做一次区间 seek，而不是扫整个窗口。",
    ),
)


def _create_report_indexes() -> None:
    for name, table, columns, _serves in REPORT_INDEXES:
        op.create_index(name, table, list(columns))


def _drop_report_indexes() -> None:
    for name, table, _columns, _serves in REPORT_INDEXES:
        op.drop_index(name, table_name=table)


_PG_EXTENSION_HINT = """\
PostgreSQL 上的使用日志全文检索需要 pg_trgm 扩展，但数据库迁移创建该扩展失败。
请先用具备创建扩展权限的账号（通常是超级用户）连到同一个数据库执行：

    CREATE EXTENSION IF NOT EXISTS pg_trgm;

然后重新运行数据库迁移（服务启动时会自动执行 alembic upgrade head）。
如果服务器上还没有这个扩展的文件，请先安装 postgresql-contrib（Debian/Ubuntu）
或对应发行版的 contrib 包，再执行上面的语句。
"""


def _sqlite_event_fts_ddl() -> str:
    columns = ",\n    ".join(EVENT_TEXT_COLUMNS)
    return (
        f"CREATE VIRTUAL TABLE {EVENT_FTS_TABLE} USING fts5(\n"
        f"    {columns},\n"
        "    content='gateway_usage_events',\n"
        "    content_rowid='rowid',\n"
        "    tokenize='trigram'\n"
        ")"
    )


#: JSON stored by SQLAlchemy's SQLite JSON type keeps non-ASCII as \uXXXX
#: escapes. Index the raw JSON *and* the decoded scalar values, so a Chinese
#: attachment matches the same way PostgreSQL's jsonb text does.
def _payload_search_text(source: str) -> str:
    return (
        f"{source}payload || ' ' || coalesce(("
        f"SELECT group_concat(value, ' ') FROM json_tree({source}payload) "
        "WHERE type NOT IN ('object', 'array')"
        "), '')"
    )


def _sqlite_payload_fts_ddl() -> str:
    return (
        f"CREATE VIRTUAL TABLE {PAYLOAD_FTS_TABLE} USING fts5(\n"
        "    event_id UNINDEXED,\n"
        "    payload,\n"
        "    content='usage_event_payloads',\n"
        "    content_rowid='rowid',\n"
        "    tokenize='trigram'\n"
        ")"
    )


def _sqlite_create_triggers() -> None:
    columns = ", ".join(EVENT_TEXT_COLUMNS)
    old_values = ", ".join(f"old.{name}" for name in EVENT_TEXT_COLUMNS)
    new_values = ", ".join(f"new.{name}" for name in EVENT_TEXT_COLUMNS)
    op.execute(
        f"""CREATE TRIGGER gateway_usage_events_fts_ai AFTER INSERT ON gateway_usage_events
        BEGIN
            INSERT INTO {EVENT_FTS_TABLE}(rowid, {columns})
            VALUES (new.rowid, {new_values});
        END"""
    )
    op.execute(
        f"""CREATE TRIGGER gateway_usage_events_fts_ad AFTER DELETE ON gateway_usage_events
        BEGIN
            INSERT INTO {EVENT_FTS_TABLE}({EVENT_FTS_TABLE}, rowid, {columns})
            VALUES ('delete', old.rowid, {old_values});
        END"""
    )
    op.execute(
        f"""CREATE TRIGGER gateway_usage_events_fts_au AFTER UPDATE ON gateway_usage_events
        BEGIN
            INSERT INTO {EVENT_FTS_TABLE}({EVENT_FTS_TABLE}, rowid, {columns})
            VALUES ('delete', old.rowid, {old_values});
            INSERT INTO {EVENT_FTS_TABLE}(rowid, {columns})
            VALUES (new.rowid, {new_values});
        END"""
    )
    op.execute(
        f"""CREATE TRIGGER usage_event_payloads_fts_ai AFTER INSERT ON usage_event_payloads
        BEGIN
            INSERT INTO {PAYLOAD_FTS_TABLE}(rowid, event_id, payload)
            VALUES (new.rowid, new.event_id, {_payload_search_text("new.")});
        END"""
    )
    op.execute(
        f"""CREATE TRIGGER usage_event_payloads_fts_ad AFTER DELETE ON usage_event_payloads
        BEGIN
            INSERT INTO {PAYLOAD_FTS_TABLE}({PAYLOAD_FTS_TABLE}, rowid, event_id, payload)
            VALUES ('delete', old.rowid, old.event_id, {_payload_search_text("old.")});
        END"""
    )
    op.execute(
        f"""CREATE TRIGGER usage_event_payloads_fts_au AFTER UPDATE ON usage_event_payloads
        BEGIN
            INSERT INTO {PAYLOAD_FTS_TABLE}({PAYLOAD_FTS_TABLE}, rowid, event_id, payload)
            VALUES ('delete', old.rowid, old.event_id, {_payload_search_text("old.")});
            INSERT INTO {PAYLOAD_FTS_TABLE}(rowid, event_id, payload)
            VALUES (new.rowid, new.event_id, {_payload_search_text("new.")});
        END"""
    )


def _sqlite_upgrade() -> None:
    try:
        op.execute(_sqlite_event_fts_ddl())
        op.execute(_sqlite_payload_fts_ddl())
    except DBAPIError as exc:  # pragma: no cover - depends on the SQLite build
        raise RuntimeError(
            "当前 SQLite 没有启用 FTS5，无法建立日志全文索引。请换用带 FTS5 的 "
            "Python/SQLite 构建（本项目自带的 api/.venv 已启用）。"
        ) from exc
    _sqlite_create_triggers()
    # Backfill: rows that already exist when the index is created.
    columns = ", ".join(EVENT_TEXT_COLUMNS)
    op.execute(
        f"INSERT INTO {EVENT_FTS_TABLE}(rowid, {columns}) "
        f"SELECT rowid, {columns} FROM gateway_usage_events"
    )
    payload_search = _payload_search_text("usage_event_payloads.")
    op.execute(
        f"INSERT INTO {PAYLOAD_FTS_TABLE}(rowid, event_id, payload) "
        f"SELECT rowid, event_id, {payload_search} "
        "FROM usage_event_payloads"
    )


def _sqlite_downgrade() -> None:
    for trigger in (
        "gateway_usage_events_fts_ai",
        "gateway_usage_events_fts_ad",
        "gateway_usage_events_fts_au",
        "usage_event_payloads_fts_ai",
        "usage_event_payloads_fts_ad",
        "usage_event_payloads_fts_au",
    ):
        op.execute(f"DROP TRIGGER IF EXISTS {trigger}")
    op.execute(f"DROP TABLE IF EXISTS {EVENT_FTS_TABLE}")
    op.execute(f"DROP TABLE IF EXISTS {PAYLOAD_FTS_TABLE}")


def _pg_ensure_trgm() -> None:
    try:
        op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    except DBAPIError as exc:
        raise RuntimeError(_PG_EXTENSION_HINT) from exc


def _pg_upgrade() -> None:
    _pg_ensure_trgm()
    for column in EVENT_TEXT_COLUMNS:
        op.execute(
            f"CREATE INDEX ix_gateway_usage_events_trgm_{column} "
            f"ON gateway_usage_events USING gin ({column} gin_trgm_ops)"
        )
    op.execute(
        "CREATE INDEX ix_usage_event_payloads_trgm_payload "
        "ON usage_event_payloads USING gin ((payload::text) gin_trgm_ops)"
    )


def _pg_downgrade() -> None:
    for column in EVENT_TEXT_COLUMNS:
        op.execute(f"DROP INDEX IF EXISTS ix_gateway_usage_events_trgm_{column}")
    op.execute("DROP INDEX IF EXISTS ix_usage_event_payloads_trgm_payload")


def upgrade() -> None:
    bind = op.get_bind()
    dialect = bind.dialect.name
    if dialect not in ("sqlite", "postgresql"):
        raise RuntimeError(f"日志全文检索不支持数据库方言：{dialect}")
    _create_report_indexes()
    if dialect == "sqlite":
        _sqlite_upgrade()
    else:
        _pg_upgrade()


def downgrade() -> None:
    bind = op.get_bind()
    dialect = bind.dialect.name
    if dialect not in ("sqlite", "postgresql"):
        raise RuntimeError(f"日志全文检索不支持数据库方言：{dialect}")
    _drop_report_indexes()
    if dialect == "sqlite":
        _sqlite_downgrade()
    else:
        _pg_downgrade()
