"""Daily reconcile job: ledger sums vs user balances (ADR-011 / billing §6).

The AG budget bucket resets on restart and bills one request ahead, so the
control-plane ledger is the only authority. Once a day, on drift (manual DB
edits, partial failures) this job warns, rewrites balance_micro from the ledger
sums, and then triggers one re-render so the data-plane buckets see corrected
balances. The interval is daily (86400s) per the W10 decision; the runner also
anchors the job to local midnight.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from sqlalchemy.orm import Session, sessionmaker

from l01_core.errors import AppError
from l01_core.settings import Settings, get_settings
from l01_core.timeutil import now_ms
from l04_repo.repository import JOB_RECONCILE, job_state, put_job_state
from l05_service.balances import reconcile_balances
from l05_service.rollout import save_and_apply
from l06_api.adapter_factory import get_adapter

RECONCILE_INTERVAL_S = 24 * 3600


def reconcile_once(session: Session) -> list[str]:
    """Recompute balances from the ledger; returns the changed user ids."""
    return reconcile_balances(session)


async def reconcile_job(session_factory: sessionmaker, settings: Settings | None = None) -> int:
    """Runner-facing wrapper; a non-empty change list triggers one re-render."""
    with session_factory() as session:
        changed = reconcile_balances(session)
        apply_failed = False
        if changed:
            session.commit()
            try:
                # Booked-then-applied: the corrected balances stay durable even
                # when the push fails (@ADR-038 keeps that failure archived).
                save_and_apply(
                    session,
                    get_adapter(),
                    "reconcile-job",
                    reason="balance-reconciled",
                    save=None,
                    on_failure="keep-booked",
                )
            except AppError:
                apply_failed = True
                session.rollback()  # balances stay corrected; retry on next tick
        # Ticket 58: the notification center reads this result. The runner owns
        # the shared run-history fields; this is the reconcile-specific detail.
        state = job_state(session, JOB_RECONCILE)
        state["last_result"] = {
            "checked_at_ms": now_ms(),
            "changed_count": len(changed),
            "changed_user_ids": list(changed[:20]),
            "apply_failed": apply_failed,
        }
        put_job_state(session, JOB_RECONCILE, state)
        session.commit()
        return len(changed)


def make_reconcile_job(
    session_factory: sessionmaker, settings: Settings | None = None
) -> Callable[[], Awaitable[int]]:
    """Coroutine factory registered with the JobRunner."""
    resolved = settings or get_settings()

    async def _job() -> int:
        return await reconcile_job(session_factory, resolved)

    return _job
