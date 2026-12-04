"""Read models for the scheduled jobs and the usage-pull watermark.

The runner (ticket 58) persists run history and backoff on the jobs row, so the
console needs no new table: the system-status page and the notification center
both render from the same rows. Reads never create a row; an absent row simply
means "this job has not run yet".
"""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

from sqlalchemy.orm import Session

from l01_core.settings import Settings
from l01_core.timeutil import ms_to_iso
from l04_repo.orm import JobORM
from l04_repo.repository import JOB_USAGE_PULL, get_settings_row
from l05_service.usage_pull import LAST_SUCCESS_KEY

#: Display order and Chinese labels; the API is the single source for both.
JOB_LABELS: dict[str, str] = {
    "usage_pull": "日志回流",
    "cooldown_rerender": "冷却到期重新下发",
    "reconcile": "余额与流水对账",
    "log_cleanup": "日志保留清理",
    "models_dev_sync": "模型目录同步",
    "usage_cleanup": "用量清理",
    "daily_status_check": "每日状态检查",
    "fx_sync": "汇率同步",
}

#: A pull that has not succeeded for this long is a timeout, not "never ran".
USAGE_PULL_TIMEOUT_MS = 5 * 60 * 1000

#: l07 owns the runner; l06 only knows this neutral callback. Wiring registers
#: the live interval update at import, so the API never imports a higher layer.
LiveIntervalUpdater = Callable[[Any, Any, float], None]
_live_interval_updater: LiveIntervalUpdater | None = None


def register_interval_updater(updater: LiveIntervalUpdater) -> None:
    global _live_interval_updater
    _live_interval_updater = updater


def update_live_interval(runner: Any, session_factory: Any, seconds: float) -> None:
    """Best-effort live runner update after settings save; DB remains the truth."""
    if _live_interval_updater is not None:
        _live_interval_updater(runner, session_factory, seconds)


def _iso(stamp_ms: int) -> str:
    return ms_to_iso(stamp_ms) if stamp_ms else ""


def _state(row: JobORM | None) -> dict[str, Any]:
    if row is None or not row.state_json:
        return {}
    try:
        value = json.loads(row.state_json)
    except (TypeError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def read_job_state(session: Session, job: str) -> dict[str, Any]:
    """Decoded jobs.state_json without creating a row (reads stay reads)."""
    return _state(session.get(JobORM, job))


def decode_runs(raw: str | None) -> list[dict[str, Any]]:
    """Decode one job's persisted run ring (tolerant of legacy and corrupt rows)."""
    try:
        value = json.loads(raw or "[]")
    except (TypeError, ValueError):
        return []
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, dict)]


def recent_runs(row: JobORM | None) -> list[dict[str, Any]]:
    """The run ring of one job row; an absent row has no runs."""
    if row is None:
        return []
    return decode_runs(row.recent_runs_json)


def job_payload(session: Session, job: str) -> dict[str, Any]:
    """One job's persisted scheduling facts, safe for a missing row."""
    row = session.get(JobORM, job)
    last_run_at_ms = int(row.last_run_at_ms or 0) if row is not None else 0
    next_run_at_ms = int(row.next_run_at_ms or 0) if row is not None else 0
    return {
        "job": job,
        "label": JOB_LABELS.get(job, job),
        "last_run_at_ms": last_run_at_ms,
        "last_run_at": _iso(last_run_at_ms),
        "last_status": (row.last_status or "") if row is not None else "",
        "consecutive_failures": int(row.consecutive_failures or 0) if row is not None else 0,
        "next_run_at_ms": next_run_at_ms,
        "next_run_at": _iso(next_run_at_ms),
        "recent_runs": recent_runs(row),
    }


def jobs_payload(session: Session) -> list[dict[str, Any]]:
    """Every scheduled job in display order (a fixed list, unlike a DB listing)."""
    return [job_payload(session, job) for job in JOB_LABELS]


def usage_pull_payload(session: Session, settings: Settings) -> dict[str, Any]:
    """The persisted pull interval plus its last-success watermark."""
    row = session.get(JobORM, JOB_USAGE_PULL)
    settings_row = get_settings_row(session)
    state = _state(row)
    last_success_at_ms = int(state.get(LAST_SUCCESS_KEY) or 0)
    if not last_success_at_ms and row is not None and (row.last_status or "") == "ok":
        # Rows written before ticket 58 only had last_run_at_ms; treat that as
        # the success time so an upgrade never shows "never pulled".
        last_success_at_ms = int(row.last_run_at_ms or 0)
    last_run_at_ms = int(row.last_run_at_ms or 0) if row is not None else 0
    next_run_at_ms = int(row.next_run_at_ms or 0) if row is not None else 0
    return {
        "last_success_at_ms": last_success_at_ms,
        "last_success_at": _iso(last_success_at_ms),
        "last_status": (row.last_status or "") if row is not None else "",
        "last_run_at_ms": last_run_at_ms,
        "last_run_at": _iso(last_run_at_ms),
        "interval_seconds": float(settings_row.job_interval_seconds),
        "next_run_at_ms": next_run_at_ms,
        "next_run_at": _iso(next_run_at_ms),
    }


def status_payload(session: Session, settings: Settings) -> dict[str, Any]:
    """Both additions for GET /api/v1/system-status, in one call."""
    return {"jobs": jobs_payload(session), "usage_pull": usage_pull_payload(session, settings)}
