"""Controlled-runtime adapters for managed MCP (tickets 03-05).

The platform owns this boundary (l03_adapters.spi); concrete adapters live here.
The default deployment has no adapter configured and reports the capability as not
enabled. Default adapters also refuse prepare, report an unavailable observation and
never confirm recycle. FakeMcpRuntime is an explicit test/local-simulation fixture and
never a process launcher. Tool execution and use authorization remain outside this port.
"""

from __future__ import annotations

from l01_core.timeutil import now_ms
from l02_domain.mcp import (
    McpInstanceReceipt,
    McpInstanceSpec,
    McpRecycleReceipt,
    McpRuntimePhase,
    McpRuntimeState,
    McpServiceObservation,
    McpSourceCatalog,
)
from l03_adapters.spi import CAPABILITY_UNAVAILABLE_REASON, McpRuntimePort

UNCONFIGURED_REASON = "受控运行时尚未配置：MCP 能力未启用，不会启动本机程序或使用本地模拟运行时。"
UNAVAILABLE_REASON = "受控运行时适配器不可用：当前配置无法启用 MCP 能力，不会启动本机程序。"
UNCONFIGURED_CLEANUP_REASON = "受控运行时未启用，无法确认目标服务实例已清理。"
_REJECTED_ACTION = "rejected"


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

    def ensure_instance(self, spec: McpInstanceSpec) -> McpInstanceReceipt:
        return McpInstanceReceipt(
            service_id=spec.service_id,
            accepted=False,
            action=_REJECTED_ACTION,
            observed_at_ms=now_ms(),
            reason=UNAVAILABLE_REASON,
        )

    def recycle_instance(
        self,
        service_id: str,
        *,
        ownership_token: str = "",
        expected_instance_id: str = "",
    ) -> McpRecycleReceipt:
        return McpRecycleReceipt(
            service_id=service_id,
            confirmed_no_active_instances=False,
            active_instances=0,
            observed_at_ms=now_ms(),
            reason="受控运行时适配器不可用，无法确认实例清理。",
            ownership_token=ownership_token,
        )

    def observe_service(self, service_id: str) -> McpServiceObservation:
        return McpServiceObservation(
            service_id=service_id,
            phase=McpRuntimePhase.UNAVAILABLE,
            ready=False,
            observed_at_ms=now_ms(),
            reason=UNAVAILABLE_REASON,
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

    def ensure_instance(self, spec: McpInstanceSpec) -> McpInstanceReceipt:
        return McpInstanceReceipt(
            service_id=spec.service_id,
            accepted=False,
            action=_REJECTED_ACTION,
            observed_at_ms=now_ms(),
            reason=self._reason,
        )

    def recycle_instance(
        self,
        service_id: str,
        *,
        ownership_token: str = "",
        expected_instance_id: str = "",
    ) -> McpRecycleReceipt:
        return McpRecycleReceipt(
            service_id=service_id,
            confirmed_no_active_instances=False,
            active_instances=0,
            observed_at_ms=now_ms(),
            reason=UNCONFIGURED_CLEANUP_REASON,
            ownership_token=ownership_token,
        )

    def observe_service(self, service_id: str) -> McpServiceObservation:
        return McpServiceObservation(
            service_id=service_id,
            phase=McpRuntimePhase.UNAVAILABLE,
            ready=False,
            observed_at_ms=now_ms(),
            reason=self._reason,
        )


__all__ = [
    "CAPABILITY_UNAVAILABLE_REASON",
    "McpRuntimePort",
    "UNAVAILABLE_REASON",
    "UNCONFIGURED_REASON",
    "UNCONFIGURED_CLEANUP_REASON",
    "UnavailableMcpRuntime",
    "UnconfiguredMcpRuntime",
]
