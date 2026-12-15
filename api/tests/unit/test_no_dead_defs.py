"""Dead-definition guard for the ticket 183 cleanup.

Ticket 183 deleted 21 definitions from api/src that nothing referenced (no
name load, no attribute access, no import alias anywhere in api/src). This
check keeps the class of defect out: any of those names that reappears as a
definition with zero references in api/src fails here. A name that comes back
with a real caller passes, so the guard does not block a legitimate return of
the same name.

AST-based on purpose: strings, comments, docstrings and __all__ entries are not
references, so a name kept alive only by its own docstring still counts as dead.
"""

from __future__ import annotations

import ast
import pathlib

SRC = pathlib.Path(__file__).resolve().parents[2] / "src"

#: The 21 zero-reference definitions ticket 183 removed.
GUARDED = frozenset(
    {
        # repository singleton
        "JOB_REPO",
        # l02_domain leftovers
        "Upstream",
        "UpstreamModel",
        "PublicModel",
        "ModelTarget",
        "User",
        "AvailabilityRule",
        "LedgerEntry",
        # optional adapter ports (duck-typed at runtime)
        "RuntimeProbe",
        "AddressProbe",
        "ConfigTextAccess",
        "PrivateStateAccess",
        # test-double methods
        "seed_usage",
        "emit_attempts",
        # repository / service methods
        "list_all",
        "set_fields",
        "queue_many",
        "descendants",
        # background job constants
        "RETENTION_KEY",
        "AUDIT_RETENTION_KEY",
        "MODELS_DEV_LAST_FETCH_KEY",
    }
)


def _definition_sites() -> dict[str, list[str]]:
    """Every module-level definition and class-body method name, with its site."""
    sites: dict[str, list[str]] = {}
    for path in sorted(SRC.rglob("*.py")):
        rel = path.relative_to(SRC.parent.parent).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in tree.body:
            if isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
                sites.setdefault(node.name, []).append(f"{rel}:{node.lineno}")
                for sub in node.body:
                    if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)):
                        sites.setdefault(sub.name, []).append(f"{rel}:{sub.lineno}")
            elif isinstance(node, ast.Assign):
                for target in node.targets:
                    if isinstance(target, ast.Name):
                        sites.setdefault(target.id, []).append(f"{rel}:{node.lineno}")
            elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
                sites.setdefault(node.target.id, []).append(f"{rel}:{node.lineno}")
    return sites


def _references() -> set[str]:
    """Names that api/src actually uses: loads, attribute access, import aliases."""
    used: set[str] = set()
    for path in sorted(SRC.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Name):
                if isinstance(node.ctx, ast.Load):
                    used.add(node.id)
            elif isinstance(node, ast.Attribute):
                used.add(node.attr)
            elif isinstance(node, (ast.Import, ast.ImportFrom)):
                for alias in node.names:
                    used.add(alias.name)
                    if alias.asname:
                        used.add(alias.asname)
    return used


def test_guarded_names_are_not_dead_definitions() -> None:
    sites = _definition_sites()
    used = _references()
    dead = {name: where for name, where in sites.items() if name in GUARDED and name not in used}
    assert not dead, (
        "these definitions came back with zero references in api/src "
        "(ticket 183 removed them): "
        + "; ".join(f"{name} at {', '.join(where)}" for name, where in sorted(dead.items()))
    )
