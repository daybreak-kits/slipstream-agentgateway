"""Daily retention cleanup for request logs, payloads and audit rows (ADR-021).

The adapter owns the data-plane request-log store: request metadata and the
optional prompt/completion bodies. Rows older than the operator setting
log_retention_days are deleted through the adapter's ``prune_logs`` SPI port,
and only there. The control-plane ledger (ledger_entries /
gateway_usage_events) lives in a separate database and must never be touched by
retention.

W2 adds two control-plane passes under the same day-granular setting:
``usage_event_payloads`` (the raw attachments, split out of the event row) and
``request_attempts`` (ADR-028). Audit rows follow ``audit_retention_days``.
Usage events themselves and the ledger stay long-term.

Registering this as a job means the cleanup follows SLIPSTREAM_JOBS_ENABLED like
the other in-process jobs; the runner anchors the pass to just after local
midnight and the wrapper self-gates on the jobs row last-run date, so a restart
or a second replica never repeats the pass inside the same local day.
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable

from sqlalchemy import delete
from sqlalchemy.orm import sessionmaker

from l01_core.settings import (
    DEFAULT_LOG_RETENTION_DAYS,
    Settings,
    get_settings,
)
from l01_core.timeutil import local_today, now_ms
from l03_adapters.spi import DataPlaneAdapter
from l04_repo.orm import AuditLogORM, UsageEventPayloadORM
from l04_repo.repository import (
    JOB_LOG_CLEANUP,
    get_job,
    get_settings_row,
    job_state,
    put_job_state,
)
from l05_service.attempts import cleanup_expired_attempts
from l06_api.adapter_factory import make_adapter

LOGGER = logging.getLogger("slipstream.jobs")

#: Retention is a daily housekeeping task, not a per-minute one.
LOG_CLEANUP_INTERVAL_S = 24 * 3600

RETENTION_KEY = "log_retention_days"
AUDIT_RETENTION_KEY = "audit_retention_days"

#: jobs row recording the last-run local date (restart/multi-replica gate).
LOG_CLEANUP_LAST_RUN_KEY = "last_run_date"

__all__ = [
    "AUDIT_RETENTION_KEY",
    "LOG_CLEANUP_INTERVAL_S",
    "LOG_CLEANUP_LAST_RUN_KEY",
    "RETENTION_KEY",
    "cleanup_job",
    "make_cleanup_job",
]


def _retention_days(session_factory: sessionmaker) -> int:
    """Read log_retention_days from the settings row; default on absence/garbage."""
    with session_factory() as session:
        row = get_settings_row(session)
        days = int(row.log_retention_days or DEFAULT_LOG_RETENTION_DAYS)
    return max(1, min(365, days))


def _audit_retention_days(session_factory: sessionmaker) -> int:
    """Read audit_retention_days from the settings row; clamp to 7..3650."""
    with session_factory() as session:
        row = get_settings_row(session)
        days = int(row.audit_retention_days or 180)
    return max(7, min(3650, days))


def cleanup_job(
    session_factory: sessionmaker,
    settings: Settings | None = None,
    *,
    adapter: DataPlaneAdapter | None = None,
) -> dict[str, int]:
    """One retention pass: request logs, payload attachments, attempts, audit."""
    resolved = settings or get_settings()
    days = _retention_days(session_factory)
    audit_days = _audit_retention_days(session_factory)
    driver = adapter if adapter is not None else make_adapter(resolved)
    counts = dict(driver.prune_logs(days))
    cutoff = now_ms() - days * 86_400_000
    audit_cutoff = now_ms() - audit_days * 86_400_000
    with session_factory() as session:
        counts["usage_event_payloads"] = int(
            session.execute(
                delete(UsageEventPayloadORM).where(
                    UsageEventPayloadORM.created_at_ms < cutoff
                )
            ).rowcount
            or 0
        )
        counts["request_attempts"] = cleanup_expired_attempts(session, days)
        counts["audit_logs"] = int(
            session.execute(
                delete(AuditLogORM).where(AuditLogORM.created_at_ms < audit_cutoff)
            ).rowcount
            or 0
        )
        session.commit()
    return counts


def make_cleanup_job(
    session_factory: sessionmaker, settings: Settings | None = None
) -> Callable[[], Awaitable[dict[str, int]]]:
    """Coroutine factory registered with the JobRunner (daily cadence).

    The pass body is :func:`cleanup_job`; this wrapper records the last-run
    local date on the jobs row so a restart or a second replica never repeats
    the retention pass inside the same local day.
    """
    resolved = settings or get_settings()

    async def _job() -> dict[str, int]:
        with session_factory() as session:
            last_run_date = job_state(session, JOB_LOG_CLEANUP).get(LOG_CLEANUP_LAST_RUN_KEY)
        if last_run_date == local_today():
            LOGGER.info("log cleanup already ran today (%s); skipping", last_run_date)
            return {}
        counts = cleanup_job(session_factory, resolved)
        with session_factory() as session:
            state = job_state(session, JOB_LOG_CLEANUP)
            state[LOG_CLEANUP_LAST_RUN_KEY] = local_today()
            put_job_state(session, JOB_LOG_CLEANUP, state)
            job = get_job(session, JOB_LOG_CLEANUP)
            job.last_run_at_ms = now_ms()
            job.last_status = "ok"
            session.commit()
        return counts

    return _job
