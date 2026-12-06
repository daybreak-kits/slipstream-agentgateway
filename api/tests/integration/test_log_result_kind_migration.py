"""W13 ticket 101: migration 0012 adds gateway_usage_events.result_kind.

ADR-053 keeps the classification on the log event row: ingestion writes it,
one backfill run fills the history, and the log list filters on the stored
value (the attempt rows have a retention period, and the filter has to run
before paging). The index leads with the class because every filtered read is
equality on the class followed by the started_at ordering.

The column is NOT NULL with a server default, so rows that predate the
migration read back as the empty string: history stays "not classified"
until the backfill script runs, and no row breaks on the way there.
"""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import MetaData, Table, inspect, text
from tests import dialect

from l04_repo.base import ALEMBIC_INI, current_revision, head_revision

TABLE = "gateway_usage_events"
COLUMN = "result_kind"
INDEX = "ix_gateway_usage_events_result_started"


def _alembic_config(engine) -> Config:
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    config.attributes["sqlalchemy_url"] = engine.url.render_as_string(hide_password=False)
    return config


def _index_names(engine) -> set[str]:
    with engine.connect() as connection:
        if engine.dialect.name == "sqlite":
            rows = connection.execute(text("PRAGMA index_list(gateway_usage_events)"))
            return {row[1] for row in rows}
        rows = connection.execute(
            text("SELECT indexname FROM pg_indexes WHERE tablename = 'gateway_usage_events'")
        )
        return {row[0] for row in rows}


def _column_names(engine) -> set[str]:
    with engine.connect() as connection:
        if engine.dialect.name == "sqlite":
            rows = connection.execute(text("PRAGMA table_info(gateway_usage_events)"))
            return {row[1] for row in rows}
        rows = connection.execute(
            text(
                "SELECT column_name FROM information_schema.columns "
                "WHERE table_name = 'gateway_usage_events'"
            )
        )
        return {row[0] for row in rows}


def _insert_legacy_row(engine, event_id: str) -> None:
    """Insert a pre-0012 row: every NOT NULL column gets a value."""
    table = Table(TABLE, MetaData(), autoload_with=engine)
    values: dict[str, object] = {}
    for column in table.columns:
        if column.nullable:
            continue
        python_type = column.type.python_type
        if column.primary_key:
            values[column.name] = event_id
        elif python_type is bool:
            values[column.name] = False
        elif python_type is int:
            values[column.name] = 0
        else:
            values[column.name] = ""
    with engine.begin() as connection:
        connection.execute(table.insert().values(**values))


def test_0012_adds_the_result_kind_column_and_index_and_downgrade_removes_them() -> None:
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0011")
        assert COLUMN not in _column_names(engine)
        assert INDEX not in _index_names(engine)
        _insert_legacy_row(engine, "legacy-ev")

        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        assert COLUMN in _column_names(engine)
        assert INDEX in _index_names(engine)
        # The row that predates the migration reads back as the empty string,
        # not NULL: history waits for the backfill script instead of breaking.
        with engine.connect() as connection:
            value = connection.execute(
                text("SELECT result_kind FROM gateway_usage_events WHERE event_id = 'legacy-ev'")
            ).scalar_one()
        assert value == ""
        columns = {c["name"]: c for c in inspect(engine).get_columns(TABLE)}
        assert columns[COLUMN]["nullable"] is False

        command.downgrade(config, "0011")
        assert current_revision(engine) == "0011"
        assert COLUMN not in _column_names(engine)
        assert INDEX not in _index_names(engine)
