"""Database-dialect switch for the test suite (W10 ticket 26, ticket 39).

Default (the variable is unset): the control-plane database is a throw-away
SQLite file inside the repo, migrated with the real Alembic chain
(l04_repo.base.init_db) exactly like production.

Set SLIPSTREAM_TEST_DATABASE_URL to a PostgreSQL *maintenance* connection
(postgresql+psycopg://user:pw@host:5432/postgres) and every control-plane
database becomes a private, throw-away PostgreSQL database on that server: the
engine points at slipstream_pytest_<12 hex>, the suite creates it before the
test, tags it with a database comment, migrates it to head, and drops it
afterwards, even when the test failed.

Foreign keys are always strict: there is no deferred or dropped-FK test mode.
The production schema really has those constraints; the suite proves it.

Scope: only the control-plane database (the tables declared in l04_repo.orm)
follows the switch. The data plane own log store (ag-data.db) is always a
SQLite file and is never switched.
"""

from __future__ import annotations

import os
import uuid
from collections.abc import Iterator
from contextlib import contextmanager

import pytest
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.engine import URL, make_url

from l04_repo.base import init_db

#: Environment variable that switches the control-plane database to PostgreSQL.
TEST_DATABASE_URL_ENV = "SLIPSTREAM_TEST_DATABASE_URL"

#: Prefix of the throw-away databases this suite creates on the server.
TEST_DB_PREFIX = "slipstream_pytest_"

#: Number of random hex characters appended to the prefix.
TEST_DB_HEX_LEN = 12

#: Database comment that marks a database as owned by this suite. The sweep
#: only drops databases that carry BOTH the prefix and this comment.
TEST_DB_COMMENT = "slipstream-pytest-throwaway"

#: Session-wide autocommit engine on the maintenance database. CREATE DATABASE
#: and DROP DATABASE cannot run inside a transaction, so this engine is
#: pinned to AUTOCOMMIT.
_admin_engine: Engine | None = None
_admin_url: URL | None = None


def postgres_maintenance_url() -> str | None:
    """The maintenance connection URL, or None when the switch is off."""
    raw = os.environ.get(TEST_DATABASE_URL_ENV, "").strip()
    return raw or None


def postgres_mode() -> bool:
    """True when the control-plane database must be PostgreSQL."""
    return postgres_maintenance_url() is not None


def _maintenance_url() -> URL:
    raw = postgres_maintenance_url()
    if not raw:
        raise RuntimeError(f"{TEST_DATABASE_URL_ENV} is not set")
    return make_url(raw)


def _render(url: URL) -> str:
    return url.render_as_string(hide_password=False)


def _quote(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def _admin() -> Engine:
    global _admin_engine, _admin_url
    url = _maintenance_url()
    if _admin_engine is None or _admin_url != url:
        shutdown()
        _admin_url = url
        _admin_engine = create_engine(_render(url), isolation_level="AUTOCOMMIT", future=True)
    return _admin_engine


def shutdown() -> None:
    """Dispose the maintenance engine (session teardown)."""
    global _admin_engine, _admin_url
    if _admin_engine is not None:
        _admin_engine.dispose()
    _admin_engine = None
    _admin_url = None


def _drop(engine: Engine, name: str) -> None:
    with engine.connect() as connection:
        connection.execute(text(f"DROP DATABASE IF EXISTS {_quote(name)} WITH (FORCE)"))


def cleanup_leftover_databases() -> list[str]:
    """Drop throw-away databases an interrupted run left on the server."""
    if not postgres_mode():
        return []
    engine = _admin()
    url = _maintenance_url()
    dropped: list[str] = []
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT datname, shobj_description(oid, 'pg_database') "
                "FROM pg_database WHERE datname LIKE :prefix"
            ),
            {"prefix": TEST_DB_PREFIX + "%"},
        ).fetchall()
    for name, comment in rows:
        if name == url.database:
            continue
        if comment != TEST_DB_COMMENT:
            continue
        _drop(engine, name)
        dropped.append(name)
    return dropped


def _sqlite_test_file() -> str:
    """A repo-local, throw-away SQLite file that Alembic can migrate."""
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    name = ".tmp-dialect-" + uuid.uuid4().hex[:12] + ".sqlite"
    return os.path.join(root, name)


def _dispose_sqlite(path: str) -> None:
    for suffix in ("", "-wal", "-shm"):
        try:
            os.remove(path + suffix)
        except OSError:
            pass


@contextmanager
def empty_control_plane_engine() -> Iterator[Engine]:
    """Engine for a throw-away, empty control-plane database of the active dialect.

    Same ownership rules as :func:`control_plane_engine` (a repo-local SQLite
    file or a private PostgreSQL database dropped on exit), but the schema is
    left empty so the caller can drive Alembic revision by revision - migration
    tests need to stop at 0001 before upgrading to head.
    """
    if not postgres_mode():
        path = _sqlite_test_file()
        engine = create_engine("sqlite:///" + path, future=True)
        try:
            yield engine
        finally:
            engine.dispose()
            _dispose_sqlite(path)
        return

    url = _maintenance_url()
    name = TEST_DB_PREFIX + uuid.uuid4().hex[:TEST_DB_HEX_LEN]
    admin = _admin()
    with admin.connect() as connection:
        connection.execute(text(f"CREATE DATABASE {_quote(name)}"))
        connection.execute(text(f"COMMENT ON DATABASE {_quote(name)} IS '{TEST_DB_COMMENT}'"))
    engine = create_engine(_render(url.set(database=name)), future=True)
    try:
        yield engine
    finally:
        engine.dispose()
        _drop(admin, name)


@contextmanager
def control_plane_engine() -> Iterator[Engine]:
    """Engine for the control-plane database of the active dialect, migrated to head.

    SQLite (default) -> a throw-away file inside api/, so the same Alembic
    chain that production runs is exercised. PostgreSQL -> a private database
    on the maintenance server; it is dropped when the block exits, also when
    the test failed.
    """
    with empty_control_plane_engine() as engine:
        init_db(engine)
        yield engine


def sqlite_only(reason: str):
    """Skip marker for tests that only make sense on the SQLite dialect.

    Used by the tests whose subject IS a SQLite file (an old database file
    that a migration has to upgrade, a demo database seeded into a file, the
    data plane own log store). Those keep running on SQLite; on a
    PostgreSQL run they are skipped with the reason spelled out.
    """
    return pytest.mark.skipif(postgres_mode(), reason=f"SQLite 专属：{reason}")
