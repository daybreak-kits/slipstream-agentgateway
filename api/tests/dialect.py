"""Database-dialect switch for the test suite (W10 ticket 26).

Default (the variable is unset): the control-plane database is an in-memory
SQLite database, exactly as it was before the switch existed.

Set ``SLIPSTREAM_TEST_DATABASE_URL`` to a PostgreSQL *maintenance* connection
(``postgresql+psycopg://user:pw@host:5432/postgres``) and every control-plane
database becomes a private, throw-away PostgreSQL database on that server: the
engine points at ``slipstream_pytest_<12 hex>``, the suite creates it before the
test, tags it with a database comment, and drops it afterwards, even when the
test failed.

Set ``SLIPSTREAM_TEST_PG_DEFER_FK=1`` (only meaningful together with the
variable above) to re-create every foreign-key constraint of the throw-away
database as ``DEFERRABLE INITIALLY DEFERRED``, so the check happens at COMMIT
instead of at INSERT. **This is a test-only penetration tool**: production
PostgreSQL checks foreign keys immediately, the wall is real, and any result
obtained in this mode must be labelled "外键延迟模式" instead of being passed
off as production behaviour.

Set ``SLIPSTREAM_TEST_PG_DROP_FK=1`` to remove every foreign-key constraint
of the throw-away database altogether, so nothing is checked at all. It is
the counterpart of the deferred mode: deferring only moves the check to COMMIT
and still fails when the parent row was never created, while dropping the
constraint also covers that case. The two switches are mutually exclusive;
setting both raises. **This is a test-only penetration tool too**: the
production schema really does have those foreign keys, and any result obtained
in this mode must be labelled "无外键模式" instead of being passed off as
production behaviour. The default is the strict mode (foreign keys checked
immediately, then deferred, never dropped).

Scope: only the control-plane database (the tables declared in
``l04_repo.orm``) follows the switch. The data plane's own log store
(``ag-data.db``) is always a SQLite file and is never switched.
"""

from __future__ import annotations

import os
import uuid
import warnings
from collections.abc import Iterator
from contextlib import contextmanager

import pytest
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.engine import URL, make_url
from sqlalchemy.pool import StaticPool

from l04_repo.base import init_db

#: Environment variable that switches the control-plane database to PostgreSQL.
TEST_DATABASE_URL_ENV = "SLIPSTREAM_TEST_DATABASE_URL"

#: Environment variable that turns on the deferred-foreign-key test mode.
DEFER_FK_ENV = "SLIPSTREAM_TEST_PG_DEFER_FK"

#: Optional file that receives one line per deferred database (count of
#: constraints that were rewritten). Handy to prove the mode really ran.
DEFER_FK_REPORT_ENV = "SLIPSTREAM_TEST_PG_DEFER_FK_REPORT"

#: Environment variable that turns on the no-foreign-key test mode.
DROP_FK_ENV = "SLIPSTREAM_TEST_PG_DROP_FK"

#: Optional file that receives one line per database whose foreign keys were
#: dropped (count of constraints that were removed).
DROP_FK_REPORT_ENV = "SLIPSTREAM_TEST_PG_DROP_FK_REPORT"

#: Prefix of the throw-away databases this suite creates on the server.
TEST_DB_PREFIX = "slipstream_pytest_"

#: Number of random hex characters appended to the prefix.
TEST_DB_HEX_LEN = 12

#: Database comment that marks a database as owned by this suite. The sweep
#: only drops databases that carry BOTH the prefix and this comment.
TEST_DB_COMMENT = "slipstream-pytest-throwaway"

#: How many foreign-key constraints the control-plane schema is expected to
#: have. A mismatch means the schema changed and the deferred mode has to be
#: re-checked by hand.
EXPECTED_FK_CONSTRAINTS = 7

#: Session-wide autocommit engine on the maintenance database. CREATE DATABASE
#: and DROP DATABASE cannot run inside a transaction, so this engine is
#: pinned to AUTOCOMMIT.
_admin_engine: Engine | None = None
_admin_url: URL | None = None

#: One entry per database whose foreign keys were deferred: the number of
#: constraints that were rewritten.
_deferred_counts: list[int] = []

#: One entry per database whose foreign keys were dropped: the number of
#: constraints that were removed.
_dropped_counts: list[int] = []

#: Guards the one-shot session summary of the no-FK mode.
_drop_summary_written = False


def postgres_maintenance_url() -> str | None:
    """The maintenance connection URL, or None when the switch is off."""
    raw = os.environ.get(TEST_DATABASE_URL_ENV, "").strip()
    return raw or None


def postgres_mode() -> bool:
    """True when the control-plane database must be PostgreSQL."""
    return postgres_maintenance_url() is not None


def defer_fk_mode() -> bool:
    """True when the foreign keys of the throw-away databases must be deferred.

    Only meaningful on PostgreSQL: without ``SLIPSTREAM_TEST_DATABASE_URL``
    there is no server to defer anything on, so the mode stays off.
    """
    if not postgres_mode():
        return False
    return os.environ.get(DEFER_FK_ENV, "").strip() == "1"


def drop_fk_mode() -> bool:
    """True when the foreign keys of the throw-away databases must be dropped.

    Only meaningful on PostgreSQL: without ``SLIPSTREAM_TEST_DATABASE_URL``
    there is no server to drop anything on, so the mode stays off.
    """
    if not postgres_mode():
        return False
    return os.environ.get(DROP_FK_ENV, "").strip() == "1"


def check_mode_exclusivity() -> None:
    """Refuse to run with both penetration modes switched on.

    Deferring the check to COMMIT and removing the check altogether are two
    different ways of looking behind the same wall; combining them would make
    a result impossible to interpret, so it is an error rather than a
    precedence rule.
    """
    if not postgres_mode():
        return
    if defer_fk_mode() and drop_fk_mode():
        raise RuntimeError(
            f"{DEFER_FK_ENV}=1 and {DROP_FK_ENV}=1 are mutually exclusive: "
            "either the foreign keys are checked at COMMIT (deferred) or they "
            "are not checked at all (dropped), never both"
        )


def _maintenance_url() -> URL:
    """Parse the maintenance URL; default the driver to psycopg (v3)."""
    raw = postgres_maintenance_url()
    if raw is None:
        raise RuntimeError(f"{TEST_DATABASE_URL_ENV} is not set")
    url = make_url(raw)
    if url.drivername == "postgresql":
        url = url.set(drivername="postgresql+psycopg")
    if not url.drivername.startswith("postgresql"):
        raise RuntimeError(
            f"{TEST_DATABASE_URL_ENV} must point at PostgreSQL, got {url.drivername!r}"
        )
    return url


def _render(url: URL) -> str:
    """Render a URL with the password in the clear (SQLAlchemy needs it)."""
    return url.render_as_string(hide_password=False)


def _quote(name: str) -> str:
    """Quote a database identifier that this module generated itself."""
    if not name.replace("_", "").isalnum():
        raise ValueError(f"unsafe database name: {name!r}")
    return '"' + name + '"'


def _admin() -> Engine:
    """Autocommit engine on the maintenance database."""
    global _admin_engine, _admin_url
    url = _maintenance_url()
    if _admin_engine is None or _admin_url != url:
        if _admin_engine is not None:
            _admin_engine.dispose()
        _admin_engine = create_engine(_render(url), isolation_level="AUTOCOMMIT", future=True)
        _admin_url = url
    return _admin_engine


def shutdown() -> None:
    """Release the maintenance engine (session end).

    The session-end summary of the no-FK mode is written here, because the
    conftest calls this exactly once when the session is over.
    """
    global _admin_engine, _admin_url, _drop_summary_written
    if _dropped_counts and not _drop_summary_written:
        _drop_summary_written = True
        append_report(DROP_FK_REPORT_ENV, f"summary={drop_fk_summary()}")
    if _admin_engine is not None:
        _admin_engine.dispose()
        _admin_engine = None
        _admin_url = None


def _drop(engine: Engine, name: str) -> None:
    """Force-drop a database; WITH (FORCE) kills leftover connections."""
    with engine.connect() as connection:
        connection.execute(text(f"DROP DATABASE IF EXISTS {_quote(name)} WITH (FORCE)"))


def cleanup_leftover_databases() -> list[str]:
    """Drop the throw-away databases an interrupted run left behind.

    The suite creates one database per test; a killed run would otherwise
    leave them on the server until the next run sweeps them.

    The sweep is deliberately narrow: a database is dropped only when its name
    starts with ``TEST_DB_PREFIX`` **and** its database comment is exactly
    ``TEST_DB_COMMENT``. Every other database on the server is left alone, so
    pointing this suite at somebody else's server cannot destroy their work.
    Without ``SLIPSTREAM_TEST_DATABASE_URL`` the function does nothing.
    """
    if not postgres_mode():
        return []
    url = _maintenance_url()
    engine = _admin()
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT datname, shobj_description(oid, 'pg_database') FROM pg_database "
                "WHERE left(datname, :plen) = :prefix"
            ),
            {"plen": len(TEST_DB_PREFIX), "prefix": TEST_DB_PREFIX},
        ).fetchall()
    dropped: list[str] = []
    for name, comment in rows:
        if name == url.database:
            continue
        if comment != TEST_DB_COMMENT:
            continue
        _drop(engine, name)
        dropped.append(name)
    return dropped


def _defer_foreign_keys(engine: Engine) -> int:
    """Rewrite every foreign key of the database as DEFERRABLE INITIALLY DEFERRED.

    TEST ONLY. The constraint is dropped and re-added with the same definition
    plus ``DEFERRABLE INITIALLY DEFERRED``, so the check moves from INSERT time
    to COMMIT time. Production PostgreSQL checks foreign keys immediately; this
    mode exists only to see what is behind that wall.

    Returns the number of constraints that were rewritten.
    """
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT t.relname, c.conname, pg_get_constraintdef(c.oid) "
                "FROM pg_constraint c "
                "JOIN pg_class t ON t.oid = c.conrelid "
                "JOIN pg_namespace n ON n.oid = t.relnamespace "
                "WHERE c.contype = 'f' AND n.nspname = 'public' "
                "ORDER BY t.relname, c.conname"
            )
        ).fetchall()
        for table_name, constraint_name, definition in rows:
            connection.execute(
                text(f"ALTER TABLE {_quote(table_name)} DROP CONSTRAINT {_quote(constraint_name)}")
            )
            connection.execute(
                text(
                    f"ALTER TABLE {_quote(table_name)} ADD CONSTRAINT "
                    f"{_quote(constraint_name)} {definition} DEFERRABLE INITIALLY DEFERRED"
                )
            )
        connection.commit()
    return len(rows)


def append_report(path_env: str, line: str) -> None:
    """Append one line to an optional report file named by an env variable."""
    path = os.environ.get(path_env, "").strip()
    if not path:
        return
    try:
        with open(path, "a", encoding="utf-8") as handle:
            handle.write(line + "\n")
    except OSError:
        pass


def append_deferred_report(line: str) -> None:
    """Append one line to the optional deferred-FK report file."""
    append_report(DEFER_FK_REPORT_ENV, line)


def _record_deferred(count: int) -> None:
    """Remember how many constraints were deferred in this database."""
    _deferred_counts.append(count)
    append_deferred_report(f"deferred_fk_constraints={count}")
    if count != EXPECTED_FK_CONSTRAINTS:
        warnings.warn(
            f"deferred-FK mode rewrote {count} constraints, expected "
            f"{EXPECTED_FK_CONSTRAINTS}; the schema changed, re-check by hand",
            RuntimeWarning,
            stacklevel=3,
        )


def deferred_fk_summary() -> dict[str, object]:
    """Summary of the deferred-FK mode: databases seen and constraints each."""
    histogram: dict[int, int] = {}
    for count in _deferred_counts:
        histogram[count] = histogram.get(count, 0) + 1
    return {
        "enabled": defer_fk_mode(),
        "databases": len(_deferred_counts),
        "constraints_per_database": {str(k): v for k, v in sorted(histogram.items())},
        "expected": EXPECTED_FK_CONSTRAINTS,
    }


def _drop_foreign_keys(engine: Engine) -> int:
    """Drop every foreign-key constraint of the database.

    TEST ONLY. Unlike the deferred mode, the constraint disappears, so a child
    row whose parent was never created is accepted as well. Production
    PostgreSQL keeps those constraints; this mode exists only to see what is
    behind that wall.

    Returns the number of constraints that were dropped.
    """
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT t.relname, c.conname "
                "FROM pg_constraint c "
                "JOIN pg_class t ON t.oid = c.conrelid "
                "JOIN pg_namespace n ON n.oid = t.relnamespace "
                "WHERE c.contype = 'f' AND n.nspname = 'public' "
                "ORDER BY t.relname, c.conname"
            )
        ).fetchall()
        for table_name, constraint_name in rows:
            connection.execute(
                text(f"ALTER TABLE {_quote(table_name)} DROP CONSTRAINT {_quote(constraint_name)}")
            )
        connection.commit()
    return len(rows)


def _record_dropped(count: int) -> None:
    """Remember how many constraints were dropped in this database."""
    _dropped_counts.append(count)
    append_report(DROP_FK_REPORT_ENV, f"dropped_fk_constraints={count}")
    if count != EXPECTED_FK_CONSTRAINTS:
        warnings.warn(
            f"no-FK mode dropped {count} constraints, expected "
            f"{EXPECTED_FK_CONSTRAINTS}; the schema changed, re-check by hand",
            RuntimeWarning,
            stacklevel=3,
        )


def drop_fk_summary() -> dict[str, object]:
    """Summary of the no-FK mode: databases seen and constraints dropped each."""
    histogram: dict[int, int] = {}
    for count in _dropped_counts:
        histogram[count] = histogram.get(count, 0) + 1
    return {
        "enabled": drop_fk_mode(),
        "databases": len(_dropped_counts),
        "constraints_per_database": {str(k): v for k, v in sorted(histogram.items())},
        "expected": EXPECTED_FK_CONSTRAINTS,
    }


@contextmanager
def control_plane_engine() -> Iterator[Engine]:
    """Engine for the control-plane database of the active dialect.

    SQLite (default) -> an in-memory database shared across threads
    (``StaticPool``), the pre-switch behaviour.
    PostgreSQL -> a private database on the maintenance server; it is dropped
    when the block exits, also when the test failed.
    """
    if not postgres_mode():
        engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
            future=True,
        )
        init_db(engine)
        yield engine
        return

    url = _maintenance_url()
    name = TEST_DB_PREFIX + uuid.uuid4().hex[:TEST_DB_HEX_LEN]
    admin = _admin()
    with admin.connect() as connection:
        connection.execute(text(f"CREATE DATABASE {_quote(name)}"))
        connection.execute(
            text(f"COMMENT ON DATABASE {_quote(name)} IS '{TEST_DB_COMMENT}'")
        )
    engine = create_engine(_render(url.set(database=name)), future=True)
    try:
        init_db(engine)
        check_mode_exclusivity()
        if defer_fk_mode():
            _record_deferred(_defer_foreign_keys(engine))
        elif drop_fk_mode():
            _record_dropped(_drop_foreign_keys(engine))
        yield engine
    finally:
        engine.dispose()
        _drop(admin, name)


def sqlite_only(reason: str):
    """Skip marker for tests that only make sense on the SQLite dialect.

    Used by the tests whose subject IS a SQLite file (an old database file
    that a migration has to upgrade, a demo database seeded into a file, the
    data plane's own log store). Those keep running on SQLite; on a
    PostgreSQL run they are skipped with the reason spelled out.
    """
    return pytest.mark.skipif(postgres_mode(), reason=f"SQLite 专属：{reason}")


# Fail fast when the two penetration modes are combined: the suite must not
# run at all in that configuration, so the mistake is impossible to miss.
check_mode_exclusivity()
