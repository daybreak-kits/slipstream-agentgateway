"""W10 ticket 47 丙-4: the pull replays events the gateway wrote behind the cursor.

Research R05-006: the composite cursor only reads forward, so a data-plane
restart that rebuilds its log (ids restart, clock can sit behind the saved
position) used to make every new event unreadable. The adapter re-anchors such a
cursor; this test drives the real `pull_once` path to prove the events land in
`gateway_usage_events` instead of being skipped.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

from sqlalchemy import select

from l03_adapters.agentgateway.adapter import AgentgatewayAdapter
from l03_adapters.agentgateway.usage import EXPECTED_REQUEST_LOG_COLUMNS
from l04_repo.orm import GatewayUsageEventORM
from l04_repo.repository import JOB_USAGE_PULL, get_job
from l05_service.usage_pull import pull_once


def _open_log(path: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(path)
    connection.row_factory = sqlite3.Row
    columns = ", ".join('"' + name + '" TEXT' for name in sorted(EXPECTED_REQUEST_LOG_COLUMNS))
    connection.execute("CREATE TABLE request_logs (" + columns + ")")
    connection.commit()
    return connection


def _insert(connection: sqlite3.Connection, event_id: str, started_at: str) -> None:
    connection.execute(
        "INSERT INTO request_logs (id, started_at, http_status, input_tokens, output_tokens, "
        "total_tokens) VALUES (?, ?, ?, ?, ?, ?)",
        (event_id, started_at, "200", "10", "5", "15"),
    )
    connection.commit()


def test_a_rebuilt_log_is_pulled_again_instead_of_being_skipped(
    engine_and_sessionmaker, tmp_path: Path
) -> None:
    _engine, factory = engine_and_sessionmaker
    db_path = tmp_path / "ag-data.db"
    connection = _open_log(db_path)
    _insert(connection, "7", "2026-03-01T10:00:00Z")
    _insert(connection, "8", "2026-03-01T10:00:01Z")
    adapter = AgentgatewayAdapter(
        config_dir=str(tmp_path / "cfg"), ag_db_path=str(db_path), ag_binary=""
    )

    with factory() as session:
        assert pull_once(session, adapter) == 2
        session.commit()
        first_cursor = get_job(session, JOB_USAGE_PULL).cursor
    assert first_cursor == "2026-03-01T10:00:01Z|8"

    # The gateway restarted with a rebuilt store: ids restart and its clock is
    # behind the saved cursor, so the old read skipped everything.
    connection.execute("DELETE FROM request_logs")
    _insert(connection, "1", "2026-03-01T09:58:00Z")

    with factory() as session:
        added = pull_once(session, adapter)
        session.commit()
        event_ids = set(session.scalars(select(GatewayUsageEventORM.event_id)).all())
        advanced = get_job(session, JOB_USAGE_PULL).cursor
    assert added == 1, "the post-restart event must be ingested, not skipped"
    assert event_ids == {"7", "8", "1"}
    assert advanced == "2026-03-01T09:58:00Z|1"
