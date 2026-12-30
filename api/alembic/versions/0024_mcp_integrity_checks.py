"""0024 add named single-column CHECK protection to MCP service tables.

Only invariants already required by the management/lifecycle model are added:
positive versions, non-negative counters/leases, and the closed sets of desired,
cleanup and audience modes. No cross-column combinations are enforced, so existing
legal and transitional states keep their meaning. The named checks are shared with
the ORM models through l04_repo.mcp_constraints; SQLite uses batch table copies while
PostgreSQL uses ordinary named ALTER TABLE ADD/DROP CONSTRAINT.

Before adding checks, upgrades irreversibly retire legacy active bindings that are not
on their service's current snapshot (historical source-switch orphans). Their ciphertext
and version tag are erased, a system actor and timestamp are recorded, one revoke_secret
audit row per erased binding records the original snapshot/source/slot metadata, and
each affected service's binding_revision fence advances once. Current-snapshot active
bindings and already-revoked tombstones are untouched. Downgrade removes only the named
checks; it never restores erased credential material or deletes migration audit evidence.

Revision ID: 0024
Revises: 0023
Create Date: 2026-12-30
"""

from __future__ import annotations

import hashlib
import json
import time

import sqlalchemy as sa
from alembic import op

from l04_repo.mcp_constraints import MCP_SERVICE_CHECKS, MCP_SERVICE_VERSION_CHECKS

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None
_LEGACY_ORPHAN_ACTOR = "system:migration:0024"
_LEGACY_ORPHAN_REASON = "legacy_orphan_cleanup"
_MIGRATION_ID = "0024_mcp_integrity_checks"


def _existing_check_names(bind, table: str) -> set[str]:
    return {
        item["name"] for item in sa.inspect(bind).get_check_constraints(table) if item.get("name")
    }


def _add_missing_checks(table: str, checks) -> None:
    bind = op.get_bind()
    existing = _existing_check_names(bind, table)
    missing = [(name, condition) for name, condition in checks if name not in existing]
    if not missing:
        return
    with op.batch_alter_table(table) as batch_op:
        for name, condition in missing:
            batch_op.create_check_constraint(name, condition)


def _drop_existing_checks(table: str, checks) -> None:
    bind = op.get_bind()
    existing = _existing_check_names(bind, table)
    present = [(name, condition) for name, condition in checks if name in existing]
    if not present:
        return
    with op.batch_alter_table(table) as batch_op:
        for name, _condition in present:
            batch_op.drop_constraint(name, type_="check")


def _legacy_orphan_audit_id(binding_id: str) -> str:
    digest = hashlib.sha256(f"0024:{binding_id}:{_LEGACY_ORPHAN_REASON}".encode()).hexdigest()
    return "aud_mig0024_" + digest[:32]


def _cleanup_legacy_orphan_bindings() -> None:
    """Erase active bindings left on non-current snapshots by pre-fix source changes."""
    bind = op.get_bind()
    rows = (
        bind.execute(
            sa.text(
                "SELECT b.id, b.service_id, b.service_version, b.slot_key, b.source_id, "
                "b.source_version, b.version AS binding_version, b.version_id, "
                "s.version AS current_service_version "
                "FROM mcp_secret_bindings b "
                "JOIN mcp_services s ON s.id = b.service_id "
                "WHERE b.revoked_at_ms IS NULL AND b.service_version <> s.version "
                "ORDER BY b.service_id, b.service_version, b.slot_key, b.id"
            )
        )
        .mappings()
        .all()
    )
    if not rows:
        return
    stamp = max(1, int(time.time() * 1000))
    affected_services: set[str] = set()
    for row in rows:
        updated = bind.execute(
            sa.text(
                "UPDATE mcp_secret_bindings SET ciphertext = '', version_id = '', "
                "revoked_at_ms = :stamp, updated_by = :actor, updated_at_ms = :stamp "
                "WHERE id = :id AND revoked_at_ms IS NULL"
            ),
            {"stamp": stamp, "actor": _LEGACY_ORPHAN_ACTOR, "id": row["id"]},
        )
        if int(updated.rowcount or 0) != 1:
            raise RuntimeError("legacy orphan binding changed during migration 0024")
        service_id = str(row["service_id"])
        affected_services.add(service_id)
        audit_id = _legacy_orphan_audit_id(str(row["id"]))
        exists = bind.execute(
            sa.text("SELECT 1 FROM audit_logs WHERE id = :id"), {"id": audit_id}
        ).first()
        if exists is not None:
            continue
        detail = json.dumps(
            {
                "result": "success",
                "slot_key": row["slot_key"],
                "operation": "revoke",
                "reason": _LEGACY_ORPHAN_REASON,
                "migration": _MIGRATION_ID,
                "service_version": int(row["service_version"]),
                "current_service_version": int(row["current_service_version"]),
                "source_id": row["source_id"],
                "source_version": row["source_version"],
                "binding_version": int(row["binding_version"]),
                "version_id": row["version_id"] or "",
                "updated_at_ms": stamp,
            },
            ensure_ascii=False,
            sort_keys=True,
        )
        bind.execute(
            sa.text(
                "INSERT INTO audit_logs (id, actor, action, entity_type, entity_id, "
                "detail_json, created_at_ms) VALUES (:id, :actor, 'revoke_secret', "
                "'mcp_service', :entity_id, :detail_json, :created_at_ms)"
            ),
            {
                "id": audit_id,
                "actor": _LEGACY_ORPHAN_ACTOR,
                "entity_id": service_id,
                "detail_json": detail,
                "created_at_ms": stamp,
            },
        )
    for service_id in sorted(affected_services):
        bumped = bind.execute(
            sa.text(
                "UPDATE mcp_services SET binding_revision = binding_revision + 1 WHERE id = :id"
            ),
            {"id": service_id},
        )
        if int(bumped.rowcount or 0) != 1:
            raise RuntimeError("affected service missing during migration 0024 cleanup")


def upgrade() -> None:
    _cleanup_legacy_orphan_bindings()
    _add_missing_checks("mcp_services", MCP_SERVICE_CHECKS)
    _add_missing_checks("mcp_service_versions", MCP_SERVICE_VERSION_CHECKS)


def downgrade() -> None:
    _drop_existing_checks("mcp_service_versions", MCP_SERVICE_VERSION_CHECKS)
    _drop_existing_checks("mcp_services", MCP_SERVICE_CHECKS)
