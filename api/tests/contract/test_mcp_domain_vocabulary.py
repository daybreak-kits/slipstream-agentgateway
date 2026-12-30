"""AD-04: MCP API vocabularies and permission keys stay single-source."""

from __future__ import annotations

import importlib

import pytest


def _domain():
    return importlib.import_module("l02_domain.mcp")


@pytest.mark.parametrize(
    ("enum_name", "expected"),
    [
        ("McpSourceKind", {"managed_package", "container_image", "managed_https"}),
        ("McpSourceAvailability", {"available", "unavailable"}),
        ("McpAudienceMode", {"all_active_users", "restricted"}),
        (
            "McpUseReasonCode",
            {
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
            },
        ),
        ("McpParamKind", {"string", "integer", "boolean", "enum"}),
        (
            "McpRuntimePhase",
            {
                "not_provisioned",
                "provisioning",
                "updating",
                "ready",
                "failed",
                "offline",
                "unavailable",
                "invalid",
            },
        ),
        ("McpDesiredState", {"disabled", "enabled"}),
        ("McpCleanupState", {"none", "pending_recycle", "pending_delete"}),
        (
            "McpEffectiveState",
            {
                "disabled",
                "disabled_pending_cleanup",
                "pending_delete",
                "enabled_ready",
                "enabled_not_ready",
                "enabled_updating",
                "enabled_stale",
                "enabled_unavailable",
                "enabled_source_invalid",
            },
        ),
        ("McpDraftSourceState", {"available", "unavailable", "unapproved"}),
        ("McpSecretBindingAction", {"set", "replace", "revoke"}),
        ("McpUseDecision", {"allow", "deny"}),
    ],
)
def test_mcp_domain_is_the_vocabulary_authority(enum_name, expected):
    domain = _domain()
    enum_type = getattr(domain, enum_name, None)
    assert enum_type is not None
    assert {item.value for item in enum_type} == expected


def test_mcp_api_models_reference_the_domain_enums_without_copying_literals():
    from l06_api import schemas
    from l06_api.responses import mcp as responses

    domain = _domain()
    expected_annotations = {
        (responses.McpApprovedSourceOut, "kind"): "McpSourceKind",
        (responses.McpApprovedSourceOut, "availability"): "McpSourceAvailability",
        (responses.McpParamSpecOut, "kind"): "McpParamKind",
        (responses.McpServiceObservationOut, "phase"): "McpRuntimePhase",
        (responses.McpServiceDraftOut, "desired_state"): "McpDesiredState",
        (responses.McpServiceDraftOut, "cleanup_state"): "McpCleanupState",
        (responses.McpServiceDraftOut, "effective_state"): "McpEffectiveState",
        (responses.McpServiceDraftOut, "source_state"): "McpDraftSourceState",
        (responses.McpUseAuthorizationDecisionOut, "decision"): "McpUseDecision",
        (responses.McpUseAuthorizationDecisionOut, "reason_code"): "McpUseReasonCode",
        (schemas.McpAudienceUpdateIn, "mode"): "McpAudienceMode",
        (schemas.McpSecretBindingChangeIn, "action"): "McpSecretBindingAction",
    }
    for (model, field_name), enum_name in expected_annotations.items():
        enum_type = getattr(domain, enum_name, None)
        assert enum_type is not None, enum_name
        field = model.model_fields[field_name]
        assert field.annotation is enum_type, (model.__name__, field_name)
    source_kind_annotation = responses.McpServiceDraftOut.model_fields["source_kind"].annotation
    assert domain.McpSourceKind in getattr(source_kind_annotation, "__args__", ())
    # Stored audience mode is deliberately projected as a plain string so a
    # legacy/unknown row can still be shown as-is while authorization fails closed.
    assert responses.McpServiceDraftOut.model_fields["audience_mode"].annotation is str


def test_mcp_permission_keys_share_domain_constants():
    domain = _domain()
    rbac = importlib.import_module("l05_service.rbac")
    mcp_use = importlib.import_module("l05_service.mcp_use")
    mcp_audience = importlib.import_module("l05_service.mcp_audience")

    assert domain.MCP_MANAGE_PERMISSION == "mcp:manage"
    assert domain.MCP_USE_PERMISSION == "mcp:use"
    registered = {permission.key for permission in rbac.PERMISSIONS}
    assert {domain.MCP_MANAGE_PERMISSION, domain.MCP_USE_PERMISSION} <= registered
    assert mcp_use.USE_PERMISSION is domain.MCP_USE_PERMISSION
    assert mcp_audience.USE_PERMISSION is domain.MCP_USE_PERMISSION
    assert rbac.MCP_USE_PERMISSION is domain.MCP_USE_PERMISSION
    assert rbac.MCP_MANAGE_PERMISSION is domain.MCP_MANAGE_PERMISSION
