"""SQLite engine helper: a fresh checkout has no .data_store/ yet."""

from __future__ import annotations

from pathlib import Path

from sqlalchemy import text

from l04_repo.base import SQLITE_BUSY_TIMEOUT_MS, make_engine


def test_sqlite_parent_dir_is_created(tmp_path: Path) -> None:
    db = tmp_path / "nested" / "store" / "slipstream.db"
    engine = make_engine("sqlite:///" + db.as_posix())
    try:
        with engine.connect() as conn:
            conn.execute(text("select 1"))
    finally:
        engine.dispose()
    assert db.parent.is_dir()
    assert db.exists()


def test_in_memory_sqlite_does_not_touch_the_filesystem() -> None:
    engine = make_engine("sqlite:///:memory:")
    try:
        with engine.connect() as conn:
            assert conn.execute(text("select 1")).scalar_one() == 1
    finally:
        engine.dispose()


def test_sqlite_connections_use_wal_and_a_35s_busy_wait(tmp_path: Path) -> None:
    """W10 ticket 47 丙-3: WAL and the 35s busy wait hold on every connection.

    The whole system keeps these on since the W2 baseline (a writer may wait for
    the gateway confirmation); the test pins them so a helper change is noticed.
    """
    db = tmp_path / "store" / "slipstream.db"
    engine = make_engine("sqlite:///" + db.as_posix())
    try:
        for _ in range(2):  # the pooled connection and a second one
            with engine.connect() as conn:
                mode = conn.execute(text("PRAGMA journal_mode")).scalar_one()
                assert str(mode).lower() == "wal"
                timeout = conn.execute(text("PRAGMA busy_timeout")).scalar_one()
                assert timeout == SQLITE_BUSY_TIMEOUT_MS == 35_000
                assert conn.execute(text("PRAGMA foreign_keys")).scalar_one() == 1
    finally:
        engine.dispose()
