"""W6 ticket 71: migration 0004 adds the two report window covering indexes.

Ticket 71's index pass on the 1M-event baseline found the dashboard scans
reading the whole seven-day window from the table. The two indexes this
revision creates carry exactly the columns each report read, on both
dialects; the ticket receipt records the EXPLAIN before/after of every query
they serve.
"""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import text
from tests import dialect

from l04_repo.base import ALEMBIC_INI, current_revision

INDEXES = (
    "ix_gateway_usage_events_report_window",
    "ix_gateway_usage_events_window_money",
)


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


def test_0004_adds_the_two_report_indexes_and_downgrade_removes_them() -> None:
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0003")
        assert not set(INDEXES) & _index_names(engine)

        command.upgrade(config, "0004")
        assert current_revision(engine) == "0004"
        names = _index_names(engine)
        assert set(INDEXES) <= names
        # The window index leads with the column every report filters on, so a
        # window predicate is one range seek even when the report reads the rest
        # of the index for free.
        assert "ix_gateway_usage_events_started_at_ms" in names

        command.downgrade(config, "0003")
        assert current_revision(engine) == "0003"
        assert not set(INDEXES) & _index_names(engine)
