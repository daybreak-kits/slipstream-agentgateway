"""Permission registry and built-in roles for the console (ticket 03).

A permission key is "resource:action" ("users:read", "billing:cost"). The
registry below is the single source of truth: role payloads are validated
against it, "GET /api/v1/permissions" renders it, and the "require(...)"
dependencies in l06_api reference these exact strings.

Roles are rows, not code: "admin_roles" stores key/name/permission list and
"users.role" stores the key. The three built-in roles are seeded on startup and
can never be deleted. Authorization checks always test a permission, never a
role name, so a custom role behaves like a built-in one with the same grant set.
W6 ticket 21 retired the old user/agent keys (and the owner/operator/viewer
input aliases): migration is a database script, never an in-code alias.
"""

from __future__ import annotations

import json
from collections.abc import Iterable
from dataclasses import dataclass

from l01_core.errors import AppError, ErrorCode
from l02_domain.mcp import MCP_MANAGE_PERMISSION, MCP_USE_PERMISSION


@dataclass(frozen=True)
class Permission:
    """One "resource:action" capability shown in the permission matrix."""

    key: str
    label: str
    group: str
    description: str = ""
    #: 高危治理能力：界面必须把代价写在授权处（ticket 01 MCP 管理）。
    high_risk: bool = False
    #: 新建自定义角色未显式提交权限清单时的默认授予键。
    default_for_new_role: bool = False


# Group order used by the console permission matrix.
PERMISSION_GROUPS: tuple[str, ...] = (
    "主数据",
    "流量治理",
    "治理",
    "MCP",
    "计费",
    "用量",
    "账号",
    "模型试验",
)


PERMISSIONS: tuple[Permission, ...] = (
    # 主数据
    Permission("upstreams:read", "查看上游渠道", "主数据"),
    Permission("upstreams:write", "维护上游渠道", "主数据"),
    Permission("upstream_models:read", "查看上游模型", "主数据"),
    Permission("upstream_models:write", "维护上游模型", "主数据"),
    Permission("public_models:read", "查看公开模型", "主数据"),
    Permission("public_models:write", "维护公开模型", "主数据"),
    Permission("model_targets:read", "查看模型路由", "主数据"),
    Permission("model_targets:write", "维护模型路由", "主数据"),
    # 流量治理
    Permission("availability:read", "查看可用性规则", "流量治理"),
    Permission("availability:write", "维护可用性规则", "流量治理"),
    Permission("transforms:read", "查看流量变换", "流量治理"),
    Permission("transforms:write", "维护流量变换", "流量治理"),
    # 治理
    Permission("config:read", "查看配置版本", "治理"),
    Permission("config:write", "发布/回滚配置", "治理"),
    Permission("settings:read", "查看控制台设置", "治理"),
    Permission("settings:write", "修改控制台设置", "治理"),
    Permission("audits:read", "查看审计日志", "治理"),
    Permission("policies:read", "查看策略与护栏", "治理"),
    Permission(
        "policies:write",
        "维护策略与护栏",
        "治理",
        "不含 MCP 管理；MCP 管理由独立高危权限 mcp:manage 管控",
    ),
    # MCP（ticket 01）：管理与使用是两个独立权限。manage 能决定运行哪些受批来源
    # 并让它们接触秘密，是高危执行面；use 是所有活跃账号默认拥有的消费能力。
    Permission(
        MCP_MANAGE_PERMISSION,
        "管理托管 MCP",
        "MCP",
        "高危能力：决定受批来源是否被运行并接触秘密，只应授予可信管理员；"
        "按既有规则可由 roles:write 显式授予自定义角色，但不因普通角色编辑权成为普通权限",
        high_risk=True,
    ),
    Permission(
        MCP_USE_PERMISSION,
        "使用已开放的 MCP",
        "MCP",
        "默认授予所有目标活跃账号（含内置管理员、分销商、客户与自定义角色）；"
        "可在消费侧目录中发现已开放且就绪的受管服务，并由实时使用授权判定是否获准；"
        "真实工具调用转发与执行器尚未交付，不授予任何管理能力",
        default_for_new_role=True,
    ),
    # 计费
    Permission("prices:read", "查看价格表", "计费"),
    Permission("prices:write", "维护价格表与汇率", "计费"),
    Permission("billing:cost", "查看成本与毛利", "计费", "无此权限时响应中直接不出现成本字段"),
    Permission("billing:spend", "查看己方花费", "计费", "充值/扣费/消费金额"),
    Permission("billing:subtree", "查看下级花费", "计费", "分销商查看自己子树的消费"),
    # ADR-070 / 审计 A01：所有改余额的操作统一只认这个显式授信权限，默认只给内置 admin。
    Permission(
        "billing:credit",
        "调整用户余额（授信）",
        "计费",
        "充值、调账、带初始余额建号、批量充值；等同发钱，只授予可信管理员",
    ),
    Permission("ledger:read", "查看账本", "计费"),
    # 用量
    Permission("logs:read", "查看调用日志", "用量"),
    Permission("auth_failures:read", "查看认证失败", "用量", "AG 客户端密钥认证失败的安全审计"),
    Permission("logs:pull", "拉取上游用量", "用量"),
    Permission("reports:read", "查看报表与看板", "用量"),
    # 账号
    Permission("users:read", "查看用户", "账号"),
    Permission("users:create", "创建用户", "账号"),
    Permission("users:update", "修改用户", "账号"),
    Permission("users:delete", "删除用户", "账号"),
    Permission("apikeys:read", "查看客户端密钥", "账号"),
    Permission("apikeys:write", "维护客户端密钥", "账号"),
    # W10 ticket 44: the two "admin screen" keys had zero enforcement points in
    # the backend (role assignment is guarded by users:update plus the grant rule
    # in user_tree) and the console nav gated the roles page on the view half of
    # that dead pair while the route required roles:read. Retired per ADR-019 注记 8.
    Permission("roles:read", "查看角色与权限矩阵", "账号"),
    # ADR-071 / 审计 A08：走超管等价口径，不限制授权范围，但必须在授予处讲明。
    Permission(
        "roles:write",
        "维护角色与权限矩阵",
        "账号",
        "等同超级管理员：可创建、编辑任意角色并授予任意权限，请只授予可信管理员",
    ),
    # 模型试验
    Permission("playground:use", "使用模型试验台", "模型试验"),
)


PERMISSION_KEYS: frozenset[str] = frozenset(permission.key for permission in PERMISSIONS)


@dataclass(frozen=True)
class RoleDefinition:
    """A built-in role: seeded on startup, never deletable."""

    key: str
    name: str
    description: str
    permissions: frozenset[str]
    builtin: bool = True
    all_permissions: bool = False


BUILTIN_ROLE_ADMIN = "admin"
BUILTIN_ROLE_CUSTOMER = "customer"
BUILTIN_ROLE_RESELLER = "reseller"

# W10 ticket 44 (ADR-019 修订注记 2026-11-24 第 1 条): 客户只看自己的。上游
# 渠道、网关策略、护栏与 MCP、审计日志、配置版本、运营设置、价目表与可用性/
# 流量变换的只读权限一律去掉——客户能看的只有下面这一份清单。
# 公开模型售价的读取挂在 public_models:read 下（price rows are part of the
# public model read; see routers_billing.public_model_prices）。
_CUSTOMER_PERMISSIONS: frozenset[str] = frozenset(
    {
        "public_models:read",
        "ledger:read",
        "logs:read",
        "reports:read",
        MCP_USE_PERMISSION,
        # 自己的花费、自己的用量报表、模型试验台
        "billing:spend",
        "playground:use",
        # 自助连接密钥（W7 B 方案）：customer 只读/签发自己的密钥；
        # 行级维护同样只作用于自己的密钥（routers_apikeys 的 user scope 兜底）。
        "apikeys:read",
        "apikeys:write",
    }
)

_RESELLER_PERMISSIONS: frozenset[str] = _CUSTOMER_PERMISSIONS | {
    "users:read",
    "users:create",
    "users:update",
    "billing:subtree",
}

BUILTIN_ROLES: tuple[RoleDefinition, ...] = (
    RoleDefinition(
        key=BUILTIN_ROLE_ADMIN,
        name="管理用户",
        description="拥有全部权限，可维护角色、管理员与所有配置",
        permissions=frozenset(),
        all_permissions=True,
    ),
    RoleDefinition(
        key=BUILTIN_ROLE_CUSTOMER,
        name="客户",
        description="只看自己的日志、账本、报表与花费，可试用模型",
        permissions=_CUSTOMER_PERMISSIONS,
    ),
    RoleDefinition(
        key=BUILTIN_ROLE_RESELLER,
        name="分销商",
        description="在客户基础上可创建下级客户并查看子树花费",
        permissions=_RESELLER_PERMISSIONS,
    ),
)

BUILTIN_ROLE_KEYS: frozenset[str] = frozenset(role.key for role in BUILTIN_ROLES)


def role_definition(role_key: str) -> RoleDefinition | None:
    """Built-in definition for a canonical role key; unknown keys return None."""
    for definition in BUILTIN_ROLES:
        if definition.key == role_key:
            return definition
    return None


def permissions_for_role_key(role_key: str) -> frozenset[str]:
    """Built-in permissions for a role key; unknown keys fail closed (empty set)."""
    definition = role_definition(role_key)
    if definition is None:
        return frozenset()
    if definition.all_permissions:
        return PERMISSION_KEYS
    return definition.permissions


def default_permissions_for_new_role() -> frozenset[str]:
    """Default grants for a new custom role when the caller omits permissions."""
    return frozenset(
        permission.key for permission in PERMISSIONS if permission.default_for_new_role
    )


def validate_permission_keys(keys: object) -> frozenset[str]:
    """Validate a role's permission list against the registry."""
    if not isinstance(keys, (list, tuple, set, frozenset)):
        raise AppError(ErrorCode.VALIDATION_ERROR, "permissions 必须是字符串数组")
    requested = {str(key) for key in keys}
    unknown = sorted(requested - PERMISSION_KEYS)
    if unknown:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "存在未注册的权限键",
            details={"unknown": unknown},
        )
    return frozenset(requested)


def parse_permissions_json(raw: str) -> frozenset[str]:
    """Parse admin_roles.permissions_json defensively (unknown keys are dropped)."""
    try:
        data = json.loads(raw or "[]")
    except (TypeError, ValueError):
        return frozenset()
    if not isinstance(data, list):
        return frozenset()
    return frozenset(str(item) for item in data if str(item) in PERMISSION_KEYS)


def require_permission(permissions: Iterable[str] | None, permission: str) -> None:
    """Raise 403 when the principal's permission set lacks the required key."""
    granted = set(permissions or ())
    if permission not in granted:
        raise AppError(
            ErrorCode.FORBIDDEN,
            "缺少权限 " + permission,
            details={"permission": permission},
        )
