"""Usage route: the manual incremental pull (ADR-011).

The raw event views (GET /api/v1/usage/events and GET /api/v1/usage/events/{id})
were retired by W10 ticket 54: the log page reads GET /api/v1/logs, which applies
the same subtree visibility rule in the backend, so the console never needed a
second projection of the same rows.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from l01_core.settings import get_settings
from l01_core.timeutil import ms_to_iso, now_ms
from l04_repo.repository import JOB_USAGE_PULL, job_state
from l05_service.usage_pull import LAST_SUCCESS_KEY, pull_quietly
from l06_api.adapter_factory import make_adapter
from l06_api.deps import require, session_of
from l06_api.responses.ops import UsagePullResultOut

router = APIRouter(tags=["usage"])


@router.post(
    "/api/v1/usage/pull",
    response_model=UsagePullResultOut,
    dependencies=[Depends(require("logs:pull"))],
)
def pull_now(session: Session = Depends(session_of)) -> dict:
    """Manual incremental pull + billing pass (the job does the same on a timer).

    Returns the count just pulled plus the last successful pull time, and skips
    quietly while the base gateway is offline (W10 ticket 58) so the refresh
    button never turns an expected outage into an error dialog.
    """
    adapter = make_adapter(get_settings())
    added, reason = pull_quietly(session, adapter)
    session.commit()
    state = job_state(session, JOB_USAGE_PULL)
    last_success_at_ms = int(state.get(LAST_SUCCESS_KEY) or 0)
    # A successful manual pull and its watermark are the same instant; a skip
    # reports when the attempt happened while keeping the previous success time.
    pulled_at_ms = now_ms() if reason else (last_success_at_ms or now_ms())
    return {
        "added": added,
        "skipped": bool(reason),
        "reason": reason,
        "pulled_at_ms": pulled_at_ms,
        "pulled_at": ms_to_iso(pulled_at_ms),
        "last_success_at_ms": last_success_at_ms,
        "last_success_at": ms_to_iso(last_success_at_ms) if last_success_at_ms else "",
    }
