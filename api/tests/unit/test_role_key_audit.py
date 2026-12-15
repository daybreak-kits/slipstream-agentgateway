"""W6 ticket 21: old console role keys must be gone from system source and UI.

The audit intentionally targets role-key positions instead of banning the words
"user"/"agent" everywhere: API consumers, chat message roles and `user_id`
fields keep their domain meaning. The migration script and its fixtures are the
only places allowed to spell the retired keys.
"""

from __future__ import annotations

import re
from pathlib import Path

from l05_service import rbac
from l06_api.schemas import UserCreate

REPO_ROOT = Path(__file__).resolve().parents[3]
API_SRC = REPO_ROOT / "api" / "src"
WEB_SRC = REPO_ROOT / "web" / "src"

OLD_KEYS = ("user", "agent", "owner", "operator", "viewer")
OLD = "|".join(OLD_KEYS)


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _object_block(text: str, header: str) -> str:
    start = text.index(header)
    end = text.index("\n};", start)
    return text[start:end]


def test_builtin_role_registry_has_only_new_keys_and_display_names() -> None:
    assert rbac.BUILTIN_ROLE_KEYS == frozenset({"admin", "customer", "reseller"})
    assert {role.key: role.name for role in rbac.BUILTIN_ROLES} == {
        "admin": "管理用户",
        "customer": "客户",
        "reseller": "分销商",
    }
    # The retired keys are not aliases: lookups fail closed instead of mapping.
    for old in OLD_KEYS:
        assert rbac.role_definition(old) is None
        assert rbac.permissions_for_role_key(old) == frozenset()
    assert not hasattr(rbac, "normalize_role_key")
    assert not hasattr(rbac, "LEGACY_ROLE_ALIASES")
    assert not hasattr(rbac, "BUILTIN_ROLE_USER")
    assert not hasattr(rbac, "BUILTIN_ROLE_AGENT")


def test_user_create_contract_defaults_to_customer() -> None:
    assert UserCreate.model_fields["role"].default == "customer"


def test_api_source_has_no_retired_role_key_positions() -> None:
    patterns = (
        re.compile(r"\bBUILTIN_ROLE_(?:USER|AGENT)\b"),
        re.compile(r"\bLEGACY_ROLE_ALIASES?\b|\bnormalize_role_key\b"),
        re.compile(rf"\brole\s*=\s*[\"'](?:{OLD})[\"']"),
        re.compile(rf"\brole\s*:\s*str\s*=\s*[\"'](?:{OLD})[\"']"),
        re.compile(rf"\brole\s*:\s*str\s*=\s*Field\(default=[\"'](?:{OLD})[\"']"),
        re.compile(rf"\.role\s*=\s*[\"'](?:{OLD})[\"']"),
    )
    violations: list[str] = []
    for path in sorted(API_SRC.rglob("*.py")):
        text = _read(path)
        for pattern in patterns:
            for match in pattern.finditer(text):
                line = text.count("\n", 0, match.start()) + 1
                violations.append(f"{path.relative_to(REPO_ROOT)}:{line}: {match.group(0)}")
    assert not violations, "api/src still spells retired role keys:\n" + "\n".join(violations)


def test_frontend_role_constants_only_contain_new_keys() -> None:
    roles_ts = _read(WEB_SRC / "components" / "governance" / "roles.ts")
    declared = re.search(r"export const ADMIN_ROLES[^=]*=\s*\[(.*?)\];", roles_ts, re.S)
    assert declared, "ADMIN_ROLES must stay a literal list"
    admin_roles = re.findall(r"[\"']([^\"']+)[\"']", declared.group(1))
    assert admin_roles == ["admin", "customer", "reseller"]

    # ROLE_TONE 是批次 4 遗留的死导出，W11 后清理批次已删除；这里只守仍在用的两张表。
    for header in (
        "export const ROLE_LABEL",
        "export const ROLE_HINT",
    ):
        block = _object_block(roles_ts, header)
        keys = re.findall(r"^\s*([a-z_]+)\s*:", block, re.M)
        assert set(keys) == {"admin", "customer", "reseller"}, (header, keys)

    for old in OLD_KEYS:
        assert f'"{old}"' not in roles_ts
        assert f"'{old}'" not in roles_ts
    assert 'customer: "客户"' in roles_ts
    assert 'reseller: "分销商"' in roles_ts

    users_ts = _read(WEB_SRC / "pages" / "users.tsx")
    options = re.search(r"const BUILTIN_ROLE_OPTIONS = \[(.*?)\];", users_ts, re.S)
    assert options, "BUILTIN_ROLE_OPTIONS must stay a literal fallback list"
    option_keys = re.findall(r"key:\s*[\"']([^\"']+)[\"']", options.group(1))
    assert option_keys == ["admin", "customer", "reseller"]

    # 演示 fixtures 已随批次 4 删除；这里只保留仍在产线代码里的兜底与文案。
    # 票 151 起新建用户弹窗的默认角色收成一个常量（初值、重置、脏基线同源），
    # 不再用「roles[0] ?? "customer"」的兜底写法；编辑弹窗仍按当前用户角色回落。
    create_dialog = _read(WEB_SRC / "components" / "users" / "create-user-dialog.tsx")
    assert 'DEFAULT_NEW_USER_ROLE = "customer"' in create_dialog
    assert "useState<string>(DEFAULT_NEW_USER_ROLE)" in create_dialog
    assert '?? "user"' not in create_dialog

    edit_dialog = _read(WEB_SRC / "components" / "users" / "edit-user-dialog.tsx")
    assert '?? "customer"' in edit_dialog
    assert '?? "user"' not in edit_dialog

    playground = _read(WEB_SRC / "pages" / "playground.tsx")
    assert 'role === "owner"' not in playground
    assert 'role === "admin"' in playground

    auth_types = _read(WEB_SRC / "types.ts")
    assert 'role: "admin" | "agent" | "user"' not in auth_types
    # 旧管理员视图（AdminAccount）已随 ADR-019 删除：角色键不再由手写类型声明，
    # 生成契约只暴露 role: string，枚举以 users.tsx 的 ROLE 列表为准（上面已断言）。
    assert "AdminAccount" not in auth_types


def test_generated_contract_has_no_retired_role_key_literals() -> None:
    contract = _read(WEB_SRC / "generated" / "contract.ts")
    retired = re.search(rf"\brole\??\s*:\s*[\"'](?:{OLD})[\"']", contract)
    assert retired is None, retired.group(0) if retired else ""
    assert "role: string;" in contract
    # A role enum must never sneak a retired key into the generated surface.
    assert 'role: "admin"' not in contract
