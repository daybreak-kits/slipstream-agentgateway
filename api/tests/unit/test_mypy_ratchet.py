"""The mypy ratchet normalizes errors to file + code + first message line."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path
from types import ModuleType

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPT = REPO_ROOT / "ops" / "checks" / "mypy_ratchet.py"


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("mypy_ratchet", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # dataclasses resolve annotations through sys.modules; register before exec.
    sys.modules["mypy_ratchet"] = module
    spec.loader.exec_module(module)
    return module


def test_parse_output_normalizes_paths_codes_and_first_lines() -> None:
    module = _load()
    output = "\n".join(
        [
            "src\\l01_core\\errors.py:12: error: Incompatible types in assignment  [assignment]",
            "src/l01_core/errors.py:13: note: ...",
            "src/l01_core/errors.py:21: error: First line",
            "    second line of the same message",
            "src/x.py:3: error: bare message without a code",
            "Found 3 errors in 2 files (checked 1 source file)",
        ]
    )

    entries = module.parse_output(output)

    assert [entry.key for entry in entries] == [
        ("src/l01_core/errors.py", "assignment", "Incompatible types in assignment"),
        ("src/l01_core/errors.py", "", "First line"),
        ("src/x.py", "", "bare message without a code"),
    ]
    assert [entry.line for entry in entries] == [12, 21, 3]


def test_parse_output_keeps_duplicates_for_multiset_comparison() -> None:
    module = _load()
    line = "src/a.py:1: error: boom  [misc]"

    entries = module.parse_output("\n".join([line, line]))

    assert len(entries) == 2
    assert entries[0].key == entries[1].key


def test_baseline_round_trips_through_its_line_format(tmp_path: Path) -> None:
    module = _load()
    entries = module.parse_output("src/b.py:7: error: boom  [misc]")
    path = tmp_path / "mypy-baseline.txt"

    module.write_baseline(entries, path)

    assert path.read_text(encoding="utf-8") == "src/b.py\tmisc\tboom\n"
    assert module.load_baseline(path) == {("src/b.py", "misc", "boom"): 1}
