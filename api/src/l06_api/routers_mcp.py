"""Managed MCP admin API (tickets 03 and 04): approved sources, drafts and write-only bindings.

Independent from gateway policies/configuration and from the retired
/api/v1/mcp-servers endpoints. Every route is gated by mcp:manage only; mcp:use,
policies:read/write, config:write and settings:write never reach these routes.
The routes can read runtime catalog metadata, store non-sensitive draft fields and
set/replace/revoke encrypted secret bindings. No route returns plaintext or
ciphertext, decrypts a binding, enables a service, applies gateway config or
authorizes use.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from l03_adapters.mcp_runtime import McpRuntimePort
from l05_service import auth, mcp_services
from l06_api.deps import require, session_of
from l06_api.mcp_runtime_factory import get_mcp_runtime
from l06_api.responses.mcp import (
    McpServiceDraftListOut,
    McpServiceDraftOut,
    McpSourceCatalogOut,
)
from l06_api.schemas import (
    McpSecretBindingsUpdate,
    McpServiceDraftCreate,
    McpServiceDraftUpdate,
)

router = APIRouter(tags=["mcp"])


@router.get(
    "/api/v1/mcp/admin/sources",
    response_model=McpSourceCatalogOut,
    dependencies=[Depends(require("mcp:manage"))],
)
def list_approved_sources(
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> dict:
    """List the controlled runtime approved-source catalog and capability state."""
    return mcp_services.catalog_payload(runtime)


@router.get(
    "/api/v1/mcp/admin/services",
    response_model=McpServiceDraftListOut,
    dependencies=[Depends(require("mcp:manage"))],
)
def list_service_drafts(
    session: Session = Depends(session_of),
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> dict:
    """List admin service drafts; runtime observations are joined on read only."""
    return mcp_services.list_drafts(session, runtime)


@router.get(
    "/api/v1/mcp/admin/services/{service_id}",
    response_model=McpServiceDraftOut,
    dependencies=[Depends(require("mcp:manage"))],
)
def get_service_draft(
    service_id: str,
    session: Session = Depends(session_of),
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> dict:
    """Read one admin draft without any secret value or execution capability."""
    return mcp_services.get_draft(session, runtime, service_id)


@router.post(
    "/api/v1/mcp/admin/services",
    response_model=McpServiceDraftOut,
    status_code=201,
    dependencies=[Depends(require("mcp:manage"))],
)
def create_service_draft(
    payload: McpServiceDraftCreate,
    principal: auth.Principal = Depends(require("mcp:manage")),
    session: Session = Depends(session_of),
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> dict:
    """Validate against the live approved catalog and save a disabled draft."""
    return mcp_services.create_draft(
        session,
        runtime,
        name=payload.name,
        description=payload.description,
        source_id=payload.source_id,
        source_version=payload.source_version,
        params=payload.params,
        actor=principal.username,
    )


@router.patch(
    "/api/v1/mcp/admin/services/{service_id}",
    response_model=McpServiceDraftOut,
    dependencies=[Depends(require("mcp:manage"))],
)
def update_service_draft(
    service_id: str,
    payload: McpServiceDraftUpdate,
    principal: auth.Principal = Depends(require("mcp:manage")),
    session: Session = Depends(session_of),
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> dict:
    """Version-protected edit of admin draft fields; runtime observations never bump version."""
    return mcp_services.update_draft(
        session,
        runtime,
        service_id,
        version=payload.version,
        name=payload.name,
        description=payload.description,
        source_id=payload.source_id,
        source_version=payload.source_version,
        params=payload.params,
        actor=principal.username,
    )


@router.put(
    "/api/v1/mcp/admin/services/{service_id}/secret-bindings",
    response_model=McpServiceDraftOut,
    dependencies=[Depends(require("mcp:manage"))],
)
def update_service_secret_bindings(
    service_id: str,
    payload: McpSecretBindingsUpdate,
    principal: auth.Principal = Depends(require("mcp:manage")),
    session: Session = Depends(session_of),
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> dict:
    """Explicit set/replace/revoke actions; returns redacted draft metadata only."""
    return mcp_services.apply_secret_binding_changes(
        session,
        runtime,
        service_id,
        version=payload.version,
        changes=[change.model_dump() for change in payload.changes],
        actor=principal.username,
    )
