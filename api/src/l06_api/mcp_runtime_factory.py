"""Controlled MCP runtime composition root.

The default is an explicit unconfigured adapter. No real controlled-runtime
adapter ships yet; selecting an unknown adapter keeps the capability disabled
with a clear reason instead of falling back to a local process executor. The
fake adapter is opt-in for tests and local simulation only.

``create_app`` builds one adapter per FastAPI app and stores it in app state, so
in-memory instances survive independent HTTP requests without sharing state across apps.
"""

from __future__ import annotations

from fastapi import Request

from l01_core.settings import Settings
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime
from l03_adapters.mcp_runtime import UnavailableMcpRuntime, UnconfiguredMcpRuntime
from l03_adapters.spi import McpRuntimePort


def get_mcp_runtime(request: Request) -> McpRuntimePort:
    """FastAPI dependency: return the runtime instance owned by this app.

    ``create_app`` constructs one adapter per app. The fake adapter's instances,
    generations and observations are in-memory state, so rebuilding it per request
    would lose every prepared service. Tests may still replace this dependency.
    """
    return request.app.state.mcp_runtime


def make_mcp_runtime(settings: Settings) -> McpRuntimePort:
    """Construct the catalog port for the explicit adapter selection."""
    name = (getattr(settings, "mcp_runtime_adapter", "") or "").strip().lower()
    if name in {"", "none", "unconfigured"}:
        return UnconfiguredMcpRuntime()
    if name == "fake":
        return FakeMcpRuntime()
    return UnavailableMcpRuntime()
