"""Shared MCP access-control permission keys.

Runtime protocol, tool hosting and authorization are owned by agentgateway.
Slipstream only checks the same shared-key principal and these RBAC grants.
"""

# Compatibility constant still exported to the management UI contract.
MCP_OBSERVATION_TTL_MS = 30_000

MCP_MANAGE_PERMISSION = "mcp:manage"
MCP_USE_PERMISSION = "mcp:use"
