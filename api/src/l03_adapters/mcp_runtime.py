"""Controlled-runtime adapters for managed MCP (ticket 03: catalog query only).

The platform owns this boundary (l03_adapters.spi); concrete adapters live here.
The default deployment has no adapter configured and reports the capability as not
enabled. FakeMcpRuntime is an explicit test/local-simulation fixture and never a
process launcher. Future tickets extend the port with prepare/reclaim/readiness/
tool-report/use-authorization methods; they must not add execution to this one.
"""

from __future__ import annotations

from l01_core.timeutil import now_ms
from l02_domain.mcp import McpRuntimeState, McpSourceCatalog
from l03_adapters.spi import CAPABILITY_UNAVAILABLE_REASON, McpRuntimePort

UNCONFIGURED_REASON = "受控运行时尚未配置：MCP 能力未启用，不会启动本机程序或使用本地模拟运行时。"
UNAVAILABLE_REASON = "受控运行时适配器不可用：当前配置无法启用 MCP 能力，不会启动本机程序。"


class UnavailableMcpRuntime:
    """Explicit disabled adapter for an unknown/unavailable runtime selection."""

    def source_catalog(self) -> McpSourceCatalog:
        return McpSourceCatalog(
            state=McpRuntimeState(
                capability_enabled=False,
                available=False,
                runtime_id="unavailable",
                simulated=False,
                reason=UNAVAILABLE_REASON,
                observed_at_ms=now_ms(),
            ),
            sources=(),
        )


class UnconfiguredMcpRuntime:
    """Explicit disabled adapter used whenever no real controlled runtime is configured."""

    def __init__(
        self,
        *,
        runtime_id: str = "unconfigured",
        reason: str = UNCONFIGURED_REASON,
    ) -> None:
        self._runtime_id = runtime_id
        self._reason = reason

    def source_catalog(self) -> McpSourceCatalog:
        return McpSourceCatalog(
            state=McpRuntimeState(
                capability_enabled=False,
                available=False,
                runtime_id=self._runtime_id,
                simulated=False,
                reason=self._reason,
                observed_at_ms=now_ms(),
            ),
            sources=(),
        )


__all__ = [
    "CAPABILITY_UNAVAILABLE_REASON",
    "McpRuntimePort",
    "UNAVAILABLE_REASON",
    "UNCONFIGURED_REASON",
    "UnavailableMcpRuntime",
    "UnconfiguredMcpRuntime",
]
