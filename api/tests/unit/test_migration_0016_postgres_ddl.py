"""0016 PostgreSQL DDL regression: the FK belongs to public_models, not upstream_models.

Alembic's Operations.create_foreign_key signature is (name, source_table,
referent_table, local_cols, remote_cols). SQLite's batch branch is covered by
test_public_model_auto_source_migration.py, but that test used SQLite only and
never compiled the production PostgreSQL branch. This offline compile test
pins the actual emitted ALTER TABLE statements for both directions.
"""

from __future__ import annotations

import importlib.util
import io
from pathlib import Path
from types import ModuleType

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy.dialects import postgresql

MIGRATION_PATH = (
    Path(__file__).resolve().parents[2]
    / "alembic"
    / "versions"
    / "0016_public_model_auto_source.py"
)
COLUMN = "auto_source_upstream_model_id"
FK_NAME = "fk_public_models_auto_source_upstream_model_id"
INDEX_NAME = "ix_public_models_auto_source_upstream_model_id"


def _migration(monkeypatch) -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_0016_pg_ddl", MIGRATION_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    # The deterministic backfill reads rows; this test compiles schema DDL only.
    monkeypatch.setattr(module, "_backfill_deterministic_auto_aliases", lambda: None)
    return module


def _compile_postgres(module: ModuleType, action: str) -> str:
    buffer = io.StringIO()
    context = MigrationContext.configure(
        dialect=postgresql.dialect(),
        opts={"as_sql": True, "output_buffer": buffer, "literal_binds": True},
    )
    with Operations.context(context):
        getattr(module, action)()
    return buffer.getvalue()


def test_0016_postgres_upgrade_adds_fk_to_public_models_referencing_upstream_models(
    monkeypatch,
) -> None:
    sql = _compile_postgres(_migration(monkeypatch), "upgrade")
    assert f"ALTER TABLE public_models ADD COLUMN {COLUMN} VARCHAR(64);" in sql
    assert (
        f"ALTER TABLE public_models ADD CONSTRAINT {FK_NAME} "
        f"FOREIGN KEY({COLUMN}) REFERENCES upstream_models (id) ON DELETE SET NULL;"
    ) in sql
    assert f"CREATE INDEX {INDEX_NAME} ON public_models ({COLUMN});" in sql
    # The observed production crash: FK generated on upstream_models looking for a column it lacks.
    assert "ALTER TABLE upstream_models" not in sql
    assert "REFERENCES public_models" not in sql


def test_0016_postgres_downgrade_drops_constraint_and_column_from_public_models(
    monkeypatch,
) -> None:
    sql = _compile_postgres(_migration(monkeypatch), "downgrade")
    assert f"DROP INDEX {INDEX_NAME};" in sql
    assert f"ALTER TABLE public_models DROP CONSTRAINT {FK_NAME};" in sql
    assert f"ALTER TABLE public_models DROP COLUMN {COLUMN};" in sql
    assert "ALTER TABLE upstream_models" not in sql
