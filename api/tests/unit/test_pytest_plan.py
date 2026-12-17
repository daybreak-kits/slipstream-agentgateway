"""票 195：后端测试参数只有一处（ops/checks/pytest-plan.json）。

此前 verify.sh、verify.ps1 与 CI 各写一份 pytest 参数：sh 的 postgres 门是串行
`pytest` 全量、ps1 的 postgres 门是 `-n 8` + deselect 三条、CI 是第三种写法（并行档与
deselect 都没有），README 又写 `-n 8`。同一个 commit 可能一边绿一边红。

这里钉住三件事：数据文件是唯一参数来源；解析器（pytest_plan.py）按数据算出 argv；
三处入口只经解析器取参数，脚本里不再残留任何 pytest 参数。
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PLAN_PATH = ROOT / "ops" / "checks" / "pytest-plan.json"
RUNNER = ROOT / "ops" / "checks" / "pytest_plan.py"
ENTRY_POINTS = ("ops/verify.sh", "ops/verify.ps1", ".github/workflows/ci.yml")

# 入口脚本里不许再出现这些：出现即说明参数被抄了一份回去。
# （环境变量名可以在注释里提，参数本身不行。）
FORBIDDEN_PARAM_TOKENS = ("--deselect", "-m pytest -n", "pytest -n ")


def _read(relative: str) -> str:
    return (ROOT / relative).read_text(encoding="utf-8-sig")


def _plan() -> dict:
    return json.loads(PLAN_PATH.read_text(encoding="utf-8"))


def _explain(profile: str, workers: str | None = None) -> dict:
    environment = {**os.environ}
    environment.pop("PYTEST_WORKERS", None)
    if workers is not None:
        environment["PYTEST_WORKERS"] = workers
    completed = subprocess.run(
        [sys.executable, str(RUNNER), "explain", "--profile", profile],
        cwd=ROOT,
        capture_output=True,
        text=True,
        env=environment,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    return json.loads(completed.stdout)


def test_plan_file_is_valid_and_the_entry_points_only_use_profiles_it_defines():
    plan = _plan()
    assert set(plan["profiles"]) == {"sqlite", "postgres"}
    assert plan["cwd"] == "api"
    profiles = set(plan["profiles"])
    for relative in ENTRY_POINTS:
        text = _read(relative)
        assert "pytest_plan.py" in text, relative
        for token in FORBIDDEN_PARAM_TOKENS:
            assert token not in text, (
                f"{relative} 仍写着 pytest 参数 {token!r}（应改为读 ops/checks/pytest-plan.json）"
            )
        # 三处入口都要跑两个档位（sqlite 默认、postgres --full / CI 矩阵），档名逐字来自数据文件。
        mentioned = {name for name in profiles if re.search(rf"\b{name}\b", text)}
        assert mentioned == profiles, f"{relative} 没有引用档名：{sorted(profiles - mentioned)}"


def test_parallel_phase_deselects_exactly_the_tests_the_serial_phase_runs():
    plan = _plan()
    deselect = plan["deselect"]
    assert len(deselect) == 3, deselect
    for name, profile in plan["profiles"].items():
        phases = {phase["name"]: phase for phase in profile["phases"]}
        assert set(phases) == {"parallel", "serial"}, name
        assert phases["parallel"].get("deselect") is True, name
        assert phases["serial"]["tests"] == "deselect", name
    # 并行档 deselect 的清单与串行档补跑的清单必须是同一份（各写一遍就会分叉）。
    parallel, serial = _explain("sqlite")["phases"]
    assert parallel["argv"].count("--deselect") == len(deselect)
    positions = [index for index, token in enumerate(parallel["argv"]) if token == "--deselect"]
    assert sorted(parallel["argv"][index + 1] for index in positions) == sorted(deselect)
    assert serial["argv"][-len(deselect) :] == deselect


def test_workers_come_from_the_plan_with_the_documented_env_override():
    plan = _plan()
    default_workers = plan["workers"]["default"]
    parallel = _explain("sqlite")["phases"][0]["argv"]
    assert parallel[parallel.index("-n") + 1] == str(default_workers)
    overridden = _explain("sqlite", workers="3")["phases"][0]["argv"]
    assert overridden[overridden.index("-n") + 1] == "3"


def test_postgres_profile_keeps_the_same_parameters_and_does_not_unset_the_database_url():
    sqlite = _explain("sqlite")
    postgres = _explain("postgres")
    assert sqlite["phases"][0]["unset"] == ["SLIPSTREAM_TEST_DATABASE_URL"]
    assert postgres["phases"][0]["unset"] == []
    for left, right in zip(sqlite["phases"], postgres["phases"], strict=True):
        assert left["argv"] == right["argv"], (left["argv"], right["argv"])
    assert postgres["cwd"] == "api"


def test_runner_fails_closed_on_an_unknown_profile():
    completed = subprocess.run(
        [sys.executable, str(RUNNER), "explain", "--profile", "nope"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode == 2, completed.stdout + completed.stderr
    assert "nope" in completed.stderr
