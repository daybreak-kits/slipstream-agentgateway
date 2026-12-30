"""Real isolated Docker runtime for managed stdio MCP services (broker-side only).

This module is the ONLY place that talks to the Docker engine. The web app never
mounts docker.sock; it reaches this runtime through the restricted broker HTTP
client (``broker_mcp_runtime.py``) or, in-process tests, through the port below.

Trusted approved-source manifest (``SLIPSTREAM_MCP_RUNTIME_SOURCES_FILE``, default
``/data/mcp-sources.json``)::

    {
      "sources": [
        {
          "source_id": "official-docs",
          "version": "1.2.0",
          "publisher": "Slipstream 官方",
          "digest": "sha256:<64 lowercase hex>",
          "protection_level": "container",
          "kind": "container_image",
          "image": "registry.example/mcp-docs@sha256:<64 lowercase hex>",
          "command": ["node", "dist/server.js"],
          "env": {
            "DOCS_COLLECTION": "{param:collection}",
            "DOCS_ACCESS_TOKEN": "{secret:access_token}"
          },
          "param_schema": [
            {"key": "collection", "label": "集合", "kind": "string",
             "required": true, "min_length": 2, "max_length": 64}
          ],
          "secret_slots": [
            {"key": "access_token", "label": "访问令牌", "format": "token",
             "required": true, "min_length": 16, "max_length": 256}
          ],
          "limits": {
            "memory_bytes": 268435456, "cpus": 0.5, "pids_limit": 64,
            "tmpfs_bytes": 16777216, "log_max_bytes": 1048576,
            "log_max_files": 2, "user": "10001:10001"
          },
          "timeouts": {"startup_seconds": 15, "observe_seconds": 5, "call_seconds": 30},
          "mcp": {"protocol_version": "2025-03-26"},
          "availability": "available"
        }
      ]
    }

Only local images are accepted (never pulled); digest-pinned repo@sha256 references
are recommended and validated when used. The published source digest is metadata
and need not equal the image digest. ``command`` is the
complete trusted argv; ``env`` values are either an exact ``{param:KEY}`` /
``{secret:KEY}`` reference or a literal without braces. The API can only choose a
declared source/version and supply schema-validated params plus declared secret
slots; it can never supply an image, command, env, or mounts. Secrets live only in
this process/container memory and in the target container env; receipts,
observations, tool results, fingerprints, exceptions and logs never contain them.

Fencing state is kept in memory and tombstones are atomically persisted under
``SLIPSTREAM_MCP_RUNTIME_STATE_DIR`` (default ``/data/mcp-runtime``). Containers
carry Docker labels ``slipstream.mcp`` / ``.service`` / ``.token`` / ``.generation``
/ ``.instance`` so they can be rediscovered after a broker restart.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import math
import os
import re
import select
import tempfile
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, NoReturn, Protocol, runtime_checkable

from l01_core.timeutil import now_ms
from l02_domain.mcp import (
    MCP_MAX_OBSERVED_TOOLS,
    MCP_MAX_TOOL_DESCRIPTION_LENGTH,
    MCP_MAX_TOOL_NAME_LENGTH,
    MCP_MAX_TOOL_SCHEMA_LENGTH,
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
from l03_adapters.spi import (
    McpToolInvocationRequest,
    McpToolInvocationResult,
)

RUNTIME_ID = "docker-mcp-runtime"
DEFAULT_SOURCES_FILE = "/data/mcp-sources.json"
DEFAULT_STATE_DIR = "/data/mcp-runtime"
SOURCES_ENV = "SLIPSTREAM_MCP_RUNTIME_SOURCES_FILE"
STATE_DIR_ENV = "SLIPSTREAM_MCP_RUNTIME_STATE_DIR"

LABEL_MANAGED = "slipstream.mcp"
LABEL_SERVICE = "slipstream.mcp.service"
LABEL_TOKEN = "slipstream.mcp.token"
LABEL_GENERATION = "slipstream.mcp.generation"
LABEL_INSTANCE = "slipstream.mcp.instance"

_SAFE_ID = re.compile(r"[A-Za-z0-9_.:-]{1,128}")
_TOOL_NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}")
_ENV_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,127}")
_HEX64 = re.compile(r"[0-9a-f]{64}")
_FINGERPRINT = re.compile(r"sha256:[0-9a-f]{64}")
_SURROGATE = re.compile(r"[\ud800-\udfff]")
_FORBIDDEN_TEXT = frozenset(
    list(range(0x00, 0x09))
    + [0x0B, 0x0C]
    + list(range(0x0E, 0x20))
    + [0x7F, 0x200B, 0x200C, 0x200D, 0x200E, 0x200F]
    + list(range(0x202A, 0x202F))
    + [0x2060, 0x2066, 0x2067, 0x2068, 0x2069]
)
_REDACTED = "[已隐藏]"
_REJECTED = "rejected"
_FENCED = "fenced"
_GENERIC_PREPARE_FAILED = "实例准备失败：目标容器未能完成隔离启动或 MCP 握手，未完成的容器已清理。"
_GENERIC_PREPARE_CLEANUP_FAILED = (
    "实例准备失败，且未能确认未完成目标容器的清理结果；请重试停用或清理后再启用。"
)
_GENERIC_UNAVAILABLE = "受控运行时暂不可用：Docker 引擎或批准来源清单当前无法使用。"
_GENERIC_RECYCLE_FAILED = "运行时未能确认目标实例已回收，请稍后重试。"
_GENERIC_TOOL_FAILED = "MCP 工具调用失败或返回了不符合协议的结果。"
_GENERIC_TOOL_TIMEOUT = "MCP 工具调用超时，目标实例已终止并等待回收。"
_GENERIC_TOOL_PROTOCOL = "目标实例返回了错误或不符合协议的 MCP 结果。"
_MAX_MESSAGE_LINE = 1024 * 1024
_MAX_TOOL_RESULT_BYTES = 512 * 1024
_MAX_TOOL_CONTENT_ITEMS = 64
_MAX_TOOL_DEPTH = 16
_MAX_TOOL_NODES = 4096
_MAX_ARGUMENT_BYTES = 256 * 1024
_MAX_FRAME_BYTES = 4 * 1024 * 1024


class DockerStreamProtocolError(RuntimeError):
    """Sanitized protocol/decode failure; never carries payload bytes or secrets."""


class DockerEngineUnavailableError(RuntimeError):
    """Sanitized engine failure."""


class McpToolInvocationRejected(RuntimeError):
    """Fenced/unauthorized invocation rejected before anything is sent to the target."""


# ---------------------------------------------------------------- hardening specs


@dataclass(frozen=True, slots=True)
class DockerContainerSpec:
    """Exact container creation request. ``env`` is excluded from repr on purpose."""

    name: str
    image: str
    entrypoint: tuple[str, ...]
    command: tuple[str, ...]
    env: tuple[tuple[str, str], ...] = field(repr=False, default=())
    labels: tuple[tuple[str, str], ...] = ()
    user: str = "10001:10001"
    network_mode: str = "none"
    read_only: bool = True
    cap_drop: tuple[str, ...] = ("ALL",)
    security_opt: tuple[str, ...] = ("no-new-privileges:true",)
    pids_limit: int = 64
    memory_bytes: int = 256 * 1024 * 1024
    nano_cpus: int = 500_000_000
    tmpfs: tuple[tuple[str, str], ...] = (
        ("/tmp", "rw,noexec,nosuid,nodev,size=16777216,mode=1777"),
    )
    log_driver: str = "json-file"
    log_max_bytes: int = 1024 * 1024
    log_max_files: int = 2
    stop_timeout_seconds: float = 3.0

    def labels_map(self) -> dict[str, str]:
        return dict(self.labels)

    def env_map(self) -> dict[str, str]:
        return dict(self.env)


@dataclass(frozen=True, slots=True)
class DockerContainerState:
    container_id: str
    name: str
    status: str
    running: bool
    labels: Mapping[str, str] = field(default_factory=dict)
    exit_code: int | None = None


@runtime_checkable
class DockerContainerStream(Protocol):
    """Raw process stdio. ``read_stdout`` returns None on timeout, b"" on EOF."""

    def write_stdin(self, data: bytes, *, timeout: float | None = None) -> None: ...

    def read_stdout(self, timeout: float) -> bytes | None: ...

    def close(self) -> None: ...


@runtime_checkable
class DockerContainerHandle(Protocol):
    @property
    def id(self) -> str: ...

    @property
    def labels(self) -> Mapping[str, str]: ...

    def start(self) -> None: ...

    def inspect_state(self) -> DockerContainerState: ...

    def attach(self) -> DockerContainerStream: ...

    def stop(self, timeout: float = 3.0) -> None: ...

    def kill(self) -> None: ...

    def remove(self, force: bool = False) -> None: ...


@runtime_checkable
class DockerEngine(Protocol):
    """Injected engine boundary; the production implementation wraps docker SDK."""

    def ping(self) -> bool: ...

    def image_exists(self, ref: str) -> bool: ...

    def create_container(self, spec: DockerContainerSpec) -> DockerContainerHandle: ...

    def get_container(self, container_id: str) -> DockerContainerHandle | None: ...

    def list_containers(self, labels: Mapping[str, str]) -> tuple[DockerContainerHandle, ...]: ...


# ---------------------------------------------------------------- https://docs.docker.com/engine/api/v1.41/#operation/ContainerAttach
# Docker non-TTY attach/exec streams are multiplexed as 8-byte headers:
# [stream_type(1), 0, 0, 0, payload_size(4 big-endian)] + payload.


class DockerMultiplexedStreamDecoder:
    """Incremental decoder for Docker multiplexed stdout/stderr frames."""

    def __init__(self, max_frame_bytes: int = _MAX_FRAME_BYTES) -> None:
        self._buffer = bytearray()
        self._max_frame_bytes = max_frame_bytes

    def feed(self, chunk: bytes) -> list[tuple[int, bytes]]:
        if not isinstance(chunk, (bytes, bytearray)):
            raise DockerStreamProtocolError("invalid stream chunk")
        self._buffer.extend(chunk)
        frames: list[tuple[int, bytes]] = []
        while len(self._buffer) >= 8:
            stream_type = self._buffer[0]
            if stream_type not in (0, 1, 2) or self._buffer[1:4] != b"\x00\x00\x00":
                raise DockerStreamProtocolError("invalid docker stream header")
            size = int.from_bytes(self._buffer[4:8], "big")
            if size > self._max_frame_bytes:
                raise DockerStreamProtocolError("docker stream frame too large")
            if len(self._buffer) < 8 + size:
                break
            payload = bytes(self._buffer[8 : 8 + size])
            del self._buffer[: 8 + size]
            frames.append((stream_type, payload))
        return frames


class DockerSdkProcessStream:
    """Socket-backed attached stdio with multiplex decoding; stderr is never surfaced."""

    def __init__(self, sock: Any, max_frame_bytes: int = _MAX_FRAME_BYTES) -> None:
        # docker-py's attach_socket returns socket.SocketIO, while older versions
        # return the raw socket directly. SocketIO exposes read/write but not
        # sendall/recv/select, so unwrap its underlying raw socket explicitly.
        raw = getattr(sock, "_sock", None)
        self._sock = raw if raw is not None and hasattr(raw, "sendall") else sock
        try:
            # Non-blocking sends let every write honor its own deadline. Reads
            # already use readiness selection and handle BlockingIOError.
            self._sock.setblocking(False)
        except Exception:
            pass
        self._decoder = DockerMultiplexedStreamDecoder(max_frame_bytes=max_frame_bytes)
        self._stdout = bytearray()
        self._closed = False
        self._stderr_bytes = 0

    def write_stdin(self, data: bytes, *, timeout: float | None = None) -> None:
        if self._closed:
            raise DockerStreamProtocolError("stream closed")
        if timeout is None:
            self._sock.sendall(data)
            return
        if not math.isfinite(timeout) or timeout <= 0:
            raise DockerStreamProtocolError("invalid write timeout")
        deadline = time.monotonic() + timeout
        pending = memoryview(data)
        while pending:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("rpc write timeout")
            try:
                _, writable, _ = select.select([], [self._sock], [], remaining)
            except (OSError, ValueError):
                raise DockerStreamProtocolError("rpc write select failed") from None
            if not writable:
                raise TimeoutError("rpc write timeout")
            try:
                sent = self._sock.send(pending)
            except BlockingIOError:
                continue
            except OSError:
                raise DockerStreamProtocolError("rpc write failed") from None
            if sent <= 0:
                raise DockerStreamProtocolError("rpc write failed")
            pending = pending[sent:]

    def read_stdout(self, timeout: float) -> bytes | None:
        if self._closed:
            return b""
        remaining = max(0.0, float(timeout))
        deadline = time.monotonic() + remaining
        while True:
            if self._stdout:
                data = bytes(self._stdout)
                self._stdout.clear()
                return data
            now = time.monotonic()
            if now >= deadline:
                return None
            try:
                readable, _, _ = select.select([self._sock], [], [], max(0.0, deadline - now))
            except (OSError, ValueError):
                self._closed = True
                return b""
            if not readable:
                return None
            try:
                chunk = self._sock.recv(65536)
            except BlockingIOError:
                continue
            except OSError:
                self._closed = True
                return b""
            if not chunk:
                self._closed = True
                return b""
            for stream_type, payload in self._decoder.feed(chunk):
                if stream_type == 1:
                    self._stdout.extend(payload)
                elif stream_type == 2:
                    # Intentionally bounded and discarded: raw stderr never leaves the broker.
                    self._stderr_bytes += len(payload)
                # stream_type 0 (stdin echo) is never expected with tty=False; ignore.
            if self._stdout:
                data = bytes(self._stdout)
                self._stdout.clear()
                return data

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        try:
            self._sock.shutdown(2)
        except Exception:
            pass
        try:
            self._sock.close()
        except Exception:
            pass


class DockerSdkContainerHandle:
    """Thin adapter over a docker-py Container, exposing only controlled operations."""

    def __init__(self, client: Any, container: Any) -> None:
        self._client = client
        self._container = container

    @property
    def id(self) -> str:
        return str(self._container.id)

    @property
    def labels(self) -> Mapping[str, str]:
        return dict(self._container.labels or {})

    def start(self) -> None:
        self._container.start()

    def inspect_state(self) -> DockerContainerState:
        try:
            self._container.reload()
        except Exception:
            raise DockerEngineUnavailableError("container inspect failed") from None
        attrs = self._container.attrs or {}
        state = attrs.get("State") or {}
        status = str(state.get("Status") or getattr(self._container, "status", "") or "")
        running = bool(state.get("Running") is True)
        exit_code = state.get("ExitCode")
        if isinstance(exit_code, bool) or not isinstance(exit_code, int):
            exit_code = None
        return DockerContainerState(
            container_id=str(getattr(self._container, "id", "") or ""),
            name=str(getattr(self._container, "name", "") or ""),
            status=status,
            running=running,
            labels=dict(getattr(self._container, "labels", None) or {}),
            exit_code=exit_code,
        )

    def attach(self) -> DockerContainerStream:
        try:
            sock = self._client.api.attach_socket(
                self._container.id,
                params={"stream": 1, "stdin": 1, "stdout": 1, "stderr": 1, "logs": 0},
            )
        except Exception:
            raise DockerEngineUnavailableError("container attach failed") from None
        return DockerSdkProcessStream(sock)

    def stop(self, timeout: float = 3.0) -> None:
        self._container.stop(timeout=max(0.0, float(timeout)))

    def kill(self) -> None:
        self._container.kill()

    def remove(self, force: bool = False) -> None:
        self._container.remove(force=force)


class DockerSdkEngine:
    """Production DockerEngine backed by docker-py 7.x; imports docker lazily."""

    def __init__(self, client: Any | None = None) -> None:
        self._client = client

    def _get_client(self) -> Any:
        if self._client is not None:
            return self._client
        try:
            import docker  # type: ignore[import-not-found]
        except Exception:
            raise DockerEngineUnavailableError("docker SDK is not installed") from None
        try:
            self._client = docker.from_env()
        except Exception:
            raise DockerEngineUnavailableError("docker daemon is not reachable") from None
        return self._client

    def ping(self) -> bool:
        try:
            return bool(self._get_client().ping())
        except DockerEngineUnavailableError:
            raise
        except Exception:
            raise DockerEngineUnavailableError("docker ping failed") from None

    def image_exists(self, ref: str) -> bool:
        client = self._get_client()
        # A mutable tag alone is never an approved runtime identity. Local
        # builds may pin repo:tag@sha256:<config-id>; registry pulls pin the
        # manifest digest. Both contain '@'; bare tags fail before any lookup.
        if not isinstance(ref, str) or "@sha256:" not in ref:
            return False
        try:
            client.images.get(ref)
            return True
        except Exception as exc:
            # NotFound/ImageNotFound -> maybe absent locally; other failures propagate sanitized.
            name = type(exc).__name__
            if name not in {"ImageNotFound", "NotFound"}:
                raise DockerEngineUnavailableError("docker image lookup failed") from None
        # Locally built images often have no RepoDigest entry even when the trusted
        # manifest pins the image ID (sha256:<config digest>). Resolve only from
        # already-local images: by image ID first, then by the repository tag with
        # an exact ID match. Never pull.
        if "@" not in ref:
            return False
        repo, _, pinned = ref.rpartition("@")
        if not pinned.startswith("sha256:"):
            return False
        for candidate in (pinned, repo):
            try:
                image = client.images.get(candidate)
            except Exception as inner:
                if type(inner).__name__ in {"ImageNotFound", "NotFound"}:
                    continue
                raise DockerEngineUnavailableError("docker image lookup failed") from None
            if getattr(image, "id", None) == pinned:
                return True
        return False

    def create_container(self, spec: DockerContainerSpec) -> DockerContainerHandle:
        _assert_hardened_spec(spec)
        client = self._get_client()
        log_config = {
            "Type": spec.log_driver,
            "Config": {
                "max-size": str(int(spec.log_max_bytes)),
                "max-file": str(int(spec.log_max_files)),
            },
        }
        try:
            container = client.containers.create(
                image=spec.image,
                name=spec.name,
                entrypoint=list(spec.entrypoint),
                command=list(spec.command),
                environment=dict(spec.env),
                labels=dict(spec.labels),
                user=spec.user,
                network_mode="none",
                network_disabled=True,
                read_only=True,
                cap_drop=["ALL"],
                security_opt=["no-new-privileges:true"],
                pids_limit=int(spec.pids_limit),
                mem_limit=int(spec.memory_bytes),
                memswap_limit=int(spec.memory_bytes),
                nano_cpus=int(spec.nano_cpus),
                tmpfs=dict(spec.tmpfs),
                stdin_open=True,
                tty=False,
                # The app image defines an HTTP healthcheck; a stdio MCP target
                # is not that server. Disable it instead of showing a healthy
                # MCP process as Docker-unhealthy; readiness is MCP handshake.
                healthcheck={"Test": ["NONE"]},
                use_config_proxy=False,
                log_config=log_config,
            )
        except Exception:
            raise DockerEngineUnavailableError("docker create failed") from None
        return DockerSdkContainerHandle(client, container)

    def get_container(self, container_id: str) -> DockerContainerHandle | None:
        client = self._get_client()
        try:
            container = client.containers.get(container_id)
            return DockerSdkContainerHandle(client, container)
        except Exception as exc:
            if type(exc).__name__ in {"NotFound"} or "NotFound" in type(exc).__name__:
                return None
            raise DockerEngineUnavailableError("docker container lookup failed") from None

    def list_containers(self, labels: Mapping[str, str]) -> tuple[DockerContainerHandle, ...]:
        client = self._get_client()
        filters = {"label": [f"{key}={value}" for key, value in labels.items()]}
        try:
            containers = client.containers.list(all=True, filters=filters)
        except Exception:
            raise DockerEngineUnavailableError("docker container listing failed") from None
        return tuple(DockerSdkContainerHandle(client, item) for item in containers)


def _assert_hardened_spec(spec: DockerContainerSpec) -> None:
    """Fail closed if a caller tries to create a non-hardened target container."""
    if spec.network_mode != "none" or not spec.read_only:
        raise DockerEngineUnavailableError("unsafe container spec rejected")
    if "ALL" not in spec.cap_drop or "no-new-privileges:true" not in spec.security_opt:
        raise DockerEngineUnavailableError("unsafe container spec rejected")
    if not spec.user or spec.user.split(":", 1)[0] in {"0", "root"}:
        raise DockerEngineUnavailableError("unsafe container user rejected")
    if spec.pids_limit <= 0 or spec.memory_bytes <= 0 or spec.nano_cpus <= 0:
        raise DockerEngineUnavailableError("unsafe container limits rejected")
    tmpfs = dict(spec.tmpfs)
    options = tmpfs.get("/tmp", "")
    if "noexec" not in options.split(",") or "nosuid" not in options.split(","):
        raise DockerEngineUnavailableError("unsafe tmpfs options rejected")
    if spec.log_driver != "json-file" or spec.log_max_bytes <= 0 or spec.log_max_files <= 0:
        raise DockerEngineUnavailableError("unbounded container logging rejected")


# ---------------------------------------------------------------- manifest


@dataclass(frozen=True, slots=True)
class DockerApprovedSource:
    """Trusted manifest entry: public metadata plus launch/env templates."""

    public: McpApprovedSource
    image: str
    command: tuple[str, ...]
    env: tuple[tuple[str, str], ...]
    memory_bytes: int = 256 * 1024 * 1024
    nano_cpus: int = 500_000_000
    pids_limit: int = 64
    tmpfs_bytes: int = 16 * 1024 * 1024
    log_max_bytes: int = 1024 * 1024
    log_max_files: int = 2
    user: str = "10001:10001"
    startup_seconds: float = 15.0
    observe_seconds: float = 5.0
    call_seconds: float = 30.0
    protocol_version: str = "2025-03-26"


class _ManifestError(ValueError):
    pass


def _manifest_fail(message: str) -> NoReturn:
    raise _ManifestError(message)


def _mapping(value: Any, what: str) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        _manifest_fail(f"{what} must be an object")
    return value


def _string(value: Any, what: str, *, allow_empty: bool = False, max_len: int = 4096) -> str:
    if not isinstance(value, str) or len(value) > max_len:
        _manifest_fail(f"{what} must be a bounded string")
    if not allow_empty and not value.strip():
        _manifest_fail(f"{what} must not be empty")
    if "\x00" in value:
        _manifest_fail(f"{what} contains NUL")
    return value


def _int_value(value: Any, what: str, minimum: int, maximum: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not minimum <= value <= maximum:
        _manifest_fail(f"{what} out of range")
    return value


def _float_value(value: Any, what: str, minimum: float, maximum: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        _manifest_fail(f"{what} must be a number")
    number = float(value)
    if not math.isfinite(number) or not minimum <= number <= maximum:
        _manifest_fail(f"{what} out of range")
    return number


def _parse_param(raw: Any) -> McpParamSpec:
    item = _mapping(raw, "param_schema item")
    key = _string(item.get("key"), "param key", max_len=128)
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.-]{0,127}", key):
        _manifest_fail("invalid param key")
    label = _string(item.get("label", key), "param label", max_len=128)
    try:
        kind = McpParamKind(_string(item.get("kind"), "param kind", max_len=32))
    except ValueError:
        _manifest_fail("unsupported param kind")
    choices_raw = item.get("choices", [])
    if not isinstance(choices_raw, list) or any(not isinstance(c, str) for c in choices_raw):
        _manifest_fail("choices must be string list")
    choices = tuple(choices_raw)
    if kind == McpParamKind.ENUM and not choices:
        _manifest_fail("enum needs choices")
    return McpParamSpec(
        key=key,
        label=label,
        kind=kind,
        required=bool(item.get("required", False)),
        description=_string(
            item.get("description", ""), "param description", allow_empty=True, max_len=1024
        ),
        default=item.get("default"),
        choices=choices,
        min_length=item.get("min_length"),
        max_length=item.get("max_length"),
        minimum=item.get("minimum"),
        maximum=item.get("maximum"),
    )


def _parse_secret_slot(raw: Any) -> McpSecretSlotSpec:
    item = _mapping(raw, "secret slot")
    key = _string(item.get("key"), "secret slot key", max_len=128)
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.-]{0,127}", key):
        _manifest_fail("invalid secret slot key")
    for number_key in ("min_length", "max_length"):
        value = item.get(number_key)
        if value is not None:
            _int_value(value, number_key, 0, 1_000_000)
    return McpSecretSlotSpec(
        key=key,
        label=_string(item.get("label", key), "secret slot label", max_len=128),
        description=_string(
            item.get("description", ""), "secret description", allow_empty=True, max_len=1024
        ),
        required=bool(item.get("required", True)),
        format=_string(item.get("format", "text"), "secret format", max_len=64),
        min_length=item.get("min_length"),
        max_length=item.get("max_length"),
    )


def _parse_source(raw: Any) -> DockerApprovedSource:
    item = _mapping(raw, "source")
    source_id = _string(item.get("source_id"), "source_id", max_len=128)
    version = _string(item.get("version"), "version", max_len=128)
    publisher = _string(item.get("publisher"), "publisher", max_len=256)
    digest = _string(item.get("digest"), "digest", max_len=71)
    if not digest.startswith("sha256:") or not _HEX64.fullmatch(digest[7:]):
        _manifest_fail("digest must be sha256:<64hex>")
    protection = _string(item.get("protection_level"), "protection_level", max_len=128)
    kind_raw = item.get("kind", "container_image")
    if kind_raw != "container_image":
        _manifest_fail("only container_image sources are executable")
    image = _string(item.get("image"), "image", max_len=512)
    if any(ch.isspace() for ch in image):
        _manifest_fail("invalid image reference")
    if "@" in image:
        repo, _, image_digest = image.rpartition("@")
    else:
        _manifest_fail("image must be pinned as repo@sha256:<64hex>")
    if not repo or not image_digest.startswith("sha256:") or not _HEX64.fullmatch(image_digest[7:]):
        _manifest_fail("image digest reference must be repo@sha256:<64hex>")
    if image_digest != digest:
        _manifest_fail("image digest must match the approved source digest")
    command_raw = item.get("command")
    if not isinstance(command_raw, list) or not command_raw or len(command_raw) > 64:
        _manifest_fail("command must be a non-empty list")
    command = tuple(_string(part, "command arg", max_len=512) for part in command_raw)
    if not command[0]:
        _manifest_fail("command executable required")
    params_raw = item.get("param_schema", [])
    if not isinstance(params_raw, list) or len(params_raw) > 64:
        _manifest_fail("param_schema must be a list")
    params = tuple(_parse_param(p) for p in params_raw)
    if len({p.key for p in params}) != len(params):
        _manifest_fail("duplicate param key")
    slots_raw = item.get("secret_slots", [])
    if not isinstance(slots_raw, list) or len(slots_raw) > 64:
        _manifest_fail("secret_slots must be a list")
    slots = tuple(_parse_secret_slot(s) for s in slots_raw)
    if len({s.key for s in slots}) != len(slots):
        _manifest_fail("duplicate secret slot key")
    param_keys = {p.key for p in params}
    slot_keys = {s.key for s in slots}
    env_raw = item.get("env", {})
    env_obj = _mapping(env_raw, "env")
    env: list[tuple[str, str]] = []
    for env_name, template in env_obj.items():
        if not isinstance(env_name, str) or not _ENV_NAME.fullmatch(env_name):
            _manifest_fail("invalid env name")
        value = _string(template, "env template", allow_empty=True, max_len=2048)
        if "{" in value or "}" in value:
            if value.startswith("{param:") and value.endswith("}"):
                ref = value[7:-1]
                if ref not in param_keys:
                    _manifest_fail("env references undeclared param")
            elif value.startswith("{secret:") and value.endswith("}"):
                ref = value[8:-1]
                if ref not in slot_keys:
                    _manifest_fail("env references undeclared secret slot")
            else:
                _manifest_fail("env template must be an exact param/secret reference or literal")
        env.append((env_name, value))
    limits = _mapping(item.get("limits", {}), "limits")
    timeouts = _mapping(item.get("timeouts", {}), "timeouts")
    mcp = _mapping(item.get("mcp", {}), "mcp")
    availability_raw = item.get("availability", "available")
    try:
        availability = McpSourceAvailability(availability_raw)
    except ValueError:
        _manifest_fail("invalid availability")
    unavailable_reason = _string(
        item.get("unavailable_reason", ""), "unavailable_reason", allow_empty=True, max_len=240
    )
    user = _string(limits.get("user", "10001:10001"), "limits.user", max_len=64)
    if not re.fullmatch(r"\d+(?::\d+)?", user):
        _manifest_fail("limits.user must be numeric uid[:gid]")
    if int(user.split(":", 1)[0]) == 0:
        _manifest_fail("root user is forbidden")
    public = McpApprovedSource(
        source_id=source_id,
        version=version,
        kind=McpSourceKind.CONTAINER_IMAGE,
        publisher=publisher,
        digest=digest,
        protection_level=protection,
        param_schema=params,
        secret_slots=slots,
        availability=availability,
        unavailable_reason=unavailable_reason,
    )
    return DockerApprovedSource(
        public=public,
        image=image,
        command=command,
        env=tuple(env),
        memory_bytes=_int_value(
            limits.get("memory_bytes", 256 * 1024 * 1024),
            "memory_bytes",
            16 * 1024 * 1024,
            2 * 1024 * 1024 * 1024,
        ),
        nano_cpus=int(_float_value(limits.get("cpus", 0.5), "cpus", 0.05, 4.0) * 1_000_000_000),
        pids_limit=_int_value(limits.get("pids_limit", 64), "pids_limit", 8, 512),
        tmpfs_bytes=_int_value(
            limits.get("tmpfs_bytes", 16 * 1024 * 1024),
            "tmpfs_bytes",
            1024 * 1024,
            256 * 1024 * 1024,
        ),
        log_max_bytes=_int_value(
            limits.get("log_max_bytes", 1024 * 1024), "log_max_bytes", 64 * 1024, 16 * 1024 * 1024
        ),
        log_max_files=_int_value(limits.get("log_max_files", 2), "log_max_files", 1, 5),
        user=user,
        startup_seconds=_float_value(
            timeouts.get("startup_seconds", 15.0), "startup_seconds", 0.1, 120.0
        ),
        observe_seconds=_float_value(
            timeouts.get("observe_seconds", 5.0), "observe_seconds", 0.1, 60.0
        ),
        call_seconds=_float_value(timeouts.get("call_seconds", 30.0), "call_seconds", 0.1, 300.0),
        protocol_version=_string(
            mcp.get("protocol_version", "2025-03-26"), "protocol_version", max_len=64
        ),
    )


def load_runtime_sources(path: str | Path) -> tuple[DockerApprovedSource, ...]:
    """Load and strictly validate the trusted JSON source manifest."""
    try:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        raise _ManifestError("manifest unreadable") from None
    root = _mapping(raw, "manifest")
    sources_raw = root.get("sources")
    if not isinstance(sources_raw, list) or len(sources_raw) > 128:
        _manifest_fail("sources must be a list")
    sources = tuple(_parse_source(item) for item in sources_raw)
    keys = [(item.public.source_id, item.public.version) for item in sources]
    if len(set(keys)) != len(keys):
        _manifest_fail("duplicate source/version")
    return sources


# ---------------------------------------------------------------- helpers / sanitization


def _secure_equal(left: str, right: str) -> bool:
    return hmac.compare_digest(left.encode("utf-8"), right.encode("utf-8"))


def _valid_identifier(value: Any) -> bool:
    return isinstance(value, str) and bool(_SAFE_ID.fullmatch(value))


def _instance_id_for(service_id: str, ownership_token: str) -> str:
    if ownership_token:
        return "mcp-inst:" + hashlib.sha256(ownership_token.encode("utf-8")).hexdigest()
    return "mcp-inst:legacy:" + hashlib.sha256(service_id.encode("utf-8")).hexdigest()[:32]


def _container_name_for(service_id: str, ownership_token: str) -> str:
    if ownership_token:
        digest = hashlib.sha256(ownership_token.encode("utf-8")).hexdigest()[:32]
        return "slipstream-mcp-" + digest
    safe = "".join(ch if ch.isalnum() else "-" for ch in service_id)[:24] or "legacy"
    return "slipstream-mcp-legacy-" + safe


def _redact_text(text: str, secrets: Sequence[str]) -> str:
    values = sorted(
        {value for value in secrets if isinstance(value, str) and value}, key=lambda v: (-len(v), v)
    )
    if not values:
        return text
    if any(len(value) < 4 and value in text for value in values):
        return _REDACTED
    result = text
    for value in values:
        if value in result:
            result = result.replace(value, _REDACTED)
    if any(value in result for value in values):
        return _REDACTED
    return result


def _redact_value(value: Any, secrets: Sequence[str], *, depth: int = 0) -> Any:
    """Return a plain JSON copy with secret occurrences scrubbed from strings and keys."""
    if depth > 64:
        raise ValueError("json too deep")
    if isinstance(value, str):
        return _redact_text(value, secrets)
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("non-finite number")
        return value
    if isinstance(value, Mapping):
        out: dict[str, Any] = {}
        for key, item in value.items():
            if not isinstance(key, str):
                raise ValueError("non-string key")
            clean_key = _redact_text(key, secrets)
            if clean_key in out:
                raise ValueError("redacted key collision")
            out[clean_key] = _redact_value(item, secrets, depth=depth + 1)
        return out
    if isinstance(value, (list, tuple)):
        return [_redact_value(item, secrets, depth=depth + 1) for item in value]
    raise ValueError("not a json value")


def _json_copy_bounded(value: Any, *, max_bytes: int, max_depth: int, max_nodes: int) -> Any:
    """Validate pure JSON (no NaN/Inf/non-string keys) and bound its serialized size."""
    nodes = 0

    def walk(node: Any, depth: int) -> Any:
        nonlocal nodes
        nodes += 1
        if nodes > max_nodes or depth > max_depth:
            raise ValueError("json bounds exceeded")
        if node is None or isinstance(node, (str, bool, int)):
            return node
        if isinstance(node, float):
            if not math.isfinite(node):
                raise ValueError("non-finite number")
            return node
        if isinstance(node, Mapping):
            out: dict[str, Any] = {}
            for key, item in node.items():
                if not isinstance(key, str):
                    raise ValueError("non-string key")
                out[key] = walk(item, depth + 1)
            return out
        if isinstance(node, (list, tuple)):
            return [walk(item, depth + 1) for item in node]
        raise ValueError("not json")

    copied = walk(value, 0)
    encoded = json.dumps(copied, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    if len(encoded.encode("utf-8")) > max_bytes:
        raise ValueError("json size exceeded")
    return copied


def _scrub_tool_value(value: Any, secrets: Sequence[str]) -> Any:
    try:
        return _redact_value(value, secrets)
    except Exception:
        raise DockerStreamProtocolError("tool metadata is not valid JSON") from None


def _sanitize_tools(raw_tools: Any, secrets: Sequence[str]) -> tuple[McpObservedTool, ...]:
    if not isinstance(raw_tools, list):
        raise DockerStreamProtocolError("tools/list result missing tools array")
    if len(raw_tools) > MCP_MAX_OBSERVED_TOOLS:
        raise DockerStreamProtocolError("too many tools")
    seen: set[str] = set()
    tools: list[McpObservedTool] = []
    for item in raw_tools:
        if not isinstance(item, Mapping):
            raise DockerStreamProtocolError("tool must be an object")
        name = item.get("name")
        if (
            not isinstance(name, str)
            or len(name) > MCP_MAX_TOOL_NAME_LENGTH
            or not _TOOL_NAME.fullmatch(name)
        ):
            raise DockerStreamProtocolError("invalid tool name")
        if name in seen:
            raise DockerStreamProtocolError("duplicate tool name")
        description_raw = item.get("description", "")
        if description_raw is None:
            description_raw = ""
        if not isinstance(description_raw, str):
            raise DockerStreamProtocolError("invalid tool description")
        description = _redact_text(description_raw, secrets)
        description = "".join(" " if ord(ch) in _FORBIDDEN_TEXT else ch for ch in description)
        description = " ".join(description.split())[:MCP_MAX_TOOL_DESCRIPTION_LENGTH]
        schema_raw = item.get("inputSchema", {"type": "object"})
        if schema_raw is None:
            schema_raw = {"type": "object"}
        if not isinstance(schema_raw, Mapping):
            raise DockerStreamProtocolError("invalid tool schema")
        schema_clean = _scrub_tool_value(
            _json_copy_bounded(
                schema_raw, max_bytes=MCP_MAX_TOOL_SCHEMA_LENGTH * 4, max_depth=32, max_nodes=4096
            ),
            secrets,
        )
        if not isinstance(schema_clean, dict):
            raise DockerStreamProtocolError("invalid tool schema")
        schema = json.dumps(
            schema_clean, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
        )
        if len(schema) > MCP_MAX_TOOL_SCHEMA_LENGTH or any(
            ord(ch) in _FORBIDDEN_TEXT for ch in schema
        ):
            raise DockerStreamProtocolError("tool schema exceeds bounds")
        # Names leave the broker too. Never return one that embeds a binding
        # secret; fail the whole observation instead of publishing a variant.
        if _redact_text(name, secrets) != name:
            raise DockerStreamProtocolError("tool name contains protected material")
        seen.add(name)
        tools.append(McpObservedTool(name=name, description=description, input_schema=schema))
    return tuple(tools)


def _validate_params(source: DockerApprovedSource, raw: Any) -> dict[str, Any]:
    if not isinstance(raw, Mapping):
        raise ValueError("params must be object")
    specs = {spec.key: spec for spec in source.public.param_schema}
    for key in raw:
        if not isinstance(key, str) or key not in specs:
            raise ValueError("undeclared param")
    normalized: dict[str, Any] = {}
    for spec in source.public.param_schema:
        if spec.key not in raw:
            if spec.required:
                raise ValueError("missing required param")
            if spec.default is not None:
                normalized[spec.key] = spec.default
            continue
        value = raw[spec.key]
        if spec.kind == McpParamKind.STRING:
            if not isinstance(value, str):
                raise ValueError("param must be string")
            if spec.required and not value.strip():
                raise ValueError("required param empty")
            if spec.min_length is not None and len(value) < spec.min_length:
                raise ValueError("param too short")
            if spec.max_length is not None and len(value) > spec.max_length:
                raise ValueError("param too long")
            normalized[spec.key] = value
        elif spec.kind == McpParamKind.INTEGER:
            if isinstance(value, bool) or not isinstance(value, int):
                raise ValueError("param must be integer")
            if spec.minimum is not None and value < spec.minimum:
                raise ValueError("param below minimum")
            if spec.maximum is not None and value > spec.maximum:
                raise ValueError("param above maximum")
            normalized[spec.key] = value
        elif spec.kind == McpParamKind.BOOLEAN:
            if not isinstance(value, bool):
                raise ValueError("param must be boolean")
            normalized[spec.key] = value
        elif spec.kind == McpParamKind.ENUM:
            if not isinstance(value, str) or value not in spec.choices:
                raise ValueError("param not in choices")
            normalized[spec.key] = value
        else:
            raise ValueError("unsupported kind")
    return normalized


def _validate_secrets(source: DockerApprovedSource, raw: Any) -> dict[str, str]:
    if not isinstance(raw, Mapping):
        raise ValueError("secret_values must be object")
    slots = {slot.key: slot for slot in source.public.secret_slots}
    for key in raw:
        if not isinstance(key, str) or key not in slots:
            raise ValueError("undeclared secret slot")
    if len(raw) > len(slots):
        raise ValueError("too many secrets")
    values: dict[str, str] = {}
    for slot in source.public.secret_slots:
        if slot.key not in raw:
            if slot.required:
                raise ValueError("missing secret slot")
            continue
        value = raw[slot.key]
        if not isinstance(value, str) or not value:
            raise ValueError("secret must be non-empty string")
        if slot.min_length is not None and len(value) < slot.min_length:
            raise ValueError("secret too short")
        if slot.max_length is not None and len(value) > slot.max_length:
            raise ValueError("secret too long")
        values[slot.key] = value
    return values


def _param_to_env(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, str):
        return value
    if isinstance(value, int):
        return str(value)
    raise ValueError("param not renderable")


def _resolve_env(
    source: DockerApprovedSource, params: Mapping[str, Any], secrets: Mapping[str, str]
) -> tuple[tuple[str, str], ...]:
    rendered: list[tuple[str, str]] = []
    for name, template in source.env:
        if template.startswith("{param:") and template.endswith("}"):
            key = template[7:-1]
            if key not in params:
                raise ValueError("env param missing")
            value = _param_to_env(params[key])
        elif template.startswith("{secret:") and template.endswith("}"):
            key = template[8:-1]
            if key not in secrets:
                raise ValueError("env secret missing")
            value = secrets[key]
        else:
            value = template
        rendered.append((name, value))
    return tuple(rendered)


# ---------------------------------------------------------------- stdio JSON-RPC


class StdioJsonRpcClient:
    """Newline-delimited JSON-RPC 2.0 client over a Docker container stdio stream."""

    def __init__(self, stream: DockerContainerStream, *, next_id: int = 1) -> None:
        self._stream = stream
        self._next_id = next_id
        self._buffer = bytearray()
        self._closed = False

    def close(self) -> None:
        if not self._closed:
            self._closed = True
            try:
                self._stream.close()
            except Exception:
                pass

    def _write(self, message: Mapping[str, Any], *, timeout: float) -> None:
        if self._closed:
            raise DockerStreamProtocolError("rpc closed")
        encoded = (
            json.dumps(message, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode(
                "utf-8"
            )
            + b"\n"
        )
        try:
            self._stream.write_stdin(encoded, timeout=timeout)
        except TimeoutError:
            raise
        except Exception:
            raise DockerStreamProtocolError("rpc write failed") from None

    def notify(
        self, method: str, params: Mapping[str, Any] | None = None, *, timeout: float
    ) -> None:
        message: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            message["params"] = dict(params)
        self._write(message, timeout=timeout)

    def request(
        self, method: str, params: Mapping[str, Any], *, timeout: float
    ) -> Mapping[str, Any]:
        if not math.isfinite(timeout) or timeout <= 0:
            raise DockerStreamProtocolError("invalid rpc timeout")
        request_id = self._next_id
        self._next_id += 1
        deadline = time.monotonic() + timeout
        self._write(
            {"jsonrpc": "2.0", "id": request_id, "method": method, "params": dict(params)},
            timeout=timeout,
        )
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("rpc timeout")
            try:
                chunk = self._stream.read_stdout(min(remaining, 0.5))
            except DockerStreamProtocolError:
                raise
            except Exception:
                raise DockerStreamProtocolError("rpc read failed") from None
            if chunk is None:
                continue
            if chunk == b"":
                raise DockerStreamProtocolError("rpc stream closed")
            self._buffer.extend(chunk)
            if len(self._buffer) > _MAX_MESSAGE_LINE:
                raise DockerStreamProtocolError("rpc message too large")
            while True:
                newline = self._buffer.find(b"\n")
                if newline < 0:
                    break
                line = bytes(self._buffer[:newline])
                del self._buffer[: newline + 1]
                if not line.strip():
                    continue
                try:
                    message = json.loads(line.decode("utf-8"))
                except Exception:
                    raise DockerStreamProtocolError("invalid rpc json") from None
                if not isinstance(message, Mapping):
                    continue
                if message.get("id") == request_id and ("result" in message or "error" in message):
                    return message
                # Ignore notifications, server requests and unrelated ids.

    def initialize(self, source: DockerApprovedSource) -> None:
        response = self.request(
            "initialize",
            {
                "protocolVersion": source.protocol_version,
                "capabilities": {},
                "clientInfo": {"name": "slipstream-mcp-runtime", "version": "0.1.0"},
            },
            timeout=source.startup_seconds,
        )
        if "error" in response or not isinstance(response.get("result"), Mapping):
            raise DockerStreamProtocolError("initialize rejected")
        self.notify("notifications/initialized", timeout=source.startup_seconds)

    def list_tools(
        self,
        source: DockerApprovedSource,
        *,
        timeout: float | None = None,
        secrets: Sequence[str] = (),
    ) -> tuple[McpObservedTool, ...]:
        deadline_timeout = source.observe_seconds if timeout is None else timeout
        collected: list[Any] = []
        cursor: str | None = None
        seen_cursors: set[str] = set()
        for _page in range(8):
            params: dict[str, Any] = {}
            if cursor:
                params["cursor"] = cursor
            response = self.request("tools/list", params, timeout=deadline_timeout)
            if "error" in response:
                raise DockerStreamProtocolError("tools/list error")
            result = response.get("result")
            if not isinstance(result, Mapping):
                raise DockerStreamProtocolError("tools/list result invalid")
            tools = result.get("tools")
            if not isinstance(tools, list):
                raise DockerStreamProtocolError("tools/list tools invalid")
            collected.extend(tools)
            if len(collected) > MCP_MAX_OBSERVED_TOOLS:
                raise DockerStreamProtocolError("too many tools")
            next_cursor = result.get("nextCursor")
            if next_cursor is None or next_cursor == "":
                return _sanitize_tools(collected, secrets)
            if (
                not isinstance(next_cursor, str)
                or next_cursor in seen_cursors
                or len(next_cursor) > 512
            ):
                raise DockerStreamProtocolError("invalid cursor")
            seen_cursors.add(next_cursor)
            cursor = next_cursor
        raise DockerStreamProtocolError("tools pagination exceeded")

    def call_tool(
        self, name: str, arguments: Mapping[str, Any], *, timeout: float
    ) -> Mapping[str, Any]:
        response = self.request(
            "tools/call", {"name": name, "arguments": arguments}, timeout=timeout
        )
        return response


def _sanitize_call_result(
    response: Mapping[str, Any], secrets: Sequence[str]
) -> McpToolInvocationResult:
    generic = McpToolInvocationResult(
        is_error=True, content=({"type": "text", "text": _GENERIC_TOOL_PROTOCOL},)
    )
    if "error" in response:
        return generic
    result = response.get("result")
    if not isinstance(result, Mapping):
        return generic
    is_error_raw = result.get("isError", False)
    if not isinstance(is_error_raw, bool):
        return generic
    content_raw = result.get("content", [])
    if not isinstance(content_raw, (list, tuple)):
        return generic
    if len(content_raw) > _MAX_TOOL_CONTENT_ITEMS:
        return McpToolInvocationResult(
            is_error=True, content=({"type": "text", "text": "工具返回内容超过条目上限。"},)
        )
    content: list[dict[str, Any]] = []
    for block in content_raw:
        if not isinstance(block, Mapping):
            return generic
        try:
            copy = _json_copy_bounded(
                block,
                max_bytes=_MAX_TOOL_RESULT_BYTES,
                max_depth=_MAX_TOOL_DEPTH,
                max_nodes=_MAX_TOOL_NODES,
            )
            scrubbed = _redact_value(copy, secrets)
        except Exception:
            return generic
        if not isinstance(scrubbed, dict):
            return generic
        content.append(scrubbed)
    structured: Any = None
    if "structuredContent" in result and result.get("structuredContent") is not None:
        try:
            copy = _json_copy_bounded(
                result.get("structuredContent"),
                max_bytes=_MAX_TOOL_RESULT_BYTES,
                max_depth=_MAX_TOOL_DEPTH,
                max_nodes=_MAX_TOOL_NODES,
            )
            structured = _redact_value(copy, secrets)
        except Exception:
            return generic
    try:
        total = json.dumps(
            {"content": content, "structuredContent": structured},
            ensure_ascii=False,
            separators=(",", ":"),
            allow_nan=False,
        )
    except Exception:
        return generic
    if len(total.encode("utf-8")) > _MAX_TOOL_RESULT_BYTES:
        return McpToolInvocationResult(
            is_error=True, content=({"type": "text", "text": "工具返回内容超过大小上限。"},)
        )
    return McpToolInvocationResult(
        is_error=is_error_raw,
        content=tuple(content),
        structured_content=structured,
    )


# ---------------------------------------------------------------- live state


@dataclass(slots=True)
class _LiveInstance:
    service_id: str
    instance_id: str
    ownership_token: str
    config_revision: int
    source_id: str
    source_version: str
    signature: tuple[Any, ...] = field(repr=False)
    labels: dict[str, str] = field(default_factory=dict)
    secrets: dict[str, str] = field(repr=False, default_factory=dict)
    env: tuple[tuple[str, str], ...] = field(repr=False, default=())
    tools: tuple[McpObservedTool, ...] = ()
    fingerprint: str = ""
    container: DockerContainerHandle | None = None
    rpc: StdioJsonRpcClient | None = None
    container_id: str = ""
    failed: bool = False
    failure_reason: str = ""


@dataclass(slots=True)
class _RetiredRecord:
    ownership_token: str
    reclaimed_instance_id: str = ""
    persisted: bool = True


class DockerMcpRuntime:
    """Isolated Docker MCP runtime implementing McpRuntimePort + tool invocation."""

    def __init__(
        self,
        *,
        sources_file: str | Path | None = None,
        state_dir: str | Path | None = None,
        engine: DockerEngine | None = None,
        clock: Callable[[], int] | None = None,
    ) -> None:
        self._sources_path = Path(
            sources_file or os.environ.get(SOURCES_ENV) or DEFAULT_SOURCES_FILE
        )
        self._state_dir = Path(state_dir or os.environ.get(STATE_DIR_ENV) or DEFAULT_STATE_DIR)
        self._engine = engine
        self._clock = clock or now_ms
        self._service_locks: dict[str, threading.RLock] = {}
        self._state_lock = threading.RLock()
        self._instances: dict[str, _LiveInstance] = {}
        self._retired: dict[str, dict[str, _RetiredRecord]] = {}
        self._config_error = False
        self._manifest_error_detail = ""
        self._state_error = False
        self._persist_failed = False
        self._sources: tuple[DockerApprovedSource, ...] = ()
        try:
            self._sources = load_runtime_sources(self._sources_path)
        except Exception:
            self._config_error = True
            self._sources = ()
        try:
            self._state_dir.mkdir(parents=True, exist_ok=True)
            self._load_tombstones()
        except Exception:
            self._state_error = True

    # ------------------------------------------------------------ state files

    @property
    def _tombstone_path(self) -> Path:
        return self._state_dir / "tombstones.json"

    def _load_tombstones(self) -> None:
        path = self._tombstone_path
        if not path.exists():
            return
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict) or raw.get("version") != 1:
            raise ValueError("bad tombstone file")
        services = raw.get("services")
        if not isinstance(services, dict):
            raise ValueError("bad tombstones")
        loaded: dict[str, dict[str, _RetiredRecord]] = {}
        for service_id, records in services.items():
            if not _valid_identifier(service_id) or not isinstance(records, dict):
                raise ValueError("bad service key")
            target: dict[str, _RetiredRecord] = {}
            for token, record in records.items():
                if not _valid_identifier(token) or not isinstance(record, dict):
                    raise ValueError("bad token key")
                reclaimed = record.get("reclaimed_instance_id", "")
                if not isinstance(reclaimed, str) or (
                    reclaimed and not _valid_identifier(reclaimed)
                ):
                    raise ValueError("bad reclaimed id")
                target[token] = _RetiredRecord(
                    ownership_token=token, reclaimed_instance_id=reclaimed
                )
            loaded[service_id] = target
        self._retired = loaded

    def _persist_tombstones_locked(self) -> None:
        payload = {
            "version": 1,
            "services": {
                service_id: {
                    token: {"reclaimed_instance_id": record.reclaimed_instance_id}
                    for token, record in records.items()
                }
                for service_id, records in self._retired.items()
            },
        }
        encoded = json.dumps(
            payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")
        ).encode("utf-8")
        self._state_dir.mkdir(parents=True, exist_ok=True)
        fd, temp_name = tempfile.mkstemp(
            prefix=".tombstones-", suffix=".tmp", dir=str(self._state_dir)
        )
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(encoded)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp_name, self._tombstone_path)
            try:
                dir_fd = os.open(str(self._state_dir), os.O_RDONLY)
            except OSError:
                dir_fd = None
            if dir_fd is not None:
                try:
                    os.fsync(dir_fd)
                except OSError:
                    pass
                finally:
                    os.close(dir_fd)
        except Exception:
            try:
                os.unlink(temp_name)
            except OSError:
                pass
            raise

    # ------------------------------------------------------------ engine plumbing

    def _get_engine(self) -> DockerEngine:
        if self._engine is None:
            self._engine = DockerSdkEngine()
        return self._engine

    def _service_lock(self, service_id: str) -> threading.RLock:
        with self._state_lock:
            lock = self._service_locks.get(service_id)
            if lock is None:
                lock = threading.RLock()
                self._service_locks[service_id] = lock
            return lock

    def _engine_ping_ok(self) -> bool:
        try:
            return bool(self._get_engine().ping())
        except Exception:
            return False

    def _list_service_containers(self, service_id: str) -> tuple[DockerContainerHandle, ...]:
        engine = self._get_engine()
        containers = engine.list_containers({LABEL_MANAGED: "managed", LABEL_SERVICE: service_id})
        result: list[DockerContainerHandle] = []
        for handle in containers:
            labels = getattr(handle, "labels", {}) or {}
            if labels.get(LABEL_MANAGED) == "managed" and labels.get(LABEL_SERVICE) == service_id:
                result.append(handle)
        return tuple(result)

    def _find_source(self, source_id: str, source_version: str) -> DockerApprovedSource | None:
        for source in self._sources:
            if source.public.source_id == source_id and source.public.version == source_version:
                return source
        return None

    # ------------------------------------------------------------ catalog

    def source_catalog(self) -> McpSourceCatalog:
        now = self._clock()
        if self._config_error or self._state_error:
            reason = (
                "受控运行时配置不可用：批准来源清单缺失/无效或墓碑状态无法加载，MCP 能力未启用。"
            )
            return McpSourceCatalog(
                state=McpRuntimeState(
                    capability_enabled=True,
                    available=False,
                    runtime_id=RUNTIME_ID,
                    simulated=False,
                    reason=reason,
                    observed_at_ms=now,
                ),
                sources=(),
            )
        if not self._engine_ping_ok():
            return McpSourceCatalog(
                state=McpRuntimeState(
                    capability_enabled=True,
                    available=False,
                    runtime_id=RUNTIME_ID,
                    simulated=False,
                    reason=_GENERIC_UNAVAILABLE,
                    observed_at_ms=now,
                ),
                sources=(),
            )
        return McpSourceCatalog(
            state=McpRuntimeState(
                capability_enabled=True,
                available=True,
                runtime_id=RUNTIME_ID,
                simulated=False,
                reason="",
                observed_at_ms=now,
            ),
            sources=tuple(source.public for source in self._sources),
        )

    # ------------------------------------------------------------ container helpers

    def _cleanup_handle(self, handle: DockerContainerHandle | None, container_id: str = "") -> bool:
        """Best-effort kill/remove; returns True when no container remains."""
        if handle is None:
            return True
        ok = True
        try:
            try:
                handle.kill()
            except Exception:
                pass
            try:
                handle.remove(force=True)
            except Exception:
                # Try one fresh lookup by id, in case the original handle is stale.
                ok = False
        except Exception:
            ok = False
        if not ok and container_id:
            try:
                engine = self._get_engine()
                fresh = engine.get_container(container_id)
                if fresh is None:
                    ok = True
                else:
                    try:
                        fresh.kill()
                    except Exception:
                        pass
                    try:
                        fresh.remove(force=True)
                        ok = True
                    except Exception:
                        ok = False
            except Exception:
                ok = False
        return ok

    def _remove_container(self, handle: DockerContainerHandle | None) -> bool:
        if handle is None:
            return True
        container_id = getattr(handle, "id", "") or ""
        try:
            return self._cleanup_handle(handle, container_id)
        except Exception:
            return False

    def _close_instance_runtime(self, live: _LiveInstance) -> None:
        if live.rpc is not None:
            live.rpc.close()
            live.rpc = None
        if live.container is not None:
            self._cleanup_handle(live.container, live.container_id)

    def _close_instance_soft(self, live: _LiveInstance) -> None:
        if live.rpc is not None:
            live.rpc.close()
            live.rpc = None

    def _create_hardened_spec(
        self,
        source: DockerApprovedSource,
        spec: McpInstanceSpec,
        *,
        instance_id: str,
        labels: dict[str, str],
        env: tuple[tuple[str, str], ...],
    ) -> DockerContainerSpec:
        tmpfs_opts = f"rw,noexec,nosuid,nodev,size={source.tmpfs_bytes},mode=1777"
        return DockerContainerSpec(
            name=_container_name_for(spec.service_id, spec.ownership_token),
            image=source.image,
            entrypoint=(source.command[0],),
            command=tuple(source.command[1:]),
            env=env,
            labels=tuple(sorted(labels.items())),
            user=source.user,
            network_mode="none",
            read_only=True,
            cap_drop=("ALL",),
            security_opt=("no-new-privileges:true",),
            pids_limit=source.pids_limit,
            memory_bytes=source.memory_bytes,
            nano_cpus=source.nano_cpus,
            tmpfs=(("/tmp", tmpfs_opts),),
            log_driver="json-file",
            log_max_bytes=source.log_max_bytes,
            log_max_files=source.log_max_files,
        )

    # ------------------------------------------------------------ ensure

    def ensure_instance(self, spec: McpInstanceSpec) -> McpInstanceReceipt:
        now = self._clock()
        token = spec.ownership_token if isinstance(spec.ownership_token, str) else ""
        if not isinstance(spec, McpInstanceSpec):
            return McpInstanceReceipt(
                service_id="", accepted=False, action=_REJECTED, observed_at_ms=now
            )
        if not _valid_identifier(spec.service_id) or (
            spec.ownership_token and not _valid_identifier(spec.ownership_token)
        ):
            return McpInstanceReceipt(
                service_id=spec.service_id,
                accepted=False,
                action=_REJECTED,
                observed_at_ms=now,
                reason="服务或代际标识无效。",
                ownership_token=token,
            )
        if (
            isinstance(spec.config_revision, bool)
            or not isinstance(spec.config_revision, int)
            or spec.config_revision < 0
        ):
            return McpInstanceReceipt(
                service_id=spec.service_id,
                accepted=False,
                action=_REJECTED,
                observed_at_ms=now,
                reason="配置修订无效。",
                ownership_token=token,
            )
        lock = self._service_lock(spec.service_id)
        with lock:
            return self._ensure_instance_locked(spec, now)

    def _ensure_instance_locked(self, spec: McpInstanceSpec, now: int) -> McpInstanceReceipt:
        token = spec.ownership_token
        service_id = spec.service_id
        if self._config_error or self._state_error or self._persist_failed:
            return McpInstanceReceipt(
                service_id=service_id,
                accepted=False,
                action=_REJECTED,
                observed_at_ms=now,
                reason=_GENERIC_UNAVAILABLE,
                ownership_token=token,
            )
        source = self._find_source(spec.source_id, spec.source_version)
        if source is None or source.public.availability != McpSourceAvailability.AVAILABLE:
            return McpInstanceReceipt(
                service_id=service_id,
                accepted=False,
                action=_REJECTED,
                observed_at_ms=now,
                reason="批准来源或版本不可用。",
                ownership_token=token,
            )
        try:
            params = _validate_params(source, dict(spec.params))
            secrets = _validate_secrets(source, dict(spec.secret_values))
            env = _resolve_env(source, params, secrets)
        except Exception:
            return McpInstanceReceipt(
                service_id=service_id,
                accepted=False,
                action=_REJECTED,
                observed_at_ms=now,
                reason="服务参数或密钥槽不符合批准来源声明。",
                ownership_token=token,
            )
        try:
            params_json = json.dumps(
                params, ensure_ascii=False, sort_keys=True, separators=(",", ":")
            )
        except Exception:
            return McpInstanceReceipt(
                service_id=service_id,
                accepted=False,
                action=_REJECTED,
                observed_at_ms=now,
                reason="服务参数无效。",
                ownership_token=token,
            )
        signature = (
            spec.config_revision,
            spec.source_id,
            spec.source_version,
            source.public.digest,
            params_json,
            tuple(sorted(secrets.items())),
        )
        instance_id = _instance_id_for(service_id, token)
        labels = {
            LABEL_MANAGED: "managed",
            LABEL_SERVICE: service_id,
            LABEL_TOKEN: token,
            LABEL_GENERATION: str(spec.config_revision),
            LABEL_INSTANCE: instance_id,
        }
        with self._state_lock:
            if token and token in self._retired.get(service_id, {}):
                return McpInstanceReceipt(
                    service_id=service_id,
                    accepted=False,
                    action=_FENCED,
                    observed_at_ms=now,
                    reason="该实例代际已被撤销或接管，迟到的实例准备已拒绝。",
                    ownership_token=token,
                )
            existing_live = self._instances.get(service_id)
        if existing_live is not None and existing_live.ownership_token != token:
            return McpInstanceReceipt(
                service_id=service_id,
                accepted=False,
                action=_FENCED,
                observed_at_ms=now,
                reason="该服务当前由更新的实例代际持有，旧代际不能覆盖。",
                ownership_token=token,
            )
        try:
            engine = self._get_engine()
            if not engine.ping():
                raise DockerEngineUnavailableError("engine unavailable")
            if not engine.image_exists(source.image):
                return McpInstanceReceipt(
                    service_id=service_id,
                    accepted=False,
                    action=_REJECTED,
                    observed_at_ms=now,
                    reason="批准来源镜像不在本机，受控运行时不拉取镜像。",
                    ownership_token=token,
                )
        except Exception:
            return McpInstanceReceipt(
                service_id=service_id,
                accepted=False,
                action=_REJECTED,
                observed_at_ms=now,
                reason=_GENERIC_UNAVAILABLE,
                ownership_token=token,
            )
        # Idempotent same-generation fast path.
        if (
            existing_live is not None
            and not existing_live.failed
            and existing_live.signature == signature
        ):
            try:
                running = (
                    existing_live.container is not None
                    and existing_live.container.inspect_state().running
                    and existing_live.rpc is not None
                )
            except Exception:
                running = False
            if running:
                return McpInstanceReceipt(
                    service_id=service_id,
                    instance_id=existing_live.instance_id,
                    accepted=True,
                    action="unchanged",
                    observed_at_ms=now,
                    ownership_token=token,
                )
        action = "created"
        # Discover containers from a previous broker process (or our own stale handle).
        existing_containers: tuple[DockerContainerHandle, ...] = ()
        try:
            existing_containers = self._list_service_containers(service_id)
        except Exception:
            if existing_live is None:
                return McpInstanceReceipt(
                    service_id=service_id,
                    accepted=False,
                    action=_REJECTED,
                    observed_at_ms=now,
                    reason=_GENERIC_UNAVAILABLE,
                    ownership_token=token,
                )
        for candidate_handle in existing_containers:
            labels_map = dict(getattr(candidate_handle, "labels", {}) or {})
            if labels_map.get(LABEL_TOKEN) != token:
                # Another generation still owns a Docker container; never overwrite it.
                if existing_live is None or not token:
                    return McpInstanceReceipt(
                        service_id=service_id,
                        accepted=False,
                        action=_FENCED,
                        observed_at_ms=now,
                        reason="该服务当前由其他实例代际持有，本次准备已拒绝。",
                        ownership_token=token,
                    )
        same_token_containers = tuple(
            existing_handle
            for existing_handle in existing_containers
            if dict(getattr(existing_handle, "labels", {}) or {}).get(LABEL_TOKEN) == token
        )
        if existing_live is not None:
            action = "updated"
            self._close_instance_runtime(existing_live)
            with self._state_lock:
                if self._instances.get(service_id) is existing_live:
                    self._instances.pop(service_id, None)
        elif same_token_containers:
            action = "updated"
        for existing_handle in same_token_containers:
            self._remove_container(existing_handle)
        container_spec = self._create_hardened_spec(
            source, spec, instance_id=instance_id, labels=labels, env=env
        )
        handle: DockerContainerHandle | None = None
        rpc: StdioJsonRpcClient | None = None
        try:
            handle = engine.create_container(container_spec)
            handle.start()
            stream = handle.attach()
            rpc = StdioJsonRpcClient(stream)
            rpc.initialize(source)
            tools = rpc.list_tools(
                source, timeout=source.startup_seconds, secrets=tuple(secrets.values())
            )
            fingerprint = compute_definition_fingerprint(tools)
        except Exception:
            if rpc is not None:
                rpc.close()
            cleanup_ok = True
            if handle is not None:
                cleanup_ok = self._cleanup_handle(handle, getattr(handle, "id", ""))
            if not cleanup_ok and handle is not None:
                # Never claim a secret-bearing failed container was removed
                # when Docker did not confirm it. Keep it visible as FAILED and
                # reachable by the same-token fenced recycle path.
                failed_live = _LiveInstance(
                    service_id=service_id,
                    instance_id=instance_id,
                    ownership_token=token,
                    config_revision=spec.config_revision,
                    source_id=spec.source_id,
                    source_version=spec.source_version,
                    signature=signature,
                    labels=dict(labels),
                    secrets=dict(secrets),
                    env=env,
                    container=handle,
                    rpc=None,
                    container_id=getattr(handle, "id", "") or "",
                    failed=True,
                    failure_reason=_GENERIC_PREPARE_CLEANUP_FAILED,
                )
                with self._state_lock:
                    self._instances[service_id] = failed_live
            return McpInstanceReceipt(
                service_id=service_id,
                accepted=False,
                action=_REJECTED,
                observed_at_ms=self._clock(),
                reason=_GENERIC_PREPARE_FAILED if cleanup_ok else _GENERIC_PREPARE_CLEANUP_FAILED,
                ownership_token=token,
            )
        live = _LiveInstance(
            service_id=service_id,
            instance_id=instance_id,
            ownership_token=token,
            config_revision=spec.config_revision,
            source_id=spec.source_id,
            source_version=spec.source_version,
            signature=signature,
            labels=labels,
            secrets=secrets,
            env=env,
            tools=tools,
            fingerprint=fingerprint,
            container=handle,
            rpc=rpc,
            container_id=str(getattr(handle, "id", "") or ""),
        )
        with self._state_lock:
            self._instances[service_id] = live
        return McpInstanceReceipt(
            service_id=service_id,
            instance_id=instance_id,
            accepted=True,
            action=action,
            observed_at_ms=self._clock(),
            reason="",
            ownership_token=token,
        )

    # ------------------------------------------------------------ observe

    def observe_service(self, service_id: str) -> McpServiceObservation:
        now = self._clock()
        if not _valid_identifier(service_id):
            return McpServiceObservation(
                service_id=str(service_id)[:128],
                phase=McpRuntimePhase.NOT_PROVISIONED,
                ready=False,
                observed_at_ms=now,
                reason="尚未为该服务准备目标实例。",
            )
        lock = self._service_lock(service_id)
        with lock:
            return self._observe_locked(service_id)

    def _observe_locked(self, service_id: str) -> McpServiceObservation:
        now = self._clock()
        if self._config_error or self._state_error:
            return McpServiceObservation(
                service_id=service_id,
                phase=McpRuntimePhase.UNAVAILABLE,
                ready=False,
                observed_at_ms=now,
                reason=_GENERIC_UNAVAILABLE,
            )
        with self._state_lock:
            live = self._instances.get(service_id)
        if live is None:
            try:
                containers = self._list_service_containers(service_id)
            except Exception:
                return McpServiceObservation(
                    service_id=service_id,
                    phase=McpRuntimePhase.UNAVAILABLE,
                    ready=False,
                    observed_at_ms=now,
                    reason=_GENERIC_UNAVAILABLE,
                )
            if not containers:
                return McpServiceObservation(
                    service_id=service_id,
                    phase=McpRuntimePhase.NOT_PROVISIONED,
                    ready=False,
                    observed_at_ms=now,
                    reason="尚未为该服务准备目标实例。",
                )
            labels = dict(getattr(containers[0], "labels", {}) or {})
            instance_label = labels.get(LABEL_INSTANCE, "")
            if not _valid_identifier(instance_label):
                instance_label = ""
            generation = labels.get(LABEL_GENERATION, "")
            try:
                parsed_revision = int(generation)
                config_revision: int | None = parsed_revision if parsed_revision >= 0 else None
            except (TypeError, ValueError):
                config_revision = None
            return McpServiceObservation(
                service_id=service_id,
                instance_id=instance_label,
                config_revision=config_revision,
                phase=McpRuntimePhase.OFFLINE,
                ready=False,
                tools=(),
                definition_fingerprint="",
                observed_at_ms=now,
                reason=(
                    "已按标签识别到目标实例容器，但当前运行时进程没有可用的 MCP 会话，"
                    "需要重新准备或回收。"
                ),
            )
        source = self._find_source(live.source_id, live.source_version)
        if live.failed or source is None or live.rpc is None or live.container is None:
            return McpServiceObservation(
                service_id=service_id,
                instance_id=live.instance_id,
                config_revision=live.config_revision,
                phase=McpRuntimePhase.FAILED,
                ready=False,
                tools=(),
                definition_fingerprint="",
                observed_at_ms=now,
                reason=live.failure_reason or _GENERIC_PREPARE_FAILED,
            )
        try:
            state = live.container.inspect_state()
        except Exception:
            state = None
        if state is None or not state.running:
            live.failed = True
            live.failure_reason = "目标实例容器未运行。"
            self._close_instance_soft(live)
            self._cleanup_handle(live.container, live.container_id)
            live.container = None
            return McpServiceObservation(
                service_id=service_id,
                instance_id=live.instance_id,
                config_revision=live.config_revision,
                phase=McpRuntimePhase.FAILED,
                ready=False,
                tools=(),
                definition_fingerprint="",
                observed_at_ms=now,
                reason=live.failure_reason,
            )
        try:
            tools = live.rpc.list_tools(
                source, timeout=source.observe_seconds, secrets=tuple(live.secrets.values())
            )
            fingerprint = compute_definition_fingerprint(tools)
        except Exception:
            live.failed = True
            live.failure_reason = "目标实例 MCP 服务未响应或已退出。"
            self._close_instance_soft(live)
            self._cleanup_handle(live.container, live.container_id)
            live.container = None
            return McpServiceObservation(
                service_id=service_id,
                instance_id=live.instance_id,
                config_revision=live.config_revision,
                phase=McpRuntimePhase.FAILED,
                ready=False,
                tools=(),
                definition_fingerprint="",
                observed_at_ms=now,
                reason=live.failure_reason,
            )
        live.tools = tools
        live.fingerprint = fingerprint
        return McpServiceObservation(
            service_id=service_id,
            instance_id=live.instance_id,
            config_revision=live.config_revision,
            phase=McpRuntimePhase.READY,
            ready=True,
            tools=tools,
            definition_fingerprint=fingerprint,
            observed_at_ms=now,
            reason="",
        )

    # ------------------------------------------------------------ recycle

    def recycle_instance(
        self,
        service_id: str,
        *,
        ownership_token: str = "",
        expected_instance_id: str = "",
    ) -> McpRecycleReceipt:
        now = self._clock()
        if not _valid_identifier(service_id):
            return McpRecycleReceipt(
                service_id=str(service_id)[:128],
                confirmed_no_active_instances=False,
                active_instances=0,
                observed_at_ms=now,
                reason="服务标识无效。",
                ownership_token=ownership_token if isinstance(ownership_token, str) else "",
            )
        if ownership_token and not _valid_identifier(ownership_token):
            return McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=False,
                active_instances=0,
                observed_at_ms=now,
                reason="实例代际标识无效。",
                ownership_token="",
            )
        if expected_instance_id and not _valid_identifier(expected_instance_id):
            return McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=False,
                active_instances=0,
                observed_at_ms=now,
                reason="目标实例引用无效。",
                ownership_token=ownership_token,
            )
        lock = self._service_lock(service_id)
        with lock:
            if not ownership_token:
                return self._legacy_recycle_locked(service_id)
            return self._fenced_recycle_locked(service_id, ownership_token, expected_instance_id)

    def _legacy_recycle_locked(self, service_id: str) -> McpRecycleReceipt:
        now = self._clock()
        with self._state_lock:
            live = self._instances.get(service_id)
        reclaimed_id = live.instance_id if live is not None and not live.ownership_token else ""
        ok = True
        if live is not None and not live.ownership_token:
            self._close_instance_soft(live)
            if live.container is not None:
                if not self._cleanup_handle(live.container, live.container_id):
                    ok = False
            with self._state_lock:
                if self._instances.get(service_id) is live:
                    self._instances.pop(service_id, None)
        try:
            containers = self._list_service_containers(service_id)
        except Exception:
            containers = ()
            ok = False
        for handle in containers:
            labels = dict(getattr(handle, "labels", {}) or {})
            if not reclaimed_id:
                candidate = labels.get(LABEL_INSTANCE, "")
                if _valid_identifier(candidate):
                    reclaimed_id = candidate
            if not self._remove_container(handle):
                ok = False
        if not ok:
            return McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=False,
                active_instances=max(1, len(containers)),
                observed_at_ms=now,
                reason=_GENERIC_RECYCLE_FAILED,
            )
        return McpRecycleReceipt(
            service_id=service_id,
            confirmed_no_active_instances=True,
            active_instances=0,
            reclaimed_instance_id=reclaimed_id,
            observed_at_ms=now,
            reason="",
        )

    def _replay_retired(
        self, service_id: str, token: str, expected_instance_id: str, record: _RetiredRecord
    ) -> McpRecycleReceipt:
        now = self._clock()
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
        if not record.persisted:
            with self._state_lock:
                try:
                    self._persist_tombstones_locked()
                    record.persisted = True
                    self._persist_failed = False
                except Exception:
                    pass
            if not record.persisted:
                return McpRecycleReceipt(
                    service_id=service_id,
                    confirmed_no_active_instances=False,
                    active_instances=0,
                    observed_at_ms=now,
                    reason=_GENERIC_RECYCLE_FAILED,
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

    def _fenced_recycle_locked(
        self, service_id: str, token: str, expected_instance_id: str
    ) -> McpRecycleReceipt:
        now = self._clock()
        with self._state_lock:
            retired_map = self._retired.get(service_id, {})
            existing_record = retired_map.get(token)
        if existing_record is not None:
            return self._replay_retired(service_id, token, expected_instance_id, existing_record)
        with self._state_lock:
            live = self._instances.get(service_id)
        live_owned = live if live is not None and live.ownership_token == token else None
        containers: tuple[DockerContainerHandle, ...] = ()
        containers_error = False
        try:
            all_containers = self._list_service_containers(service_id)
            containers = tuple(
                handle
                for handle in all_containers
                if dict(getattr(handle, "labels", {}) or {}).get(LABEL_TOKEN) == token
            )
        except Exception:
            containers_error = True
        other_live = live is not None and not live_owned
        if live_owned is None and not containers:
            if containers_error:
                return McpRecycleReceipt(
                    service_id=service_id,
                    confirmed_no_active_instances=False,
                    active_instances=1 if live is not None else 0,
                    observed_at_ms=now,
                    reason=_GENERIC_RECYCLE_FAILED,
                    ownership_token=token,
                )
            if expected_instance_id:
                return McpRecycleReceipt(
                    service_id=service_id,
                    confirmed_no_active_instances=False,
                    active_instances=1 if other_live else 0,
                    observed_at_ms=now,
                    reason="目标实例不属于请求的实例代际，未执行回收。",
                    ownership_token=token,
                )
            record = _RetiredRecord(
                ownership_token=token, reclaimed_instance_id="", persisted=False
            )
            with self._state_lock:
                self._retired.setdefault(service_id, {})[token] = record
                try:
                    self._persist_tombstones_locked()
                    record.persisted = True
                except Exception:
                    self._persist_failed = True
            if not record.persisted:
                return McpRecycleReceipt(
                    service_id=service_id,
                    confirmed_no_active_instances=False,
                    active_instances=0,
                    observed_at_ms=now,
                    reason=_GENERIC_RECYCLE_FAILED,
                    ownership_token=token,
                )
            return McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=True,
                active_instances=0,
                observed_at_ms=now,
                reason="",
                ownership_token=token,
            )
        # Determine the active instance identity for expected-id matching.
        active_instance_id = ""
        if live_owned is not None:
            active_instance_id = live_owned.instance_id
        if not active_instance_id and containers:
            candidate = dict(getattr(containers[0], "labels", {}) or {}).get(LABEL_INSTANCE, "")
            if _valid_identifier(candidate):
                active_instance_id = candidate
        if expected_instance_id and active_instance_id != expected_instance_id:
            return McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=False,
                active_instances=max(1, len(containers), 1 if live_owned is not None else 0),
                observed_at_ms=now,
                reason="目标实例引用与当前代际拥有的实例不一致，未执行回收。",
                ownership_token=token,
            )
        cleanup_ok = True
        if live_owned is not None:
            self._close_instance_soft(live_owned)
            if live_owned.container is not None:
                if not self._cleanup_handle(live_owned.container, live_owned.container_id):
                    cleanup_ok = False
        for handle in containers:
            if not self._remove_container(handle):
                cleanup_ok = False
        if not cleanup_ok:
            with self._state_lock:
                remaining = self._instances.get(service_id) is live_owned and live_owned is not None
            return McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=False,
                active_instances=max(1, len(containers), 1 if remaining else 0),
                observed_at_ms=now,
                reason=_GENERIC_RECYCLE_FAILED,
                ownership_token=token,
            )
        if live_owned is not None:
            live_owned.container = None
            with self._state_lock:
                if self._instances.get(service_id) is live_owned:
                    self._instances.pop(service_id, None)
        record = _RetiredRecord(
            ownership_token=token, reclaimed_instance_id=active_instance_id, persisted=False
        )
        with self._state_lock:
            self._retired.setdefault(service_id, {})[token] = record
            try:
                self._persist_tombstones_locked()
                record.persisted = True
                self._persist_failed = False
            except Exception:
                self._persist_failed = True
        if not record.persisted:
            return McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=False,
                active_instances=0,
                observed_at_ms=now,
                reason=_GENERIC_RECYCLE_FAILED,
                ownership_token=token,
            )
        return McpRecycleReceipt(
            service_id=service_id,
            confirmed_no_active_instances=True,
            active_instances=0,
            reclaimed_instance_id=active_instance_id,
            observed_at_ms=now,
            reason="",
            ownership_token=token,
            already_reclaimed=False,
        )

    # ------------------------------------------------------------ tool invocation

    def invoke_tool(self, request: McpToolInvocationRequest) -> McpToolInvocationResult:
        if not isinstance(request, McpToolInvocationRequest):
            raise McpToolInvocationRejected("工具调用请求无效。")
        service_id = request.service_id
        if not _valid_identifier(service_id):
            raise McpToolInvocationRejected("工具调用请求无效。")
        if not isinstance(request.tool_name, str) or not _TOOL_NAME.fullmatch(request.tool_name):
            raise McpToolInvocationRejected("工具调用请求无效。")
        if (
            not isinstance(request.correlation_id, str)
            or not request.correlation_id
            or len(request.correlation_id) > 128
            or any(ord(ch) < 0x20 for ch in request.correlation_id)
        ):
            raise McpToolInvocationRejected("工具调用请求无效。")
        if (
            not isinstance(request.expected_generation, str)
            or not request.expected_generation
            or not _valid_identifier(request.expected_generation)
        ):
            raise McpToolInvocationRejected("工具调用请求无效。")
        if not isinstance(request.expected_instance_id, str) or not _valid_identifier(
            request.expected_instance_id
        ):
            raise McpToolInvocationRejected("工具调用请求无效。")
        if (
            isinstance(request.expected_config_revision, bool)
            or not isinstance(request.expected_config_revision, int)
            or request.expected_config_revision < 0
        ):
            raise McpToolInvocationRejected("工具调用请求无效。")
        if not isinstance(
            request.expected_definition_fingerprint, str
        ) or not _FINGERPRINT.fullmatch(request.expected_definition_fingerprint):
            raise McpToolInvocationRejected("工具调用请求无效。")
        timeout = request.timeout_seconds
        if (
            isinstance(timeout, bool)
            or not isinstance(timeout, (int, float))
            or not math.isfinite(float(timeout))
            or not 0 < float(timeout) <= 120
        ):
            raise McpToolInvocationRejected("工具调用超时参数无效。")
        if not isinstance(request.arguments, Mapping):
            raise McpToolInvocationRejected("工具调用参数必须是纯 JSON 对象。")
        try:
            arguments = _json_copy_bounded(
                dict(request.arguments),
                max_bytes=_MAX_ARGUMENT_BYTES,
                max_depth=_MAX_TOOL_DEPTH,
                max_nodes=_MAX_TOOL_NODES,
            )
        except Exception:
            raise McpToolInvocationRejected("工具调用参数必须是纯 JSON 对象。") from None
        if not isinstance(arguments, dict):
            raise McpToolInvocationRejected("工具调用参数必须是纯 JSON 对象。")
        lock = self._service_lock(service_id)
        with lock:
            with self._state_lock:
                live = self._instances.get(service_id)
            if live is None or live.failed or live.rpc is None or live.container is None:
                raise McpToolInvocationRejected("目标实例当前不可用或未就绪，拒绝工具调用。")
            if not _secure_equal(live.ownership_token, request.expected_generation):
                raise McpToolInvocationRejected("目标实例代际已变化，拒绝旧调用。")
            if not _secure_equal(live.instance_id, request.expected_instance_id):
                raise McpToolInvocationRejected("目标实例标识不一致，拒绝工具调用。")
            if live.config_revision != request.expected_config_revision:
                raise McpToolInvocationRejected("目标实例配置修订已变化，拒绝旧调用。")
            if not _secure_equal(live.fingerprint, request.expected_definition_fingerprint):
                raise McpToolInvocationRejected("目标实例工具定义指纹已变化，拒绝旧调用。")
            if not any(tool.name == request.tool_name for tool in live.tools):
                raise McpToolInvocationRejected("请求的工具不在目标实例当前授权工具列表中。")
            try:
                running = live.container.inspect_state().running
            except Exception:
                running = False
            if not running:
                raise McpToolInvocationRejected("目标实例容器未运行，拒绝工具调用。")
            source = self._find_source(live.source_id, live.source_version)
            if source is None:
                raise McpToolInvocationRejected("目标实例来源不可用，拒绝工具调用。")
            call_timeout = min(float(timeout), float(source.call_seconds))
            try:
                response = live.rpc.call_tool(request.tool_name, arguments, timeout=call_timeout)
            except TimeoutError:
                live.failed = True
                live.failure_reason = _GENERIC_TOOL_TIMEOUT
                self._close_instance_soft(live)
                self._cleanup_handle(live.container, live.container_id)
                live.container = None
                return McpToolInvocationResult(
                    is_error=True, content=({"type": "text", "text": _GENERIC_TOOL_TIMEOUT},)
                )
            except Exception:
                live.failed = True
                live.failure_reason = _GENERIC_TOOL_FAILED
                self._close_instance_soft(live)
                self._cleanup_handle(live.container, live.container_id)
                live.container = None
                return McpToolInvocationResult(
                    is_error=True, content=({"type": "text", "text": _GENERIC_TOOL_FAILED},)
                )
            return _sanitize_call_result(response, tuple(live.secrets.values()))


__all__ = [
    "DockerApprovedSource",
    "DockerContainerHandle",
    "DockerContainerSpec",
    "DockerContainerState",
    "DockerContainerStream",
    "DockerEngine",
    "DockerEngineUnavailableError",
    "DockerMcpRuntime",
    "DockerMultiplexedStreamDecoder",
    "DockerSdkContainerHandle",
    "DockerSdkEngine",
    "DockerSdkProcessStream",
    "DockerStreamProtocolError",
    "McpToolInvocationRejected",
    "StdioJsonRpcClient",
    "load_runtime_sources",
]
