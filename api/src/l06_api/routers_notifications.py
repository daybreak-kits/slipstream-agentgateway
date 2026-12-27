"""Notification center (W10 ticket 58).

The items are derived from existing facts (see ``l05_service.notifications``),
so there is no table and no migration. Login is still the only gate, but the
derived list is scoped by the caller's subtree (ADR-072): built-in admin sees
the deployment-wide list; resellers see themselves plus descendants; customers
only see their own resource notifications. The cache is keyed by that scope.

W16 ticket 146 splits the read in two so the console stops pulling the list
around the clock: ``GET /notifications`` is the page the panel asks for when it
opens, ``GET /notifications/count`` is the tiny answer the bell badge polls while
the panel is closed. Both read the same cached collection.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy.orm import Session

from l04_repo.paging import CappedCount
from l05_service import auth
from l05_service.notifications import collect_cached
from l06_api.deps import DEFAULT_PAGE_SIZE, current_principal, page_params, session_of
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


class NotificationCountOut(BaseModel):
    """What the bell badge needs while the panel is closed (W16 ticket 146).

    ``unread_ids`` rides along because "read" is browser-local (the console stores
    it in localStorage): a bare number cannot subtract the items this browser
    already marked, and letting the badge ignore that would bring back every
    entry the operator just cleared.
    """

    unread_count: int
    unread_ids: list[str]


@router.get("/api/v1/notifications", response_model=NotificationListOut)
def list_notifications(
    request: Request,
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(current_principal),
    page_size: int = DEFAULT_PAGE_SIZE,
    offset: int = 0,
) -> NotificationListOut:
    """Current notifications, newest first, paged with the shared W3 envelope.

    unread_count equals the total: the backend stores no read state, so
    "unread" means "still needs attention" (ticket 69 consumes the field).
    """
    limit, off = page_params(page_size, offset)
    items = collect_cached(request.app.state, session, principal=principal)
    page = items[off : off + limit]
    body: dict[str, Any] = envelope(
        [item.to_dict() for item in page],
        count=CappedCount(total=len(items), capped=False),
        has_more=off + limit < len(items),
        limit=limit,
        offset=off,
    )
    return NotificationListOut(**body, unread_count=len(items))


@router.get("/api/v1/notifications/count", response_model=NotificationCountOut)
def count_notifications(
    request: Request,
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(current_principal),
) -> NotificationCountOut:
    """The same derived list without the items: one line for the bell badge."""
    items = collect_cached(request.app.state, session, principal=principal)
    return NotificationCountOut(
        unread_count=len(items),
        unread_ids=[item.id for item in items],
    )
