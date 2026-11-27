"""FX rate sync job (W10 ticket 68): pull the configured feed once per day.

One cadence with the other daily jobs. The pass itself lives in
``l05_service.fx_sync`` so the console button ("立即同步") and the scheduled
job run exactly the same code and write the same facts: the settings row rate
table, the jobs ``last_result`` record the notification center reads, and the
runner own run ring. Manual mode is a self-gated skip; a feed that cannot be
read raises, so the runner records a failed pass and backs off.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from sqlalchemy.orm import sessionmaker

from l01_core.settings import Settings, get_settings
from l05_service import fx_sync

#: Currency feeds move slowly; one fetch per local day is plenty.
FX_SYNC_INTERVAL_S = 24 * 3600

__all__ = ["FX_SYNC_INTERVAL_S", "fx_sync_job", "make_fx_sync_job"]


def fx_sync_job(session_factory: sessionmaker, settings: Settings | None = None) -> dict | str:
    """One fx pass against the configured source; returns the run summary.

    The summary is a one-line Chinese sentence (it ends up in the run history),
    while the structured facts go to the same jobs row the notification center
    reads. A skipped pass reports the reason so the history explains itself.
    """
    with session_factory() as session:
        result = fx_sync.sync_rates(session)
        fx_sync.store_last_result(session, result)
        session.commit()
    if result.get("skipped"):
        return {"skipped": True, "reason": str(result.get("detail") or "本轮无需执行")}
    return fx_sync.summary_text(result)


def make_fx_sync_job(
    session_factory: sessionmaker, settings: Settings | None = None
) -> Callable[[], Awaitable[dict | str]]:
    """Coroutine factory registered with the JobRunner (daily cadence)."""
    resolved = settings or get_settings()

    async def _job() -> dict | str:
        return fx_sync_job(session_factory, resolved)

    return _job
