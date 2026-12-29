"""FakeMcpRuntime: deterministic in-memory MCP runtime fixture for tests/local demos.

This fixture never starts a process, pulls an image or opens a connection. It is
selected only when an operator/tests explicitly wire it (SLIPSTREAM_MCP_RUNTIME_ADAPTER=fake
or a FastAPI dependency override); the default factory returns UnconfiguredMcpRuntime.
"""

from __future__ import annotations

import hashlib
import threading
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field

from l01_core.timeutil import now_ms
from l02_domain.mcp import (
    McpApprovedSource,
    McpInstanceReceipt,
    McpInstanceSpec,
    McpObservedTool,
    McpParamKind,
    McpParamSpec,
    McpRecycleReceipt,
    McpRuntimePhase,
    McpRuntimeState,
    McpSecretSlotSpec,
    McpServiceObservation,
    McpSourceAvailability,
    McpSourceCatalog,
    McpSourceKind,
    compute_definition_fingerprint,
)

FAKE_RUNTIME_ID = "fake-mcp-runtime"
_REJECTED_ACTION = "rejected"
_FENCED_ACTION = "fenced"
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


def default_fake_tools() -> tuple[McpObservedTool, ...]:
    """Deterministic fake tool definitions (plain data, no real protocol/process)."""
    return (
        McpObservedTool(
            name="search_docs",
            description="检索已批准的文档集合（本地模拟工具定义，不执行真实调用）。",
            input_schema='{"properties":{"query":{"type":"string"}},"type":"object"}',
        ),
        McpObservedTool(
            name="summarize_docs",
            description="汇总命中的文档片段（本地模拟工具定义，不执行真实调用）。",
            input_schema='{"properties":{},"type":"object"}',
        ),
    )


@dataclass(slots=True)
class _FakeInstance:
    service_id: str
    instance_id: str
    config_revision: int
    source_id: str
    source_version: str
    params_json: str
    secrets: dict[str, str] = field(default_factory=dict, repr=False)
    tools: tuple[McpObservedTool, ...] = ()
    definition_fingerprint: str = ""
    phase: McpRuntimePhase = McpRuntimePhase.READY
    ready: bool = True
    observed_at_ms: int = 0
    reason: str = ""
    fingerprint_override: str | None = None
    ownership_token: str = ""


@dataclass(slots=True)
class _RetiredGeneration:
    """One fenced generation retained in memory for stale-ensure rejection and replay."""

    ownership_token: str
    reclaimed_instance_id: str = ""


def _instance_signature(spec: McpInstanceSpec, tools: tuple[McpObservedTool, ...]) -> tuple:
    import json

    return (
        spec.config_revision,
        spec.source_id,
        spec.source_version,
        json.dumps(dict(spec.params), ensure_ascii=False, sort_keys=True, default=str),
        tuple(sorted(dict(spec.secret_values).items())),
        tuple((t.name, t.description, t.input_schema) for t in tools),
    )


class FakeMcpRuntime:
    """In-memory lifecycle/catalog test double; never starts processes or opens sockets.

    Secret values handed to ``ensure_instance`` remain only inside this Python object so
    tests can assert which target instance received which binding. Receipts, observations,
    reports and reprs never contain them; ``recycle_instance`` drops them from memory.
    """

    def __init__(
        self,
        sources: Iterable[McpApprovedSource] | None = None,
        *,
        state: McpRuntimeState | None = None,
        clock: Callable[[], int] | None = None,
        tools: Iterable[McpObservedTool] | None = None,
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
        self._clock = clock or now_ms
        self._default_tools: tuple[McpObservedTool, ...] = (
            tuple(tools) if tools is not None else default_fake_tools()
        )
        self._service_tools: dict[str, tuple[McpObservedTool, ...]] = {}
        self._instances: dict[str, _FakeInstance] = {}
        self._signatures: dict[str, tuple] = {}
        self._retired_generations: dict[str, dict[str, _RetiredGeneration]] = {}
        self._lock = threading.RLock()
        self._ensure_behavior = "ready"
        self._recycle_behavior = "reclaimed"
        self._ensure_error = "FAKE-PREPARE-FAILURE"
        self._recycle_error = "FAKE-RECYCLE-FAILURE"
        self._observe_behavior = "normal"
        self._observe_error = "FAKE-OBSERVE-FAILURE"
        self._catalog_behavior = "normal"
        self._catalog_error = "FAKE-CATALOG-FAILURE"

    # ------------------------------------------------------------ catalog fixture

    def set_sources(self, sources: Iterable[McpApprovedSource]) -> None:
        """Replace the observed catalog without touching any admin record."""
        self._sources = tuple(sources)

    def set_state(self, state: McpRuntimeState) -> None:
        """Replace the observed capability state without touching any admin record."""
        self._state = state

    def source_catalog(self) -> McpSourceCatalog:
        if self._catalog_behavior == "raise":
            raise RuntimeError(self._catalog_error)
        state = self._state
        if not state.observed_at_ms:
            state = McpRuntimeState(
                capability_enabled=state.capability_enabled,
                available=state.available,
                runtime_id=state.runtime_id,
                simulated=state.simulated,
                reason=state.reason,
                observed_at_ms=self._clock(),
            )
        return McpSourceCatalog(state=state, sources=self._sources)

    # ------------------------------------------------------------ test controls

    def set_ensure_behavior(self, behavior: str) -> None:
        """ready | updating | failed | rejected | raise (test-only fault injection)."""
        self._ensure_behavior = behavior

    def set_ensure_error(self, message: str) -> None:
        self._ensure_error = message

    def set_recycle_behavior(self, behavior: str) -> None:
        """reclaimed | pending | raise (test-only fault injection)."""
        self._recycle_behavior = behavior

    def set_recycle_error(self, message: str) -> None:
        self._recycle_error = message

    def set_observe_behavior(self, behavior: str) -> None:
        """normal | raise | timeout (test-only observation fault injection)."""
        self._observe_behavior = behavior

    def set_observe_error(self, message: str) -> None:
        self._observe_error = message

    def set_catalog_behavior(self, behavior: str) -> None:
        """normal | raise (test-only source catalog fault injection)."""
        self._catalog_behavior = behavior

    def set_catalog_error(self, message: str) -> None:
        self._catalog_error = message

    def set_tools(self, tools: Iterable[McpObservedTool], *, service_id: str | None = None) -> None:
        """Publish new tool definitions; existing target report refreshes its fingerprint."""
        published = tuple(tools)
        if service_id is None:
            self._default_tools = published
            targets = list(self._instances.values())
        else:
            self._service_tools[service_id] = published
            targets = [self._instances[service_id]] if service_id in self._instances else []
        for instance in targets:
            if service_id is not None and instance.service_id in self._service_tools:
                current = self._service_tools[instance.service_id]
            else:
                current = published
            instance.tools = current
            instance.definition_fingerprint = compute_definition_fingerprint(current)
            instance.fingerprint_override = None
            instance.observed_at_ms = self._clock()

    def set_service_phase(
        self, service_id: str, phase: McpRuntimePhase, *, reason: str = ""
    ) -> None:
        instance = self._instances.get(service_id)
        if instance is None:
            return
        instance.phase = phase
        instance.ready = phase == McpRuntimePhase.READY
        instance.reason = reason
        instance.observed_at_ms = self._clock()

    def set_observed_at_ms(self, service_id: str, observed_at_ms: int) -> None:
        instance = self._instances.get(service_id)
        if instance is not None:
            instance.observed_at_ms = int(observed_at_ms)

    def set_fingerprint_override(self, service_id: str, fingerprint: str) -> None:
        instance = self._instances.get(service_id)
        if instance is not None:
            instance.fingerprint_override = fingerprint

    def refresh_observation(self, service_id: str) -> None:
        instance = self._instances.get(service_id)
        if instance is not None:
            instance.observed_at_ms = self._clock()

    def delivered_secrets(self, service_id: str) -> dict[str, str]:
        """Test-only spy: the in-memory secrets last handed to this target instance."""
        instance = self._instances.get(service_id)
        return dict(instance.secrets) if instance is not None else {}

    def active_instance_count(self, service_id: str | None = None) -> int:
        if service_id is None:
            return len(self._instances)
        return 1 if service_id in self._instances else 0

    # ------------------------------------------------------------ lifecycle port

    def _available(self) -> bool:
        return bool(self._state.capability_enabled and self._state.available)

    def _instance_id_for(self, service_id: str, ownership_token: str = "") -> str:
        safe = "".join(ch if ch.isalnum() or ch in "_.:-" else "_" for ch in service_id)
        if not ownership_token:
            return "fake-inst:" + safe[:100]
        digest = hashlib.sha256(ownership_token.encode("utf-8")).hexdigest()[:16]
        return "fake-inst:" + safe[:96] + ":" + digest

    def _legacy_ensure(self, spec: McpInstanceSpec, now: int) -> McpInstanceReceipt:
        existing = self._instances.get(spec.service_id)
        tools = self._service_tools.get(spec.service_id, self._default_tools)
        fingerprint = compute_definition_fingerprint(tools)
        if self._ensure_behavior == "rejected":
            return McpInstanceReceipt(
                service_id=spec.service_id,
                instance_id=existing.instance_id if existing is not None else "",
                accepted=False,
                action=_REJECTED_ACTION,
                observed_at_ms=now,
                reason="实例准备被运行时拒绝（模拟）。",
            )
        signature = _instance_signature(spec, tools)
        action = "created"
        if existing is not None:
            unchanged = self._signatures.get(spec.service_id) == signature
            action = "unchanged" if unchanged else "updated"
        phase = McpRuntimePhase.READY
        ready = True
        reason = ""
        if self._ensure_behavior == "updating":
            phase = McpRuntimePhase.UPDATING
            ready = False
            reason = "实例正在更新，等待运行时报告就绪（模拟）。"
        elif self._ensure_behavior == "failed":
            phase = McpRuntimePhase.FAILED
            ready = False
            reason = "实例准备失败（模拟）。"
        target = existing or _FakeInstance(
            service_id=spec.service_id,
            instance_id=self._instance_id_for(spec.service_id),
            config_revision=spec.config_revision,
            source_id=spec.source_id,
            source_version=spec.source_version,
            params_json="",
        )
        target.config_revision = spec.config_revision
        target.source_id = spec.source_id
        target.source_version = spec.source_version
        target.secrets = dict(spec.secret_values)
        target.tools = tools
        target.definition_fingerprint = fingerprint
        target.phase = phase
        target.ready = ready
        target.reason = reason
        target.observed_at_ms = now
        target.fingerprint_override = None
        self._instances[spec.service_id] = target
        self._signatures[spec.service_id] = signature
        return McpInstanceReceipt(
            service_id=spec.service_id,
            instance_id=target.instance_id,
            accepted=True,
            action=action,
            observed_at_ms=now,
            reason="",
        )

    def ensure_instance(self, spec: McpInstanceSpec) -> McpInstanceReceipt:
        with self._lock:
            return self._ensure_instance_locked(spec)

    def _ensure_instance_locked(self, spec: McpInstanceSpec) -> McpInstanceReceipt:
        token = spec.ownership_token
        if not self._available():
            return McpInstanceReceipt(
                service_id=spec.service_id,
                accepted=False,
                action=_REJECTED_ACTION,
                observed_at_ms=self._clock(),
                reason=self._state.reason or "fake runtime unavailable",
                ownership_token=token,
            )
        now = self._clock()
        if not token:
            if self._ensure_behavior == "raise":
                raise RuntimeError(self._ensure_error)
            return self._legacy_ensure(spec, now)
        retired = self._retired_generations.get(spec.service_id, {})
        if token in retired:
            return McpInstanceReceipt(
                service_id=spec.service_id,
                accepted=False,
                action=_FENCED_ACTION,
                observed_at_ms=now,
                reason="该实例代际已被撤销或接管，迟到的实例准备已拒绝。",
                ownership_token=token,
            )
        existing = self._instances.get(spec.service_id)
        if existing is not None and existing.ownership_token != token:
            return McpInstanceReceipt(
                service_id=spec.service_id,
                accepted=False,
                action=_FENCED_ACTION,
                observed_at_ms=now,
                reason="该服务当前由更新的实例代际持有，旧代际不能覆盖。",
                ownership_token=token,
            )
        if self._ensure_behavior == "raise":
            raise RuntimeError(self._ensure_error)
        tools = self._service_tools.get(spec.service_id, self._default_tools)
        fingerprint = compute_definition_fingerprint(tools)
        if self._ensure_behavior == "rejected":
            return McpInstanceReceipt(
                service_id=spec.service_id,
                instance_id=existing.instance_id if existing is not None else "",
                accepted=False,
                action=_REJECTED_ACTION,
                observed_at_ms=now,
                reason="实例准备被运行时拒绝（模拟）。",
                ownership_token=token,
            )
        signature = _instance_signature(spec, tools)
        action = "created"
        if existing is not None:
            unchanged = self._signatures.get(spec.service_id) == signature
            action = "unchanged" if unchanged else "updated"
        phase = McpRuntimePhase.READY
        ready = True
        reason = ""
        if self._ensure_behavior == "updating":
            phase = McpRuntimePhase.UPDATING
            ready = False
            reason = "实例正在更新，等待运行时报告就绪（模拟）。"
        elif self._ensure_behavior == "failed":
            phase = McpRuntimePhase.FAILED
            ready = False
            reason = "实例准备失败（模拟）。"
        target = existing or _FakeInstance(
            service_id=spec.service_id,
            instance_id=self._instance_id_for(spec.service_id, token),
            config_revision=spec.config_revision,
            source_id=spec.source_id,
            source_version=spec.source_version,
            params_json="",
            ownership_token=token,
        )
        target.ownership_token = token
        target.config_revision = spec.config_revision
        target.source_id = spec.source_id
        target.source_version = spec.source_version
        target.secrets = dict(spec.secret_values)
        target.tools = tools
        target.definition_fingerprint = fingerprint
        target.phase = phase
        target.ready = ready
        target.reason = reason
        target.observed_at_ms = now
        target.fingerprint_override = None
        self._instances[spec.service_id] = target
        self._signatures[spec.service_id] = signature
        return McpInstanceReceipt(
            service_id=spec.service_id,
            instance_id=target.instance_id,
            accepted=True,
            action=action,
            observed_at_ms=now,
            reason="",
            ownership_token=token,
        )

    def _legacy_recycle(self, service_id: str, now: int) -> McpRecycleReceipt:
        existing = self._instances.get(service_id)
        if existing is None:
            return McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=True,
                active_instances=0,
                observed_at_ms=now,
                reason="",
            )
        if self._recycle_behavior == "pending":
            return McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=False,
                active_instances=1,
                observed_at_ms=now,
                reason="运行时未能确认实例已回收（模拟）。",
            )
        self._instances.pop(service_id, None)
        self._signatures.pop(service_id, None)
        return McpRecycleReceipt(
            service_id=service_id,
            confirmed_no_active_instances=True,
            active_instances=0,
            reclaimed_instance_id=existing.instance_id,
            observed_at_ms=now,
            reason="",
        )

    def recycle_instance(
        self,
        service_id: str,
        *,
        ownership_token: str = "",
        expected_instance_id: str = "",
    ) -> McpRecycleReceipt:
        with self._lock:
            return self._recycle_instance_locked(
                service_id,
                ownership_token=ownership_token,
                expected_instance_id=expected_instance_id,
            )

    def _recycle_instance_locked(
        self,
        service_id: str,
        *,
        ownership_token: str = "",
        expected_instance_id: str = "",
    ) -> McpRecycleReceipt:
        now = self._clock()
        if self._recycle_behavior == "raise":
            raise RuntimeError(self._recycle_error)
        if not ownership_token:
            return self._legacy_recycle(service_id, now)
        token = ownership_token
        retired_map = self._retired_generations.setdefault(service_id, {})
        existing = self._instances.get(service_id)
        active_owned = (
            existing if existing is not None and existing.ownership_token == token else None
        )
        if token in retired_map:
            record = retired_map[token]
            if expected_instance_id and record.reclaimed_instance_id != expected_instance_id:
                return McpRecycleReceipt(
                    service_id=service_id,
                    confirmed_no_active_instances=False,
                    active_instances=0,
                    reclaimed_instance_id="",
                    observed_at_ms=now,
                    reason="目标实例不属于已退役的该实例代际，不能确认清理。",
                    ownership_token=token,
                    already_reclaimed=True,
                )
            return McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=True,
                active_instances=0,
                reclaimed_instance_id=record.reclaimed_instance_id,
                observed_at_ms=now,
                reason="",
                ownership_token=token,
                already_reclaimed=True,
            )
        if self._recycle_behavior == "pending" and active_owned is not None:
            return McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=False,
                active_instances=1,
                observed_at_ms=now,
                reason="运行时未能确认实例已回收（模拟）。",
                ownership_token=token,
            )
        if active_owned is None:
            if expected_instance_id:
                return McpRecycleReceipt(
                    service_id=service_id,
                    confirmed_no_active_instances=False,
                    active_instances=1 if existing is not None else 0,
                    observed_at_ms=now,
                    reason="目标实例不属于请求的实例代际，未执行回收。",
                    ownership_token=token,
                )
            retired_map[token] = _RetiredGeneration(ownership_token=token)
            return McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=True,
                active_instances=0,
                observed_at_ms=now,
                reason="",
                ownership_token=token,
            )
        if expected_instance_id and active_owned.instance_id != expected_instance_id:
            return McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=False,
                active_instances=1,
                observed_at_ms=now,
                reason="目标实例引用与当前代际拥有的实例不一致，未执行回收。",
                ownership_token=token,
            )
        reclaimed_id = active_owned.instance_id
        self._instances.pop(service_id, None)
        self._signatures.pop(service_id, None)
        retired_map[token] = _RetiredGeneration(
            ownership_token=token,
            reclaimed_instance_id=reclaimed_id,
        )
        return McpRecycleReceipt(
            service_id=service_id,
            confirmed_no_active_instances=True,
            active_instances=0,
            reclaimed_instance_id=reclaimed_id,
            observed_at_ms=now,
            reason="",
            ownership_token=token,
            already_reclaimed=False,
        )

    def observe_service(self, service_id: str) -> McpServiceObservation:
        if self._observe_behavior == "timeout":
            raise TimeoutError(self._observe_error)
        if self._observe_behavior == "raise":
            raise RuntimeError(self._observe_error)
        with self._lock:
            return self._observe_service_locked(service_id)

    def _observe_service_locked(self, service_id: str) -> McpServiceObservation:
        now = self._clock()
        if not self._available():
            return McpServiceObservation(
                service_id=service_id,
                phase=McpRuntimePhase.UNAVAILABLE,
                ready=False,
                observed_at_ms=now,
                reason=self._state.reason or "受控运行时暂不可用。",
            )
        instance = self._instances.get(service_id)
        if instance is None:
            return McpServiceObservation(
                service_id=service_id,
                phase=McpRuntimePhase.NOT_PROVISIONED,
                ready=False,
                observed_at_ms=now,
                reason="尚未为该服务准备目标实例。",
            )
        fingerprint = (
            instance.fingerprint_override
            if instance.fingerprint_override is not None
            else instance.definition_fingerprint
        )
        tools = instance.tools if instance.phase == McpRuntimePhase.READY else ()
        return McpServiceObservation(
            service_id=instance.service_id,
            instance_id=instance.instance_id,
            config_revision=instance.config_revision,
            phase=instance.phase,
            ready=bool(instance.ready and instance.phase == McpRuntimePhase.READY),
            tools=tools if instance.phase == McpRuntimePhase.READY else (),
            definition_fingerprint=fingerprint if instance.phase == McpRuntimePhase.READY else "",
            observed_at_ms=instance.observed_at_ms,
            reason=instance.reason,
        )
