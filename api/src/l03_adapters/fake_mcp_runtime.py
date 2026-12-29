"""FakeMcpRuntime: deterministic in-memory approved-source catalog for tests/local demos.

This fixture never starts a process, pulls an image or opens a connection. It is
selected only when an operator/tests explicitly wire it (SLIPSTREAM_MCP_RUNTIME_ADAPTER=fake
or a FastAPI dependency override); the default factory returns UnconfiguredMcpRuntime.
"""

from __future__ import annotations

from collections.abc import Iterable

from l01_core.timeutil import now_ms
from l02_domain.mcp import (
    McpApprovedSource,
    McpParamKind,
    McpParamSpec,
    McpRuntimeState,
    McpSecretSlotSpec,
    McpSourceAvailability,
    McpSourceCatalog,
    McpSourceKind,
)

FAKE_RUNTIME_ID = "fake-mcp-runtime"
FAKE_RUNTIME_REASON = (
    "当前使用假运行时：仅用于测试与本地模拟，不会启动本机程序或连接真实 MCP 服务。"
)


def default_fake_sources() -> tuple[McpApprovedSource, ...]:
    """Two approved fixture sources (one currently unavailable) for local inspection."""
    return (
        McpApprovedSource(
            source_id="official-docs",
            version="1.2.0",
            kind=McpSourceKind.MANAGED_PACKAGE,
            publisher="Slipstream 官方",
            digest="sha256:" + "a" * 64,
            protection_level="container",
            param_schema=(
                McpParamSpec(
                    key="collection",
                    label="知识库集合",
                    kind=McpParamKind.STRING,
                    required=True,
                    description="要检索的集合名称",
                    min_length=2,
                    max_length=64,
                ),
                McpParamSpec(
                    key="max_results",
                    label="最大结果数",
                    kind=McpParamKind.INTEGER,
                    default=5,
                    minimum=1,
                    maximum=50,
                ),
                McpParamSpec(
                    key="read_only",
                    label="只读访问",
                    kind=McpParamKind.BOOLEAN,
                    default=True,
                ),
            ),
            secret_slots=(
                McpSecretSlotSpec(
                    key="access_token",
                    label="访问令牌",
                    format="token",
                    min_length=16,
                    max_length=128,
                ),
            ),
            availability=McpSourceAvailability.AVAILABLE,
        ),
        McpApprovedSource(
            source_id="partner-search",
            version="2026.12.1",
            kind=McpSourceKind.MANAGED_HTTPS,
            publisher="Partner Search",
            digest="sha256:" + "b" * 64,
            protection_level="managed_remote",
            param_schema=(
                McpParamSpec(
                    key="workspace",
                    label="工作区",
                    kind=McpParamKind.STRING,
                    required=True,
                    description="检索使用的团队工作区标识",
                    min_length=2,
                    max_length=32,
                ),
                McpParamSpec(
                    key="region",
                    label="数据区域",
                    kind=McpParamKind.ENUM,
                    required=True,
                    choices=("cn", "intl"),
                ),
            ),
            secret_slots=(
                McpSecretSlotSpec(
                    key="api_key",
                    label="检索 API 密钥",
                    format="token",
                    min_length=16,
                    max_length=256,
                ),
            ),
            availability=McpSourceAvailability.AVAILABLE,
        ),
        McpApprovedSource(
            source_id="official-preview",
            version="0.9.0",
            kind=McpSourceKind.CONTAINER_IMAGE,
            publisher="Slipstream 官方",
            digest="sha256:" + "c" * 64,
            protection_level="container",
            param_schema=(
                McpParamSpec(
                    key="index_name",
                    label="索引名称",
                    kind=McpParamKind.STRING,
                    required=True,
                    min_length=2,
                    max_length=64,
                ),
            ),
            secret_slots=(
                McpSecretSlotSpec(
                    key="access_token",
                    label="预览访问令牌",
                    format="token",
                    min_length=16,
                    max_length=128,
                ),
            ),
            availability=McpSourceAvailability.UNAVAILABLE,
            unavailable_reason="预览版本尚未同步到执行节点",
        ),
    )


class FakeMcpRuntime:
    """Catalog-only test double; mutable observations are separate from admin versions."""

    def __init__(
        self,
        sources: Iterable[McpApprovedSource] | None = None,
        *,
        state: McpRuntimeState | None = None,
    ) -> None:
        self._sources: tuple[McpApprovedSource, ...] = (
            tuple(sources) if sources is not None else default_fake_sources()
        )
        self._state = state or McpRuntimeState(
            capability_enabled=True,
            available=True,
            runtime_id=FAKE_RUNTIME_ID,
            simulated=True,
            reason=FAKE_RUNTIME_REASON,
            observed_at_ms=0,
        )

    def set_sources(self, sources: Iterable[McpApprovedSource]) -> None:
        """Replace the observed catalog without touching any admin record."""
        self._sources = tuple(sources)

    def set_state(self, state: McpRuntimeState) -> None:
        """Replace the observed capability state without touching any admin record."""
        self._state = state

    def source_catalog(self) -> McpSourceCatalog:
        state = self._state
        if not state.observed_at_ms:
            state = McpRuntimeState(
                capability_enabled=state.capability_enabled,
                available=state.available,
                runtime_id=state.runtime_id,
                simulated=state.simulated,
                reason=state.reason,
                observed_at_ms=now_ms(),
            )
        return McpSourceCatalog(state=state, sources=self._sources)
