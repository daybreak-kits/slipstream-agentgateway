"""0003 usage log model references are logical (W6 ticket 70).

Deleting an upstream model, a public model or a whole upstream removes its
usage history (ADR-033), but the W6 baseline measured that the database cascade
takes ~10 s for a model holding ~100k events (SQLite, FTS5 index included) -
well past the 2 s budget, so the cleanup now happens in a background job and
the delete request only removes configuration rows.

That split needs the two event columns to be *logical* references: a database
level ON DELETE CASCADE would do the very work the request must not wait for.
SQLite cannot drop a foreign key without rebuilding the table, and the event
table also carries the FTS5 index created by 0002, whose external-content table
and triggers are tied to the rebuilt table's rowids - so the SQLite path drops
the triggers and the FTS table, rebuilds the event table without the two
cascade references, then recreates the FTS table, the triggers and the backfill
exactly as 0002 made them. PostgreSQL only drops the two constraints; its GIN
trigram indexes are maintained by the database itself.

Revision ID: 0003
Revises: 0002
Create Date: 2026-11-27
"""

from __future__ import annotations

from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None

#: Same set as 0002.EVENT_TEXT_COLUMNS: the FTS table and its triggers must
#: cover exactly what log_query searches.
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

#: Naming convention used only to address the reflected (unnamed on SQLite)
#: foreign keys during the batch rebuild.
_FK_CONVENTION = {
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
}
_PUBLIC_MODEL_FK = "fk_gateway_usage_events_public_model_id_public_models"
_UPSTREAM_MODEL_FK = "fk_gateway_usage_events_upstream_model_id_upstream_models"


def _sqlite_drop_event_fts() -> None:
    for name in (
        "gateway_usage_events_fts_ai",
        "gateway_usage_events_fts_ad",
        "gateway_usage_events_fts_au",
    ):
        op.execute(f"DROP TRIGGER IF EXISTS {name}")
    op.execute(f"DROP TABLE IF EXISTS {EVENT_FTS_TABLE}")


def _sqlite_create_event_fts() -> None:
    columns = ",\n    ".join(EVENT_TEXT_COLUMNS)
    old_values = ", ".join(f"old.{name}" for name in EVENT_TEXT_COLUMNS)
    new_values = ", ".join(f"new.{name}" for name in EVENT_TEXT_COLUMNS)
    op.execute(
        f"CREATE VIRTUAL TABLE {EVENT_FTS_TABLE} USING fts5(\n"
        f"    {columns},\n"
        "    content='gateway_usage_events',\n"
        "    content_rowid='rowid',\n"
        "    tokenize='trigram'\n"
        ")"
    )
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
        f"INSERT INTO {EVENT_FTS_TABLE}(rowid, {columns}) "
        f"SELECT rowid, {columns} FROM gateway_usage_events"
    )


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "sqlite":
        _sqlite_drop_event_fts()
        with op.batch_alter_table(
            "gateway_usage_events", naming_convention=_FK_CONVENTION, recreate="always"
        ) as batch_op:
            batch_op.drop_constraint(_PUBLIC_MODEL_FK, type_="foreignkey")
            batch_op.drop_constraint(_UPSTREAM_MODEL_FK, type_="foreignkey")
        _sqlite_create_event_fts()
        return
    op.drop_constraint(
        "gateway_usage_events_public_model_id_fkey",
        "gateway_usage_events",
        type_="foreignkey",
    )
    op.drop_constraint(
        "gateway_usage_events_upstream_model_id_fkey",
        "gateway_usage_events",
        type_="foreignkey",
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "sqlite":
        _sqlite_drop_event_fts()
        with op.batch_alter_table(
            "gateway_usage_events", naming_convention=_FK_CONVENTION, recreate="always"
        ) as batch_op:
            batch_op.create_foreign_key(
                _PUBLIC_MODEL_FK, "public_models", ["public_model_id"], ["id"], ondelete="CASCADE"
            )
            batch_op.create_foreign_key(
                _UPSTREAM_MODEL_FK,
                "upstream_models",
                ["upstream_model_id"],
                ["id"],
                ondelete="CASCADE",
            )
        _sqlite_create_event_fts()
        return
    op.create_foreign_key(
        "gateway_usage_events_public_model_id_fkey",
        "gateway_usage_events",
        "public_models",
        ["public_model_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_foreign_key(
        "gateway_usage_events_upstream_model_id_fkey",
        "gateway_usage_events",
        "upstream_models",
        ["upstream_model_id"],
        ["id"],
        ondelete="CASCADE",
    )
