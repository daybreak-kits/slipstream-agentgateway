"""Ticket 189: one number, one exit.

Cross-surface numbers (the suspension line, the page-size default, the list
total cap, the "all" filter sentinel) have exactly one definition each: the
backend constant. `ops/contract/gen_ts.py` exports them into
`web/src/generated/contract.ts`, and the web gate
(`web/scripts/check-ui-foundation.mjs` section 18) keeps the UI from retyping
them. This test pins the backend half: no list route may carry its own copy of
the page-size default, and the suspension line may be defined and negated in
exactly one module.
"""

from __future__ import annotations

import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
API_SRC = REPO_ROOT / "api" / "src"
API_DIR = API_SRC / "l06_api"

PAGE_SIZE_DEFAULT_RE = re.compile(r"page_size:\s*int\s*=\s*([^,\n)]+)")
INTEGER_LITERAL_RE = re.compile(r"^[0-9][0-9_]*$")


def _lines(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8").splitlines()


def _assignments(name: str) -> list[str]:
    """Files under api/src with a module-level ``<name> = ...`` line."""
    pattern = re.compile(rf"^{re.escape(name)}\s*=")
    return [
        path.relative_to(API_SRC).as_posix()
        for path in sorted(API_SRC.rglob("*.py"))
        if any(pattern.match(line) for line in _lines(path))
    ]


def test_list_routes_share_the_page_size_default() -> None:
    offenders: list[str] = []
    for path in sorted(API_DIR.glob("routers_*.py")):
        for line_number, line in enumerate(_lines(path), 1):
            for match in PAGE_SIZE_DEFAULT_RE.finditer(line):
                if INTEGER_LITERAL_RE.match(match.group(1).strip()):
                    offenders.append(f"{path.name}:{line_number}: {line.strip()}")
    assert offenders == [], (
        "路由签名不得再写死每页条数：改成 `page_size: int = DEFAULT_PAGE_SIZE`，"
        "并从 l06_api.deps 导入 DEFAULT_PAGE_SIZE（唯一真源在 deps.py）：\n" + "\n".join(offenders)
    )


def test_the_suspension_line_is_defined_once() -> None:
    assert _assignments("SUSPEND_THRESHOLD_MICRO") == ["l05_service/suspension.py"]
    assert _assignments("MIN_BALANCE_MICRO") == [], (
        "停用线只有一个常量 SUSPEND_THRESHOLD_MICRO（api/src/l05_service/suspension.py）；"
        "它的别名会让阈值再次裂变，删掉并从 suspension 导入"
    )


def test_testing_access_uses_the_shared_line() -> None:
    source = (API_SRC / "l05_service" / "testing_access.py").read_text(encoding="utf-8")
    assert "from l05_service.suspension import" in source, (
        "testing_access 必须从 suspension 取停用线，不要自己再写 10_000"
    )
    assert "SUSPEND_THRESHOLD_MICRO" in source


def test_onboarding_does_not_negate_the_line_by_hand() -> None:
    source = (API_SRC / "l06_api" / "routers_onboarding.py").read_text(encoding="utf-8")
    assert "balance_micro >" not in source, (
        "「余额是否高于停用线」由 suspension 的判定给出（is_balance_usable），"
        "不要在路由里手写取反比较：取反写法迟早和判定本身漂移"
    )
    assert "suspension.is_balance_usable(" in source


def test_the_list_total_cap_is_defined_once() -> None:
    assert _assignments("TOTAL_CAP") == ["l04_repo/paging.py"]
