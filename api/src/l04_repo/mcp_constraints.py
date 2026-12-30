"""Named single-column CHECK constraints shared by MCP ORM and migration 0024.

Only invariants already assumed by every write path belong here; no cross-column
state-machine combinations or historical transition rules are enforced here.
"""

from __future__ import annotations

McpNamedCheck = tuple[str, str]

MCP_SERVICE_CHECKS: tuple[McpNamedCheck, ...] = (
    ("ck_mcp_services_version_positive", "version >= 1"),
    ("ck_mcp_services_binding_revision_nonnegative", "binding_revision >= 0"),
    ("ck_mcp_services_runtime_config_revision_nonnegative", "runtime_config_revision >= 0"),
    ("ck_mcp_services_lifecycle_started_at_ms_nonnegative", "lifecycle_started_at_ms >= 0"),
    ("ck_mcp_services_desired_state_valid", "desired_state IN ('disabled', 'enabled')"),
    (
        "ck_mcp_services_cleanup_state_valid",
        "cleanup_state IN ('none', 'pending_recycle', 'pending_delete')",
    ),
    ("ck_mcp_services_audience_mode_valid", "audience_mode IN ('all_active_users', 'restricted')"),
)

MCP_SERVICE_VERSION_CHECKS: tuple[McpNamedCheck, ...] = (
    ("ck_mcp_service_versions_version_positive", "version >= 1"),
    ("ck_mcp_service_versions_desired_state_valid", "desired_state IN ('disabled', 'enabled')"),
    (
        "ck_mcp_service_versions_audience_mode_valid",
        "audience_mode IN ('all_active_users', 'restricted')",
    ),
)
