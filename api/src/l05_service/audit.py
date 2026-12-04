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
