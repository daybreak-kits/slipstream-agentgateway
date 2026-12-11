"""Audit trail writer: one shape for every recorded actor action.

Callers name the actor, the action verb, the entity the action applied to and a
free-form detail payload; the id and timestamp are filled here so no caller
invents its own audit row. The table is append-only and never updated.
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from l01_core.ids import new_id
from l01_core.timeutil import now_ms
from l04_repo.orm import AuditLogORM
from l04_repo.repository import AUDIT_REPO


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
    "config": ("config",),
}
CATEGORY_OF_ENTITY_TYPE: dict[str, str] = {
    entity: category for category, entities in CATEGORIES.items() for entity in entities
}


def category_of(entity_type: str) -> str:
    """One stored entity_type → its filter category ("other" when unregistered)."""
    return CATEGORY_OF_ENTITY_TYPE.get(entity_type, "other")
