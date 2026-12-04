"""ADR-021 request-body payload reader: GET /api/v1/logs/{event_id}/payload.

Isolated router (own file, registered in app.ALL_ROUTERS) so the logs-query
owner's routers stay untouched. Bodies live in the adapter's own store; the
router only calls the SPI ``read_log_payload`` port (docs/SYSTEM-BOUNDARY.md,
W6 ticket 02): no row or no payload store answers 404. The response goes
through field_filter.sanitize so money keys can never leak from raw bodies.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l03_adapters.spi import DataPlaneAdapter
from l04_repo.orm import GatewayUsageEventORM
from l05_service import auth, user_tree
from l06_api import field_filter
from l06_api.deps import get_adapter, require, session_of
from l06_api.responses.meta import LogPayloadOut

router = APIRouter(tags=["logs-payload"])


@router.get("/api/v1/logs/{event_id}/payload", response_model=LogPayloadOut)
def log_payload(
    event_id: str,
    principal: auth.Principal = Depends(require("logs:read")),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    session: Session = Depends(session_of),
) -> dict:
    """Stored prompt/completion bodies for one request log (only when full mode)."""
    # W10 ticket 44: the body is as private as the log row it belongs to.
    row = session.get(GatewayUsageEventORM, event_id)
    if row is not None:
        user_tree.assert_event_visible(session, principal, row, label="日志正文")
    payload = adapter.read_log_payload(event_id)
    if payload is None:
        raise AppError(ErrorCode.NOT_FOUND, f"该事件没有正文日志: {event_id}")
    return field_filter.sanitize(payload.as_dict(), principal.permissions)
