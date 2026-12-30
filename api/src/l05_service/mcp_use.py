"""Managed MCP consumer catalog and live use authorization.

This module is the single domain authorization/catalog service for consumption.
The HTTP consumer catalog, the controlled-runtime live authorization query and
restricted audience evaluation all share the subject predicate,
audience predicate and service readiness predicate defined here. Every decision
reads the current user row, current role grants, current service row and a fresh
runtime catalog/observation; nothing is cached across queries. Only the public
projection below is returned to end users; management fields and secrets never
enter it. This module owns discovery and authorization decisions; the separate
API-key consumer and fenced tool invocation port forward only after a live allow.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import now_ms
from l02_domain.mcp import (
    MCP_USE_PERMISSION,
    McpApprovedSource,
    McpAudienceMode,
    McpSourceCatalog,
    McpUseReasonCode,
    parse_audience_mode,
)
from l03_adapters.spi import McpRuntimePort
from l04_repo.orm import (
    McpAudienceRoleORM,
    McpAudienceUserORM,
    McpServiceORM,
    UserORM,
)
from l05_service import mcp_lifecycle, mcp_revisions, mcp_services, rbac, roles
from l05_service.audit import write_audit

USE_PERMISSION = MCP_USE_PERMISSION


@dataclass(frozen=True, slots=True)
class McpInvocationFence:
    """Private fence captured from the single verified readiness observation."""

    instance_id: str
    config_revision: int
    definition_fingerprint: str
    generation: str


@dataclass(frozen=True, slots=True)
class McpUseEvaluation:
    """Shared live evaluation: public decision plus private readiness/fence facts.

    ``decision`` keeps the exact wire/audit shape of ``authorize_use``. The other
    fields are internal only and must never be serialized to an end-user response
    or an audit detail.
    """

    decision: dict[str, Any]
    actor: str
    final_user_id: str
    service_id: str
    tool_name: str | None
    user: UserORM | None
    row: McpServiceORM | None
    readiness: mcp_lifecycle.McpServiceReadiness | None
    catalog: McpSourceCatalog | None
    fence: McpInvocationFence | None


def audience_mode_for(row: McpServiceORM) -> McpAudienceMode | None:
    """Persisted audience mode for one service (ticket 07).

    ``all_active_users`` is the default-open mode; ``restricted`` narrows to the
    per-service role/user allowlist. Any missing/unknown persisted value returns
    None and fails closed in ``audience_allows``.
    """
    return parse_audience_mode(getattr(row, "audience_mode", None))


def audience_allows(session: Session, row: McpServiceORM, user: UserORM) -> bool:
    """Shared audience predicate used by both catalog listing and live authorization.

    Ticket 07: default-open allows every active account that already passed the
    subject gate (exists, active, current mcp:use). Restricted mode allows the
    union of the service's role allowlist and user allowlist; an empty list grants
    nobody. Only the current persisted user row and its current role count: a
    dangling role/user entry never grants anything, a deleted role or user has no
    matching row, and any unknown/missing mode fails closed.
    """
    mode = audience_mode_for(row)
    if mode is McpAudienceMode.ALL_ACTIVE_USERS:
        del session, user
        return True
    if mode is not McpAudienceMode.RESTRICTED:
        return False
    # Explicit user allowlist: the user object is the current persisted account
    # resolved by ``_resolve_subject``; a stale/dangling ID never reaches here.
    listed_user = session.scalars(
        select(McpAudienceUserORM.user_id).where(
            McpAudienceUserORM.service_id == row.id,
            McpAudienceUserORM.user_id == user.id,
        )
    ).first()
    if listed_user is not None:
        return True
    # Role allowlist: effective role key (empty stored role means built-in
    # customer, matching resolve_session/permissions_for). The role must still
    # exist in current authority and the member's current stored role must match.
    role_key = user.role or rbac.BUILTIN_ROLE_CUSTOMER
    if not role_key or not roles.role_exists(session, role_key):
        return False
    listed_role = session.scalars(
        select(McpAudienceRoleORM.role_key).where(
            McpAudienceRoleORM.service_id == row.id,
            McpAudienceRoleORM.role_key == role_key,
        )
    ).first()
    return listed_role is not None


def _resolve_subject(
    session: Session, user_id: str
) -> tuple[UserORM | None, McpUseReasonCode | None]:
    """Resolve the final user from current authority, never from a session snapshot."""
    user = session.get(UserORM, user_id)
    if user is None:
        return None, McpUseReasonCode.UNAUTHENTICATED
    if user.status != "active":
        return user, McpUseReasonCode.ACCOUNT_INACTIVE
    role_key = user.role or rbac.BUILTIN_ROLE_CUSTOMER
    permissions = roles.permissions_for(session, role_key)
    if USE_PERMISSION not in permissions:
        return user, McpUseReasonCode.USE_PERMISSION_MISSING
    return user, None


def resolve_consumer_subject(
    session: Session, user_id: str
) -> tuple[UserORM | None, McpUseReasonCode | None]:
    """Public same-layer wrapper over the one subject predicate (no rule copy)."""
    return _resolve_subject(session, user_id)


def _service_access_reason(
    session: Session,
    runtime: McpRuntimePort,
    row: McpServiceORM,
    user: UserORM,
    catalog: McpSourceCatalog,
) -> tuple[McpUseReasonCode, mcp_lifecycle.McpServiceReadiness | None]:
    """Service-side gate shared by catalog and authorization (single predicate)."""
    if (row.desired_state or "disabled") != "enabled" or (row.cleanup_state or "none") != "none":
        return McpUseReasonCode.SERVICE_DISABLED, None
    if not audience_allows(session, row, user):
        return McpUseReasonCode.NOT_IN_AUDIENCE, None
    state = catalog.state
    if not state.capability_enabled or not state.available:
        return McpUseReasonCode.RUNTIME_UNAVAILABLE, None
    try:
        readiness = mcp_lifecycle.evaluate_service_access(row, runtime, catalog=catalog)
    except Exception:
        return McpUseReasonCode.RUNTIME_UNAVAILABLE, None
    if readiness.source_state != "available" or readiness.source is None:
        return McpUseReasonCode.SOURCE_UNAVAILABLE, readiness
    if not readiness.usable:
        if not readiness.report_valid or readiness.report_phase in ("unavailable", "invalid"):
            return McpUseReasonCode.RUNTIME_UNAVAILABLE, readiness
        return McpUseReasonCode.SERVICE_NOT_READY, readiness
    return McpUseReasonCode.ALLOWED, readiness


def _public_tools(observation: dict[str, Any]) -> list[dict[str, str]]:
    tools: list[dict[str, str]] = []
    raw_tools = observation.get("tools") or []
    for tool in raw_tools if isinstance(raw_tools, list) else []:
        if not isinstance(tool, dict):
            continue
        name = tool.get("name")
        description = tool.get("description")
        schema = tool.get("input_schema")
        if (
            not isinstance(name, str)
            or not isinstance(description, str)
            or not isinstance(schema, str)
        ):
            continue
        tools.append({"name": name, "description": description, "input_schema": schema})
    return tools


def _public_service(
    row: McpServiceORM,
    source: McpApprovedSource,
    observation: dict[str, Any],
) -> dict[str, Any]:
    """Minimal end-user projection: no params, bindings, runtime refs or admin state."""
    return {
        "id": row.id,
        "name": row.name,
        "description": row.description or "",
        "source_publisher": source.publisher,
        "source_version": source.version,
        "ready": True,
        "tools": _public_tools(observation),
    }


def list_available_services(
    session: Session, runtime: McpRuntimePort, *, user_id: str
) -> dict[str, Any]:
    """Return only services the current user may use and that are fresh/ready now."""
    user, subject_reason = _resolve_subject(session, user_id)
    if subject_reason is McpUseReasonCode.UNAUTHENTICATED:
        raise AppError(ErrorCode.UNAUTHORIZED, "未登录或会话已失效")
    if subject_reason is McpUseReasonCode.ACCOUNT_INACTIVE:
        raise AppError(ErrorCode.UNAUTHORIZED, "未登录或会话已失效")
    if subject_reason is McpUseReasonCode.USE_PERMISSION_MISSING or user is None:
        raise AppError(
            ErrorCode.FORBIDDEN,
            "缺少权限 " + USE_PERMISSION,
            details={"permission": USE_PERMISSION},
        )
    try:
        catalog = mcp_services._safe_read_catalog(runtime)
        if not catalog.state.capability_enabled or not catalog.state.available:
            return {"items": [], "total": 0}
        rows = session.scalars(
            select(McpServiceORM)
            .where(
                McpServiceORM.desired_state == "enabled",
                McpServiceORM.cleanup_state == "none",
            )
            .order_by(McpServiceORM.created_at_ms, McpServiceORM.id)
        ).all()
        items: list[dict[str, Any]] = []
        for row in rows:
            try:
                reason, readiness = _service_access_reason(session, runtime, row, user, catalog)
            except Exception:
                continue
            if (
                reason is not McpUseReasonCode.ALLOWED
                or readiness is None
                or readiness.source is None
            ):
                continue
            if not readiness.usable or readiness.source_state != "available":
                continue
            items.append(_public_service(row, readiness.source, readiness.observation))
        return {"items": items, "total": len(items)}
    except Exception:
        return {"items": [], "total": 0}


def _write_decision_audit(
    session: Session,
    *,
    actor: str,
    service_id: str,
    detail: dict[str, Any],
) -> bool:
    """Append one safe decision trace; audit failures never become a 500 leak."""
    try:
        write_audit(
            session,
            actor=actor,
            action="authorize_use",
            entity_type="mcp_use_decision",
            entity_id=service_id,
            detail_json=json.dumps(
                detail, ensure_ascii=False, sort_keys=True, separators=(",", ":")
            ),
        )
        session.commit()
        return True
    except Exception:
        try:
            session.rollback()
        except Exception:
            pass
        return False


def _build_fence(
    row: McpServiceORM,
    readiness: mcp_lifecycle.McpServiceReadiness | None,
) -> McpInvocationFence | None:
    """Capture a complete verified invocation fence from one observation."""
    if readiness is None or not readiness.usable or readiness.source_state != "available":
        return None
    observation = readiness.observation
    instance_id = observation.get("instance_id")
    config_revision = observation.get("config_revision")
    fingerprint = observation.get("definition_fingerprint")
    if (
        not isinstance(instance_id, str)
        or not instance_id
        or isinstance(config_revision, bool)
        or not isinstance(config_revision, int)
        or config_revision < 0
        or not isinstance(fingerprint, str)
        or not fingerprint
    ):
        return None
    if config_revision != mcp_revisions.runtime_config_revision_for(row):
        return None
    generation = row.runtime_generation or ""
    if not isinstance(generation, str):
        return None
    return McpInvocationFence(
        instance_id=instance_id,
        config_revision=config_revision,
        definition_fingerprint=fingerprint,
        generation=generation,
    )


def evaluate_use(
    session: Session,
    runtime: McpRuntimePort,
    *,
    final_user_id: str,
    service_id: str,
    tool_name: str | None = None,
    correlation_id: str = "",
) -> McpUseEvaluation:
    """Evaluate subject/service/(optional tool) access exactly once against live state.

    Shared by ``authorize_use`` and the API-key MCP consumer. It never writes audit
    rows and never caches an allow. The returned private readiness/fence comes from
    the same single runtime observation and is the only fence an executor may hand
    to ``McpToolInvocationPort.invoke_tool`` without re-observing.
    """
    decided_at = now_ms()
    actor = (final_user_id or "mcp-runtime")[:128]
    reason = McpUseReasonCode.AUTHORIZATION_UNAVAILABLE
    user: UserORM | None = None
    row: McpServiceORM | None = None
    readiness: mcp_lifecycle.McpServiceReadiness | None = None
    catalog: McpSourceCatalog | None = None
    tool_checked = tool_name is not None
    try:
        user, subject_reason = _resolve_subject(session, final_user_id)
        if user is not None:
            actor = (user.username or user.name or user.id or final_user_id)[:128]
        if subject_reason is not None or user is None:
            reason = subject_reason or McpUseReasonCode.AUTHORIZATION_UNAVAILABLE
        else:
            row = session.get(McpServiceORM, service_id)
            if row is None:
                reason = McpUseReasonCode.SERVICE_NOT_FOUND
            else:
                catalog = mcp_services._safe_read_catalog(runtime)
                access_reason, readiness = _service_access_reason(
                    session, runtime, row, user, catalog
                )
                reason = access_reason
                if (
                    access_reason is McpUseReasonCode.ALLOWED
                    and readiness is not None
                    and readiness.usable
                    and tool_checked
                ):
                    tools = readiness.observation.get("tools") or []
                    names = {
                        tool.get("name")
                        for tool in tools
                        if isinstance(tool, dict) and isinstance(tool.get("name"), str)
                    }
                    if tool_name not in names:
                        reason = McpUseReasonCode.TOOL_NOT_FOUND
    except Exception:
        try:
            session.rollback()
        except Exception:
            pass
        reason = McpUseReasonCode.AUTHORIZATION_UNAVAILABLE
        user = None
        row = None
        readiness = None
        catalog = None
    allowed = reason is McpUseReasonCode.ALLOWED
    fence = _build_fence(row, readiness) if allowed and row is not None else None
    if allowed and fence is None:
        # A positive decision must carry the complete fence the executor needs;
        # a missing/partial observation can never become an invokable allow.
        allowed = False
        reason = McpUseReasonCode.AUTHORIZATION_UNAVAILABLE
    decision = {
        "allowed": allowed,
        "decision": "allow" if allowed else "deny",
        "reason_code": reason.value,
        "final_user_id": final_user_id,
        "service_id": service_id,
        "tool_name": tool_name if tool_name is not None else "",
        "correlation_id": correlation_id,
        "decided_at_ms": decided_at,
    }
    return McpUseEvaluation(
        decision=decision,
        actor=actor,
        final_user_id=final_user_id,
        service_id=service_id,
        tool_name=tool_name,
        user=user,
        row=row,
        readiness=readiness,
        catalog=catalog,
        fence=fence,
    )


def evaluate_service_use(
    session: Session,
    runtime: McpRuntimePort,
    *,
    final_user_id: str,
    service_id: str,
) -> McpUseEvaluation:
    """Service-level live evaluation shared by tools/list (no tool membership check)."""
    return evaluate_use(
        session,
        runtime,
        final_user_id=final_user_id,
        service_id=service_id,
        tool_name=None,
        correlation_id="",
    )


def authorize_use_with_readiness(
    session: Session,
    runtime: McpRuntimePort,
    *,
    final_user_id: str,
    service_id: str,
    tool_name: str,
    correlation_id: str,
) -> McpUseEvaluation:
    """``authorize_use`` plus the private readiness/fence from the same evaluation.

    Writes the existing ``authorize_use`` decision audit exactly once and fails
    closed on audit failure. Callers must consult ``evaluation.decision["allowed"]``
    and use ``evaluation.fence`` (never a fresh observation) for execution.
    """
    evaluation = evaluate_use(
        session,
        runtime,
        final_user_id=final_user_id,
        service_id=service_id,
        tool_name=tool_name,
        correlation_id=correlation_id,
    )
    decision = dict(evaluation.decision)
    allowed = bool(decision["allowed"])
    detail = {
        "allowed": allowed,
        "correlation_id": correlation_id,
        "decision": decision["decision"],
        "final_user_id": final_user_id,
        "reason_code": decision["reason_code"],
        "service_id": service_id,
        "tool_name": tool_name,
    }
    audited = _write_decision_audit(
        session, actor=evaluation.actor, service_id=service_id, detail=detail
    )
    if allowed and not audited:
        # Fail closed if the required trace could not be recorded; never 500 and
        # never leak the underlying error/credentials.
        decision.update(
            allowed=False,
            decision="deny",
            reason_code=McpUseReasonCode.AUTHORIZATION_UNAVAILABLE.value,
        )
    return McpUseEvaluation(
        decision=decision,
        actor=evaluation.actor,
        final_user_id=evaluation.final_user_id,
        service_id=evaluation.service_id,
        tool_name=evaluation.tool_name,
        user=evaluation.user,
        row=evaluation.row,
        readiness=evaluation.readiness,
        catalog=evaluation.catalog,
        fence=evaluation.fence,
    )


def authorize_use(
    session: Session,
    runtime: McpRuntimePort,
    *,
    final_user_id: str,
    service_id: str,
    tool_name: str,
    correlation_id: str,
) -> dict[str, Any]:
    """One live allow/deny decision for the explicit final user, service and tool.

    Always reads the current account, current role grants, current service row and
    a fresh runtime catalog/observation. Pure evaluation with an append-only audit
    trace; never mutates business state and never reuses a previous allow.
    """
    return authorize_use_with_readiness(
        session,
        runtime,
        final_user_id=final_user_id,
        service_id=service_id,
        tool_name=tool_name,
        correlation_id=correlation_id,
    ).decision


__all__ = [
    "McpInvocationFence",
    "McpUseEvaluation",
    "McpUseReasonCode",
    "USE_PERMISSION",
    "audience_allows",
    "audience_mode_for",
    "authorize_use",
    "authorize_use_with_readiness",
    "evaluate_service_use",
    "evaluate_use",
    "list_available_services",
    "resolve_consumer_subject",
]
