"""Audit trail writer: one shape for every recorded actor action.

Callers name the actor, the action verb, the entity the action applied to and a
free-form detail payload; the id and timestamp are filled here so no caller
invents its own audit row. The table is append-only and never updated.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.ids import new_id
from l01_core.timeutil import now_ms
from l04_repo.orm import (
    ApiKeyORM,
    AuditLogORM,
    McpServiceORM,
    PublicModelORM,
    UpstreamModelORM,
    UpstreamORM,
    UserORM,
)
from l04_repo.repository import AUDIT_REPO


def require_actor(actor: str, *, operation: str = "审计操作") -> str:
    """Reject missing attribution before any mutation, audit or network probe.

    HTTP callers always pass ``principal.username``; background jobs and seed
    scripts pass an explicit system actor. Never let an empty value silently
    become an unattributable audit row.
    """
    if not isinstance(actor, str) or not actor.strip():
        raise ValueError(f"{operation}必须提供非空 actor")
    return actor


def write_audit(
    session: Session,
    *,
    actor: str,
    action: str,
    entity_type: str,
    entity_id: str,
    detail_json: str = "{}",
) -> None:
    """Append one audit row."""
    AUDIT_REPO.add(
        session,
        AuditLogORM(
            id=new_id("aud"),
            actor=actor,
            action=action,
            entity_type=entity_type,
            entity_id=entity_id,
            detail_json=detail_json,
            created_at_ms=now_ms(),
        ),
    )


# 分类（票 129）：审计列表按「对象类别」聚合 entity_type，给出稳定词表供筛选。新增一个
# entity_type 必须登记到这里，否则它只会在「其他」里出现——tests/unit/test_audit_categories.py
# 会扫源码里实际写出的 entity_type 与本表比对，漏登记直接失败。
CATEGORIES: dict[str, tuple[str, ...]] = {
    "channel": ("upstream",),
    "model": ("upstream_model", "public_model"),
    "key": ("api_key",),
    "user": ("user",),
    "availability": ("availability_rule",),
    "config": ("config", "oidc_config"),
    "mcp": (
        "mcp_service",
        "mcp_upstream",
        "mcp_use_decision",
        "mcp_tool_invocation",
    ),
}
CATEGORY_OF_ENTITY_TYPE: dict[str, str] = {
    entity: category for category, entities in CATEGORIES.items() for entity in entities
}


def category_of(entity_type: str) -> str:
    """One stored entity_type → its filter category ("other" when unregistered)."""
    return CATEGORY_OF_ENTITY_TYPE.get(entity_type, "other")


# ---------------------------------------------------------------- 显示名（票 160）
#
# 界面上一律读中文动作名与对象名称，原始值（action / entity_id / actor）仍随行返回：
# 按动作筛选按原值匹配，排障时也要能看到库里存的是什么。新增动作或 entity_type 必须
# 登记到这里，tests/unit/test_audit_readability.py 会扫源码里实际写出的字面量对账。

#: entity_type → 中文名词，与动词拼成「新建上游渠道」这类动作名。
ENTITY_NOUNS: dict[str, str] = {
    "upstream": "上游渠道",
    "upstream_model": "上游模型",
    "public_model": "公开模型",
    "api_key": "连接密钥",
    "user": "用户",
    "availability_rule": "可用性规则",
    "config": "配置",
    "oidc_config": "单点登录配置",
    "mcp_service": "受管服务草稿",
    "mcp_upstream": "外部工具上游",
    "mcp_use_decision": "受管服务使用授权",
    "mcp_tool_invocation": "受管服务工具调用",
}

#: 批量操作的动作名来自请求体（models/upstreams 的 enable/disable/delete），不在源码字面量里。
VERBS: dict[str, str] = {
    "create": "新建",
    "update": "修改",
    "delete": "删除",
    "enable": "启用",
    "disable": "关闭",
}

#: 固定动作：一个动作一句话，不拼词。
ACTIONS: dict[str, str] = {
    "add_key": "添加上游密钥",
    "update_key": "更新上游密钥",
    "replace_key": "替换上游密钥",
    "delete_key": "删除上游密钥",
    "batch_delete_keys": "批量删除上游密钥",
    "test_keys": "测试上游密钥",
    "set_transforms": "更新改写规则",
    "replace_targets": "更新模型目标",
    "import_models": "拉取模型清单",
    "adopt_modelsdev": "绑定模型库条目",
    "unbind_modelsdev": "解除模型库绑定",
    "issue_key": "签发连接密钥",
    "rename_key": "重命名连接密钥",
    "rotate_key": "重置连接密钥",
    "set_key_status": "切换连接密钥状态",
    "reveal_key": "查看连接密钥明文",
    "balance_topup": "余额充值",
    "config_rejected": "配置下发被拒",
    "set_secret": "设置服务秘密",
    "replace_secret": "替换服务秘密",
    "revoke_secret": "撤销服务秘密",
    "enable_service": "启用受管服务",
    "disable_service": "停用受管服务",
    "cleanup_service": "清理受管服务实例",
    "delete_service": "删除受管服务",
    "update_audience": "修改受管服务受众",
    "authorize_use": "授权使用受管服务",
    "invoke_tool": "调用受管服务工具",
    "test_upstream": "测试外部工具上游",
    "unchanged": "无变更",
    "rejected": "已拒绝",
}

#: probe_<kind> 的尾巴（见 l05_service/upstream_ops.probe）。
PROBE_LABELS: dict[str, str] = {"test": "测试连通性", "discover": "拉取模型清单"}


def action_label(entity_type: str, action: str) -> str:
    """One stored action → the audit list label; unknown verbs stay verbatim."""
    if action in VERBS:
        return VERBS[action] + ENTITY_NOUNS.get(entity_type, "")
    if action.startswith("probe_"):
        return PROBE_LABELS.get(action[len("probe_") :], "测试连通性")
    return ACTIONS.get(action, action)


def display_names(
    session: Session, wanted: Iterable[tuple[str, str]]
) -> dict[tuple[str, str], str]:
    """(entity_type, entity_id) → 人读的名字；查不到就不返回，调用方回退原值。"""
    ids_by_type: dict[str, set[str]] = {}
    for entity_type, entity_id in wanted:
        if entity_id:
            ids_by_type.setdefault(entity_type, set()).add(entity_id)

    names: dict[tuple[str, str], str] = {}

    def _collect(entity_type: str, statement: Any) -> None:
        for row in session.execute(statement).all():
            label = next((value for value in row[1:] if value), "")
            if label:
                names[(entity_type, row[0])] = label

    ids = ids_by_type.get("upstream")
    if ids:
        _collect(
            "upstream", select(UpstreamORM.id, UpstreamORM.name).where(UpstreamORM.id.in_(ids))
        )
    ids = ids_by_type.get("upstream_model")
    if ids:
        _collect(
            "upstream_model",
            select(UpstreamModelORM.id, UpstreamModelORM.name).where(UpstreamModelORM.id.in_(ids)),
        )
    ids = ids_by_type.get("public_model")
    if ids:
        _collect(
            "public_model",
            select(PublicModelORM.id, PublicModelORM.name).where(PublicModelORM.id.in_(ids)),
        )
    ids = ids_by_type.get("api_key")
    if ids:
        # 名字为空的密钥回退到前缀，总比只显示 ID 有用。
        _collect(
            "api_key",
            select(ApiKeyORM.id, ApiKeyORM.name, ApiKeyORM.prefix).where(ApiKeyORM.id.in_(ids)),
        )
    ids = ids_by_type.get("user")
    if ids:
        _collect(
            "user", select(UserORM.id, UserORM.name, UserORM.username).where(UserORM.id.in_(ids))
        )
    ids = ids_by_type.get("mcp_service")
    if ids:
        _collect(
            "mcp_service",
            select(McpServiceORM.id, McpServiceORM.name).where(McpServiceORM.id.in_(ids)),
        )
    ids = ids_by_type.get("mcp_use_decision")
    if ids:
        _collect(
            "mcp_use_decision",
            select(McpServiceORM.id, McpServiceORM.name).where(McpServiceORM.id.in_(ids)),
        )
    ids = ids_by_type.get("mcp_tool_invocation")
    if ids:
        _collect(
            "mcp_tool_invocation",
            select(McpServiceORM.id, McpServiceORM.name).where(McpServiceORM.id.in_(ids)),
        )
    # availability_rule 与 config 没有名称列：不返回，调用方回退原 ID。
    return names
