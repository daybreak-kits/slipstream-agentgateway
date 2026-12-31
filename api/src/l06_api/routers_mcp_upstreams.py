"""Canonical external MCP API and admin-configured upstream management.

Public entry is one path shape only: POST /v1/mcp/{service_name}. An
administrator with mcp:manage chooses the lowercase service name (it may start
with a digit). There is no /services intermediate segment, internal id address,
redirect or former-prefix alias.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, Response
from sqlalchemy.orm import Session

from l02_domain.mcp import MCP_MANAGE_PERMISSION
from l03_adapters.spi import DataPlaneAdapter
from l05_service import auth, mcp_publics, mcp_upstreams, rollout
from l06_api.deps import apply_queue_turn, get_adapter, require, session_of

router = APIRouter(tags=["mcp"])


async def _raw_request_body(request: Request) -> bytes:
    return await request.body()


_PUBLIC_PROTOCOL = "2025-03-26"
_PUBLIC_PROTOCOLS = frozenset({"2025-03-26", "2024-11-05"})


def _raise(exc: mcp_upstreams.UpstreamError) -> None:
    raise HTTPException(status_code=exc.status_code, detail=exc.message) from None


def _call(fn, *args):
    try:
        return fn(*args)
    except mcp_upstreams.UpstreamError as exc:
        _raise(exc)


@router.get("/api/v1/mcp/upstreams", dependencies=[Depends(require(MCP_MANAGE_PERMISSION))])
def list_upstreams(session: Session = Depends(session_of)) -> dict[str, Any]:
    return mcp_upstreams.list_upstreams(session)


@router.get("/api/v1/mcp/upstreams/options", dependencies=[Depends(require(MCP_MANAGE_PERMISSION))])
def upstream_options(session: Session = Depends(session_of)) -> dict[str, Any]:
    return mcp_upstreams.get_options(session)


@router.get(
    "/api/v1/mcp/upstreams/{upstream_id}", dependencies=[Depends(require(MCP_MANAGE_PERMISSION))]
)
def get_upstream(upstream_id: str, session: Session = Depends(session_of)) -> dict[str, Any]:
    return _call(mcp_upstreams.get_upstream, session, upstream_id)


@router.post(
    "/api/v1/mcp/upstreams",
    status_code=201,
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION)), Depends(apply_queue_turn)],
)
def create_upstream(
    payload: dict[str, Any] = Body(...),
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
) -> dict[str, Any]:
    result = _call(mcp_upstreams.create_upstream, session, principal.username, payload)
    rollout.save_and_apply(session, adapter, principal.username, reason="mcp-upstream-create")
    return result


@router.patch(
    "/api/v1/mcp/upstreams/{upstream_id}",
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION)), Depends(apply_queue_turn)],
)
def update_upstream(
    upstream_id: str,
    payload: dict[str, Any] = Body(...),
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
) -> dict[str, Any]:
    result = _call(mcp_upstreams.update_upstream, session, principal.username, upstream_id, payload)
    rollout.save_and_apply(session, adapter, principal.username, reason="mcp-upstream-update")
    return result


@router.delete(
    "/api/v1/mcp/upstreams/{upstream_id}",
    status_code=204,
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION)), Depends(apply_queue_turn)],
)
def delete_upstream(
    upstream_id: str,
    version: int | None = Query(default=None),
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
) -> Response:
    _call(mcp_upstreams.delete_upstream, session, principal.username, upstream_id, version)
    rollout.save_and_apply(session, adapter, principal.username, reason="mcp-upstream-delete")
    return Response(status_code=204)


@router.post(
    "/api/v1/mcp/upstreams/{upstream_id}/test",
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION))],
)
def test_upstream(
    upstream_id: str,
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
) -> dict[str, Any]:
    return _call(mcp_upstreams.test_upstream, session, principal.username, upstream_id)


@router.get("/api/v1/mcp/publics", dependencies=[Depends(require(MCP_MANAGE_PERMISSION))])
def list_publics(session: Session = Depends(session_of)) -> dict[str, Any]:
    return mcp_publics.list_publics(session)


@router.get(
    "/api/v1/mcp/publics/{public_id}", dependencies=[Depends(require(MCP_MANAGE_PERMISSION))]
)
def get_public(public_id: str, session: Session = Depends(session_of)) -> dict[str, Any]:
    return _call(mcp_publics.get_public, session, public_id)


@router.post(
    "/api/v1/mcp/publics",
    status_code=201,
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION)), Depends(apply_queue_turn)],
)
def create_public(
    payload: dict[str, Any] = Body(...),
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
) -> dict[str, Any]:
    result = _call(mcp_publics.create_public, session, principal.username, payload)
    rollout.save_and_apply(session, adapter, principal.username, reason="mcp-public-create")
    return result


@router.patch(
    "/api/v1/mcp/publics/{public_id}",
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION)), Depends(apply_queue_turn)],
)
def update_public(
    public_id: str,
    payload: dict[str, Any] = Body(...),
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
) -> dict[str, Any]:
    result = _call(mcp_publics.update_public, session, principal.username, public_id, payload)
    rollout.save_and_apply(session, adapter, principal.username, reason="mcp-public-update")
    return result


@router.delete(
    "/api/v1/mcp/publics/{public_id}",
    status_code=204,
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION)), Depends(apply_queue_turn)],
)
def delete_public(
    public_id: str,
    version: int | None = Query(default=None),
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
) -> Response:
    _call(mcp_publics.delete_public, session, principal.username, public_id, version)
    rollout.save_and_apply(session, adapter, principal.username, reason="mcp-public-delete")
    return Response(status_code=204)


@router.api_route(
    "/internal/agentgateway/mcp-authz",
    methods=["GET", "POST", "DELETE", "PUT", "PATCH", "OPTIONS"],
    include_in_schema=False,
)
def gateway_mcp_authz(request: Request, session: Session = Depends(session_of)) -> Response:
    """AG extAuthz hook: status-only allow/deny, never returns identity or data."""
    status = mcp_publics.authorize_shared_key(session, request.headers.getlist("authorization"))
    return Response(status_code=status)
