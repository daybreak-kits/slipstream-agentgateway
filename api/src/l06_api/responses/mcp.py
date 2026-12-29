"""Response models for the managed MCP admin surface (tickets 03 and 04).

Only mcp:manage can reach these routes. They publish approved-source metadata
(including secret-slot declarations, never values), disabled service drafts and
redacted metadata for write-only secret bindings. They deliberately omit any
plaintext, ciphertext, reversible mask or execution/enable/readiness field.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel

SourceKind = Literal["managed_package", "container_image", "managed_https"]
SourceAvailability = Literal["available", "unavailable"]
ParamKind = Literal["string", "integer", "boolean", "enum"]
DraftSourceState = Literal["available", "unavailable", "unapproved"]
CleanupState = Literal["none", "pending_recycle", "pending_delete"]
EffectiveState = Literal[
    "disabled",
    "disabled_pending_cleanup",
    "pending_delete",
    "enabled_ready",
    "enabled_not_ready",
    "enabled_updating",
    "enabled_stale",
    "enabled_unavailable",
    "enabled_source_invalid",
]
RuntimePhase = Literal[
    "not_provisioned",
    "provisioning",
    "updating",
    "ready",
    "failed",
    "offline",
    "unavailable",
    "invalid",
]
UseReasonCode = Literal[
    "allowed",
    "unauthenticated",
    "account_inactive",
    "use_permission_missing",
    "service_not_found",
    "service_disabled",
    "not_in_audience",
    "source_unavailable",
    "runtime_unavailable",
    "service_not_ready",
    "tool_not_found",
    "authorization_unavailable",
]


class McpRuntimeStateOut(BaseModel):
    """Observed runtime capability; available=false does not imply any fallback."""

    capability_enabled: bool
    available: bool
    runtime_id: str
    simulated: bool
    reason: str
    observed_at_ms: int


class McpParamSpecOut(BaseModel):
    key: str
    label: str
    kind: ParamKind
    required: bool
    description: str
    default: str | int | bool | None
    choices: list[str]
    min_length: int | None
    max_length: int | None
    minimum: int | None
    maximum: int | None


class McpSecretSlotSpecOut(BaseModel):
    """Declaration only: slot key/format/length bounds, never a value."""

    key: str
    label: str
    description: str
    required: bool
    format: str
    min_length: int | None
    max_length: int | None


class McpApprovedSourceOut(BaseModel):
    source_id: str
    version: str
    kind: SourceKind
    publisher: str
    digest: str
    protection_level: str
    availability: SourceAvailability
    unavailable_reason: str
    param_schema: list[McpParamSpecOut]
    secret_slots: list[McpSecretSlotSpecOut]


class McpSourceCatalogOut(BaseModel):
    runtime: McpRuntimeStateOut
    sources: list[McpApprovedSourceOut]
    total: int


class McpSecretBindingOut(BaseModel):
    """Write-only binding receipt: set flag is implied by presence, never the value."""

    slot_key: str
    binding_version: int
    version_id: str
    updated_at_ms: int


class McpObservedToolOut(BaseModel):
    """Untrusted runtime tool metadata, bounded and returned as plain text data only."""

    name: str
    description: str
    input_schema: str


class McpServiceObservationOut(BaseModel):
    """Effective observation for one target service; ready/tools only when fully usable."""

    phase: RuntimePhase
    instance_id: str
    config_revision: int | None
    fresh: bool
    ready: bool
    tools: list[McpObservedToolOut]
    definition_fingerprint: str
    observed_at_ms: int
    reason: str


class McpAudienceDiagnosticsOut(BaseModel):
    """Live admin diagnostics: allowlisted objects that currently fail a use condition.

    Never contains secrets or parameters; recomputed from current authority on read.
    """

    unknown_roles: list[str]
    roles_without_use_permission: list[str]
    missing_users: list[str]
    inactive_users: list[str]
    users_without_use_permission: list[str]


class McpAudienceRoleOptionOut(BaseModel):
    """Read-only selector projection for mcp:manage (no roles:read dependency)."""

    key: str
    name: str
    builtin: bool
    has_use_permission: bool


class McpAudienceUserOptionOut(BaseModel):
    """Minimal user identity for audience selection; never credentials or balances."""

    id: str
    name: str
    username: str
    role: str
    status: str
    has_use_permission: bool


class McpAudienceOptionsOut(BaseModel):
    roles: list[McpAudienceRoleOptionOut]
    users: list[McpAudienceUserOptionOut]


class McpServiceDraftOut(BaseModel):
    id: str
    name: str
    description: str
    source_id: str
    source_version: str
    # Observed from the runtime catalog on every read; not stored admin fields.
    source_kind: SourceKind | None
    source_publisher: str
    source_digest: str
    source_protection_level: str
    source_state: DraftSourceState
    source_state_reason: str
    params: dict[str, Any]
    desired_state: Literal["disabled", "enabled"]
    cleanup_state: CleanupState
    cleanup_complete: bool
    effective_state: EffectiveState
    usable: bool
    observation: McpServiceObservationOut
    # Known values: all_active_users | restricted. Any other persisted value is
    # shown as-is to administrators and fails closed in live evaluation.
    audience_mode: str
    audience_roles: list[str]
    audience_users: list[str]
    audience_diagnostics: McpAudienceDiagnosticsOut
    # Runtime configuration revision the fresh observation must match; audience
    # edits advance ``version`` without advancing this revision.
    runtime_config_revision: int
    version: int
    created_by: str
    updated_by: str
    created_at_ms: int
    updated_at_ms: int
    #: Active bindings on this draft snapshot only; revoked/other snapshots are omitted.
    secret_bindings: list[McpSecretBindingOut]


class McpServiceDraftListOut(BaseModel):
    items: list[McpServiceDraftOut]
    total: int


class McpServiceDeleteOut(BaseModel):
    """Delete outcome: deleted only after runtime confirmed no active instance remains."""

    id: str
    deleted: bool
    cleanup_complete: bool
    already_deleted: bool
    service: McpServiceDraftOut | None


# ---------------------------------------------------------------- consumer use (ticket 06)


class McpCatalogToolOut(BaseModel):
    """Untrusted runtime tool metadata as bounded plain-text data; never instructions."""

    name: str
    description: str
    input_schema: str


class McpCatalogServiceOut(BaseModel):
    """Minimal end-user view: no parameters, secrets, binding metadata or runtime refs."""

    id: str
    name: str
    description: str
    source_publisher: str
    source_version: str
    ready: bool
    tools: list[McpCatalogToolOut]


class McpCatalogOut(BaseModel):
    items: list[McpCatalogServiceOut]
    total: int


class McpUseAuthorizationDecisionOut(BaseModel):
    """Stable decision for one controlled-runtime live query; only allowed=True allows."""

    allowed: bool
    decision: Literal["allow", "deny"]
    reason_code: UseReasonCode
    final_user_id: str
    service_id: str
    tool_name: str
    correlation_id: str
    decided_at_ms: int
