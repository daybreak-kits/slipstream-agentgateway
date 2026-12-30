"""Managed MCP consumer catalog and controlled-runtime live authorization (ticket 06).

The consumer route is available only to a currently authenticated, active account
with current mcp:use; it returns a minimal projection of ready services/tools only.
The runtime query route is deliberately isolated from browser sessions: it requires
the configured high-strength controlled-runtime service credential and an explicit
final user in the body. Neither route mutates directory/service state or forwards
tool calls.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from l02_domain.mcp import MCP_USE_PERMISSION
from l03_adapters.spi import McpRuntimePort
from l05_service import auth, mcp_use
from l06_api.deps import require, require_mcp_runtime_service, session_of
from l06_api.mcp_runtime_factory import get_mcp_runtime
from l06_api.responses.mcp import McpCatalogOut, McpUseAuthorizationDecisionOut
from l06_api.schemas import McpUseAuthorizationQueryIn

router = APIRouter(tags=["mcp"])


@router.get("/api/v1/mcp/catalog", response_model=McpCatalogOut)
def list_available_mcp_services(
    principal: auth.Principal = Depends(require(MCP_USE_PERMISSION)),
    session: Session = Depends(session_of),
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> dict:
    """List only fresh/ready services the current account may use, with safe tools."""
    return mcp_use.list_available_services(session, runtime, user_id=principal.admin_id)


@router.post(
    "/api/v1/mcp/runtime/use-authorizations",
    response_model=McpUseAuthorizationDecisionOut,
    dependencies=[Depends(require_mcp_runtime_service)],
)
def query_mcp_use_authorization(
    payload: McpUseAuthorizationQueryIn,
    session: Session = Depends(session_of),
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> dict:
    """Live allow/deny decision for one explicit final user, service and tool call."""
    return mcp_use.authorize_use(
        session,
        runtime,
        final_user_id=payload.final_user_id,
        service_id=payload.service_id,
        tool_name=payload.tool_name,
        correlation_id=payload.correlation_id,
    )
