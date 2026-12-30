"""Managed MCP domain vocabulary shared by admin, lifecycle and consumption services.

Includes approved sources, draft parameters, secret-slot declarations, observations,
audience modes and live use reason codes. Nothing in this module starts a process,
opens a network connection or carries a secret value: runtime adapters publish
declarations and the platform validates them.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any

#: Platform freshness budget for runtime readiness/tool reports (shared with the web UI).
MCP_OBSERVATION_TTL_MS = 30_000
#: Small allowance for millisecond clock skew when judging a report's timestamp.
MCP_OBSERVATION_FUTURE_SKEW_MS = 5_000
MCP_MAX_OBSERVED_TOOLS = 64
MCP_MAX_TOOL_NAME_LENGTH = 128
MCP_MAX_TOOL_DESCRIPTION_LENGTH = 1024
MCP_MAX_TOOL_SCHEMA_LENGTH = 4096
MCP_MAX_REPORT_REASON_LENGTH = 240
#: MCP capability keys shared by RBAC, routers and consumption predicates.
MCP_MANAGE_PERMISSION = "mcp:manage"
MCP_USE_PERMISSION = "mcp:use"


class McpSourceKind(StrEnum):
    """How a controlled runtime would obtain an approved source (informational here)."""

    MANAGED_PACKAGE = "managed_package"
    CONTAINER_IMAGE = "container_image"
    MANAGED_HTTPS = "managed_https"


class McpSourceAvailability(StrEnum):
    """Availability observed in the runtime catalog; never proof that a service can run."""

    AVAILABLE = "available"
    UNAVAILABLE = "unavailable"


class McpAudienceMode(StrEnum):
    """Managed service audience vocabulary (ticket 06 vocabulary, ticket 07 storage).

    ``ALL_ACTIVE_USERS`` is the default-open mode for every active account that
    currently holds mcp:use. ``RESTRICTED`` narrows to the per-service allowlist of
    roles and users (union, empty list grants nobody). Any other persisted value
    fails closed in the shared audience predicate.
    """

    ALL_ACTIVE_USERS = "all_active_users"
    RESTRICTED = "restricted"


class McpDesiredState(StrEnum):
    """Persisted admin desired lifecycle state for one managed service."""

    DISABLED = "disabled"
    ENABLED = "enabled"


class McpCleanupState(StrEnum):
    """Persisted runtime cleanup bookkeeping for one managed service."""

    NONE = "none"
    PENDING_RECYCLE = "pending_recycle"
    PENDING_DELETE = "pending_delete"


class McpEffectiveState(StrEnum):
    """Projected admin effective state; readiness is derived, never stored."""

    DISABLED = "disabled"
    DISABLED_PENDING_CLEANUP = "disabled_pending_cleanup"
    PENDING_DELETE = "pending_delete"
    ENABLED_READY = "enabled_ready"
    ENABLED_NOT_READY = "enabled_not_ready"
    ENABLED_UPDATING = "enabled_updating"
    ENABLED_STALE = "enabled_stale"
    ENABLED_UNAVAILABLE = "enabled_unavailable"
    ENABLED_SOURCE_INVALID = "enabled_source_invalid"


class McpDraftSourceState(StrEnum):
    """Read-time projection of the draft's referenced approved-source state."""

    AVAILABLE = "available"
    UNAVAILABLE = "unavailable"
    UNAPPROVED = "unapproved"


class McpSecretBindingAction(StrEnum):
    """Explicit write-only secret binding mutation actions."""

    SET = "set"
    REPLACE = "replace"
    REVOKE = "revoke"


class McpUseDecision(StrEnum):
    """Wire-level allow/deny labels for the live use authorization decision."""

    ALLOW = "allow"
    DENY = "deny"


def parse_audience_mode(raw: object) -> McpAudienceMode | None:
    """Parse a persisted/request audience mode; unknown values return None (fail closed)."""
    if not isinstance(raw, str):
        return None
    try:
        return McpAudienceMode(raw)
    except ValueError:
        return None


class McpUseReasonCode(StrEnum):
    """Stable, finite live use-authorization decision categories (ticket 06).

    ``NOT_IN_AUDIENCE`` is returned by the live audience predicate and keeps
    that protocol value stable. ``ALLOWED`` is the only value that maps to
    allowed=True.
    """

    ALLOWED = "allowed"
    UNAUTHENTICATED = "unauthenticated"
    ACCOUNT_INACTIVE = "account_inactive"
    USE_PERMISSION_MISSING = "use_permission_missing"
    SERVICE_NOT_FOUND = "service_not_found"
    SERVICE_DISABLED = "service_disabled"
    NOT_IN_AUDIENCE = "not_in_audience"
    SOURCE_UNAVAILABLE = "source_unavailable"
    RUNTIME_UNAVAILABLE = "runtime_unavailable"
    SERVICE_NOT_READY = "service_not_ready"
    TOOL_NOT_FOUND = "tool_not_found"
    AUTHORIZATION_UNAVAILABLE = "authorization_unavailable"


class McpParamKind(StrEnum):
    """Supported non-sensitive parameter value kinds."""

    STRING = "string"
    INTEGER = "integer"
    BOOLEAN = "boolean"
    ENUM = "enum"


@dataclass(frozen=True, slots=True)
class McpParamSpec:
    """One allowed non-sensitive parameter declared by an approved source template."""

    key: str
    label: str
    kind: McpParamKind
    required: bool = False
    description: str = ""
    default: str | int | bool | None = None
    choices: tuple[str, ...] = ()
    min_length: int | None = None
    max_length: int | None = None
    minimum: int | None = None
    maximum: int | None = None


@dataclass(frozen=True, slots=True)
class McpSecretSlotSpec:
    """Declaration of a secret slot required by the template. No value is carried here.

    Runtime source declarations publish only names and metadata. The draft form
    never accepts secrets; write-only encrypted bindings are stored separately
    against these slot keys after the draft is saved.
    """

    key: str
    label: str
    description: str = ""
    required: bool = True
    format: str = "text"
    min_length: int | None = None
    max_length: int | None = None


@dataclass(frozen=True, slots=True)
class McpApprovedSource:
    """One immutable source version currently approved by the controlled runtime."""

    source_id: str
    version: str
    kind: McpSourceKind
    publisher: str
    digest: str
    protection_level: str
    param_schema: tuple[McpParamSpec, ...] = ()
    secret_slots: tuple[McpSecretSlotSpec, ...] = ()
    availability: McpSourceAvailability = McpSourceAvailability.AVAILABLE
    unavailable_reason: str = ""


@dataclass(frozen=True, slots=True)
class McpRuntimeState:
    """Runtime capability observation returned by the controlled-runtime port.

    capability_enabled=False is the explicit "not configured/not enabled" answer;
    available=False means the runtime is configured but cannot currently serve its
    catalog. Neither state authorizes execution or makes a draft usable.
    """

    capability_enabled: bool
    available: bool
    runtime_id: str
    simulated: bool = False
    reason: str = ""
    observed_at_ms: int = 0


@dataclass(frozen=True, slots=True)
class McpSourceCatalog:
    """The approved-source catalog snapshot returned by the runtime port."""

    state: McpRuntimeState
    sources: tuple[McpApprovedSource, ...] = ()


# ---------------------------------------------------------------- lifecycle port (ticket 05)


class McpRuntimePhase(StrEnum):
    """Runtime-reported lifecycle phase for one service's isolated target instance."""

    NOT_PROVISIONED = "not_provisioned"
    PROVISIONING = "provisioning"
    UPDATING = "updating"
    READY = "ready"
    FAILED = "failed"
    OFFLINE = "offline"
    UNAVAILABLE = "unavailable"
    INVALID = "invalid"


@dataclass(frozen=True, slots=True)
class McpObservedTool:
    """Untrusted tool metadata reported by a runtime; plain data, never instructions."""

    name: str
    description: str = ""
    input_schema: str = "{}"


def canonical_tools_payload(tools: Iterable[McpObservedTool]) -> list[dict[str, str]]:
    """Deterministic representation shared by adapters and platform verification."""

    return [
        {"name": tool.name, "description": tool.description, "input_schema": tool.input_schema}
        for tool in tools
    ]


def compute_definition_fingerprint(tools: Iterable[McpObservedTool]) -> str:
    """Full-width SHA-256 fingerprint over the exact validated tool definitions."""

    encoded = json.dumps(
        canonical_tools_payload(tools),
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return "sha256:" + hashlib.sha256(encoded).hexdigest()


@dataclass(frozen=True, slots=True)
class McpInstanceSpec:
    """Admin desired state for one target service instance; secrets stay out of repr/logs."""

    service_id: str
    config_revision: int
    source_id: str
    source_version: str
    params: Mapping[str, Any] = field(default_factory=dict)
    secret_values: Mapping[str, str] = field(default_factory=dict, repr=False)
    #: Fencing generation for this prepare. A runtime must atomically reject an ensure
    #: whose token was retired by cleanup/delete or superseded by a newer generation.
    ownership_token: str = ""


@dataclass(frozen=True, slots=True)
class McpInstanceReceipt:
    """Non-sensitive prepare/update receipt; never carries secret values or material."""

    service_id: str
    instance_id: str = ""
    accepted: bool = False
    action: str = "rejected"
    observed_at_ms: int = 0
    reason: str = ""
    ownership_token: str = ""


@dataclass(frozen=True, slots=True)
class McpRecycleReceipt:
    """Explicit recycle outcome; cleanup is only confirmed when no active instance remains."""

    service_id: str
    confirmed_no_active_instances: bool = False
    active_instances: int = 0
    reclaimed_instance_id: str = ""
    observed_at_ms: int = 0
    reason: str = ""
    #: Generation this receipt answers; fenced cleanup receipts must echo the target.
    ownership_token: str = ""
    #: True for an idempotent replay of an already-retired generation; the same
    #: reclaimed_instance_id is repeated so local finalization can be retried safely.
    already_reclaimed: bool = False


@dataclass(frozen=True, slots=True)
class McpServiceObservation:
    """Timestamped readiness/tools/definition-fingerprint report for one target instance."""

    service_id: str
    instance_id: str = ""
    config_revision: int | None = None
    phase: McpRuntimePhase = McpRuntimePhase.NOT_PROVISIONED
    ready: bool = False
    tools: tuple[McpObservedTool, ...] = ()
    definition_fingerprint: str = ""
    observed_at_ms: int = 0
    reason: str = ""
