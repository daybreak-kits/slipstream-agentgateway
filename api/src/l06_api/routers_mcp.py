"""Managed MCP admin API: sources, drafts, secrets, lifecycle and audience.

Independent from gateway policies/configuration and from the retired
/api/v1/mcp-servers endpoints. Every route is gated by mcp:manage only; mcp:use,
policies:read/write, config:write and settings:write never reach these routes.
The routes read runtime catalog/observation metadata, store non-sensitive drafts,
set/replace/revoke encrypted bindings, view or update restricted audiences and let
administrators enable/disable/clean up or delete services through the lifecycle state
machine. No admin route returns plaintext or ciphertext, applies gateway config,
lists a normal-user catalog or authorizes use; those consumption routes live in the
separate mcp_use router and this module still has no tool invocation endpoint.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from l02_domain.mcp import MCP_MANAGE_PERMISSION
from l03_adapters.spi import McpRuntimePort
from l05_service import auth, mcp_audience, mcp_lifecycle, mcp_services
from l06_api.deps import require, session_of
from l06_api.mcp_runtime_factory import get_mcp_runtime
from l06_api.responses.mcp import (
    McpAudienceOptionsOut,
    McpServiceDeleteOut,
    McpServiceDraftListOut,
    McpServiceDraftOut,
    McpSourceCatalogOut,
)
from l06_api.schemas import (
    McpAudienceUpdateIn,
    McpLifecycleActionIn,
    McpSecretBindingsUpdate,
    McpServiceDraftCreate,
    McpServiceDraftUpdate,
)

router = APIRouter(tags=["mcp"])


@router.get(
    "/api/v1/mcp/admin/audience-options",
    response_model=McpAudienceOptionsOut,
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION))],
)
def list_audience_options(session: Session = Depends(session_of)) -> dict:
    """Minimal role/user selector projection for mcp:manage without roles/users:read."""
    return mcp_audience.audience_options(session)


@router.get(
    "/api/v1/mcp/admin/sources",
    response_model=McpSourceCatalogOut,
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION))],
)
def list_approved_sources(
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> dict:
    """List the controlled runtime approved-source catalog and capability state."""
    return mcp_services.catalog_payload(runtime)


@router.get(
    "/api/v1/mcp/admin/services",
    response_model=McpServiceDraftListOut,
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION))],
)
def list_service_drafts(
    session: Session = Depends(session_of),
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> dict:
    """List admin service drafts; runtime observations are joined on read only."""
    return mcp_services.list_drafts(session, runtime)


@router.put(
    "/api/v1/mcp/admin/services/{service_id}/audience",
    response_model=McpServiceDraftOut,
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION))],
)
def update_service_audience(
    service_id: str,
    payload: McpAudienceUpdateIn,
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> dict:
    """Versioned replace of one service's audience; never touches runtime config or secrets."""
    return mcp_audience.update_audience(
        session,
        runtime,
        service_id,
        version=payload.version,
        mode=payload.mode,
        role_keys=payload.role_keys,
        user_ids=payload.user_ids,
        actor=principal.username,
    )


@router.get(
    "/api/v1/mcp/admin/services/{service_id}",
    response_model=McpServiceDraftOut,
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION))],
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
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION))],
)
def create_service_draft(
    payload: McpServiceDraftCreate,
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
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
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION))],
)
def update_service_draft(
    service_id: str,
    payload: McpServiceDraftUpdate,
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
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
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION))],
)
def update_service_secret_bindings(
    service_id: str,
    payload: McpSecretBindingsUpdate,
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> dict:
    """Explicit set/replace/revoke actions; returns redacted draft metadata only."""
    return mcp_services.apply_secret_binding_changes(
        session,
        runtime,
        service_id,
        version=payload.version,
        changes=[change.model_dump(mode="json") for change in payload.changes],
        actor=principal.username,
    )


@router.post(
    "/api/v1/mcp/admin/services/{service_id}/enable",
    response_model=McpServiceDraftOut,
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION))],
)
def enable_managed_service(
    service_id: str,
    payload: McpLifecycleActionIn,
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> dict:
    """Prepare the target instance, require fresh ready report, then enable."""
    return mcp_lifecycle.enable_service(
        session,
        runtime,
        service_id,
        version=payload.version,
        actor=principal.username,
    )


@router.post(
    "/api/v1/mcp/admin/services/{service_id}/disable",
    response_model=McpServiceDraftOut,
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION))],
)
def disable_managed_service(
    service_id: str,
    payload: McpLifecycleActionIn,
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> dict:
    """Persist disabled immediately, then attempt runtime recycle (pending if unconfirmed)."""
    return mcp_lifecycle.disable_service(
        session,
        runtime,
        service_id,
        version=payload.version,
        actor=principal.username,
    )


@router.post(
    "/api/v1/mcp/admin/services/{service_id}/cleanup",
    response_model=McpServiceDraftOut,
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION))],
)
def cleanup_managed_service(
    service_id: str,
    payload: McpLifecycleActionIn,
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> dict:
    """Retry pending recycle cleanup; only runtime confirmation clears pending state."""
    return mcp_lifecycle.cleanup_service(
        session,
        runtime,
        service_id,
        version=payload.version,
        actor=principal.username,
    )


@router.delete(
    "/api/v1/mcp/admin/services/{service_id}",
    response_model=McpServiceDeleteOut,
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION))],
)
def delete_managed_service(
    service_id: str,
    payload: McpLifecycleActionIn,
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> dict:
    """Delete only disabled services after revoking bindings and confirmed cleanup."""
    return mcp_lifecycle.delete_service(
        session,
        runtime,
        service_id,
        version=payload.version,
        actor=principal.username,
    )
