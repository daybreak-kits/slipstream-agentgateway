"""Directed tests for the real Docker MCP runtime, broker app and broker client.

All engine tests inject a FakeDockerEngine implementing the DockerEngine protocol;
no Docker daemon, container image or network access is required. The fake engine
simulates the MCP JSON-RPC stdio endpoint so handshake, observe, invoke, timeout and
cleanup paths run through the real adapter code.
"""

from __future__ import annotations

import dataclasses
import hashlib
import json
import socket
import threading
import time
from collections.abc import Mapping
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from l01_core.settings import Settings
from l02_domain.mcp import (
    McpApprovedSource,
    McpInstanceSpec,
    McpParamKind,
    McpParamSpec,
    McpRuntimePhase,
    McpSecretSlotSpec,
    McpSourceAvailability,
    McpSourceKind,
    compute_definition_fingerprint,
)
from l03_adapters.broker_mcp_runtime import (
    BrokerMcpRuntime,
    decode_catalog,
    decode_instance_receipt,
    decode_instance_spec,
    decode_invoke_result,
    decode_observation,
    decode_recycle_receipt,
    decode_source,
    encode_catalog,
    encode_instance_receipt,
    encode_instance_spec,
    encode_invoke_result,
    encode_observation,
    encode_recycle_receipt,
    encode_source,
    strong_service_token,
)
from l03_adapters.docker_mcp_runtime import (
    LABEL_GENERATION,
    LABEL_INSTANCE,
    LABEL_MANAGED,
    LABEL_SERVICE,
    LABEL_TOKEN,
    DockerContainerHandle,
    DockerContainerSpec,
    DockerContainerState,
    DockerContainerStream,
    DockerMcpRuntime,
    DockerMultiplexedStreamDecoder,
    DockerSdkEngine,
    DockerSdkProcessStream,
    McpToolInvocationRejected,
    _assert_hardened_spec,
)
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime
from l03_adapters.mcp_runtime import UnavailableMcpRuntime, UnconfiguredMcpRuntime
from l03_adapters.spi import (
    McpRuntimePort,
    McpToolInvocationPort,
    McpToolInvocationRequest,
    McpToolInvocationResult,
)
from l06_api.mcp_runtime_broker import create_mcp_runtime_broker_app
from l06_api.mcp_runtime_factory import make_mcp_runtime

DIGEST_HEX = "a" * 64
IMAGE_REF = "registry.local/mcp-docs@sha256:" + DIGEST_HEX
SECRET = "tok_SECRET_ALPHA_0123456789abcdef"
SECRET_ROTATED = "tok_SECRET_ROTATED_9876543210fedcba"
TOKEN_ONE = "1" * 64
TOKEN_TWO = "2" * 64
TOKEN_THREE = "3" * 64
GREAT_TOKEN = "s" * 40


def _manifest_source() -> dict[str, Any]:
    return {
        "source_id": "official-docs",
        "version": "1.2.0",
        "publisher": "Slipstream Docs",
        "digest": "sha256:" + DIGEST_HEX,
        "protection_level": "container",
        "kind": "container_image",
        "image": IMAGE_REF,
        "command": ["node", "dist/server.js"],
        "env": {
            "DOCS_COLLECTION": "{param:collection}",
            "DOCS_TOKEN": "{secret:access_token}",
            "NODE_ENV": "production",
        },
        "param_schema": [
            {
                "key": "collection",
                "label": "集合",
                "kind": "string",
                "required": True,
                "min_length": 2,
                "max_length": 64,
            },
            {
                "key": "max_results",
                "label": "数量",
                "kind": "integer",
                "default": 5,
                "minimum": 1,
                "maximum": 50,
            },
            {"key": "read_only", "label": "只读", "kind": "boolean", "default": True},
        ],
        "secret_slots": [
            {
                "key": "access_token",
                "label": "访问令牌",
                "format": "token",
                "required": True,
                "min_length": 8,
                "max_length": 128,
            }
        ],
        "limits": {
            "memory_bytes": 96 * 1024 * 1024,
            "cpus": 0.25,
            "pids_limit": 32,
            "tmpfs_bytes": 8 * 1024 * 1024,
            "log_max_bytes": 262144,
            "log_max_files": 3,
            "user": "65532:65532",
        },
        "timeouts": {"startup_seconds": 0.5, "observe_seconds": 0.2, "call_seconds": 0.5},
        "mcp": {"protocol_version": "2025-03-26"},
        "availability": "available",
    }


def _write_manifest(tmp_path, source: dict[str, Any] | None = None):
    tmp_path.mkdir(parents=True, exist_ok=True)
    path = tmp_path / "mcp-sources.json"
    data = {"sources": [source or _manifest_source()]}
    path.write_text(json.dumps(data), encoding="utf-8")
    return path


def _spec(
    *,
    token: str = TOKEN_ONE,
    secret: str = SECRET,
    revision: int = 1,
    service_id: str = "mcp_docs",
    params: dict[str, Any] | None = None,
    secret_values: dict[str, str] | None = None,
) -> McpInstanceSpec:
    return McpInstanceSpec(
        service_id=service_id,
        config_revision=revision,
        source_id="official-docs",
        source_version="1.2.0",
        params=dict(params if params is not None else {"collection": "handbook"}),
        secret_values=dict(
            secret_values if secret_values is not None else {"access_token": secret}
        ),
        ownership_token=token,
    )


def _invocation(
    observation,
    *,
    token: str = TOKEN_ONE,
    tool: str = "search_docs",
    arguments: Any = None,
    timeout_seconds: float = 0.4,
) -> McpToolInvocationRequest:
    return McpToolInvocationRequest(
        service_id=observation.service_id,
        tool_name=tool,
        arguments={"query": "hello"} if arguments is None else arguments,
        correlation_id="corr-1",
        expected_instance_id=observation.instance_id,
        expected_config_revision=int(observation.config_revision),
        expected_definition_fingerprint=observation.definition_fingerprint,
        expected_generation=token,
        timeout_seconds=timeout_seconds,
    )


# ---------------------------------------------------------------- fake Docker engine


class FakeStream:
    def __init__(self, container: FakeContainer) -> None:
        self.container = container
        self.closed = False

    def write_stdin(self, data: bytes, *, timeout: float | None = None) -> None:
        if self.closed:
            raise OSError("closed")
        if self.container.engine.block_writes is not None:
            remaining = timeout if timeout is not None else 0.0
            self.container.engine.block_writes.wait(remaining)
            raise TimeoutError("blocked write")
        self.container.on_input(data)

    def read_stdout(self, timeout: float) -> bytes | None:
        if self.container.outbox:
            return self.container.outbox.pop(0)
        if self.container.dead or self.container.removed:
            return b""
        time.sleep(min(max(timeout, 0.0), 0.005))
        return None

    def close(self) -> None:
        self.closed = True


class FakeContainer:
    def __init__(
        self, engine: FakeDockerEngine, container_id: str, spec: DockerContainerSpec
    ) -> None:
        self.engine = engine
        self.id = container_id
        self.spec = spec
        self.labels = spec.labels_map()
        self.running = False
        self.removed = False
        self.dead = False
        self.killed = False
        self.outbox: list[bytes] = []
        self.invocations: list[dict[str, Any]] = []
        self.received_lines: list[dict[str, Any]] = []
        self.buffer = bytearray()
        self.stream: FakeStream | None = None

    def start(self) -> None:
        if self.engine.fail_start:
            raise RuntimeError("start failed " + self.engine.failure_detail)
        self.running = True

    def attach(self) -> DockerContainerStream:
        if not self.running:
            raise RuntimeError("not running")
        self.stream = FakeStream(self)
        return self.stream

    def inspect_state(self) -> DockerContainerState:
        return DockerContainerState(
            container_id=self.id,
            name=self.spec.name,
            status="running" if self.running else "exited",
            running=self.running,
            labels=dict(self.labels),
        )

    def stop(self, timeout: float = 3.0) -> None:
        self.running = False

    def kill(self) -> None:
        if self.engine.remove_raises:
            raise RuntimeError("kill failed " + self.engine.failure_detail)
        self.killed = True
        self.running = False
        self.dead = True

    def remove(self, force: bool = False) -> None:
        if self.engine.remove_raises:
            raise RuntimeError("remove failed " + self.engine.failure_detail)
        self.running = False
        self.removed = True
        self.dead = True

    def _reply(self, message: Mapping[str, Any]) -> None:
        self.outbox.append(json.dumps(message, ensure_ascii=False).encode("utf-8") + b"\n")

    def on_input(self, data: bytes) -> None:
        self.buffer.extend(data)
        while b"\n" in self.buffer:
            line = bytes(self.buffer[: self.buffer.index(b"\n")])
            del self.buffer[: self.buffer.index(b"\n") + 1]
            if not line.strip():
                continue
            message = json.loads(line.decode("utf-8"))
            self.received_lines.append(message)
            method = message.get("method")
            request_id = message.get("id")
            if method == "initialize":
                if self.engine.init_fail:
                    self._reply(
                        {
                            "jsonrpc": "2.0",
                            "id": request_id,
                            "error": {
                                "code": -32603,
                                "message": "boom " + self.engine.failure_detail,
                            },
                        }
                    )
                    continue
                self._reply(
                    {
                        "jsonrpc": "2.0",
                        "id": request_id,
                        "result": {
                            "protocolVersion": "2025-03-26",
                            "capabilities": {},
                            "serverInfo": {"name": "fake"},
                        },
                    }
                )
            elif method == "notifications/initialized":
                self.initialized_notification = True
            elif method == "tools/list":
                if self.engine.list_fail:
                    self._reply(
                        {
                            "jsonrpc": "2.0",
                            "id": request_id,
                            "error": {
                                "code": -32603,
                                "message": "list boom " + self.engine.failure_detail,
                            },
                        }
                    )
                    continue
                token = self.spec.env_map().get("DOCS_TOKEN", "")
                tools = self.engine.tools(token)
                self._reply({"jsonrpc": "2.0", "id": request_id, "result": {"tools": tools}})
            elif method == "tools/call":
                self.invocations.append(message)
                self._handle_call(message)
            elif request_id is not None:
                self._reply(
                    {
                        "jsonrpc": "2.0",
                        "id": request_id,
                        "error": {"code": -32601, "message": "unknown"},
                    }
                )

    def _handle_call(self, message: Mapping[str, Any]) -> None:
        request_id = message.get("id")
        mode = self.engine.call_mode
        token = self.spec.env_map().get("DOCS_TOKEN", "")
        if mode == "hang":
            return
        if mode == "error":
            self._reply(
                {
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "error": {
                        "code": -32000,
                        "message": "secret failure " + token + " " + self.engine.failure_detail,
                    },
                }
            )
            return
        if mode == "oversize":
            self._reply(
                {
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "result": {
                        "isError": False,
                        "content": [{"type": "text", "text": "x" * 1000} for _ in range(65)],
                    },
                }
            )
            return
        if mode == "bad_result":
            self._reply(
                {"jsonrpc": "2.0", "id": request_id, "result": {"isError": "no", "content": []}}
            )
            return
        text = (
            "result for "
            + str(message.get("params", {}).get("arguments", {}).get("query", ""))
            + " token="
            + token
        )
        self._reply(
            {
                "jsonrpc": "2.0",
                "id": request_id,
                "result": {
                    "isError": self.engine.call_is_error,
                    "content": [
                        {"type": "text", "text": text},
                        {"type": "image", "data": "abc", "mimeType": "image/png", "extra": token},
                    ],
                    "structuredContent": {
                        "token": token,
                        "answer": 42,
                        "nested": [token, {"ok": True}],
                    },
                    "debug": "SECRET_EXTRA_MUST_NOT_BE_RETURNED",
                    "containerEnv": {"DOCS_TOKEN": token},
                },
            }
        )


class FakeDockerEngine:
    """Deterministic DockerEngine protocol double (no monkeypatch)."""

    def __init__(
        self,
        *,
        available: bool = True,
        images: set[str] | None = None,
        init_fail: bool = False,
        list_fail: bool = False,
        fail_start: bool = False,
        call_mode: str = "normal",
        call_is_error: bool = False,
        tools_extra_secret: bool = True,
    ) -> None:
        self.available = available
        self.images = {IMAGE_REF} if images is None else set(images)
        self.init_fail = init_fail
        self.block_writes: threading.Event | None = None
        self.list_fail = list_fail
        self.fail_start = fail_start
        self.call_mode = call_mode
        self.call_is_error = call_is_error
        self.tools_extra_secret = tools_extra_secret
        self.tool_name_leak = False
        self.remove_raises = False
        self.failure_detail = "FAKE_DETAIL_" + SECRET
        self.created_specs: list[DockerContainerSpec] = []
        self.containers: dict[str, FakeContainer] = {}
        self.image_checks: list[str] = []
        self._counter = 0
        self.ping_calls = 0

    def ping(self) -> bool:
        self.ping_calls += 1
        return self.available

    def image_exists(self, ref: str) -> bool:
        self.image_checks.append(ref)
        return self.available and ref in self.images

    def create_container(self, spec: DockerContainerSpec) -> DockerContainerHandle:
        _assert_hardened_spec(spec)
        self._counter += 1
        container = FakeContainer(self, f"cid-{self._counter}", spec)
        self.created_specs.append(spec)
        self.containers[container.id] = container
        return container  # type: ignore[return-value]

    def get_container(self, container_id: str) -> DockerContainerHandle | None:
        container = self.containers.get(container_id)
        if container is None or container.removed:
            return None
        return container  # type: ignore[return-value]

    def list_containers(self, labels: Mapping[str, str]) -> tuple[DockerContainerHandle, ...]:
        if not self.available:
            raise RuntimeError("engine offline")
        result = []
        for container in self.containers.values():
            if container.removed:
                continue
            if all(container.labels.get(k) == v for k, v in labels.items()):
                result.append(container)
        return tuple(result)  # type: ignore[return-value]

    def active(self) -> list[FakeContainer]:
        return [c for c in self.containers.values() if not c.removed]

    def tools(self, token: str) -> list[dict[str, Any]]:
        description = "搜索文档"
        schema: dict[str, Any] = {"type": "object", "properties": {"query": {"type": "string"}}}
        if self.tools_extra_secret:
            description = "搜索文档 " + token
            schema = {
                "type": "object",
                "properties": {"query": {"type": "string", "default": token}},
            }
        first_name = token if self.tool_name_leak else "search_docs"
        return [
            {"name": first_name, "description": description, "inputSchema": schema},
            {"name": "summarize_docs", "description": "汇总", "inputSchema": {"type": "object"}},
        ]


def _runtime(tmp_path, engine: FakeDockerEngine, **kwargs) -> DockerMcpRuntime:
    manifest = kwargs.pop("manifest", None) or _write_manifest(tmp_path)
    state_dir = kwargs.pop("state_dir", tmp_path / "state")
    return DockerMcpRuntime(sources_file=manifest, state_dir=state_dir, engine=engine, **kwargs)


# ---------------------------------------------------------------- tests


def test_manifest_catalog_and_hardened_ensure_observe_invoke(tmp_path):
    engine = FakeDockerEngine()
    runtime = _runtime(tmp_path, engine)
    assert isinstance(runtime, McpRuntimePort)
    assert isinstance(runtime, McpToolInvocationPort)
    catalog = runtime.source_catalog()
    assert catalog.state.capability_enabled is True
    assert catalog.state.available is True
    assert catalog.state.simulated is False
    assert catalog.state.runtime_id == "docker-mcp-runtime" and catalog.state.observed_at_ms > 0
    assert len(catalog.sources) == 1
    source = catalog.sources[0]
    assert source.source_id == "official-docs" and source.version == "1.2.0"
    assert source.kind == McpSourceKind.CONTAINER_IMAGE
    assert source.digest == "sha256:" + DIGEST_HEX and source.publisher == "Slipstream Docs"
    assert (
        source.param_schema[0].kind == McpParamKind.STRING
        and source.secret_slots[0].key == "access_token"
    )

    receipt = runtime.ensure_instance(_spec())
    assert receipt.accepted is True and receipt.action == "created"
    assert receipt.ownership_token == TOKEN_ONE and receipt.service_id == "mcp_docs"
    assert receipt.instance_id == "mcp-inst:" + hashlib.sha256(TOKEN_ONE.encode()).hexdigest()
    assert receipt.observed_at_ms > 0
    assert SECRET not in repr(receipt) and SECRET not in str(receipt)

    assert len(engine.created_specs) == 1
    spec = engine.created_specs[0]
    assert engine.image_checks == [IMAGE_REF]
    assert spec.image == IMAGE_REF
    assert spec.entrypoint == ("node",) and spec.command == ("dist/server.js",)
    assert spec.env_map() == {
        "DOCS_COLLECTION": "handbook",
        "DOCS_TOKEN": SECRET,
        "NODE_ENV": "production",
    }
    assert spec.network_mode == "none" and spec.read_only is True
    assert spec.cap_drop == ("ALL",) and "no-new-privileges:true" in spec.security_opt
    assert spec.user == "65532:65532"
    assert spec.pids_limit == 32 and spec.memory_bytes == 96 * 1024 * 1024
    assert spec.nano_cpus == 250_000_000
    tmpfs = dict(spec.tmpfs)
    assert (
        "/tmp" in tmpfs
        and "noexec" in tmpfs["/tmp"].split(",")
        and "nosuid" in tmpfs["/tmp"].split(",")
    )
    assert (
        spec.log_driver == "json-file" and spec.log_max_bytes == 262144 and spec.log_max_files == 3
    )
    labels = spec.labels_map()
    assert labels[LABEL_MANAGED] == "managed" and labels[LABEL_SERVICE] == "mcp_docs"
    assert labels[LABEL_TOKEN] == TOKEN_ONE and labels[LABEL_GENERATION] == "1"
    assert labels[LABEL_INSTANCE] == receipt.instance_id
    assert SECRET not in repr(spec) and SECRET not in str(spec)
    container = engine.active()[0]
    assert any(m.get("method") == "initialize" for m in container.received_lines)
    assert any(m.get("method") == "notifications/initialized" for m in container.received_lines)
    assert any(m.get("method") == "tools/list" for m in container.received_lines)

    observation = runtime.observe_service("mcp_docs")
    assert observation.phase == McpRuntimePhase.READY and observation.ready is True
    assert observation.service_id == "mcp_docs" and observation.instance_id == receipt.instance_id
    assert observation.config_revision == 1 and observation.observed_at_ms > 0
    assert [t.name for t in observation.tools] == ["search_docs", "summarize_docs"]
    assert observation.definition_fingerprint == compute_definition_fingerprint(observation.tools)
    assert SECRET not in repr(observation) and SECRET not in str(observation)
    assert SECRET not in json.dumps([t.input_schema for t in observation.tools])
    assert SECRET not in json.dumps([t.description for t in observation.tools])

    # Idempotent same revision/token/spec returns unchanged without recreating.
    again = runtime.ensure_instance(_spec())
    assert (
        again.accepted is True
        and again.action == "unchanged"
        and again.instance_id == receipt.instance_id
    )
    assert len(engine.active()) == 1 and len(engine.created_specs) == 1

    # Update with same token replaces only the target container and rotates secrets.
    updated = runtime.ensure_instance(
        _spec(
            revision=2, params={"collection": "runbooks", "max_results": 9}, secret=SECRET_ROTATED
        )
    )
    assert (
        updated.accepted is True
        and updated.action == "updated"
        and updated.instance_id == receipt.instance_id
    )
    assert updated.ownership_token == TOKEN_ONE
    active = engine.active()
    assert len(active) == 1 and active[0].id != container.id
    updated_env = active[0].spec.env_map()
    assert (
        updated_env["DOCS_COLLECTION"] == "runbooks" and updated_env["DOCS_TOKEN"] == SECRET_ROTATED
    )
    assert "max_results" not in updated_env and "DOCS_TOKEN" not in json.dumps(
        updated_env.get("DOCS_COLLECTION")
    )
    obs2 = runtime.observe_service("mcp_docs")
    assert obs2.ready is True and obs2.config_revision == 2
    assert SECRET_ROTATED not in repr(obs2) and SECRET_ROTATED not in json.dumps(
        [t.input_schema for t in obs2.tools]
    )

    # Tool invocation forwards only pure JSON arguments to the authorized tool.
    request = _invocation(obs2, token=TOKEN_ONE)
    result = runtime.invoke_tool(request)
    assert isinstance(result, McpToolInvocationResult)
    assert result.is_error is False and len(result.content) == 2
    assert SECRET_ROTATED not in repr(result) and SECRET_ROTATED not in str(result)
    assert SECRET_ROTATED not in json.dumps(result.structured_content)
    assert result.structured_content["answer"] == 42
    assert result.structured_content["nested"][0] == "[已隐藏]"
    assert "SECRET_EXTRA_MUST_NOT_BE_RETURNED" not in repr(result)
    assert "containerEnv" not in repr(result) and "DOCS_TOKEN" not in repr(result)
    call = active[0].invocations[-1]
    assert call["params"] == {"name": "search_docs", "arguments": {"query": "hello"}}
    assert set(call.keys()) == {"jsonrpc", "id", "method", "params"}

    # Every fence mismatch rejects before dispatch; the live instance stays ready.
    before_calls = len(active[0].invocations)
    mismatches = [
        _invocation(obs2, token=TOKEN_TWO),
        dataclasses.replace(request, expected_instance_id="mcp-inst:WRONG"),
    ]
    mismatches.append(dataclasses.replace(request, expected_config_revision=1))
    mismatches.append(
        dataclasses.replace(request, expected_definition_fingerprint="sha256:" + "0" * 64)
    )
    mismatches.append(dataclasses.replace(request, expected_generation=TOKEN_TWO))
    mismatches.append(dataclasses.replace(request, expected_instance_id="mcp-inst:WRONG"))
    mismatches.append(dataclasses.replace(request, tool_name="delete_everything"))
    for bad in mismatches:
        with pytest.raises(RuntimeError) as excinfo:
            runtime.invoke_tool(bad)
        assert isinstance(excinfo.value, McpToolInvocationRejected)
        assert SECRET_ROTATED not in str(excinfo.value)
    assert len(active[0].invocations) == before_calls
    assert runtime.observe_service("mcp_docs").ready is True
    with pytest.raises(McpToolInvocationRejected):
        runtime.invoke_tool(dataclasses.replace(request, arguments={"bad": object()}))
    with pytest.raises(McpToolInvocationRejected):
        runtime.invoke_tool(dataclasses.replace(request, arguments={"bad": float("nan")}))
    assert len(active[0].invocations) == before_calls

    # Target-side JSON-RPC error is generalized and never echoes the target message/secret.
    engine.call_mode = "error"
    error_result = runtime.invoke_tool(request)
    assert error_result.is_error is True
    assert SECRET_ROTATED not in repr(error_result)
    assert "FAKE_DETAIL" not in repr(error_result)
    assert len(engine.active()) == 1 and runtime.observe_service("mcp_docs").ready is True

    # Oversized content and malformed CallToolResult fail closed into generic errors.
    engine.call_mode = "oversize"
    over = runtime.invoke_tool(request)
    assert over.is_error is True and SECRET_ROTATED not in repr(over)
    engine.call_mode = "bad_result"
    bad = runtime.invoke_tool(request)
    assert bad.is_error is True
    engine.call_mode = "normal"
    assert runtime.observe_service("mcp_docs").ready is True


def test_fencing_tombstone_restart_and_expected_instance(tmp_path):
    engine = FakeDockerEngine()
    clock = {"now": 10_000}
    runtime = _runtime(tmp_path, engine, clock=lambda: clock["now"])
    first = runtime.ensure_instance(_spec(token=TOKEN_ONE))
    assert first.accepted is True
    first_id = first.instance_id
    assert runtime.observe_service("mcp_docs").ready is True

    wrong = runtime.recycle_instance(
        "mcp_docs", ownership_token=TOKEN_ONE, expected_instance_id="mcp-inst:WRONG"
    )
    assert wrong.confirmed_no_active_instances is False and wrong.active_instances == 1
    assert wrong.ownership_token == TOKEN_ONE and wrong.already_reclaimed is False
    assert wrong.reclaimed_instance_id == ""
    assert len(engine.active()) == 1 and runtime.observe_service("mcp_docs").ready is True

    clock["now"] = 11_000
    reclaimed = runtime.recycle_instance(
        "mcp_docs", ownership_token=TOKEN_ONE, expected_instance_id=first_id
    )
    assert reclaimed.confirmed_no_active_instances is True and reclaimed.active_instances == 0
    assert reclaimed.reclaimed_instance_id == first_id and reclaimed.ownership_token == TOKEN_ONE
    assert reclaimed.already_reclaimed is False and reclaimed.observed_at_ms == 11_000
    assert engine.active() == []
    assert runtime.observe_service("mcp_docs").phase == McpRuntimePhase.NOT_PROVISIONED
    tombstones = json.loads((tmp_path / "state" / "tombstones.json").read_text(encoding="utf-8"))
    assert tombstones["services"]["mcp_docs"][TOKEN_ONE]["reclaimed_instance_id"] == first_id

    late = runtime.ensure_instance(
        _spec(token=TOKEN_ONE, secret="tok_LATE_SECRET_0000000000000000")
    )
    assert late.accepted is False and late.action == "fenced" and late.instance_id == ""
    assert late.ownership_token == TOKEN_ONE
    assert engine.active() == []
    assert "tok_LATE_SECRET" not in repr(late)

    clock["now"] = 13_500
    replay = runtime.recycle_instance(
        "mcp_docs", ownership_token=TOKEN_ONE, expected_instance_id=first_id
    )
    assert replay.confirmed_no_active_instances is True and replay.active_instances == 0
    assert replay.reclaimed_instance_id == first_id and replay.already_reclaimed is True
    assert replay.observed_at_ms == 13_500 and replay.ownership_token == TOKEN_ONE
    bad_replay = runtime.recycle_instance(
        "mcp_docs", ownership_token=TOKEN_ONE, expected_instance_id="mcp-inst:OTHER"
    )
    assert (
        bad_replay.confirmed_no_active_instances is False and bad_replay.already_reclaimed is True
    )

    winner = runtime.ensure_instance(_spec(token=TOKEN_TWO, revision=3, secret=SECRET_ROTATED))
    assert (
        winner.accepted is True
        and winner.ownership_token == TOKEN_TWO
        and winner.instance_id != first_id
    )
    old_replay = runtime.recycle_instance(
        "mcp_docs", ownership_token=TOKEN_ONE, expected_instance_id=first_id
    )
    assert (
        old_replay.confirmed_no_active_instances is True
        and old_replay.reclaimed_instance_id == first_id
    )
    assert old_replay.already_reclaimed is True
    assert len(engine.active()) == 1 and runtime.observe_service("mcp_docs").ready is True
    assert runtime.observe_service("mcp_docs").instance_id == winner.instance_id

    other = runtime.ensure_instance(_spec(token=TOKEN_THREE, revision=4))
    assert other.accepted is False and other.action == "fenced"
    active = engine.active()
    assert len(active) == 1 and active[0].spec.env_map()["DOCS_TOKEN"] == SECRET_ROTATED
    assert runtime.observe_service("mcp_docs").instance_id == winner.instance_id

    # Ghost generation fence with no instance yet.
    ghost_token = "d" * 64
    ghost = runtime.recycle_instance(
        "mcp_ghost", ownership_token=ghost_token, expected_instance_id=""
    )
    assert ghost.confirmed_no_active_instances is True and ghost.reclaimed_instance_id == ""
    assert ghost.ownership_token == ghost_token and ghost.already_reclaimed is False
    ghost_late = runtime.ensure_instance(_spec(service_id="mcp_ghost", token=ghost_token))
    assert ghost_late.accepted is False and ghost_late.action == "fenced"
    ghost_replay = runtime.recycle_instance(
        "mcp_ghost", ownership_token=ghost_token, expected_instance_id=""
    )
    assert (
        ghost_replay.confirmed_no_active_instances is True
        and ghost_replay.already_reclaimed is True
    )

    # Broker restart: same state dir + engine, new in-memory runtime.
    restarted = _runtime(tmp_path, engine, clock=lambda: 20_000)
    assert restarted.ensure_instance(_spec(token=TOKEN_ONE)).action == "fenced"
    replay_after_restart = restarted.recycle_instance(
        "mcp_docs", ownership_token=TOKEN_ONE, expected_instance_id=first_id
    )
    assert replay_after_restart.confirmed_no_active_instances is True
    assert (
        replay_after_restart.reclaimed_instance_id == first_id
        and replay_after_restart.already_reclaimed is True
    )
    # Existing container is recognized by its labels, but without a live session it is OFFLINE.
    offline = restarted.observe_service("mcp_docs")
    assert offline.phase == McpRuntimePhase.OFFLINE and offline.ready is False
    assert offline.instance_id == winner.instance_id and offline.config_revision == 3
    assert offline.tools == () and offline.definition_fingerprint == ""
    # Another token cannot overwrite the container discovered by labels.
    fenced_restart = restarted.ensure_instance(_spec(token=TOKEN_THREE, revision=5))
    assert fenced_restart.accepted is False and fenced_restart.action == "fenced"
    # Re-ensuring the same token after restart replaces the orphan session container.
    readopted = restarted.ensure_instance(_spec(token=TOKEN_TWO, revision=3, secret=SECRET_ROTATED))
    assert readopted.accepted is True and readopted.instance_id == winner.instance_id
    assert restarted.observe_service("mcp_docs").ready is True
    cleanup = restarted.recycle_instance(
        "mcp_docs", ownership_token=TOKEN_TWO, expected_instance_id=winner.instance_id
    )
    assert (
        cleanup.confirmed_no_active_instances is True
        and cleanup.reclaimed_instance_id == winner.instance_id
    )
    assert engine.active() == []


def test_failure_paths_cleanup_timeout_and_secret_safety(tmp_path):
    # Missing/unsafe manifests keep the runtime explicitly unavailable.
    for mutator in (
        lambda s: s.update(digest="md5:not-a-digest"),
        lambda s: s.update(image=""),
        lambda s: s.update(image="registry.local/mcp-docs:latest"),
        lambda s: s.update(digest="sha256:" + "b" * 64),
        lambda s: s.update(image="registry.local/mcp-docs@sha256:short"),
        lambda s: s.update(command=[]),
        lambda s: s["limits"].update(user="root"),
        lambda s: s["limits"].update(user="0:0"),
        lambda s: s["env"].update(BAD="{secret:undeclared}"),
        lambda s: s["secret_slots"][0].update(key="other"),
    ):
        source = _manifest_source()
        mutator(source)
        manifest = tmp_path / "bad-manifest.json"
        manifest.write_text(json.dumps({"sources": [source]}), encoding="utf-8")
        engine = FakeDockerEngine()
        bad = DockerMcpRuntime(
            sources_file=manifest, state_dir=tmp_path / "badstate", engine=engine
        )
        catalog = bad.source_catalog()
        assert catalog.state.capability_enabled is True and catalog.state.available is False
        assert catalog.sources == ()
        rejected = bad.ensure_instance(_spec())
        assert rejected.accepted is False and rejected.action == "rejected"
        assert engine.created_specs == []

    # Image absent locally: reject without ever pulling/creating.
    engine = FakeDockerEngine(images=set())
    runtime = _runtime(tmp_path, engine)
    missing_img = runtime.ensure_instance(_spec())
    assert missing_img.accepted is False and missing_img.action == "rejected"
    assert engine.image_checks == [IMAGE_REF] and engine.created_specs == []
    assert SECRET not in repr(missing_img)

    # Wrong secret slot / params are rejected before touching the engine.
    engine = FakeDockerEngine()
    runtime = _runtime(tmp_path, engine)
    for bad_spec in (
        _spec(secret_values={"wrong_slot": SECRET}),
        _spec(secret_values={"access_token": SECRET, "extra": SECRET}),
        _spec(secret_values={"access_token": "short"}),
        _spec(params={"unknown": "x"}),
        _spec(params={"collection": "x"}),
        _spec(params={"collection": 123}),
    ):
        result = runtime.ensure_instance(bad_spec)
        assert result.accepted is False and result.action == "rejected"
        assert result.instance_id == "" and SECRET not in repr(result)
        assert engine.created_specs == []

    # Engine unavailable -> rejected + catalog unavailable.
    offline_engine = FakeDockerEngine(available=False)
    offline_dir = tmp_path / "offline"
    offline_dir.mkdir(parents=True, exist_ok=True)
    offline = _runtime(offline_dir, offline_engine, manifest=_write_manifest(offline_dir))
    assert offline.source_catalog().state.available is False
    assert offline.ensure_instance(_spec()).accepted is False

    # Handshake failure cleans up the half-built container and returns accepted=False.
    bad_engine = FakeDockerEngine(init_fail=True)
    bad_runtime = _runtime(tmp_path, bad_engine)
    failed = bad_runtime.ensure_instance(_spec())
    assert failed.accepted is False and failed.action == "rejected" and failed.instance_id == ""
    assert SECRET not in repr(failed) and "FAKE_DETAIL" not in failed.reason
    assert bad_engine.active() == []
    assert bad_runtime.observe_service("mcp_docs").phase == McpRuntimePhase.NOT_PROVISIONED

    # tools/list failure after initialize also cleans up.
    list_engine = FakeDockerEngine(list_fail=True)
    list_runtime = _runtime(tmp_path, list_engine)
    list_failed = list_runtime.ensure_instance(_spec())
    assert list_failed.accepted is False and list_engine.active() == []

    # A container that exits after become ready is observed FAILED, and recycle still confirms.
    engine = FakeDockerEngine(call_mode="hang")
    runtime = _runtime(tmp_path, engine)
    receipt = runtime.ensure_instance(_spec())
    assert receipt.accepted is True
    container = engine.active()[0]
    obs = runtime.observe_service("mcp_docs")
    assert obs.ready is True
    timeout_result = runtime.invoke_tool(_invocation(obs, arguments={"query": "hang"}))
    assert timeout_result.is_error is True
    assert SECRET not in repr(timeout_result) and "FAKE_DETAIL" not in repr(timeout_result)
    assert container.killed is True and container.removed is True and engine.active() == []
    failed_obs = runtime.observe_service("mcp_docs")
    assert failed_obs.phase == McpRuntimePhase.FAILED and failed_obs.ready is False
    assert failed_obs.instance_id == receipt.instance_id and failed_obs.tools == ()
    assert failed_obs.definition_fingerprint == ""
    reclaimed = runtime.recycle_instance(
        "mcp_docs", ownership_token=TOKEN_ONE, expected_instance_id=receipt.instance_id
    )
    assert (
        reclaimed.confirmed_no_active_instances is True
        and reclaimed.reclaimed_instance_id == receipt.instance_id
    )

    # Externally stopped container: observe FAILED, recycle confirms same id.
    engine2 = FakeDockerEngine()
    runtime2 = _runtime(tmp_path / "second", engine2, manifest=_write_manifest(tmp_path / "second"))
    receipt2 = runtime2.ensure_instance(_spec(token=TOKEN_TWO))
    engine2.active()[0].running = False
    dead = runtime2.observe_service("mcp_docs")
    assert (
        dead.phase == McpRuntimePhase.FAILED
        and dead.ready is False
        and dead.instance_id == receipt2.instance_id
    )
    done = runtime2.recycle_instance(
        "mcp_docs", ownership_token=TOKEN_TWO, expected_instance_id=receipt2.instance_id
    )
    assert (
        done.confirmed_no_active_instances is True
        and done.reclaimed_instance_id == receipt2.instance_id
    )


def test_fake_is_simulated_without_tool_invocation_and_factory_selection(tmp_path):
    fake = FakeMcpRuntime()
    assert isinstance(fake, McpRuntimePort)
    assert not isinstance(fake, McpToolInvocationPort)
    assert not hasattr(fake, "invoke_tool")
    assert fake.source_catalog().state.simulated is True

    default_runtime = make_mcp_runtime(Settings(mcp_runtime_adapter="unconfigured", _env_file=None))
    assert isinstance(default_runtime, UnconfiguredMcpRuntime)
    assert isinstance(
        make_mcp_runtime(Settings(mcp_runtime_adapter="local-shell", _env_file=None)),
        UnavailableMcpRuntime,
    )

    disabled = make_mcp_runtime(
        Settings(
            mcp_runtime_adapter="broker",
            mcp_runtime_broker_url="",
            mcp_runtime_service_token=GREAT_TOKEN,
            _env_file=None,
        )
    )
    assert isinstance(disabled, BrokerMcpRuntime)
    state = disabled.source_catalog().state
    assert (
        state.capability_enabled is False and state.available is False and state.simulated is False
    )
    assert "未配置" in state.reason or "尚未配置" in state.reason
    assert disabled.ensure_instance(_spec()).accepted is False
    assert disabled.observe_service("mcp_docs").phase == McpRuntimePhase.UNAVAILABLE
    assert (
        disabled.recycle_instance(
            "mcp_docs", ownership_token=TOKEN_ONE
        ).confirmed_no_active_instances
        is False
    )
    with pytest.raises(RuntimeError):
        disabled.invoke_tool(
            McpToolInvocationRequest(
                service_id="mcp_docs",
                tool_name="search_docs",
                arguments={},
                correlation_id="c",
                expected_instance_id="mcp-inst:x",
                expected_config_revision=1,
                expected_definition_fingerprint="sha256:" + "a" * 64,
                expected_generation=TOKEN_ONE,
            )
        )

    for adapter in ("broker", "docker_broker"):
        configured = make_mcp_runtime(
            Settings(
                mcp_runtime_adapter=adapter,
                mcp_runtime_broker_url="http://mcp-runtime:3710",
                mcp_runtime_service_token=GREAT_TOKEN,
                mcp_runtime_broker_timeout_seconds=7.5,
                mcp_runtime_broker_connect_timeout_seconds=1.5,
                _env_file=None,
            )
        )
        assert isinstance(configured, BrokerMcpRuntime) and configured.configured()
        configured.close()
    weak = make_mcp_runtime(
        Settings(
            mcp_runtime_adapter="broker",
            mcp_runtime_broker_url="http://mcp-runtime:3710",
            mcp_runtime_service_token="short",
            _env_file=None,
        )
    )
    assert isinstance(weak, BrokerMcpRuntime)
    assert weak.source_catalog().state.capability_enabled is False


def test_docker_multiplexed_stream_decoder_and_stdio_framing():
    decoder = DockerMultiplexedStreamDecoder()

    def frame(stream_type: int, payload: bytes) -> bytes:
        return bytes([stream_type, 0, 0, 0]) + len(payload).to_bytes(4, "big") + payload

    raw = frame(1, b"hello ") + frame(2, b"stderr-secret") + frame(1, b"world")
    frames: list[tuple[int, bytes]] = []
    # Feed byte-by-byte across header/payload boundaries.
    for i in range(len(raw)):
        frames.extend(decoder.feed(raw[i : i + 1]))
    assert frames == [(1, b"hello "), (2, b"stderr-secret"), (1, b"world")]
    with pytest.raises(RuntimeError):
        DockerMultiplexedStreamDecoder().feed(b"\x01\x02\x00\x00\x00\x00\x00\x01x")
    with pytest.raises(RuntimeError):
        DockerMultiplexedStreamDecoder(max_frame_bytes=1).feed(frame(1, b"xx"))


def test_broker_auth_and_endpoints(tmp_path):
    engine = FakeDockerEngine()
    runtime = _runtime(tmp_path, engine)
    app = create_mcp_runtime_broker_app(runtime=runtime, service_token=GREAT_TOKEN)
    client = TestClient(app)
    assert client.get("/healthz").status_code == 200
    for path, method in (("/internal/mcp-runtime/catalog", "get"),):
        assert client.request(method, path).status_code == 401
        assert (
            client.request(
                method, path, headers={"Authorization": "Bearer wrong-token"}
            ).status_code
            == 401
        )
        assert (
            client.request(
                method, path, headers={"Authorization": "Basic " + GREAT_TOKEN}
            ).status_code
            == 401
        )
        assert client.request(method, path, cookies={"session": GREAT_TOKEN}).status_code == 401
        assert (
            client.request(
                method, path, headers={"X-Slipstream-Mcp-Runtime-Token": GREAT_TOKEN}
            ).status_code
            == 401
        )
    for path in (
        "/internal/mcp-runtime/ensure",
        "/internal/mcp-runtime/recycle",
        "/internal/mcp-runtime/observe",
        "/internal/mcp-runtime/invoke",
    ):
        assert client.post(path, json={}).status_code == 401
    auth = {"Authorization": "Bearer " + GREAT_TOKEN}
    catalog = client.get("/internal/mcp-runtime/catalog", headers=auth)
    assert catalog.status_code == 200
    decoded = decode_catalog(catalog.json())
    assert decoded.state.available is True and decoded.sources[0].source_id == "official-docs"

    # Request-controlled image/command/env keys are rejected (no generic proxy).
    bad_ensure = client.post(
        "/internal/mcp-runtime/ensure",
        headers=auth,
        json={**_spec_payload(TOKEN_ONE), "image": "evil", "command": ["sh"]},
    )
    assert bad_ensure.status_code == 400 and SECRET not in bad_ensure.text
    malformed = client.post(
        "/internal/mcp-runtime/ensure",
        headers=auth,
        json={"service_id": "mcp_docs", "secret_values": {"bad": ["x"]}},
    )
    assert malformed.status_code == 400 and SECRET not in malformed.text

    ensured = client.post(
        "/internal/mcp-runtime/ensure", headers=auth, json=_spec_payload(TOKEN_ONE)
    )
    assert ensured.status_code == 200
    receipt = decode_instance_receipt(ensured.json())
    assert receipt.accepted is True and receipt.ownership_token == TOKEN_ONE
    assert SECRET not in ensured.text
    observed = client.post(
        "/internal/mcp-runtime/observe", headers=auth, json={"service_id": "mcp_docs"}
    )
    assert observed.status_code == 200
    obs = decode_observation(observed.json())
    assert obs.ready is True and obs.phase == McpRuntimePhase.READY
    assert SECRET not in observed.text
    invoke_body = {
        "service_id": obs.service_id,
        "tool_name": "search_docs",
        "arguments": {"query": "hi"},
        "correlation_id": "corr-http",
        "expected_instance_id": obs.instance_id,
        "expected_config_revision": obs.config_revision,
        "expected_definition_fingerprint": obs.definition_fingerprint,
        "expected_generation": TOKEN_ONE,
        "timeout_seconds": 0.4,
    }
    invoked = client.post("/internal/mcp-runtime/invoke", headers=auth, json=invoke_body)
    assert invoked.status_code == 200
    result = decode_invoke_result(invoked.json())
    assert result.is_error is False and SECRET not in invoked.text
    assert result.structured_content["nested"][0] == "[已隐藏]"
    # Fenced invocation maps to 409.
    fenced = client.post(
        "/internal/mcp-runtime/invoke",
        headers=auth,
        json={**invoke_body, "expected_generation": TOKEN_TWO},
    )
    assert fenced.status_code == 409
    recycled = client.post(
        "/internal/mcp-runtime/recycle",
        headers=auth,
        json={
            "service_id": "mcp_docs",
            "ownership_token": TOKEN_ONE,
            "expected_instance_id": obs.instance_id,
        },
    )
    assert recycled.status_code == 200
    rc = decode_recycle_receipt(recycled.json())
    assert rc.confirmed_no_active_instances is True and rc.reclaimed_instance_id == obs.instance_id
    assert SECRET not in recycled.text

    # Missing/weak configured broker token -> 503 (with a supplied header), still no runtime work.
    weak_app = create_mcp_runtime_broker_app(
        runtime=_runtime(tmp_path / "weak", FakeDockerEngine()), service_token="too-short"
    )
    weak_client = TestClient(weak_app)
    assert (
        weak_client.get(
            "/internal/mcp-runtime/catalog",
            headers={"Authorization": "Bearer whatever-long-token-12345678901234567890"},
        ).status_code
        == 503
    )
    assert weak_client.get("/internal/mcp-runtime/catalog").status_code == 401


def _spec_payload(token: str) -> dict[str, Any]:
    return {
        "service_id": "mcp_docs",
        "config_revision": 1,
        "source_id": "official-docs",
        "source_version": "1.2.0",
        "params": {"collection": "handbook"},
        "secret_values": {"access_token": SECRET},
        "ownership_token": token,
    }


def test_broker_client_wire_codec_and_failure_genericization(tmp_path):
    # Wire codec roundtrips for every port type.
    source = McpApprovedSource(
        source_id="official-docs",
        version="1.2.0",
        kind=McpSourceKind.CONTAINER_IMAGE,
        publisher="p",
        digest="sha256:" + "a" * 64,
        protection_level="container",
        param_schema=(
            McpParamSpec(
                key="collection",
                label="集合",
                kind=McpParamKind.STRING,
                required=True,
                min_length=2,
                max_length=64,
            ),
        ),
        secret_slots=(
            McpSecretSlotSpec(
                key="access_token", label="token", required=True, min_length=8, max_length=128
            ),
        ),
        availability=McpSourceAvailability.AVAILABLE,
    )
    assert decode_source(json.loads(json.dumps(encode_source(source)))) == source
    catalog = runtime_catalog = _runtime(tmp_path, FakeDockerEngine()).source_catalog()
    decoded_catalog = decode_catalog(json.loads(json.dumps(encode_catalog(catalog))))
    assert decoded_catalog.state == catalog.state and decoded_catalog.sources == catalog.sources
    spec = _spec()
    decoded_spec = decode_instance_spec(json.loads(json.dumps(encode_instance_spec(spec))))
    assert decoded_spec == spec and SECRET not in repr(decoded_spec)
    receipt = decode_instance_receipt(
        encode_instance_receipt(_runtime(tmp_path / "r", FakeDockerEngine()).ensure_instance(spec))
    )
    assert receipt.accepted is True and receipt.ownership_token == TOKEN_ONE
    # Use a fresh runtime for a ready observation.
    rt = _runtime(tmp_path / "fresh", FakeDockerEngine())
    rt.ensure_instance(spec)
    ready = rt.observe_service("mcp_docs")
    decoded_obs = decode_observation(json.loads(json.dumps(encode_observation(ready))))
    assert decoded_obs == ready
    rc = decode_recycle_receipt(
        encode_recycle_receipt(
            rt.recycle_instance(
                "mcp_docs", ownership_token=TOKEN_ONE, expected_instance_id=ready.instance_id
            )
        )
    )
    assert rc.confirmed_no_active_instances is True
    result = McpToolInvocationResult(
        is_error=True,
        content=({"type": "text", "text": "safe"},),
        structured_content={"a": [1, True, None]},
    )
    assert decode_invoke_result(json.loads(json.dumps(encode_invoke_result(result)))) == result
    for bad in ({}, {"state": {}}, {"state": {"capability_enabled": "yes"}}):
        with pytest.raises(ValueError):
            decode_catalog(bad)
    with pytest.raises(ValueError):
        decode_instance_spec({"service_id": "x"})
    assert (
        strong_service_token(GREAT_TOKEN)
        and not strong_service_token("short")
        and not strong_service_token("x" * 31 + " ")
        and not strong_service_token("x" * 31 + "\x7f")
    )

    # Client wire over an in-memory transport: checks path/header/body and decoding.
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        assert request.headers["authorization"] == "Bearer " + GREAT_TOKEN
        if request.url.path == "/internal/mcp-runtime/catalog":
            return httpx.Response(200, json=encode_catalog(runtime_catalog))
        if request.url.path == "/internal/mcp-runtime/ensure":
            sent = json.loads(request.content)
            assert sent["secret_values"] == {"access_token": SECRET}
            assert sent["ownership_token"] == TOKEN_ONE
            return httpx.Response(200, json=encode_instance_receipt(receipt))
        if request.url.path == "/internal/mcp-runtime/recycle":
            sent = json.loads(request.content)
            assert sent["expected_instance_id"] == ready.instance_id
            return httpx.Response(200, json=encode_recycle_receipt(rc))
        if request.url.path == "/internal/mcp-runtime/observe":
            return httpx.Response(200, json=encode_observation(ready))
        if request.url.path == "/internal/mcp-runtime/invoke":
            sent = json.loads(request.content)
            assert sent["tool_name"] == "search_docs" and sent["arguments"] == {"query": "hi"}
            assert "expected_generation" in sent and sent["expected_generation"] == TOKEN_ONE
            return httpx.Response(
                200,
                json=encode_invoke_result(
                    McpToolInvocationResult(
                        is_error=False,
                        content=({"type": "text", "text": "ok"},),
                        structured_content={"ok": True},
                    )
                ),
            )
        return httpx.Response(404, json={"detail": "SECRET_SERVER_BODY"})

    transport = httpx.MockTransport(handler)
    client = BrokerMcpRuntime(
        base_url="http://mcp-runtime:3710/",
        service_token=GREAT_TOKEN,
        transport=transport,
        clock=lambda: 12345,
    )
    assert client.configured() is True
    got_catalog = client.source_catalog()
    assert got_catalog == runtime_catalog
    got_receipt = client.ensure_instance(spec)
    assert got_receipt == receipt and SECRET not in repr(got_receipt)
    got_obs = client.observe_service("mcp_docs")
    assert got_obs == ready
    req = McpToolInvocationRequest(
        service_id="mcp_docs",
        tool_name="search_docs",
        arguments={"query": "hi"},
        correlation_id="c",
        expected_instance_id=ready.instance_id,
        expected_config_revision=1,
        expected_definition_fingerprint=ready.definition_fingerprint,
        expected_generation=TOKEN_ONE,
        timeout_seconds=2.0,
    )
    got_result = client.invoke_tool(req)
    assert got_result.is_error is False and got_result.structured_content == {"ok": True}
    got_rc = client.recycle_instance(
        "mcp_docs", ownership_token=TOKEN_ONE, expected_instance_id=ready.instance_id
    )
    assert got_rc == rc
    assert all(request.url.host == "mcp-runtime" and request.url.port == 3710 for request in calls)
    client.close()

    # Errors are generic and never echo body/exception details; invalid config makes no calls.
    def failing_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/ensure"):
            return httpx.Response(500, json={"detail": "SECRET_SERVER_BODY"})
        if request.url.path.endswith("/invoke"):
            return httpx.Response(409, json={"detail": "SECRET_SERVER_BODY"})
        if request.url.path.endswith("/recycle"):
            return httpx.Response(500, json={"detail": "SECRET_SERVER_BODY"})
        if request.url.path.endswith("/observe"):
            return httpx.Response(500, json={"detail": "SECRET_SERVER_BODY"})
        return httpx.Response(500, json={"detail": "SECRET_SERVER_BODY"})

    failing = BrokerMcpRuntime(
        base_url="http://broker:3710",
        service_token=GREAT_TOKEN,
        transport=httpx.MockTransport(failing_handler),
    )
    assert failing.source_catalog().state.available is False
    bad_receipt = failing.ensure_instance(spec)
    assert bad_receipt.accepted is False and "SECRET_SERVER_BODY" not in repr(bad_receipt)
    bad_rc = failing.recycle_instance(
        "mcp_docs", ownership_token=TOKEN_ONE, expected_instance_id=ready.instance_id
    )
    assert bad_rc.confirmed_no_active_instances is False and "SECRET_SERVER_BODY" not in repr(
        bad_rc
    )
    bad_obs = failing.observe_service("mcp_docs")
    assert bad_obs.phase == McpRuntimePhase.UNAVAILABLE and "SECRET_SERVER_BODY" not in repr(
        bad_obs
    )
    with pytest.raises(RuntimeError) as excinfo:
        failing.invoke_tool(req)
    assert "SECRET_SERVER_BODY" not in str(excinfo.value)

    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("secret transport failure " + SECRET, request=request)

    broken = BrokerMcpRuntime(
        base_url="http://broker:3710",
        service_token=GREAT_TOKEN,
        transport=httpx.MockTransport(boom),
    )
    assert broken.source_catalog().state.available is False
    assert broken.ensure_instance(spec).accepted is False
    with pytest.raises(RuntimeError) as excinfo2:
        broken.invoke_tool(req)
    assert SECRET not in str(excinfo2.value) and "secret transport" not in str(excinfo2.value)
    disabled = BrokerMcpRuntime(base_url="", service_token="")
    assert disabled.source_catalog().state.capability_enabled is False


def test_docker_sdk_engine_kwargs_and_local_only_image_resolution():
    class ImageNotFound(Exception):
        pass

    class FakeImage:
        def __init__(self, image_id: str) -> None:
            self.id = image_id

    class FakeImages:
        def __init__(self) -> None:
            self.calls: list[str] = []

        def get(self, ref: str) -> FakeImage:
            self.calls.append(ref)
            if ref == IMAGE_REF:
                return FakeImage("sha256:" + DIGEST_HEX)
            if ref == "sha256:" + DIGEST_HEX:
                return FakeImage("sha256:" + DIGEST_HEX)
            if ref == "registry.local/other:tag":
                return FakeImage("sha256:" + DIGEST_HEX)
            raise ImageNotFound(ref)

        def pull(self, *args: Any, **kwargs: Any) -> None:
            raise AssertionError("runtime must never pull images")

    class FakeSdkContainer:
        id = "sdk-cid"
        labels = {"a": "b"}

        def start(self) -> None:
            pass

        def reload(self) -> None:
            pass

        attrs = {"State": {"Status": "running", "Running": True, "ExitCode": 0}}

    class FakeContainersApi:
        def __init__(self) -> None:
            self.kwargs: dict[str, Any] | None = None

        def create(self, **kwargs: Any) -> FakeSdkContainer:
            self.kwargs = kwargs
            return FakeSdkContainer()

        def list(self, **kwargs: Any) -> list[Any]:
            return []

    class FakeContainers:
        def __init__(self) -> None:
            self.created: dict[str, Any] | None = None

        def create(self, **kwargs: Any) -> FakeSdkContainer:
            self.created = kwargs
            return FakeSdkContainer()

        def list(self, **kwargs: Any) -> list[Any]:
            return []

        def get(self, ref: str) -> Any:
            raise ImageNotFound(ref)

    class FakeDockerClient:
        def __init__(self) -> None:
            self.images = FakeImages()
            self.containers = FakeContainers()
            self.api = type("Api", (), {"attach_socket": lambda *a, **k: None})()

        def ping(self) -> bool:
            return True

    client = FakeDockerClient()
    engine = DockerSdkEngine(client=client)
    assert engine.ping() is True
    assert engine.image_exists(IMAGE_REF) is True
    # Locally built image pinned by its config ID: repo:tag@sha256:<id> fails
    # images.get(ref), then resolves by local image ID without pulling.
    local_ref = "slipstream-mcp-verify:20261230c@sha256:" + DIGEST_HEX
    assert engine.image_exists(local_ref) is True
    assert engine.image_exists("registry.local/other:tag@sha256:" + DIGEST_HEX) is True
    assert engine.image_exists("registry.local/missing@sha256:" + "b" * 64) is False
    assert engine.image_exists("registry.local/missing:tag") is False

    hardened = DockerContainerSpec(
        name="slipstream-mcp-test",
        image=IMAGE_REF,
        entrypoint=("python",),
        command=("-m", "mcp_builtin_server"),
        env=(("CANARY", SECRET),),
        labels=((LABEL_MANAGED, "managed"), (LABEL_SERVICE, "mcp_docs")),
        user="10001:10001",
        pids_limit=32,
        memory_bytes=96 * 1024 * 1024,
        nano_cpus=250_000_000,
        tmpfs=(("/tmp", "rw,noexec,nosuid,nodev,size=8388608,mode=1777"),),
        log_max_bytes=65536,
        log_max_files=1,
    )
    handle = engine.create_container(hardened)
    assert handle.id == "sdk-cid"
    kwargs = client.containers.created
    assert kwargs is not None
    assert kwargs["image"] == IMAGE_REF and kwargs["name"] == "slipstream-mcp-test"
    assert kwargs["entrypoint"] == ["python"] and kwargs["command"] == ["-m", "mcp_builtin_server"]
    assert kwargs["environment"] == {"CANARY": SECRET}
    assert kwargs["use_config_proxy"] is False
    assert kwargs["healthcheck"] == {"Test": ["NONE"]}
    assert kwargs["network_mode"] == "none" and kwargs["network_disabled"] is True
    assert kwargs["read_only"] is True and kwargs["cap_drop"] == ["ALL"]
    assert kwargs["security_opt"] == ["no-new-privileges:true"]
    assert kwargs["user"] == "10001:10001" and kwargs["pids_limit"] == 32
    assert kwargs["mem_limit"] == kwargs["memswap_limit"] == 96 * 1024 * 1024
    assert kwargs["nano_cpus"] == 250_000_000
    assert kwargs["tmpfs"] == {"/tmp": "rw,noexec,nosuid,nodev,size=8388608,mode=1777"}
    assert kwargs["stdin_open"] is True and kwargs["tty"] is False
    assert kwargs["log_config"] == {
        "Type": "json-file",
        "Config": {"max-size": "65536", "max-file": "1"},
    }
    assert SECRET not in repr(hardened)
    # Unsafe specs are refused before any Docker call.
    unsafe = dataclasses.replace(hardened, read_only=False)
    with pytest.raises(RuntimeError):
        engine.create_container(unsafe)
    unsafe_net = dataclasses.replace(hardened, network_mode="bridge")
    with pytest.raises(RuntimeError):
        engine.create_container(unsafe_net)


def test_audit_blocked_write_is_deadline_bounded_releases_lock_and_recycles(tmp_path):
    engine = FakeDockerEngine()
    runtime = _runtime(tmp_path, engine)
    receipt = runtime.ensure_instance(_spec())
    assert receipt.accepted is True
    observation = runtime.observe_service("mcp_docs")
    assert observation.ready is True
    engine.block_writes = threading.Event()
    started = time.monotonic()
    result = runtime.invoke_tool(_invocation(observation, timeout_seconds=0.1))
    elapsed = time.monotonic() - started
    assert result.is_error is True and "超时" in result.content[0]["text"]
    assert elapsed < 0.7, elapsed
    # The service lock was released: observation returns immediately as FAILED.
    assert runtime.observe_service("mcp_docs").phase == McpRuntimePhase.FAILED
    engine.block_writes = None
    reclaimed = runtime.recycle_instance(
        "mcp_docs", ownership_token=TOKEN_ONE, expected_instance_id=receipt.instance_id
    )
    assert reclaimed.confirmed_no_active_instances is True and engine.active() == []


def test_audit_socket_write_timeout_with_saturated_peer():
    local, peer = socket.socketpair()
    stream = DockerSdkProcessStream(local)
    try:
        # Fill kernel buffers until the nonblocking peer stops accepting.
        for _ in range(4096):
            try:
                local.send(b"x" * 65536)
            except BlockingIOError:
                break
        else:
            pytest.fail("socket buffers never saturated")
        started = time.monotonic()
        with pytest.raises(TimeoutError):
            stream.write_stdin(b"tail", timeout=0.05)
        assert time.monotonic() - started < 0.7
    finally:
        stream.close()
        peer.close()


def test_audit_tool_name_containing_secret_fails_closed(tmp_path):
    engine = FakeDockerEngine()
    engine.tool_name_leak = True
    runtime = _runtime(tmp_path, engine)
    receipt = runtime.ensure_instance(_spec())
    assert receipt.accepted is False and receipt.instance_id == ""
    assert SECRET not in repr(receipt)
    assert engine.active() == []


def test_audit_failed_prepare_reports_unconfirmed_cleanup_and_remains_recyclable(tmp_path):
    engine = FakeDockerEngine(init_fail=True)
    engine.remove_raises = True
    runtime = _runtime(tmp_path, engine)
    receipt = runtime.ensure_instance(_spec())
    assert receipt.accepted is False and receipt.action == "rejected"
    assert "未能确认" in receipt.reason and "已清理" not in receipt.reason
    assert SECRET not in repr(receipt)
    assert len(engine.active()) == 1 and engine.active()[0].running is True
    observed = runtime.observe_service("mcp_docs")
    assert observed.phase == McpRuntimePhase.FAILED and observed.ready is False
    assert SECRET not in repr(observed)
    engine.remove_raises = False
    reclaimed = runtime.recycle_instance("mcp_docs", ownership_token=TOKEN_ONE)
    assert reclaimed.confirmed_no_active_instances is True and engine.active() == []


def test_audit_broker_http_read_budget_covers_max_server_execution():
    settings = Settings(_env_file=None)
    assert settings.mcp_runtime_broker_timeout_seconds == 345.0
    too_short = BrokerMcpRuntime(
        base_url="http://broker.invalid:3710",
        service_token=GREAT_TOKEN,
        timeout_seconds=0.05,
        connect_timeout_seconds=0.05,
    )
    try:
        assert too_short._timeout.read == 345.0
        assert too_short._timeout.connect == 0.05
    finally:
        too_short.close()
