"""Controlled MCP runtime composition root (ticket 03).

The default is an explicit unconfigured adapter. No real controlled-runtime
adapter ships yet; selecting an unknown adapter keeps the capability disabled
with a clear reason instead of falling back to a local process executor. The
fake adapter is opt-in for tests and local simulation only.
"""

from __future__ import annotations

from l01_core.settings import Settings, get_settings
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime
from l03_adapters.mcp_runtime import McpRuntimePort, UnavailableMcpRuntime, UnconfiguredMcpRuntime


def get_mcp_runtime() -> McpRuntimePort:
    """FastAPI dependency: resolve the configured controlled-runtime adapter."""
    return make_mcp_runtime(get_settings())


def make_mcp_runtime(settings: Settings) -> McpRuntimePort:
    """Construct the catalog port for the explicit adapter selection."""
    name = (getattr(settings, "mcp_runtime_adapter", "") or "").strip().lower()
    if name in {"", "none", "unconfigured"}:
        return UnconfiguredMcpRuntime()
    if name == "fake":
        return FakeMcpRuntime()
    return UnavailableMcpRuntime()
