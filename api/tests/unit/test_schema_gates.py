"""W10 ticket 48: the four schema gates catch deliberate violations.

The gates live in `ops/checks/schema_gates.py` and run in `ops/verify.*` and
CI. These tests pin both directions: the real 17-table schema passes, and a
planted violation in each gate fails with a finding that names the offender.
"""

from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path
from types import ModuleType

from sqlalchemy import Column, ForeignKey, MetaData, String, Table

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPT = REPO_ROOT / "ops" / "checks" / "schema_gates.py"

#: A minimal stand-in for `l04_repo/repository.py`: one CRUD binding nobody
#: imports, one typed accessor the job path does import.
_REPOSITORY_SOURCE = """
from .orm import AliveORM, DeadORM, JobORM

class CrudRepository:
    def __init__(self, orm_class):
        self._orm_class = orm_class

DEAD_REPO = CrudRepository(DeadORM)

def get_job(session, job):
    return session.get(JobORM, job)
"""

_EXTERNAL_SOURCES = {
    "api/src/l05_service/alive.py": "from l04_repo.orm import AliveORM\n",
    "api/src/l07_jobs/usage.py": "from l04_repo.repository import get_job\n",
}


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("schema_gates", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # Dataclasses resolve annotations through sys.modules; register before exec.
    sys.modules["schema_gates"] = module
    spec.loader.exec_module(module)
    return module


def test_foreign_key_gate_passes_on_the_real_schema() -> None:
    module = _load()
    assert module.foreign_key_findings(module.Base.metadata) == []


def test_foreign_key_gate_fails_on_a_new_id_column_without_a_foreign_key() -> None:
    """Ticket 48: plant a *_id column that is not a foreign key -> the gate fails."""
    module = _load()
    metadata = MetaData()
    Table(
        "planted_rows",
        metadata,
        Column("id", String(64), primary_key=True),
        Column("mystery_id", String(64), nullable=True),
    )

    findings = module.foreign_key_findings(metadata)

    assert [finding.gate for finding in findings] == ["foreign-keys"]
    assert "planted_rows.mystery_id" in findings[0].location


def test_foreign_key_gate_accepts_a_real_foreign_key() -> None:
    module = _load()
    metadata = MetaData()
    Table("parents", metadata, Column("id", String(64), primary_key=True))
    Table(
        "children",
        metadata,
        Column("id", String(64), primary_key=True),
        Column("parent_id", String(64), ForeignKey("parents.id")),
    )

    assert module.foreign_key_findings(metadata) == []


def test_foreign_key_gate_does_not_require_a_primary_key_to_be_a_foreign_key() -> None:
    """GatewayUsageEventORM.event_id is the row's own identity, not a reference."""
    module = _load()
    findings = module.foreign_key_findings(module.Base.metadata)
    assert all("event_id" not in finding.location for finding in findings)


def test_foreign_key_gate_keeps_the_documented_allowlist() -> None:
    module = _load()
    assert ("ledger_entries", "ref_id") in module.FK_ALLOWLIST
    assert ("audit_logs", "entity_id") in module.FK_ALLOWLIST
    assert ("request_attempts", "adapter_id") in module.FK_ALLOWLIST
    # Same adapter-name column, different table: a value, not a row reference.
    assert ("config_revisions", "adapter_id") in module.FK_ALLOWLIST


def test_dead_table_gate_flags_a_class_only_the_data_layer_mentions() -> None:
    module = _load()
    classes = {"alive": "AliveORM", "dead": "DeadORM", "jobs": "JobORM"}

    findings = module.dead_table_findings(classes, _REPOSITORY_SOURCE, _EXTERNAL_SOURCES)

    assert [finding.location for finding in findings] == ["dead"]
    assert "DeadORM" in findings[0].message


def test_dead_table_gate_counts_a_typed_repository_accessor_as_a_business_hook() -> None:
    """jobs has no direct JobORM reference outside l04_repo, but get_job is called."""
    module = _load()
    classes = {"jobs": "JobORM"}

    assert module.dead_table_findings(classes, _REPOSITORY_SOURCE, _EXTERNAL_SOURCES) == []


def test_dead_table_gate_passes_on_the_real_code() -> None:
    module = _load()
    assert module.dead_table_findings_from_repo() == []


def test_table_list_gate_passes_on_the_real_document() -> None:
    module = _load()
    actual = {table.name for table in module.Base.metadata.sorted_tables}
    doc = (REPO_ROOT / "docs" / "DATA-MODEL.md").read_text(encoding="utf-8")

    assert module.table_list_findings(doc, actual) == []


def test_table_list_gate_flags_a_table_missing_from_the_document() -> None:
    module = _load()
    doc = """# 数据模型

## 表清单

| 组 | 表 |
|---|---|
| 配置 | `users` |

## 配置
"""
    findings = module.table_list_findings(doc, {"users", "api_keys"})

    assert [finding.location for finding in findings] == ["api_keys"]
    assert "document" in findings[0].message


def test_table_list_gate_flags_a_document_table_that_does_not_exist() -> None:
    module = _load()
    doc = """# 数据模型

## 表清单

| 组 | 表 |
|---|---|
| 配置 | `users`、`ghost_table` |

## 配置
"""
    findings = module.table_list_findings(doc, {"users"})

    assert [finding.location for finding in findings] == ["ghost_table"]
    assert "orm.py" in findings[0].message


def test_table_list_gate_flags_a_missing_table_list_section() -> None:
    module = _load()
    findings = module.table_list_findings("# 数据模型\n\n没有表清单。\n", {"users"})
    assert len(findings) == 1
    assert "表清单" in findings[0].message


def test_schema_gate_script_runs_clean_from_the_repository_root() -> None:
    result = subprocess.run(
        [sys.executable, str(SCRIPT)],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert result.returncode == 0, result.stderr or result.stdout
    assert "foreign-keys: 0" in result.stdout
    assert "dead-tables: 0" in result.stdout
    assert "table-list: 0" in result.stdout
    assert "migration-pins: 0" in result.stdout


def _migration_findings(tmp_path: Path, source: str) -> list:
    module = _load()
    (tmp_path / "test_sample.py").write_text(source, encoding="utf-8")
    return module.migration_pin_findings(tmp_path, head="0011")


def test_migration_pin_gate_passes_on_the_real_test_suite() -> None:
    module = _load()
    assert module.migration_pin_findings() == []


def _head_pin_sample(revision: str) -> str:
    """The planted text is formatted at runtime so this file stays clean."""
    return f'def test_head(engine):\n    assert current_revision(engine) == "{revision}"\n'


def test_migration_pin_gate_flags_a_hard_coded_head_revision(tmp_path: Path) -> None:
    """A new migration must not need edits to old tests (W11 feedback #1)."""
    findings = _migration_findings(tmp_path, _head_pin_sample("0011"))

    assert [finding.gate for finding in findings] == ["migration-pins"]
    assert findings[0].location.endswith("test_sample.py:2")
    assert "head_revision()" in findings[0].message


def test_migration_pin_gate_ignores_older_revisions(tmp_path: Path) -> None:
    findings = _migration_findings(tmp_path, _head_pin_sample("0007"))

    assert findings == []


def test_migration_pin_gate_flags_orm_writes_before_reaching_head(tmp_path: Path) -> None:
    """ORM rows carry every current column, so they need the full schema."""
    findings = _migration_findings(
        tmp_path,
        """def test_partial(config, session, row):
    command.upgrade(config, "0003")
    session.add(row)
""",
    )

    assert [finding.gate for finding in findings] == ["migration-pins"]
    assert findings[0].location.endswith("test_sample.py:3")
    assert "0003" in findings[0].message


def test_migration_pin_gate_allows_orm_writes_after_upgrading_to_head(tmp_path: Path) -> None:
    findings = _migration_findings(
        tmp_path,
        """def test_full(config, session, row):
    command.upgrade(config, "0001")
    command.upgrade(config, "head")
    session.add(row)
""",
    )

    assert findings == []


def test_gate_script_exits_nonzero_when_a_gate_has_a_finding(monkeypatch, capsys) -> None:
    """The CLI is what verify.* and CI call: a finding must become exit 1."""
    module = _load()
    planted = module.Finding("foreign-keys", "planted_rows.mystery_id", "not a foreign key")
    monkeypatch.setattr(
        module,
        "run_all",
        lambda: {
            "foreign-keys": [planted],
            "dead-tables": [],
            "table-list": [],
            "migration-pins": [],
        },
    )

    assert module.main([]) == 1
    output = capsys.readouterr().out
    assert "foreign-keys: 1" in output
    assert "planted_rows.mystery_id" in output


def test_schema_gate_is_wired_into_verify_and_ci() -> None:
    """Removing the step from a runner would otherwise silently drop the gate."""
    for relative in ("ops/verify.sh", "ops/verify.ps1", ".github/workflows/ci.yml"):
        text = (REPO_ROOT / relative).read_text(encoding="utf-8-sig")
        assert "ops/checks/schema_gates.py" in text, relative
