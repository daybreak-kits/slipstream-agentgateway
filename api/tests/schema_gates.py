#!/usr/bin/env python3
"""W10 ticket 48: four schema gates that fail the build on drift.

Run from the repository root:

    python api/tests/schema_gates.py

The four gates are intentionally independent of the database engine:

* **foreign keys** — every non-primary column whose name ends in `_id` is a
  foreign key, unless it is listed in `FK_ALLOWLIST` with a written reason.
  A primary key is the row's own identity, not a reference, so it is exempt.
* **dead tables** — a mapped table whose model class is referenced only inside
  `l04_repo` has no business hook. The scan resolves the typed accessors and
  CRUD bindings in `l04_repo/repository.py` (transitively) so that a table
  reached only through e.g. `get_job` stays alive.
* **table list** — the `## 表清单` section of `docs/DATA-MODEL.md` names
  exactly the mapped tables; a table added or removed in either place fails.
* **migration pins** — migration tests must track the shipped head instead of
  hard-coding it: no `current_revision(...) == "<head>"` / `head_revision() ==
  "<head>"` literals, and no ORM `session.add()` in a test that only upgraded
  to an old revision (ORM rows carry every current column).

`verify.ps1`, `verify.sh` and CI call this same module, so a local run
and the pipeline enforce one definition.
"""

from __future__ import annotations

import ast
import re
import sys
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
API_SRC = REPO_ROOT / "api" / "src"
DOC_PATH = REPO_ROOT / "docs" / "DATA-MODEL.md"
REPOSITORY_PATH = API_SRC / "l04_repo" / "repository.py"

#: The checks import the real schema from the checkout, not a copy of it.
if str(API_SRC) not in sys.path:
    sys.path.insert(0, str(API_SRC))

from sqlalchemy import MetaData, Table  # noqa: E402  (path is prepared above)
from sqlalchemy.orm import DeclarativeBase  # noqa: E402

from l04_repo.orm import Base  # noqa: E402

#: Non-FK `*_id` columns that are values, not row references. Every entry needs
#: a reason; a new entry is a schema decision, not a lint bypass.
FK_ALLOWLIST: dict[tuple[str, str], str] = {
    ("ledger_entries", "ref_id"): "ledger 来源单据号（对账外部引用，不是本库行）",
    ("oidc_config", "client_id"): "OIDC 身份提供方登记的本客户端标识（外部协议字段，不是本库行）",
    ("audit_logs", "entity_id"): "审计对象的通用 ID（对象表随操作变化）",
    ("request_attempts", "adapter_id"): "适配器实例名（尝试链关联键），不是 upstream/adapter 行",
    ("config_revisions", "adapter_id"): "适配器实例名（配置修订的归属），不是 upstream/adapter 行",
    ("gateway_usage_events", "upstream_model_id"): (
        "逻辑引用：删上游模型只删配置行，历史事件交后台任务分批清理"
        "（W6 票 70 / ADR-033；级联 10 万行约 10 秒，超过 2 秒预算）"
    ),
    ("gateway_usage_events", "public_model_id"): (
        "逻辑引用：删公开模型同理只删配置行，事件保留快照字段、清理走后台任务（W6 票 70 / ADR-033）"
    ),
    ("mcp_services", "source_id"): "受批运行时来源的目录标识（外部来源引用，不是本库行）",
    (
        "mcp_service_versions",
        "source_id",
    ): "受批运行时来源的目录标识快照（外部来源引用，不是本库行）",
    (
        "mcp_secret_bindings",
        "source_id",
    ): "秘密绑定密封时对应的受批运行时来源标识（外部来源坐标，不是本库行）",
    (
        "mcp_secret_bindings",
        "version_id",
    ): "完整强度的不可逆秘密绑定版本标识（HMAC 输出），不是数据库外键",
}

TABLE_LIST_HEADING = re.compile(r"^##\s+表清单\s*$", re.MULTILINE)
NEXT_SECTION = re.compile(r"^##\s+", re.MULTILINE)
BACKTICK_NAME = re.compile(r"`([a-z][a-z0-9_]*)`")

#: Migration tests live here; the head revision comes from the checkout itself.
TEST_ROOT = REPO_ROOT / "api" / "tests"
REVISION_LITERAL_ASSERT = re.compile(
    r"(?:current_revision\s*\([^)]*\)|head_revision\s*\(\))\s*==\s*[\"']([^\"']+)[\"']"
)


@dataclass(frozen=True, slots=True)
class Finding:
    """One schema-gate failure; `location` names the table or document row."""

    gate: str
    location: str
    message: str

    def render(self) -> str:
        return f"[{self.gate}] {self.location}: {self.message}"


def foreign_key_findings(
    metadata: MetaData | Iterable[Table] | None = None,
) -> list[Finding]:
    """Every non-primary `*_id` column that is neither FK nor whitelisted."""
    if metadata is None:
        metadata = Base.metadata
    tables = metadata.sorted_tables if isinstance(metadata, MetaData) else list(metadata)
    findings: list[Finding] = []
    for table in tables:
        for column in table.columns:
            if not column.name.endswith("_id") or column.primary_key:
                continue
            if column.foreign_keys or (table.name, column.name) in FK_ALLOWLIST:
                continue
            findings.append(
                Finding(
                    "foreign-keys",
                    f"{table.name}.{column.name}",
                    "column ends in _id but is not a foreign key; add the FK "
                    "or a documented FK_ALLOWLIST reason",
                )
            )
    return findings


def _repository_alias_map(source: str, class_names: Iterable[str]) -> dict[str, set[str]]:
    """Model class -> every repository symbol that reaches that class.

    Top-level functions and assignments are the two ways business code touches
    a table through `l04_repo/repository.py`: a typed accessor such as
    `get_job` or a CRUD binding such as `UPSTREAM_REPO`. The closure is transitive
    so `job_state -> get_job` also counts as a hook.
    """
    names = set(class_names)
    tree = ast.parse(source)
    symbol_refs: dict[str, set[str]] = {}
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            refs = {child.id for child in ast.walk(node) if isinstance(child, ast.Name)}
            symbol_refs[node.name] = refs
        elif isinstance(node, (ast.Assign, ast.AnnAssign)):
            if node.value is None:
                continue
            refs = {child.id for child in ast.walk(node.value) if isinstance(child, ast.Name)}
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            for target in targets:
                if isinstance(target, ast.Name):
                    symbol_refs[target.id] = refs

    aliases: dict[str, set[str]] = {name: {name} for name in names}
    changed = True
    while changed:
        changed = False
        for symbol, refs in symbol_refs.items():
            for name in names:
                if symbol in aliases[name]:
                    continue
                if refs & aliases[name]:
                    aliases[name].add(symbol)
                    changed = True
    return aliases


def dead_table_findings(
    classes_by_table: Mapping[str, str],
    repository_source: str,
    external_sources: Mapping[str, str],
) -> list[Finding]:
    """Tables whose model class (and repository aliases) never leave l04_repo."""
    aliases = _repository_alias_map(repository_source, classes_by_table.values())
    findings: list[Finding] = []
    for table, class_name in sorted(classes_by_table.items()):
        names = aliases.get(class_name, {class_name})
        referenced = any(
            re.search(rf"\b{re.escape(name)}\b", text)
            for text in external_sources.values()
            for name in names
        )
        if referenced:
            continue
        findings.append(
            Finding(
                "dead-tables",
                table,
                f"model {class_name} is referenced only inside l04_repo; "
                "no business layer calls it",
            )
        )
    return findings


def _classes_by_table() -> dict[str, str]:
    return {
        mapper.class_.__tablename__: mapper.class_.__name__
        for mapper in Base.registry.mappers
        if isinstance(mapper.class_, type) and issubclass(mapper.class_, DeclarativeBase)
    }


def _external_sources() -> dict[str, str]:
    """Every python source under api/src except the data layer itself."""
    sources: dict[str, str] = {}
    for path in sorted(API_SRC.rglob("*.py")):
        if "l04_repo" in path.relative_to(API_SRC).parts:
            continue
        sources[path.relative_to(REPO_ROOT).as_posix()] = path.read_text(encoding="utf-8")
    return sources


def dead_table_findings_from_repo() -> list[Finding]:
    repository_source = REPOSITORY_PATH.read_text(encoding="utf-8")
    return dead_table_findings(_classes_by_table(), repository_source, _external_sources())


def table_list_findings(doc_text: str, actual_tables: Iterable[str]) -> list[Finding]:
    """Compare the documented table list with the mapped tables, both ways."""
    heading = TABLE_LIST_HEADING.search(doc_text)
    if heading is None:
        return [
            Finding(
                "table-list",
                "docs/DATA-MODEL.md",
                "missing '## 表清单' section; the data-model document must list every mapped table",
            )
        ]
    rest = doc_text[heading.end() :]
    next_section = NEXT_SECTION.search(rest)
    section = rest[: next_section.start()] if next_section else rest
    documented = set(BACKTICK_NAME.findall(section))
    actual = set(actual_tables)

    findings = [
        Finding(
            "table-list",
            table,
            "table exists in orm.py but is missing from the document's 表清单",
        )
        for table in sorted(actual - documented)
    ]
    findings.extend(
        Finding(
            "table-list",
            table,
            "table is listed in the document's 表清单 but is not mapped in orm.py",
        )
        for table in sorted(documented - actual)
    )
    return findings


def _display_path(path: Path) -> str:
    try:
        return str(path.relative_to(REPO_ROOT))
    except ValueError:
        return str(path)


def _head_revision() -> str:
    """The revision the checkout currently ships (Alembic script directory)."""
    from l04_repo.base import head_revision

    return head_revision() or ""


def _call_owner_attr(call: ast.Call) -> tuple[str, str]:
    """Return `(owner, attribute)` for a call like `owner.attribute(...)`."""
    func = call.func
    if isinstance(func, ast.Attribute) and isinstance(func.value, ast.Name):
        return func.value.id, func.attr
    return "", ""


def _upgrade_calls(tree: ast.AST) -> dict[int, list[tuple[int, str]]]:
    """Function line -> every `command.upgrade(config, "<revision>")` it calls."""
    found: dict[int, list[tuple[int, str]]] = {}
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        calls: list[tuple[int, str]] = []
        for call in ast.walk(node):
            if not isinstance(call, ast.Call) or _call_owner_attr(call) != ("command", "upgrade"):
                continue
            if len(call.args) < 2 or not isinstance(call.args[1], ast.Constant):
                continue
            revision = call.args[1].value
            if isinstance(revision, str):
                calls.append((call.lineno, revision))
        if calls:
            found[node.lineno] = calls
    return found


def _orm_writes(tree: ast.AST) -> dict[int, int]:
    """Function line -> line of its first `session.add(...)`."""
    found: dict[int, int] = {}
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for call in ast.walk(node):
            if isinstance(call, ast.Call) and _call_owner_attr(call) == ("session", "add"):
                found[node.lineno] = call.lineno
                break
    return found


def migration_pin_findings(
    tests_root: Path | None = None, head: str | None = None
) -> list[Finding]:
    """Migration tests must track the head, not hard-code it (W11 feedback #1)."""
    root = TEST_ROOT if tests_root is None else tests_root
    head_id = _head_revision() if head is None else head
    findings: list[Finding] = []
    for path in sorted(root.rglob("*.py")):
        text = path.read_text(encoding="utf-8")
        for number, line in enumerate(text.splitlines(), 1):
            for match in REVISION_LITERAL_ASSERT.finditer(line):
                if match.group(1) != head_id:
                    continue
                findings.append(
                    Finding(
                        "migration-pins",
                        f"{_display_path(path)}:{number}",
                        f"pins the shipped head revision {head_id!r}; "
                        "assert against head_revision() instead",
                    )
                )
        try:
            tree = ast.parse(text)
        except SyntaxError:
            continue
        writes = _orm_writes(tree)
        for function_line, upgrades in _upgrade_calls(tree).items():
            write_line = writes.get(function_line)
            if write_line is None:
                continue
            # Only the upgrades before the write matter: what schema is live then?
            before = [(line, revision) for line, revision in upgrades if line < write_line]
            if not before:
                continue
            _, revision = max(before)
            if revision == "head":
                continue
            findings.append(
                Finding(
                    "migration-pins",
                    f"{_display_path(path)}:{write_line}",
                    f"ORM write while the database is only at {revision!r}; ORM rows "
                    "carry every current column, so write with raw SQL or upgrade to "
                    "head first",
                )
            )
    return findings


def run_all() -> dict[str, list[Finding]]:
    """All four gates, keyed by the stable names CI prints."""
    actual_tables = [table.name for table in Base.metadata.sorted_tables]
    doc_text = DOC_PATH.read_text(encoding="utf-8")
    return {
        "foreign-keys": foreign_key_findings(),
        "dead-tables": dead_table_findings_from_repo(),
        "table-list": table_list_findings(doc_text, actual_tables),
        "migration-pins": migration_pin_findings(),
    }


def main(argv: list[str] | None = None) -> int:
    del argv  # standalone gate; verify.* and CI pass no arguments
    findings = run_all()
    total = 0
    for gate, gate_findings in findings.items():
        print(f"{gate}: {len(gate_findings)}")
        for finding in gate_findings:
            print(f"  {finding.render()}")
        total += len(gate_findings)
    if total:
        print(
            f"schema gates failed: {total} finding(s); fix the schema or register "
            "a documented exception in FK_ALLOWLIST"
        )
        return 1
    print("schema gates clean (EXIT=0)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
