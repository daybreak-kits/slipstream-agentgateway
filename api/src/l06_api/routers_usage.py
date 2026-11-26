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
from l05_service.usage_pull import pull_once
from l06_api.adapter_factory import make_adapter
from l06_api.deps import require, session_of

router = APIRouter(tags=["usage"])


@router.post("/api/v1/usage/pull", dependencies=[Depends(require("logs:pull"))])
def pull_now(session: Session = Depends(session_of)) -> dict:
    """Manual incremental pull + billing pass (the job does the same on a timer)."""
    adapter = make_adapter(get_settings())
    added = pull_once(session, adapter)
    session.commit()
    return {"added": added}
