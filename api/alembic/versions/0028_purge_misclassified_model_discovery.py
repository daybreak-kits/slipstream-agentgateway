"""0028 purged historical model-discovery rows misclassified as usage.

Before the usage reader excluded model catalog calls, key-authenticated
GET /v1/models and /models responses entered gateway_usage_events as successful
rows with no model or tokens. They were billed as unpriced (no charge), so
delete only rows with no ledger reference, plus their payload rows. Actual
inference successes/failures and authentication-failure audit rows are kept.
Downgrade cannot restore these non-usage observations; the table is unchanged.

Revision ID: 0028
Revises: 0027
Create Date: 2026-12-31
"""

from __future__ import annotations

from typing import Any

import sqlalchemy as sa
from alembic import op

revision = "0028"
down_revision = "0027"
branch_labels = None
depends_on = None


def _misclassified(events: Any, ledger: Any) -> sa.ColumnElement[bool]:
    path = sa.func.rtrim(sa.func.trim(sa.func.coalesce(events.c.http_path, "")), "/")
    no_model = [
        sa.func.coalesce(events.c[name], "") == ""
        for name in (
            "requested_model",
            "public_model",
            "request_upstream_model",
            "upstream_model",
        )
    ]
    no_tokens = [
        sa.func.coalesce(events.c[name], 0) == 0
        for name in (
            "input_tokens",
            "output_tokens",
            "total_tokens",
            "cache_read_tokens",
            "cache_write_tokens",
        )
    ]
    no_money = ~sa.exists(
        sa.select(ledger.c.id).where(
            ledger.c.ref_id == events.c.event_id,
            ledger.c.ref_type.in_(("usage_event", "usage_event_adjust")),
        )
    )
    return sa.and_(
        events.c.is_auth_failure.is_(False),
        events.c.http_method == "GET",
        sa.or_(path == "models", path.like("%/models")),
        *no_model,
        *no_tokens,
        no_money,
    )


def upgrade() -> None:
    bind = op.get_bind()
    event_columns = (
        "event_id", "is_auth_failure", "http_method", "http_path", "requested_model",
        "public_model", "request_upstream_model", "upstream_model", "input_tokens",
        "output_tokens", "total_tokens", "cache_read_tokens", "cache_write_tokens",
    )
    events = sa.table("gateway_usage_events", *map(sa.column, event_columns))
    ledger = sa.table("ledger_entries", *map(sa.column, ("id", "ref_type", "ref_id")))
    payloads = sa.table("usage_event_payloads", sa.column("event_id"))
    condition = _misclassified(events, ledger)
    bind.execute(
        sa.delete(payloads).where(
            payloads.c.event_id.in_(sa.select(events.c.event_id).where(condition))
        )
    )
    bind.execute(sa.delete(events).where(condition))


def downgrade() -> None:
    # A corrected projection of wire telemetry is deliberately not resurrected.
    pass
