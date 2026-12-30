"""0024 add named single-column CHECK protection to MCP service tables.

Only invariants already required by the management/lifecycle model are added:
positive versions, non-negative counters/leases, and the closed sets of desired,
cleanup and audience modes. No cross-column combinations are enforced, so existing
legal and transitional states keep their meaning. The named checks are shared with
the ORM models through l04_repo.mcp_constraints; SQLite uses batch table copies while
PostgreSQL uses ordinary named ALTER TABLE ADD/DROP CONSTRAINT.

Revision ID: 0024
Revises: 0023
Create Date: 2026-12-30
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

from l04_repo.mcp_constraints import MCP_SERVICE_CHECKS, MCP_SERVICE_VERSION_CHECKS

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None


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


def upgrade() -> None:
    _add_missing_checks("mcp_services", MCP_SERVICE_CHECKS)
    _add_missing_checks("mcp_service_versions", MCP_SERVICE_VERSION_CHECKS)


def downgrade() -> None:
    _drop_existing_checks("mcp_service_versions", MCP_SERVICE_VERSION_CHECKS)
    _drop_existing_checks("mcp_services", MCP_SERVICE_CHECKS)
