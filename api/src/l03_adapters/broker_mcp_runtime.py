"""Restricted HTTP client + strict wire codec for the Docker MCP broker.

The control-plane app owns this adapter only. It never talks to Docker; it sends
catalog/ensure/recycle/observe/invoke requests to the independent broker with the
shared high-strength service token as a Bearer credential. When the broker URL or
shared token is missing/weak the adapter is explicitly disabled and never falls back
to fake/local execution. Secrets travel only in the ensure request body over the
private service network and are never placed in logs, exceptions, receipts,
observations or mirror state.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Mapping
from typing import Any
from urllib.parse import urlsplit

import httpx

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
)
from l03_adapters.spi import (
    McpToolInvocationRequest,
    McpToolInvocationResult,
)

BROKER_RUNTIME_ID = "docker-broker-mcp-runtime"
BROKER_ROUTE_PREFIX = "/internal/mcp-runtime"
BROKER_TOKEN_MIN_LENGTH = 32
_BROKER_UNAVAILABLE = "受控运行时服务暂不可用，请稍后重试。"
_BROKER_NOT_CONFIGURED = "受控运行时 broker 尚未配置：MCP 能力未启用。"


def strong_service_token(value: object) -> bool:
    """Same strength rule as require_mcp_runtime_service: >=32 printable ASCII, no spaces."""
    if not isinstance(value, str) or len(value) < BROKER_TOKEN_MIN_LENGTH:
        return False
    return all(0x21 <= ord(ch) <= 0x7E for ch in value)


def _need_mapping(value: Any, label: str) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        raise ValueError(f"{label} must be object")
    return value


def _need_str(value: Any, label: str, *, allow_empty: bool = False, limit: int = 8192) -> str:
    if not isinstance(value, str) or len(value) > limit or (not allow_empty and value == ""):
        raise ValueError(f"{label} must be string")
    return value


def _need_int(value: Any, label: str, *, minimum: int = 0) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise ValueError(f"{label} must be int")
    return value


def _need_bool(value: Any, label: str) -> bool:
    if not isinstance(value, bool):
        raise ValueError(f"{label} must be bool")
    return value


def _optional_int(value: Any, label: str) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{label} must be int")
    return value


def _optional_str_list(value: Any, label: str) -> tuple[str, ...]:
    if value is None:
        return ()
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise ValueError(f"{label} must be string list")
    return tuple(value)


def encode_source(source: McpApprovedSource) -> dict[str, Any]:
    return {
        "source_id": source.source_id,
        "version": source.version,
        "kind": source.kind.value,
        "publisher": source.publisher,
        "digest": source.digest,
        "protection_level": source.protection_level,
        "availability": source.availability.value,
        "unavailable_reason": source.unavailable_reason,
        "param_schema": [
            {
                "key": spec.key,
                "label": spec.label,
                "kind": spec.kind.value,
                "required": spec.required,
                "description": spec.description,
                "default": spec.default,
                "choices": list(spec.choices),
                "min_length": spec.min_length,
                "max_length": spec.max_length,
                "minimum": spec.minimum,
                "maximum": spec.maximum,
            }
            for spec in source.param_schema
        ],
        "secret_slots": [
            {
                "key": slot.key,
                "label": slot.label,
                "description": slot.description,
                "required": slot.required,
                "format": slot.format,
                "min_length": slot.min_length,
                "max_length": slot.max_length,
            }
            for slot in source.secret_slots
        ],
    }


def decode_source(raw: Any) -> McpApprovedSource:
    item = _need_mapping(raw, "source")
    params_raw = item.get("param_schema", [])
    slots_raw = item.get("secret_slots", [])
    if not isinstance(params_raw, list) or not isinstance(slots_raw, list):
        raise ValueError("source schemas must be lists")
    params: list[McpParamSpec] = []
    for raw_param in params_raw:
        param = _need_mapping(raw_param, "param")
        spec_kind = McpParamKind(_need_str(param.get("kind"), "kind", limit=32))
        default = param.get("default")
        if default is not None and not isinstance(default, (str, int, bool)):
            raise ValueError("param default invalid")
        choices = _optional_str_list(param.get("choices"), "choices")
        min_length = _optional_int(param.get("min_length"), "min_length")
        max_length = _optional_int(param.get("max_length"), "max_length")
        if (min_length is not None and min_length < 0) or (
            max_length is not None and max_length < 0
        ):
            raise ValueError("length bounds must be non-negative")
        params.append(
            McpParamSpec(
                key=_need_str(param.get("key"), "param key", limit=128),
                label=_need_str(param.get("label"), "param label", allow_empty=True, limit=128),
                kind=spec_kind,
                required=_need_bool(param.get("required", False), "required"),
                description=_need_str(
                    param.get("description", ""), "description", allow_empty=True, limit=1024
                ),
                default=default,
                choices=choices,
                min_length=min_length,
                max_length=max_length,
                minimum=_optional_int(param.get("minimum"), "minimum"),
                maximum=_optional_int(param.get("maximum"), "maximum"),
            )
        )
    slots: list[McpSecretSlotSpec] = []
    for raw_slot in slots_raw:
        slot = _need_mapping(raw_slot, "secret slot")
        slots.append(
            McpSecretSlotSpec(
                key=_need_str(slot.get("key"), "slot key", limit=128),
                label=_need_str(slot.get("label"), "slot label", allow_empty=True, limit=128),
                description=_need_str(
                    slot.get("description", ""), "slot description", allow_empty=True, limit=1024
                ),
                required=_need_bool(slot.get("required", True), "required"),
                format=_need_str(slot.get("format", "text"), "format", limit=64),
                min_length=_optional_int(slot.get("min_length"), "min_length"),
                max_length=_optional_int(slot.get("max_length"), "max_length"),
            )
        )
    return McpApprovedSource(
        source_id=_need_str(item.get("source_id"), "source_id", limit=128),
        version=_need_str(item.get("version"), "version", limit=128),
        kind=McpSourceKind(_need_str(item.get("kind"), "kind", limit=64)),
        publisher=_need_str(item.get("publisher"), "publisher", allow_empty=True, limit=256),
        digest=_need_str(item.get("digest"), "digest", limit=128),
        protection_level=_need_str(
            item.get("protection_level"), "protection_level", allow_empty=True, limit=128
        ),
        param_schema=tuple(params),
        secret_slots=tuple(slots),
        availability=McpSourceAvailability(
            _need_str(item.get("availability"), "availability", limit=32)
        ),
        unavailable_reason=_need_str(
            item.get("unavailable_reason", ""), "unavailable_reason", allow_empty=True, limit=240
        ),
    )


def encode_catalog(catalog: McpSourceCatalog) -> dict[str, Any]:
    state = catalog.state
    return {
        "state": {
            "capability_enabled": state.capability_enabled,
            "available": state.available,
            "runtime_id": state.runtime_id,
            "simulated": state.simulated,
            "reason": state.reason,
            "observed_at_ms": state.observed_at_ms,
        },
        "sources": [encode_source(source) for source in catalog.sources],
    }


def decode_catalog(raw: Any) -> McpSourceCatalog:
    item = _need_mapping(raw, "catalog")
    state_raw = _need_mapping(item.get("state"), "state")
    state = McpRuntimeState(
        capability_enabled=_need_bool(state_raw.get("capability_enabled"), "capability_enabled"),
        available=_need_bool(state_raw.get("available"), "available"),
        runtime_id=_need_str(state_raw.get("runtime_id"), "runtime_id", limit=128),
        simulated=_need_bool(state_raw.get("simulated", False), "simulated"),
        reason=_need_str(state_raw.get("reason", ""), "reason", allow_empty=True, limit=512),
        observed_at_ms=_need_int(state_raw.get("observed_at_ms", 0), "observed_at_ms"),
    )
    sources_raw = item.get("sources", [])
    if not isinstance(sources_raw, list) or len(sources_raw) > 256:
        raise ValueError("sources must be list")
    return McpSourceCatalog(
        state=state, sources=tuple(decode_source(source) for source in sources_raw)
    )


def encode_instance_spec(spec: McpInstanceSpec) -> dict[str, Any]:
    return {
        "service_id": spec.service_id,
        "config_revision": spec.config_revision,
        "source_id": spec.source_id,
        "source_version": spec.source_version,
        "params": dict(spec.params),
        "secret_values": dict(spec.secret_values),
        "ownership_token": spec.ownership_token,
    }


def decode_instance_spec(raw: Any) -> McpInstanceSpec:
    item = _need_mapping(raw, "spec")
    params = _need_mapping(item.get("params", {}), "params")
    secrets = _need_mapping(item.get("secret_values", {}), "secret_values")
    for key, value in secrets.items():
        if not isinstance(key, str) or not isinstance(value, str):
            raise ValueError("secret values must be strings")
    return McpInstanceSpec(
        service_id=_need_str(item.get("service_id"), "service_id", limit=128),
        config_revision=_need_int(item.get("config_revision"), "config_revision"),
        source_id=_need_str(item.get("source_id"), "source_id", limit=128),
        source_version=_need_str(item.get("source_version"), "source_version", limit=128),
        params=dict(params),
        secret_values=dict(secrets),
        ownership_token=_need_str(
            item.get("ownership_token", ""), "ownership_token", allow_empty=True, limit=128
        ),
    )


def encode_instance_receipt(receipt: McpInstanceReceipt) -> dict[str, Any]:
    return {
        "service_id": receipt.service_id,
        "instance_id": receipt.instance_id,
        "accepted": receipt.accepted,
        "action": receipt.action,
        "observed_at_ms": receipt.observed_at_ms,
        "reason": receipt.reason,
        "ownership_token": receipt.ownership_token,
    }


def decode_instance_receipt(raw: Any) -> McpInstanceReceipt:
    item = _need_mapping(raw, "receipt")
    return McpInstanceReceipt(
        service_id=_need_str(item.get("service_id"), "service_id", limit=128),
        instance_id=_need_str(
            item.get("instance_id", ""), "instance_id", allow_empty=True, limit=128
        ),
        accepted=_need_bool(item.get("accepted"), "accepted"),
        action=_need_str(item.get("action", "rejected"), "action", allow_empty=True, limit=32),
        observed_at_ms=_need_int(item.get("observed_at_ms", 0), "observed_at_ms"),
        reason=_need_str(item.get("reason", ""), "reason", allow_empty=True, limit=512),
        ownership_token=_need_str(
            item.get("ownership_token", ""), "ownership_token", allow_empty=True, limit=128
        ),
    )


def encode_recycle_receipt(receipt: McpRecycleReceipt) -> dict[str, Any]:
    return {
        "service_id": receipt.service_id,
        "confirmed_no_active_instances": receipt.confirmed_no_active_instances,
        "active_instances": receipt.active_instances,
        "reclaimed_instance_id": receipt.reclaimed_instance_id,
        "observed_at_ms": receipt.observed_at_ms,
        "reason": receipt.reason,
        "ownership_token": receipt.ownership_token,
        "already_reclaimed": receipt.already_reclaimed,
    }


def decode_recycle_receipt(raw: Any) -> McpRecycleReceipt:
    item = _need_mapping(raw, "recycle receipt")
    return McpRecycleReceipt(
        service_id=_need_str(item.get("service_id"), "service_id", limit=128),
        confirmed_no_active_instances=_need_bool(
            item.get("confirmed_no_active_instances"), "confirmed_no_active_instances"
        ),
        active_instances=_need_int(item.get("active_instances", 0), "active_instances"),
        reclaimed_instance_id=_need_str(
            item.get("reclaimed_instance_id", ""),
            "reclaimed_instance_id",
            allow_empty=True,
            limit=128,
        ),
        observed_at_ms=_need_int(item.get("observed_at_ms", 0), "observed_at_ms"),
        reason=_need_str(item.get("reason", ""), "reason", allow_empty=True, limit=512),
        ownership_token=_need_str(
            item.get("ownership_token", ""), "ownership_token", allow_empty=True, limit=128
        ),
        already_reclaimed=_need_bool(item.get("already_reclaimed", False), "already_reclaimed"),
    )


def encode_observation(observation: McpServiceObservation) -> dict[str, Any]:
    return {
        "service_id": observation.service_id,
        "instance_id": observation.instance_id,
        "config_revision": observation.config_revision,
        "phase": observation.phase.value
        if isinstance(observation.phase, McpRuntimePhase)
        else str(observation.phase),
        "ready": observation.ready,
        "tools": [
            {"name": tool.name, "description": tool.description, "input_schema": tool.input_schema}
            for tool in observation.tools
        ],
        "definition_fingerprint": observation.definition_fingerprint,
        "observed_at_ms": observation.observed_at_ms,
        "reason": observation.reason,
    }


def decode_observation(raw: Any) -> McpServiceObservation:
    item = _need_mapping(raw, "observation")
    tools_raw = item.get("tools", [])
    if not isinstance(tools_raw, list) or len(tools_raw) > 64:
        raise ValueError("tools must be list")
    tools: list[McpObservedTool] = []
    for raw_tool in tools_raw:
        tool = _need_mapping(raw_tool, "tool")
        tools.append(
            McpObservedTool(
                name=_need_str(tool.get("name"), "tool name", limit=256),
                description=_need_str(
                    tool.get("description", ""), "tool description", allow_empty=True, limit=8192
                ),
                input_schema=_need_str(
                    tool.get("input_schema", "{}"), "tool schema", allow_empty=True, limit=32768
                ),
            )
        )
    config_revision_raw = item.get("config_revision")
    config_revision = (
        None if config_revision_raw is None else _need_int(config_revision_raw, "config_revision")
    )
    return McpServiceObservation(
        service_id=_need_str(item.get("service_id"), "service_id", limit=128),
        instance_id=_need_str(
            item.get("instance_id", ""), "instance_id", allow_empty=True, limit=128
        ),
        config_revision=config_revision,
        phase=McpRuntimePhase(_need_str(item.get("phase"), "phase", limit=32)),
        ready=_need_bool(item.get("ready"), "ready"),
        tools=tuple(tools),
        definition_fingerprint=_need_str(
            item.get("definition_fingerprint", ""),
            "definition_fingerprint",
            allow_empty=True,
            limit=128,
        ),
        observed_at_ms=_need_int(item.get("observed_at_ms", 0), "observed_at_ms"),
        reason=_need_str(item.get("reason", ""), "reason", allow_empty=True, limit=512),
    )


def encode_invoke_request(request: McpToolInvocationRequest) -> dict[str, Any]:
    return {
        "service_id": request.service_id,
        "tool_name": request.tool_name,
        "arguments": dict(request.arguments),
        "correlation_id": request.correlation_id,
        "expected_instance_id": request.expected_instance_id,
        "expected_config_revision": request.expected_config_revision,
        "expected_definition_fingerprint": request.expected_definition_fingerprint,
        "expected_generation": request.expected_generation,
        "timeout_seconds": request.timeout_seconds,
    }


def decode_invoke_request(raw: Any) -> McpToolInvocationRequest:
    item = _need_mapping(raw, "invoke request")
    timeout = item.get("timeout_seconds", 30.0)
    if (
        isinstance(timeout, bool)
        or not isinstance(timeout, (int, float))
        or not math.isfinite(float(timeout))
    ):
        raise ValueError("timeout_seconds invalid")
    return McpToolInvocationRequest(
        service_id=_need_str(item.get("service_id"), "service_id", limit=128),
        tool_name=_need_str(item.get("tool_name"), "tool_name", limit=128),
        arguments=dict(_need_mapping(item.get("arguments"), "arguments")),
        correlation_id=_need_str(item.get("correlation_id"), "correlation_id", limit=128),
        expected_instance_id=_need_str(
            item.get("expected_instance_id"), "expected_instance_id", limit=128
        ),
        expected_config_revision=_need_int(
            item.get("expected_config_revision"), "expected_config_revision"
        ),
        expected_definition_fingerprint=_need_str(
            item.get("expected_definition_fingerprint"),
            "expected_definition_fingerprint",
            limit=128,
        ),
        expected_generation=_need_str(
            item.get("expected_generation"), "expected_generation", limit=128
        ),
        timeout_seconds=float(timeout),
    )


def encode_invoke_result(result: McpToolInvocationResult) -> dict[str, Any]:
    return {
        "is_error": result.is_error,
        "content": [dict(block) for block in result.content],
        "structured_content": result.structured_content,
    }


def decode_invoke_result(raw: Any) -> McpToolInvocationResult:
    item = _need_mapping(raw, "invoke result")
    content_raw = item.get("content", [])
    if not isinstance(content_raw, list) or len(content_raw) > 128:
        raise ValueError("content must be list")
    blocks: list[Mapping[str, Any]] = []
    for block in content_raw:
        mapping = _need_mapping(block, "content block")
        blocks.append(dict(mapping))
    return McpToolInvocationResult(
        is_error=_need_bool(item.get("is_error", False), "is_error"),
        content=tuple(blocks),
        structured_content=item.get("structured_content"),
    )


class _BrokerUnavailable(RuntimeError):
    pass


class BrokerMcpRuntime:
    """Port client that delegates controlled MCP operations to the isolated broker."""

    def __init__(
        self,
        *,
        base_url: str = "",
        service_token: str = "",
        timeout_seconds: float = 345.0,
        connect_timeout_seconds: float = 3.0,
        transport: httpx.BaseTransport | None = None,
        client: httpx.Client | None = None,
        clock: Callable[[], int] | None = None,
    ) -> None:
        self._clock = clock or now_ms
        self._base_url = ""
        self._config_reason = ""
        raw_url = (base_url or "").strip()
        if not raw_url:
            self._config_reason = _BROKER_NOT_CONFIGURED
        else:
            try:
                parsed = urlsplit(raw_url)
                if (
                    parsed.scheme not in {"http", "https"}
                    or not parsed.netloc
                    or parsed.username is not None
                    or parsed.password is not None
                    or parsed.query
                    or parsed.fragment
                ):
                    raise ValueError("invalid broker url")
                self._base_url = raw_url.rstrip("/")
            except Exception:
                self._config_reason = "受控运行时 broker 地址无效：MCP 能力未启用。"
        if not self._config_reason and not strong_service_token(service_token):
            self._config_reason = "受控运行时服务凭据未配置或强度不足：MCP 能力未启用。"
        self._service_token = service_token if not self._config_reason else ""
        timeout = (
            float(timeout_seconds)
            if isinstance(timeout_seconds, (int, float))
            and not isinstance(timeout_seconds, bool)
            and math.isfinite(float(timeout_seconds))
            and float(timeout_seconds) > 0
            else 345.0
        )
        # Never let a weaker deployment override abandon server work early.
        timeout = max(timeout, 345.0)
        connect = (
            float(connect_timeout_seconds)
            if isinstance(connect_timeout_seconds, (int, float))
            and not isinstance(connect_timeout_seconds, bool)
            and math.isfinite(float(connect_timeout_seconds))
            and float(connect_timeout_seconds) > 0
            else 3.0
        )
        self._timeout = httpx.Timeout(timeout, connect=min(connect, timeout))
        self._client = client
        self._transport = transport
        self._owns_client = client is None

    # ------------------------------------------------------------ http helpers

    def configured(self) -> bool:
        return not self._config_reason

    def _get_client(self) -> httpx.Client:
        if self._client is None:
            self._client = httpx.Client(
                timeout=self._timeout,
                transport=self._transport,
                trust_env=False,
                follow_redirects=False,
            )
            self._owns_client = True
        return self._client

    def close(self) -> None:
        if self._client is not None and self._owns_client:
            try:
                self._client.close()
            except Exception:
                pass
        self._client = None

    def _call(self, method: str, path: str, payload: dict[str, Any] | None = None) -> Any:
        if not self.configured():
            raise _BrokerUnavailable(self._config_reason)
        url = self._base_url + BROKER_ROUTE_PREFIX + path
        headers = {"Authorization": "Bearer " + self._service_token, "Accept": "application/json"}
        try:
            client = self._get_client()
            if method == "GET":
                response = client.get(url, headers=headers)
            else:
                response = client.post(url, headers=headers, json=payload or {})
        except Exception:
            raise _BrokerUnavailable(_BROKER_UNAVAILABLE) from None
        if response.status_code != 200:
            raise _BrokerUnavailable(_BROKER_UNAVAILABLE)
        try:
            return response.json()
        except Exception:
            raise _BrokerUnavailable(_BROKER_UNAVAILABLE) from None

    # ------------------------------------------------------------ port

    def source_catalog(self) -> McpSourceCatalog:
        now = self._clock()
        if not self.configured():
            return McpSourceCatalog(
                state=McpRuntimeState(
                    capability_enabled=False,
                    available=False,
                    runtime_id=BROKER_RUNTIME_ID,
                    simulated=False,
                    reason=self._config_reason,
                    observed_at_ms=now,
                ),
                sources=(),
            )
        try:
            return decode_catalog(self._call("GET", "/catalog"))
        except Exception:
            return McpSourceCatalog(
                state=McpRuntimeState(
                    capability_enabled=True,
                    available=False,
                    runtime_id=BROKER_RUNTIME_ID,
                    simulated=False,
                    reason=_BROKER_UNAVAILABLE,
                    observed_at_ms=now,
                ),
                sources=(),
            )

    def ensure_instance(self, spec: McpInstanceSpec) -> McpInstanceReceipt:
        now = self._clock()
        if not isinstance(spec, McpInstanceSpec):
            return McpInstanceReceipt(
                service_id="", accepted=False, action="rejected", observed_at_ms=now
            )
        token = spec.ownership_token
        if not self.configured():
            return McpInstanceReceipt(
                service_id=spec.service_id,
                accepted=False,
                action="rejected",
                observed_at_ms=now,
                reason=self._config_reason,
                ownership_token=token,
            )
        try:
            raw = self._call("POST", "/ensure", encode_instance_spec(spec))
            receipt = decode_instance_receipt(raw)
        except Exception:
            return McpInstanceReceipt(
                service_id=spec.service_id,
                accepted=False,
                action="rejected",
                observed_at_ms=now,
                reason=_BROKER_UNAVAILABLE,
                ownership_token=token,
            )
        return receipt

    def recycle_instance(
        self,
        service_id: str,
        *,
        ownership_token: str = "",
        expected_instance_id: str = "",
    ) -> McpRecycleReceipt:
        now = self._clock()
        if not self.configured():
            return McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=False,
                active_instances=0,
                observed_at_ms=now,
                reason=self._config_reason,
                ownership_token=ownership_token,
            )
        try:
            raw = self._call(
                "POST",
                "/recycle",
                {
                    "service_id": service_id,
                    "ownership_token": ownership_token,
                    "expected_instance_id": expected_instance_id,
                },
            )
            receipt = decode_recycle_receipt(raw)
            if receipt.service_id != service_id:
                raise ValueError("service mismatch")
            return receipt
        except Exception:
            return McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=False,
                active_instances=0,
                observed_at_ms=now,
                reason=_BROKER_UNAVAILABLE,
                ownership_token=ownership_token,
            )

    def observe_service(self, service_id: str) -> McpServiceObservation:
        now = self._clock()
        if not self.configured():
            return McpServiceObservation(
                service_id=service_id,
                phase=McpRuntimePhase.UNAVAILABLE,
                ready=False,
                observed_at_ms=now,
                reason=self._config_reason,
            )
        try:
            raw = self._call("POST", "/observe", {"service_id": service_id})
            observation = decode_observation(raw)
            if observation.service_id != service_id:
                raise ValueError("service mismatch")
            return observation
        except Exception:
            return McpServiceObservation(
                service_id=service_id,
                phase=McpRuntimePhase.UNAVAILABLE,
                ready=False,
                observed_at_ms=now,
                reason=_BROKER_UNAVAILABLE,
            )

    def invoke_tool(self, request: McpToolInvocationRequest) -> McpToolInvocationResult:
        if not isinstance(request, McpToolInvocationRequest):
            raise RuntimeError("工具调用请求无效。")
        if not self.configured():
            raise RuntimeError(self._config_reason)
        url = self._base_url + BROKER_ROUTE_PREFIX + "/invoke"
        headers = {"Authorization": "Bearer " + self._service_token, "Accept": "application/json"}
        try:
            client = self._get_client()
            response = client.post(url, headers=headers, json=encode_invoke_request(request))
        except Exception:
            raise RuntimeError(_BROKER_UNAVAILABLE) from None
        if response.status_code != 200:
            if response.status_code == 409:
                raise RuntimeError("工具调用栅栏校验失败：目标实例、代际或工具定义已变化。")
            if response.status_code in (400, 422):
                raise RuntimeError("工具调用请求无效。")
            if response.status_code in (401, 403, 503):
                raise RuntimeError("受控运行时服务不可用或认证失败。")
            raise RuntimeError("MCP 工具调用失败。")
        try:
            return decode_invoke_result(response.json())
        except Exception:
            raise RuntimeError("MCP 工具返回结果无效。") from None


__all__ = [
    "BROKER_ROUTE_PREFIX",
    "BROKER_RUNTIME_ID",
    "BROKER_TOKEN_MIN_LENGTH",
    "BrokerMcpRuntime",
    "decode_catalog",
    "decode_instance_receipt",
    "decode_instance_spec",
    "decode_invoke_request",
    "decode_invoke_result",
    "decode_observation",
    "decode_recycle_receipt",
    "decode_source",
    "encode_catalog",
    "encode_instance_receipt",
    "encode_instance_spec",
    "encode_invoke_request",
    "encode_invoke_result",
    "encode_observation",
    "encode_recycle_receipt",
    "encode_source",
    "strong_service_token",
]
