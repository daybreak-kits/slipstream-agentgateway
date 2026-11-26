"""Incremental usage pull from the data plane request log (idempotent by event_id).

Lives in the service layer so the admin API can trigger a manual pull without
importing l07_jobs (l06 must never import l07); the job layer only wires it to a
timer.
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from l01_core.timeutil import now_ms
from l03_adapters.spi import DataPlaneAdapter, UsageCursor
from l04_repo.repository import JOB_USAGE_PULL, get_job
from l05_service.rollout import save_and_apply
from l05_service.usage_ingest import bill_events, ingest_usage_events


def pull_once(session: Session, adapter: DataPlaneAdapter) -> int:
    """One cursor-advanced pull plus the billing pass; replays are safe.

    The billing pass reports the users who actually crossed the prepaid
    suspension line. Only then is the configuration applied once for the whole
    batch; a pass that crosses nobody never re-applies the data plane.
    """
    job = get_job(session, JOB_USAGE_PULL)
    cursor_raw = job.cursor
    page = adapter.usage(UsageCursor(value=cursor_raw) if cursor_raw else None)
    added = ingest_usage_events(session, page.events)
    if added:
        # cost/charge columns + ledger deduction + balance-line crossings.
        result = bill_events(session)
        if result.crossings:
            # Book the ledger before touching the data plane: a failed apply must
            # not suspend users whose charges never became durable (same order as
            # the top-up path).
            session.commit()
            # Booked first, then one push for the batch; a failed push keeps the
            # charges and books the failure (ADR-038) instead of re-billing.
            save_and_apply(
                session,
                adapter,
                "billing",
                reason=result.crossings.reason(),
                save=None,
                on_failure="keep-booked",
            )
    if page.next_cursor is not None:
        job.cursor = page.next_cursor.value
    job.last_run_at_ms = now_ms()
    job.last_status = "ok"
    return added
