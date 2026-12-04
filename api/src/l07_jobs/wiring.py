"""Job wiring for the in-process background runner (PLAN §6).

Eight periodic jobs run inside the control-plane process: incremental usage pull
(l05_service.usage_pull), cooldown expiry re-render (ADR-004), the deleted-model
usage cleanup queue (W6 ticket 70), the ledger/balance reconcile (ADR-011), the
daily request-log retention cleanup (ADR-021), the daily models.dev snapshot
sync + adopt (W4-H), the daily fx-rate sync and the daily status check + notice
(W6 ticket 08). The first three share one interval
(``job_interval_seconds``); the five daily jobs keep their 24h registration
interval and the runner anchors each of their passes to just after local
midnight. The cleanup, models.dev and status-check jobs also self-gate on
their jobs last-run record, so a restart or a second replica never repeats
those passes inside the same local day (W6 review P1-1: per-job next-due
scheduling, not one shared fastest tick).

The runner starts only when ``jobs_enabled`` is true, and the app factory exposes the
created runner on ``app.state.job_runner`` (None when disabled) so tests can assert both
states without racing a live background task. ``SLIPSTREAM_JOBS_ENABLED=0`` is the env
switch for the disabled state; a deployment running these on a separate worker sets it
and invokes ``python -m l07_jobs.worker`` instead.
"""

from __future__ import annotations

import asyncio
import logging

from sqlalchemy.orm import sessionmaker

from l01_core.settings import Settings, get_settings
from l04_repo.orm import SettingsORM
from l04_repo.repository import (
    JOB_COOLDOWN_RERENDER,
    JOB_DAILY_STATUS_CHECK,
    JOB_FX_SYNC,
    JOB_LOG_CLEANUP,
    JOB_MODELS_DEV_SYNC,
    JOB_RECONCILE,
    JOB_USAGE_CLEANUP,
    JOB_USAGE_PULL,
)
from l05_service import jobs_status
from l07_jobs.cooldown_rerender import make_rerender_job
from l07_jobs.fx_sync import FX_SYNC_INTERVAL_S, make_fx_sync_job
from l07_jobs.log_cleanup import LOG_CLEANUP_INTERVAL_S, make_cleanup_job
from l07_jobs.models_dev_sync import MODELS_DEV_INTERVAL_S, make_models_dev_job
from l07_jobs.reconcile import RECONCILE_INTERVAL_S, make_reconcile_job
from l07_jobs.runner import JobRunner
from l07_jobs.status_notice import STATUS_CHECK_INTERVAL_S, make_status_check_job
from l07_jobs.usage_cleanup import make_usage_cleanup_job
from l07_jobs.usage_pull import make_pull_job

LOGGER = logging.getLogger("slipstream.jobs")

#: Jobs whose cadence follows the operator-editable "周期任务间隔" setting.


def _db_job_interval(session_factory: sessionmaker, fallback: float) -> float:
    """The persisted interval wins; env stays the fallback for old/readonly DBs."""
    try:
        with session_factory() as session:
            row = session.get(SettingsORM, 1)
            if row is not None and int(row.job_interval_seconds or 0) > 0:
                return float(row.job_interval_seconds)
    except Exception:  # startup/read failure must not prevent the jobs from running
        LOGGER.warning("could not read job_interval_seconds from settings; using %ss", fallback)
    return float(fallback)


def update_periodic_interval(
    runner: JobRunner, session_factory: sessionmaker, interval_seconds: float
) -> None:
    """Apply a settings-row interval change to a live runner (next pass onward)."""
    seconds = max(1.0, float(interval_seconds))
    runner.update_interval(JOB_USAGE_PULL, seconds)
    runner.update_interval(
        JOB_COOLDOWN_RERENDER,
        seconds,
        factory=make_rerender_job(session_factory, seconds),
    )
    runner.update_interval(JOB_USAGE_CLEANUP, seconds)


# The API layer talks to this neutral callback instead of importing l07.
jobs_status.register_interval_updater(update_periodic_interval)


def build_runner(session_factory: sessionmaker, settings: Settings | None = None) -> JobRunner:
    """A runner with all periodic jobs registered (the three daily ones anchored)."""
    resolved = settings or get_settings()
    runner = JobRunner(session_factory=session_factory)
    interval = _db_job_interval(session_factory, float(resolved.job_interval_seconds))
    runner.register(JOB_USAGE_PULL, make_pull_job(session_factory, resolved), interval)
    runner.register(JOB_COOLDOWN_RERENDER, make_rerender_job(session_factory, interval), interval)
    runner.register(
        JOB_RECONCILE,
        make_reconcile_job(session_factory, resolved),
        float(RECONCILE_INTERVAL_S),
        daily=True,
    )
    runner.register(
        JOB_LOG_CLEANUP,
        make_cleanup_job(session_factory, resolved),
        float(LOG_CLEANUP_INTERVAL_S),
        daily=True,
    )
    runner.register(
        JOB_MODELS_DEV_SYNC,
        make_models_dev_job(session_factory, resolved),
        float(MODELS_DEV_INTERVAL_S),
        daily=True,
    )
    runner.register(
        JOB_FX_SYNC,
        make_fx_sync_job(session_factory, resolved),
        float(FX_SYNC_INTERVAL_S),
        daily=True,
    )
    # W6 ticket 70: drains the deleted-model usage cleanup queue promptly; the
    # batch inside the pass keeps one huge scope from blocking the database.
    runner.register(
        JOB_USAGE_CLEANUP,
        make_usage_cleanup_job(session_factory),
        interval,
    )
    runner.register(
        JOB_DAILY_STATUS_CHECK,
        make_status_check_job(session_factory, resolved),
        float(STATUS_CHECK_INTERVAL_S),
        daily=True,
    )
    return runner


def start_runner(
    app, session_factory: sessionmaker, settings: Settings | None = None
) -> JobRunner | None:
    """Register the runner on the app lifespan; returns the runner or None when disabled.

    The loop is started from the ASGI startup hook, not at build time, so nothing
    runs until the app actually serves; the shutdown hook stops it cleanly.
    """
    resolved = settings or get_settings()
    if not resolved.jobs_enabled:
        app.state.job_runner = None
        return None
    runner = build_runner(session_factory, resolved)
    app.state.job_runner = runner
    app.router.add_event_handler("startup", lambda: asyncio.create_task(runner.run_forever()))
    app.router.add_event_handler("shutdown", runner.stop)
    return runner


async def run_jobs_once(session_factory: sessionmaker, settings: Settings | None = None) -> None:
    """One tick of every job, sequentially; for smoke tests and manual runs."""
    from l07_jobs.runner import run_once

    resolved = settings or get_settings()
    runner = build_runner(session_factory, resolved)
    await run_once([factory for factory, _interval in runner._jobs.values()])
