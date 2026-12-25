#!/usr/bin/env python3
"""后端测试参数解析器（票 195）：pytest 的唯一参数来源。

`verify.sh`、`verify.ps1` 与 `.github/workflows/ci.yml` 此前各写一份 pytest
参数：sh 的 postgres 门是串行 `pytest` 全量、ps1 的 postgres 门是 `-n 8` + deselect 三条、
CI 是第三种写法、README 又写 `-n 8`。同一个 commit 可能一边绿一边红。

现在参数只在 `api/tests/pytest-plan.json`；三处入口只引用档名（sqlite / postgres）：

    python api/tests/pytest_plan.py run sqlite      # 跑一遍（失败即停，返回 pytest 的退出码）
    python api/tests/pytest_plan.py explain sqlite  # 打印解析出的 argv（门禁比对与调试用）

读不到数据文件、档名不存在、参数形态不对：一律 exit 2（fail closed），不回落到内置常量。
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

PLAN_PATH = Path(__file__).resolve().parent / "pytest-plan.json"
REPO_ROOT = Path(__file__).resolve().parents[2]


class PlanError(RuntimeError):
    """数据文件缺失或形态不对。调用方按缺失处理（失败，不猜）。"""


def load_plan(path: Path = PLAN_PATH) -> dict[str, Any]:
    try:
        plan = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError as error:
        raise PlanError(f"找不到后端测试参数文件：{path}") from error
    except json.JSONDecodeError as error:
        raise PlanError(f"{path} 不是合法 JSON：{error}") from error
    for key in ("cwd", "workers", "deselect", "profiles"):
        if key not in plan:
            raise PlanError(f"{path} 缺少字段 {key!r}")
    if not plan["profiles"]:
        raise PlanError(f"{path} 没有定义任何档位")
    return plan


def workers_of(plan: dict[str, Any], environ: dict[str, str]) -> int:
    spec = plan["workers"]
    raw = environ.get(spec["env"]) or str(spec["default"])
    try:
        workers = int(raw)
    except ValueError as error:
        raise PlanError(f"{spec['env']}={raw!r} 不是整数") from error
    if workers < 1:
        raise PlanError(f"{spec['env']}={raw!r} 必须大于 0")
    return workers


def resolve(plan: dict[str, Any], profile_name: str, environ: dict[str, str]) -> dict[str, Any]:
    """把档位展开成可直接执行的 argv 列表（每阶段一条）。"""
    profiles = plan["profiles"]
    if profile_name not in profiles:
        raise PlanError(
            f"没有档位 {profile_name!r}；{PLAN_PATH.name} 里只有：{sorted(profiles)}",
        )
    profile = profiles[profile_name]
    workers = workers_of(plan, environ)
    deselect = list(plan["deselect"])
    phases = []
    for phase in profile["phases"]:
        argv = ["-m", "pytest"]
        for token in phase.get("args", []):
            argv.append(str(token).replace("{workers}", str(workers)))
        if phase.get("deselect") is True:
            for test_path in deselect:
                argv.extend(["--deselect", test_path])
        tests = phase.get("tests")
        if tests == "deselect":
            argv.extend(deselect)
        elif tests is not None:
            raise PlanError(f'{profile_name}/{phase.get("name")} 的 tests 只支持 "deselect"')
        phases.append(
            {
                "name": phase.get("name", ""),
                "argv": argv,
                "unset": list(profile.get("unset", [])),
            },
        )
    if not phases:
        raise PlanError(f"档位 {profile_name!r} 没有阶段")
    return {
        "profile": profile_name,
        "cwd": plan["cwd"],
        "workers": workers,
        "phases": phases,
    }


def _run(resolved: dict[str, Any]) -> int:
    cwd = REPO_ROOT / resolved["cwd"]
    for phase in resolved["phases"]:
        environ = dict(os.environ)
        for key in phase["unset"]:
            environ.pop(key, None)
        argv = [sys.executable, *phase["argv"]]
        print(
            f"[pytest_plan] {resolved['profile']}/{phase['name']}: {' '.join(phase['argv'])}",
            flush=True,
        )
        completed = subprocess.run(argv, cwd=cwd, env=environ, check=False)
        if completed.returncode != 0:
            return completed.returncode
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="pytest_plan.py",
        description="后端测试参数解析器：参数只在 api/tests/pytest-plan.json",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)
    run_parser = subparsers.add_parser("run", help="按档位跑一遍 pytest")
    run_parser.add_argument("profile", nargs="?", help="档位名（sqlite / postgres）")
    run_parser.add_argument("--profile", dest="profile_option", default=None, help="同上，选项写法")
    explain_parser = subparsers.add_parser("explain", help="打印解析出的 argv（JSON）")
    explain_parser.add_argument("profile", nargs="?", help="档位名（sqlite / postgres）")
    explain_parser.add_argument(
        "--profile", dest="profile_option", default=None, help="同上，选项写法"
    )
    args = parser.parse_args(argv)
    profile_name = args.profile or args.profile_option
    if not profile_name:
        print("[pytest_plan] 缺少档位名（sqlite / postgres）", file=sys.stderr)
        return 2
    try:
        plan = load_plan()
        resolved = resolve(plan, profile_name, dict(os.environ))
    except PlanError as error:
        print(f"[pytest_plan] {error}", file=sys.stderr)
        return 2
    if args.command == "explain":
        print(json.dumps(resolved, ensure_ascii=False, indent=2))
        return 0
    return _run(resolved)


if __name__ == "__main__":
    raise SystemExit(main())
