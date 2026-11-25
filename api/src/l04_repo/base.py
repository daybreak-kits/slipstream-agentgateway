"""Engine / session factory helpers and the in-process schema migration."""

from __future__ import annotations

from pathlib import Path

from sqlalchemy import Engine, create_engine, event
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError
from sqlalchemy.orm import Session, sessionmaker

#: Busy wait for SQLite writers. W4's save flow holds a transaction while it
#: waits up to 30s for the gateway to confirm, so 35s leaves headroom.
SQLITE_BUSY_TIMEOUT_MS = 35_000

API_ROOT = Path(__file__).resolve().parents[2]
ALEMBIC_INI = API_ROOT / "alembic.ini"


def make_engine(database_url: str) -> Engine:
    """Create an Engine; SQLite gets FK enforcement, WAL and the busy timeout."""
    _ensure_sqlite_parent(database_url)
    kwargs: dict[str, object] = {}
    if database_url.startswith("sqlite"):
        kwargs["connect_args"] = {"check_same_thread": False}
    engine = create_engine(database_url, future=True, **kwargs)  # type: ignore[arg-type]
    if engine.dialect.name == "sqlite":
        _install_sqlite_pragmas(engine)
    return engine


def _install_sqlite_pragmas(engine: Engine) -> None:
    """Every SQLite connection: foreign_keys=ON, WAL journal, 35s busy wait."""

    @event.listens_for(engine, "connect")
    def _set_pragmas(dbapi_connection, _record) -> None:  # noqa: ANN001
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute(f"PRAGMA busy_timeout={SQLITE_BUSY_TIMEOUT_MS}")
            # WAL is a no-op for :memory: and shared-cache URIs; ignore failure.
            try:
                cursor.execute("PRAGMA journal_mode=WAL")
            except Exception:
                pass
        finally:
            cursor.close()


def _ensure_sqlite_parent(database_url: str) -> None:
    """Create the parent directory of a SQLite file URL (skip memory/URI databases).

    A fresh checkout has no api/.data_store/ yet; SQLite creates the file but
    never its parent directory, so the first connect would otherwise fail.
    """
    try:
        url = make_url(database_url)
    except ArgumentError:
        return
    if url.get_backend_name() != "sqlite" or not url.database:
        return
    database = url.database
    if database == ":memory:" or database.startswith("file:"):
        return
    Path(database).expanduser().resolve().parent.mkdir(parents=True, exist_ok=True)


def make_sessionmaker(engine: Engine) -> sessionmaker[Session]:
    """Session factory tuned for request scoping (no autoflush surprises)."""
    return sessionmaker(bind=engine, expire_on_commit=False, autoflush=False, future=True)


def init_db(engine: Engine) -> None:
    """Bring the database to the newest schema revision (``alembic upgrade head``).

    Alembic is the only migration authority since W2: there is no additive
    fallback and no retired-column bookkeeping left in this module. The URL
    travels through ``config.attributes`` so a password containing ``%`` never
    goes through configparser interpolation.
    """
    from alembic import command
    from alembic.config import Config

    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    config.attributes["sqlalchemy_url"] = engine.url.render_as_string(hide_password=False)
    command.upgrade(config, "head")


def current_revision(engine: Engine) -> str | None:
    """The applied alembic revision, or None when the database has none yet."""
    from alembic.config import Config
    from alembic.runtime.migration import MigrationContext

    config = Config(str(ALEMBIC_INI))
    config.attributes["sqlalchemy_url"] = engine.url.render_as_string(hide_password=False)
    with engine.connect() as connection:
        return MigrationContext.configure(connection).get_current_revision()


def head_revision() -> str | None:
    """The newest revision shipped with this checkout."""
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    return ScriptDirectory.from_config(config).get_current_head()
