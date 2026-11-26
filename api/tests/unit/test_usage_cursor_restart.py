"""W10 ticket 47 丙-4: the usage cursor when the data plane restarts and wipes its log.

Research R05-006 (static inference, never triggered in the P0 experiments): the
reader walks `request_logs` strictly after the composite cursor (started_at, id).
When the gateway restarts with a rebuilt store, its ids restart from 1 and its
timestamps can sit behind the position the control plane saved, so a naive
`started_at > cursor` read skips those new rows forever. These tests pin the
skip and the guard that replays a log which no longer reaches the cursor.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

from l03_adapters.agentgateway.usage import EXPECTED_REQUEST_LOG_COLUMNS, fetch_events
from l03_adapters.spi import UsageCursor, UsagePage


def _open_log(path: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(path)
    connection.row_factory = sqlite3.Row
    columns = ", ".join('"' + name + '" TEXT' for name in sorted(EXPECTED_REQUEST_LOG_COLUMNS))
    connection.execute("CREATE TABLE request_logs (" + columns + ")")
    connection.commit()
    return connection


def _insert(connection: sqlite3.Connection, event_id: str, started_at: str) -> None:
    connection.execute(
        "INSERT INTO request_logs (id, started_at, http_status) VALUES (?, ?, ?)",
        (event_id, started_at, "200"),
    )
    connection.commit()


def _ids(page: UsagePage) -> list[str]:
    return [event.event_id for event in page.events]


def test_a_log_that_went_backwards_is_replayed_from_the_start(tmp_path: Path) -> None:
    """R05-006: after a restart+wipe, every new row can sit behind the saved cursor."""
    connection = _open_log(tmp_path / "ag.db")
    _insert(connection, "7", "2026-03-01T10:00:00Z")
    _insert(connection, "8", "2026-03-01T10:00:01Z")
    first = fetch_events(connection, None)
    assert _ids(first) == ["7", "8"]
    cursor = first.next_cursor
    assert cursor is not None

    # The gateway restarted with a fresh store: ids restart and the clock is behind.
    connection.execute("DELETE FROM request_logs")
    _insert(connection, "1", "2026-03-01T09:58:00Z")
    _insert(connection, "2", "2026-03-01T09:59:00Z")

    page = fetch_events(connection, cursor)
    assert _ids(page) == ["1", "2"], "rows written after the wipe must not be skipped"
    assert page.next_cursor is not None


def test_a_restarted_id_at_the_cursor_second_is_not_skipped(tmp_path: Path) -> None:
    """Same second, smaller id: `id > cursor_id` alone drops the row forever."""
    connection = _open_log(tmp_path / "ag.db")
    _insert(connection, "7", "2026-03-01T10:00:00Z")
    _insert(connection, "8", "2026-03-01T10:00:01Z")
    cursor = fetch_events(connection, None).next_cursor
    assert cursor is not None

    connection.execute("DELETE FROM request_logs")
    _insert(connection, "1", "2026-03-01T10:00:01Z")

    page = fetch_events(connection, cursor)
    assert _ids(page) == ["1"], "a restarted id at the cursor second is still new"


def test_a_normal_incremental_read_starts_after_the_cursor(tmp_path: Path) -> None:
    connection = _open_log(tmp_path / "ag.db")
    _insert(connection, "10", "2026-03-01T10:00:00Z")
    _insert(connection, "11", "2026-03-01T10:00:05Z")
    first = fetch_events(connection, None, limit=1)
    assert _ids(first) == ["10"]
    cursor = first.next_cursor
    assert cursor is not None

    _insert(connection, "12", "2026-03-01T10:00:09Z")
    page = fetch_events(connection, cursor)
    assert _ids(page) == ["11", "12"]


def test_an_empty_log_keeps_the_cursor(tmp_path: Path) -> None:
    connection = _open_log(tmp_path / "ag.db")
    cursor = UsageCursor(value="2026-03-01T10:00:00Z|5")
    page = fetch_events(connection, cursor)
    assert page.events == ()
    assert page.next_cursor == cursor


def test_a_log_parked_on_the_cursor_does_not_replay(tmp_path: Path) -> None:
    """The newest row being the cursor row is the normal idle state, not a reset."""
    connection = _open_log(tmp_path / "ag.db")
    _insert(connection, "5", "2026-03-01T10:00:00Z")
    cursor = UsageCursor(value="2026-03-01T10:00:00Z|5")
    page = fetch_events(connection, cursor)
    assert page.events == ()
    assert page.next_cursor == cursor
