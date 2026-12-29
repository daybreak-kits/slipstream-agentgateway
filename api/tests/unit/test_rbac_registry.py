"""Permission registry invariants (ticket 03): keys, built-in roles, 403 gate."""

from __future__ import annotations

from pathlib import Path

import pytest

from l01_core.errors import AppError, ErrorCode
from l05_service import rbac

# W10 ticket 44 (ADR-019 注记 2026-11-24): 客户只保留「自己的」这份清单。
CUSTOMER_PERMISSION_KEYS: frozenset[str] = frozenset(
    {
        "public_models:read",
        "ledger:read",
        "billing:spend",
        "logs:read",
        "reports:read",
        "playground:use",
        "apikeys:read",
        "apikeys:write",
        # ticket 01：所有目标活跃账号默认拥有 MCP 使用权，不获得管理权。
        "mcp:use",
    }
)
RESELLER_EXTRA_KEYS: frozenset[str] = frozenset(
    {"users:read", "users:create", "users:update", "billing:subtree"}
)
# Built by concatenation so the repo-wide check below never matches its own
# source line while the retired keys stay greppable in this assertion.
RETIRED_PERMISSION_KEYS: tuple[str, ...] = ("admins" + ":read", "admins" + ":write")


def test_permission_keys_use_resource_action_form() -> None:
    for permission in rbac.PERMISSIONS:
        resource, separator, action = permission.key.partition(":")
        assert separator == ":", permission.key
        assert resource and action, permission.key
        assert permission.key == permission.key.lower()
        assert permission.label and permission.group


def test_every_permission_key_is_registered_once() -> None:
    keys = [permission.key for permission in rbac.PERMISSIONS]
    assert len(keys) == len(set(keys))
    assert set(keys) == rbac.PERMISSION_KEYS


def test_builtin_roles_only_grant_registered_permissions() -> None:
    for role in rbac.BUILTIN_ROLES:
        unknown = role.permissions - rbac.PERMISSION_KEYS
        assert not unknown, (role.key, sorted(unknown))


def test_three_builtin_roles_carry_the_console_names() -> None:
    names = {role.key: role.name for role in rbac.BUILTIN_ROLES}
    assert names == {"admin": "管理用户", "customer": "客户", "reseller": "分销商"}


def test_admin_role_is_all_permissions() -> None:
    by_key = {role.key: role for role in rbac.BUILTIN_ROLES}
    assert by_key["admin"].all_permissions is True
    assert by_key["admin"].builtin is True


def test_billing_credit_is_an_explicit_admin_only_credit_authority() -> None:
    """ADR-070 / 审计 A01：授信权限独立注册；默认只内置 admin 持有，reseller/customer 没有。"""
    assert "billing:credit" in rbac.PERMISSION_KEYS
    assert "billing:credit" in rbac.permissions_for_role_key("admin")
    assert "billing:credit" not in rbac.permissions_for_role_key("reseller")
    assert "billing:credit" not in rbac.permissions_for_role_key("customer")
    entry = next(item for item in rbac.PERMISSIONS if item.key == "billing:credit")
    assert entry.group == "计费"
    assert "充值" in entry.description and "调账" in entry.description


def test_roles_write_is_documented_as_super_admin_equivalent() -> None:
    """ADR-071 / 审计 A08：roles:write 走超管等价口径，权限登记表的说明必须讲明。"""
    permission = next(item for item in rbac.PERMISSIONS if item.key == "roles:write")
    assert "超级管理员" in permission.description
    assert "任意权限" in permission.description


def test_registry_retires_the_two_admins_keys() -> None:
    """ticket 44 / ADR-019 注记 8：两个零强制点的键退役，注册表 39 -> 37；
    W10 review-12 增加 auth_failures:read，37 -> 38；
    审计 A01 / ADR-070 增加 billing:credit，38 -> 39；
    2026-12-29 MCP 托管第一切片增加 mcp:manage / mcp:use，39 -> 41。
    """
    assert len(rbac.PERMISSIONS) == 41
    assert len(rbac.PERMISSION_KEYS) == 41
    for retired in RETIRED_PERMISSION_KEYS:
        assert retired not in rbac.PERMISSION_KEYS


def test_customer_role_is_exactly_the_self_service_set() -> None:
    customer = rbac.role_definition("customer")
    assert customer is not None
    assert customer.permissions == CUSTOMER_PERMISSION_KEYS


def test_reseller_role_is_customer_plus_subtree_management() -> None:
    reseller = rbac.role_definition("reseller")
    assert reseller is not None
    assert reseller.permissions == CUSTOMER_PERMISSION_KEYS | RESELLER_EXTRA_KEYS


def test_customer_and_reseller_hold_apikeys_self_service_permissions() -> None:
    # W7 C10 / B 方案：自助密钥要求 customer/reseller 拥有 apikeys:read/write；
    # reseller 从 customer 继承，两者的密钥操作都只受 user scope 限制。
    customer = rbac.role_definition("customer")
    reseller = rbac.role_definition("reseller")
    assert {"apikeys:read", "apikeys:write"} <= customer.permissions
    assert {"apikeys:read", "apikeys:write"} <= reseller.permissions


def test_retired_role_names_are_not_aliases() -> None:
    # W6/21: no compatibility layer - old keys must fail closed and be migrated
    # in the database, never silently mapped to a built-in role.
    for old in ("user", "agent", "owner", "operator", "viewer"):
        assert rbac.role_definition(old) is None
        assert rbac.permissions_for_role_key(old) == frozenset()
    assert not hasattr(rbac, "normalize_role_key")
    assert not hasattr(rbac, "LEGACY_ROLE_ALIASES")


def test_require_permission_rejects_with_403() -> None:
    with pytest.raises(AppError) as raised:
        rbac.require_permission({"users:read"}, "users:write")
    assert raised.value.code == ErrorCode.FORBIDDEN
    assert raised.value.status_code == 403
    assert "users:write" in raised.value.message


def test_require_permission_allows_granted_key() -> None:
    rbac.require_permission({"users:read"}, "users:read")


def test_mcp_permissions_are_independent_with_high_risk_manage_and_default_use() -> None:
    """ticket 01：管理与使用分开；manage 显式警示高危，use 是新角色默认。"""
    by_key = {permission.key: permission for permission in rbac.PERMISSIONS}
    manage = by_key["mcp:manage"]
    use = by_key["mcp:use"]
    assert manage.group == use.group == "MCP"
    assert manage.label and use.label
    assert manage.high_risk is True
    assert use.high_risk is False
    assert manage.default_for_new_role is False
    assert use.default_for_new_role is True
    policies_write = by_key["policies:write"]
    assert "MCP" not in policies_write.label
    assert "不含 MCP 管理" in policies_write.description
    for phrase in ("受批来源", "运行", "秘密", "可信管理员", "高危", "roles:write", "显式"):
        assert phrase in manage.description, phrase
    for role_key in ("admin", "customer", "reseller"):
        granted = rbac.permissions_for_role_key(role_key)
        assert "mcp:use" in granted, role_key
        assert ("mcp:manage" in granted) is (role_key == "admin"), role_key
    assert rbac.default_permissions_for_new_role() == frozenset({"mcp:use"})


def test_unknown_permission_key_is_rejected_on_registration() -> None:
    with pytest.raises(AppError) as raised:
        rbac.validate_permission_keys(["users:read", "billing:teleport"])
    assert raised.value.code == ErrorCode.VALIDATION_ERROR
    assert raised.value.details["unknown"] == ["billing:teleport"]


# web/scripts 与 web/tests 一样参与退役键扫描：纯前端静态门禁/门禁夹具已归置到 web/scripts。
_CODE_TREES: tuple[str, ...] = ("api/src", "api/tests", "web/src", "web/scripts", "web/tests")
_CODE_SUFFIXES = frozenset({".py", ".ts", ".tsx", ".mjs", ".js", ".json"})


def test_retired_permission_keys_are_not_referenced_by_any_code() -> None:
    """工位乙验收：两个退役键全仓搜不到（只扫代码，docs/ 与 issue 保留历史）。"""
    root = Path(__file__).resolve().parents[3]
    offenders: list[str] = []
    for tree in _CODE_TREES:
        for path in sorted((root / tree).rglob("*")):
            if not path.is_file() or path.suffix not in _CODE_SUFFIXES:
                continue
            text = path.read_text(encoding="utf-8", errors="ignore")
            offenders.extend(
                f"{path.relative_to(root)}: {key}" for key in RETIRED_PERMISSION_KEYS if key in text
            )
    assert offenders == []
