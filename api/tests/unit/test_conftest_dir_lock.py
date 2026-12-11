"""The AG dir lock must repair the sweep race, not fail the fixture.

A sibling pytest worker sweeps `.tmp-ag-test-*` directories whose lock file does
not exist yet; the owner creates the directory (makedirs) a heartbeat before the
lock file is opened, so the sweep can delete it in that window. Under `-n 8`
this surfaced as `FileNotFoundError: .../.ag-dir.lock` in fixture setup
(2026-12-11). `_hold_dir_lock` now recreates the directory and retries.
"""

from pathlib import Path

from conftest import _hold_dir_lock


def test_hold_dir_lock_recreates_a_dir_swept_before_locking(tmp_path: Path) -> None:
    target = Path(tmp_path) / ".tmp-ag-test-swept"
    # 目录还没建（等价于「刚建好就被兄弟 worker 的 sweep 删掉」）：锁自己建回来。
    with _hold_dir_lock(target):
        assert (target / ".ag-dir.lock").exists()
