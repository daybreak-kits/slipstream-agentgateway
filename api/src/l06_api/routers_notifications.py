"""Notification center (W10 ticket 58).

One read-only route; the items are derived from existing facts on every
request (see ``l05_service.notifications``), so there is no table and no
migration. Login is the only gate, matching GET /api/v1/system-status: every
signed-in operator should see pending problems, while member roles simply get
the items relevant to the whole deployment.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy.orm import Session

from l04_repo.paging import CappedCount
from l05_service.notifications import collect
from l06_api.deps import page_params, session_of
from l06_api.list_support import envelope

router = APIRouter(tags=["meta"])


class NotificationOut(BaseModel):
    id: str
    type: str
    title: str
    summary: str
    at_ms: int
    link: str


class NotificationListOut(BaseModel):
    items: list[NotificationOut]
    total: int
    total_capped: bool
    next_offset: int | None
    unread_count: int


@router.get("/api/v1/notifications", response_model=NotificationListOut)
def list_notifications(
    request: Request,
    session: Session = Depends(session_of),
    page_size: int = 50,
    offset: int = 0,
) -> NotificationListOut:
    """Current notifications, newest first, paged with the shared W3 envelope.

    unread_count equals the total: the backend stores no read state yet, so
    "unread" means "still needs attention" (ticket 69 consumes the field).
    """
    limit, off = page_params(page_size, offset)
    items = collect(request.app.state, session)
    page = items[off : off + limit]
    body: dict[str, Any] = envelope(
        [item.to_dict() for item in page],
        count=CappedCount(total=len(items), capped=False),
        has_more=off + limit < len(items),
        limit=limit,
        offset=off,
    )
    return NotificationListOut(**body, unread_count=len(items))
