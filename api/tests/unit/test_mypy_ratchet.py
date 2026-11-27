"""The mypy ratchet normalizes errors to file + code + first message line."""

from __future__ import annotations

import importlib.util
import sys
from collections import Counter
from pathlib import Path
from types import ModuleType

from pytest import MonkeyPatch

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


def test_update_baseline_only_shrinks_and_refuses_new_entries(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """The ratchet cannot be gamed: equal size or a new entry leaves the file alone."""
    module = _load()
    path = tmp_path / "mypy-baseline.txt"
    monkeypatch.setattr(module, "BASELINE", path)
    module.write_baseline(
        module.parse_output("src/a.py:1: error: one  [misc]\nsrc/a.py:2: error: two  [misc]"),
        path,
    )
    baseline = module.load_baseline(path)
    original = path.read_text(encoding="utf-8")

    same_size = module.parse_output(
        "src/a.py:5: error: one  [misc]\nsrc/a.py:6: error: two  [misc]"
    )
    assert module._update_baseline(same_size, Counter(), baseline) == 1
    assert path.read_text(encoding="utf-8") == original

    grown = module.parse_output(
        "src/a.py:1: error: one  [misc]\n"
        "src/a.py:2: error: two  [misc]\n"
        "src/b.py:3: error: three  [misc]"
    )
    new = Counter(entry.key for entry in grown) - baseline
    assert module._update_baseline(grown, new, baseline) == 1
    assert path.read_text(encoding="utf-8") == original

    shrunk = module.parse_output("src/a.py:1: error: one  [misc]")
    assert module._update_baseline(shrunk, Counter(), baseline) == 0
    assert module.load_baseline(path) == {("src/a.py", "misc", "one"): 1}
