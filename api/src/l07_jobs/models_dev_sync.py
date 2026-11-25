"""Daily models.dev snapshot sync (W4-H): fetch + adopt across all upstream models.

One cadence with log_cleanup (24h): a live fetch of the models.dev snapshot
followed by the same fill-blank adoption the console buttons trigger — blank
parameter/cost keys get filled, anything the user typed stays untouched. A
failed fetch keeps the previous snapshot (l05_service.models_dev handles the
degradation) and the job still adopts from it, so an offline deployment
converges from its last good snapshot instead of erroring out.

The runner anchors the pass to just after local midnight, and the job itself
carries a freshness gate: a pull younger than 24h (app_settings
``models_dev_last_fetch_ms``) satisfies the cadence, so a restart or a second
replica never re-hits the external API on the same day (W6 review P1-1). The
manual console buttons hit the adopt endpoints directly and are never gated.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from sqlalchemy.orm import sessionmaker

from l01_core.settings import Settings, get_settings
from l01_core.timeutil import now_ms
from l04_repo.repository import JOB_MODELS_DEV_SYNC, get_job
from l05_service.models_dev import adopt_all

#: models.dev refreshes slowly; syncing daily is the ticketed cadence.
MODELS_DEV_INTERVAL_S = 24 * 3600

#: jobs row field recording the last SUCCESSFUL pull (epoch ms); a pull
#: younger than the cadence skips the fetch.
MODELS_DEV_LAST_FETCH_KEY = "last_success_at_ms"
MODELS_DEV_FRESH_WINDOW_MS = MODELS_DEV_INTERVAL_S * 1000

__all__ = [
    "MODELS_DEV_FRESH_WINDOW_MS",
    "MODELS_DEV_INTERVAL_S",
    "MODELS_DEV_LAST_FETCH_KEY",
    "make_models_dev_job",
    "models_dev_sync_job",
]


def models_dev_sync_job(session_factory: sessionmaker, settings: Settings | None = None) -> dict:
    """One fetch + adopt pass; fetch failures degrade to the stored snapshot.

    Freshness gate (W6 review P1-1): when the last successful pull is younger
    than 24h the pass returns without touching the external API. Freshness is
    recorded only after a successful refresh, so a failed pull retries on the
    next scheduled pass.
    """
    with session_factory() as session:
        job = get_job(session, JOB_MODELS_DEV_SYNC)
        last_ms = job.last_run_at_ms
        if last_ms and now_ms() - last_ms < MODELS_DEV_FRESH_WINDOW_MS:
            return {"refreshed": False, "skipped": True}
        summary = adopt_all(session, settings=settings, actor="job:models_dev_sync")
        if summary.get("refreshed"):
            job.last_run_at_ms = now_ms()
            job.last_status = "ok"
        session.commit()
        return summary


def make_models_dev_job(
    session_factory: sessionmaker, settings: Settings | None = None
) -> Callable[[], Awaitable[dict]]:
    """Coroutine factory registered with the JobRunner (daily cadence)."""
    resolved = settings or get_settings()

    async def _job() -> dict:
        return models_dev_sync_job(session_factory, resolved)

    return _job
