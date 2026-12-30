"""Standalone low-privilege stdio MCP runner sidecar.

The control plane posts an admin-configured argv/env target to this internal service.
Every request launches a fresh allowlisted executable without a shell, completes the
newline-delimited MCP JSON-RPC handshake/list/(call), and kills the whole process group
before replying. Stdout/stderr bodies and caller env values never appear in errors.

Run as a separate low-privilege process:
    uvicorn mcp_stdio_runner_server:create_app --factory --host 0.0.0.0 --port 3720
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import queue
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from hmac import compare_digest
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from l03_adapters.http_mcp_upstream import (
    _MAX_RESPONSE_BYTES,
    _TOOL_NAME,
    PROTOCOL_VERSION,
    _clean_json,
    _clean_text,
    _contains_secret,
)

SERVICE_TOKEN_ENV = "SLIPSTREAM_MCP_RUNNER_SERVICE_TOKEN"
ROUTE_PREFIX = "/internal/mcp-runner"

_TOKEN_MIN_LENGTH = 32
_MAX_OPERATION_SECONDS = 45.0
_DEFAULT_OPERATION_SECONDS = 45.0

_ALLOWED_COMMANDS = frozenset({"python", "python3"})
_FIXED_PATH = "/usr/local/bin:/usr/bin:/bin"
_PROTECTED_ENV_KEYS = frozenset({"PATH", "PYTHONUNBUFFERED", "LANG"})
_FIXED_ENV = {"PATH": _FIXED_PATH, "PYTHONUNBUFFERED": "1", "LANG": "C.UTF-8"}

_MAX_REQUEST_BYTES = 2 * 1024 * 1024
_MAX_ARGS = 64
_MAX_ARG_CHARS = 8192
_MAX_ENV_ENTRIES = 64
_MAX_ENV_VALUE_CHARS = 8192
_MAX_TOOLS = 128
_MAX_TOOL_DESCRIPTION_CHARS = 2048
_MAX_TOOL_SCHEMA_BYTES = 131072
_MAX_LIST_PAGES = 8
_MAX_CURSOR_CHARS = 1024
_MAX_STDOUT_LINE_BYTES = 1024 * 1024
_MAX_SESSION_STDOUT_BYTES = 4 * 1024 * 1024
_ENV_KEY = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,127}\Z")

_GENERIC_TOOL_ERROR_TEXT = "MCP 工具调用失败"
_INVALID_REQUEST_DETAIL = "MCP stdio runner 请求无效"
_UNAUTHORIZED_DETAIL = "MCP stdio runner 认证失败"
_DISABLED_DETAIL = "MCP stdio runner 服务未启用"
_TOO_LARGE_DETAIL = "MCP stdio runner 请求过大"
_FAILURE_DETAIL = "MCP stdio runner 调用失败"
_TIMEOUT_DETAIL = "MCP stdio runner 调用超时"


class _InvalidInput(Exception):
    """Static validation failure; never carries caller data."""


class _RunnerFailure(Exception):
    """Generic protocol/process failure; never carries upstream data."""


class _RunnerTimeout(_RunnerFailure):
    """The operation deadline expired and the child was killed."""


@dataclass(frozen=True, slots=True)
class _Target:
    command: str
    args: tuple[str, ...]
    env: dict[str, str]
    name: str = ""
    arguments: dict[str, Any] = field(default_factory=dict)
    non_sensitive_env: frozenset[str] = frozenset()


def _strong_service_token(value: object) -> bool:
    if not isinstance(value, str) or len(value) < _TOKEN_MIN_LENGTH:
        return False
    return all(0x21 <= ord(ch) <= 0x7E for ch in value)


def _bounded_timeout(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return _DEFAULT_OPERATION_SECONDS
    parsed = float(value)
    if not math.isfinite(parsed) or parsed <= 0:
        return _DEFAULT_OPERATION_SECONDS
    return min(parsed, _MAX_OPERATION_SECONDS)


def _reject_constant(_value: str) -> Any:
    raise ValueError("non-finite JSON number")


def _strict_json_loads(raw: bytes | str) -> Any:
    if isinstance(raw, bytes):
        raw = raw.decode("utf-8", errors="strict")
    return json.loads(raw, parse_constant=_reject_constant)


def _encoded_size(value: Any) -> int:
    try:
        encoded = json.dumps(
            value, ensure_ascii=False, separators=(",", ":"), allow_nan=False
        ).encode("utf-8", errors="strict")
    except Exception:
        raise _RunnerFailure() from None
    return len(encoded)


def _generic_tool_error() -> dict[str, Any]:
    return {
        "is_error": True,
        "content": [{"type": "text", "text": _GENERIC_TOOL_ERROR_TEXT}],
        "structured_content": None,
    }


def _parse_target(raw: dict[str, Any], *, invoke: bool) -> _Target:
    expected = {"command", "args", "env"}
    if invoke:
        expected |= {"name", "arguments"}
    if not set(raw).issubset(expected | {"non_sensitive_env"}):
        raise _InvalidInput()
    if not expected.issubset(raw):
        raise _InvalidInput()
    command = raw["command"]
    if not isinstance(command, str) or command not in _ALLOWED_COMMANDS:
        raise _InvalidInput()
    raw_args = raw["args"]
    if not isinstance(raw_args, list) or len(raw_args) > _MAX_ARGS:
        raise _InvalidInput()
    args: list[str] = []
    for item in raw_args:
        if not isinstance(item, str) or len(item) > _MAX_ARG_CHARS or "\x00" in item:
            raise _InvalidInput()
        args.append(item)
    raw_env = raw["env"]
    if not isinstance(raw_env, dict) or len(raw_env) > _MAX_ENV_ENTRIES:
        raise _InvalidInput()
    env: dict[str, str] = {}
    for key, value in raw_env.items():
        if not isinstance(key, str) or _ENV_KEY.fullmatch(key) is None:
            raise _InvalidInput()
        if not isinstance(value, str) or len(value) > _MAX_ENV_VALUE_CHARS or "\x00" in value:
            raise _InvalidInput()
        env[key] = value
    raw_public = raw.get("non_sensitive_env", [])
    if not isinstance(raw_public, list) or len(raw_public) > _MAX_ENV_ENTRIES:
        raise _InvalidInput()
    if any(not isinstance(key, str) or key not in env for key in raw_public) or len(
        set(raw_public)
    ) != len(raw_public):
        raise _InvalidInput()
    public = frozenset(raw_public)
    if not invoke:
        return _Target(command=command, args=tuple(args), env=env, non_sensitive_env=public)
    name = raw["name"]
    arguments = raw["arguments"]
    if not isinstance(name, str) or _TOOL_NAME.fullmatch(name) is None:
        raise _InvalidInput()
    if not isinstance(arguments, dict):
        raise _InvalidInput()
    return _Target(
        command=command,
        args=tuple(args),
        env=env,
        name=name,
        arguments=arguments,
        non_sensitive_env=public,
    )


def _resolve_argv(command: str, args: tuple[str, ...]) -> list[str]:
    if command in {"python", "python3"}:
        executable = sys.executable
    else:
        executable = shutil.which(command, path=_FIXED_PATH)
    if (
        not isinstance(executable, str)
        or not executable
        or not os.path.isabs(executable)
        or not os.path.isfile(executable)
    ):
        raise _RunnerFailure()
    return [executable, *args]


def _child_environment(passed: dict[str, str]) -> dict[str, str]:
    child = {key: value for key, value in passed.items() if key.upper() not in _PROTECTED_ENV_KEYS}
    child.update(_FIXED_ENV)
    return child


def _secret_values(
    env: dict[str, str], public_names: frozenset[str] = frozenset()
) -> tuple[str, ...]:
    # Secure default: every non-empty env value is protected. Only the trusted app
    # may explicitly mark plain configuration names as non-sensitive.
    return tuple(
        dict.fromkeys(value for name, value in env.items() if value and name not in public_names)
    )


def _pump_stdout(stream: Any, messages: queue.Queue[tuple[str, bytes | None]]) -> None:
    total = 0
    try:
        while True:
            line = stream.readline(_MAX_STDOUT_LINE_BYTES + 1)
            if not line:
                messages.put(("eof", None))
                return
            if not isinstance(line, bytes):
                messages.put(("invalid", None))
                return
            if len(line) > _MAX_STDOUT_LINE_BYTES or not line.endswith(b"\n"):
                messages.put(("limit", None))
                return
            total += len(line)
            if total > _MAX_SESSION_STDOUT_BYTES:
                messages.put(("limit", None))
                return
            messages.put(("data", line))
    except Exception:
        messages.put(("eof", None))


def _pump_stdin(stream: Any, outgoing: queue.Queue[bytes | None]) -> None:
    try:
        while True:
            item = outgoing.get()
            if item is None:
                return
            stream.write(item + b"\n")
            stream.flush()
    except Exception:
        return


def _kill_process_group(proc: subprocess.Popen[bytes]) -> None:
    if os.name == "nt":
        try:
            proc.kill()
        except OSError:
            pass
        return
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except OSError:
        pass


class _StdioSession:
    def __init__(self, argv: list[str], env: dict[str, str], timeout_seconds: float) -> None:
        self._deadline = time.monotonic() + timeout_seconds
        self._next_id = 1
        self._outgoing: queue.Queue[bytes | None] = queue.Queue()
        self._incoming: queue.Queue[tuple[str, bytes | None]] = queue.Queue()
        self._closed = False
        try:
            self._proc = subprocess.Popen(
                argv,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                env=env,
                start_new_session=True,
                shell=False,
            )
        except Exception:
            raise _RunnerFailure() from None
        if self._proc.stdin is None or self._proc.stdout is None:
            _kill_process_group(self._proc)
            raise _RunnerFailure()
        self._writer = threading.Thread(
            target=_pump_stdin,
            args=(self._proc.stdin, self._outgoing),
            name="mcp-stdio-writer",
            daemon=True,
        )
        self._reader = threading.Thread(
            target=_pump_stdout,
            args=(self._proc.stdout, self._incoming),
            name="mcp-stdio-reader",
            daemon=True,
        )
        self._writer.start()
        self._reader.start()

    def _send(
        self, method: str, params: dict[str, Any], *, notification: bool = False
    ) -> int | None:
        message: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
        request_id: int | None = None
        if not notification:
            request_id = self._next_id
            self._next_id += 1
            message["id"] = request_id
        message["params"] = params
        try:
            payload = json.dumps(
                message, ensure_ascii=False, separators=(",", ":"), allow_nan=False
            ).encode("utf-8", errors="strict")
        except Exception:
            raise _RunnerFailure() from None
        self._outgoing.put(payload)
        return request_id

    def _receive(self, expected_id: int) -> Any:
        while True:
            remaining = self._deadline - time.monotonic()
            if remaining <= 0:
                raise _RunnerTimeout()
            try:
                kind, payload = self._incoming.get(timeout=remaining)
            except queue.Empty:
                raise _RunnerTimeout() from None
            if kind == "limit" or kind == "invalid":
                raise _RunnerFailure()
            if kind == "eof":
                raise _RunnerFailure()
            if kind != "data" or not isinstance(payload, bytes):
                raise _RunnerFailure()
            try:
                message = _strict_json_loads(payload)
            except Exception:
                raise _RunnerFailure() from None
            if not isinstance(message, dict) or message.get("jsonrpc") != "2.0":
                raise _RunnerFailure()
            if "id" not in message:
                if not isinstance(message.get("method"), str):
                    raise _RunnerFailure()
                continue
            if type(message.get("id")) is not int or message.get("id") != expected_id:
                raise _RunnerFailure()
            if "method" in message or "error" in message or "result" not in message:
                raise _RunnerFailure()
            return message["result"]

    def _request(self, method: str, params: dict[str, Any]) -> Any:
        request_id = self._send(method, params)
        if request_id is None:
            raise _RunnerFailure()
        return self._receive(request_id)

    def initialize(self) -> dict[str, Any]:
        result = self._request(
            "initialize",
            {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": "slipstream-mcp-stdio-runner", "version": "1.0.0"},
            },
        )
        if not isinstance(result, dict):
            raise _RunnerFailure()
        self._send("notifications/initialized", {}, notification=True)
        return result

    def list_tools(self, secrets: tuple[str, ...]) -> list[dict[str, Any]]:
        tools: list[dict[str, Any]] = []
        seen: set[str] = set()
        cursor: str | None = None
        for _page in range(_MAX_LIST_PAGES):
            params: dict[str, Any] = {} if cursor is None else {"cursor": cursor}
            result = self._request("tools/list", params)
            if not isinstance(result, dict) or not isinstance(result.get("tools"), list):
                raise _RunnerFailure()
            for item in result["tools"]:
                if len(tools) >= _MAX_TOOLS or not isinstance(item, dict):
                    raise _RunnerFailure()
                name = item.get("name")
                if (
                    not isinstance(name, str)
                    or _TOOL_NAME.fullmatch(name) is None
                    or name in seen
                    or _contains_secret(name, secrets)
                ):
                    raise _RunnerFailure()
                description = item.get("description", "")
                schema = item.get("inputSchema", {"type": "object"})
                if not isinstance(description, str) or not isinstance(schema, dict):
                    raise _RunnerFailure()
                try:
                    clean_schema = _clean_json(schema, secrets)
                    encoded_schema = json.dumps(
                        clean_schema, ensure_ascii=False, separators=(",", ":"), allow_nan=False
                    )
                    schema_size = len(encoded_schema.encode("utf-8", errors="strict"))
                except Exception:
                    raise _RunnerFailure() from None
                if schema_size > _MAX_TOOL_SCHEMA_BYTES:
                    raise _RunnerFailure()
                seen.add(name)
                tools.append(
                    {
                        "name": name,
                        "description": _clean_text(
                            description, secrets, _MAX_TOOL_DESCRIPTION_CHARS
                        ),
                        "input_schema": encoded_schema,
                    }
                )
            next_cursor = result.get("nextCursor")
            if next_cursor is None:
                break
            if (
                not isinstance(next_cursor, str)
                or len(next_cursor) > _MAX_CURSOR_CHARS
                or next_cursor == cursor
            ):
                raise _RunnerFailure()
            cursor = next_cursor
        else:
            raise _RunnerFailure()
        return tools

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        try:
            _kill_process_group(self._proc)
        finally:
            for stream in (self._proc.stdin, self._proc.stdout):
                if stream is not None:
                    try:
                        stream.close()
                    except Exception:
                        pass
            try:
                self._proc.wait(timeout=2.0)
            except Exception:
                pass
            try:
                self._outgoing.put_nowait(None)
            except Exception:
                pass
            self._reader.join(timeout=1.0)
            self._writer.join(timeout=0.2)


def _run_discover(target: _Target, timeout_seconds: float) -> dict[str, Any]:
    argv = _resolve_argv(target.command, target.args)
    child_env = _child_environment(target.env)
    secrets = _secret_values(target.env, target.non_sensitive_env)
    session = _StdioSession(argv, child_env, timeout_seconds)
    try:
        init = session.initialize()
        tools = session.list_tools(secrets)
        server_info = init.get("serverInfo") if isinstance(init.get("serverInfo"), dict) else {}
        server_name = _clean_text(str(server_info.get("name") or "mcp-upstream"), secrets, 128)
        protocol = _clean_text(str(init.get("protocolVersion") or PROTOCOL_VERSION), secrets, 32)
        payload: dict[str, Any] = {
            "protocol_version": protocol,
            "server_name": server_name,
            "tools": tools,
        }
        if _encoded_size(payload) > _MAX_RESPONSE_BYTES:
            raise _RunnerFailure()
        return payload
    except _RunnerFailure:
        raise
    except Exception:
        raise _RunnerFailure() from None
    finally:
        session.close()


def _run_invoke(target: _Target, timeout_seconds: float) -> dict[str, Any]:
    argv = _resolve_argv(target.command, target.args)
    child_env = _child_environment(target.env)
    secrets = _secret_values(target.env, target.non_sensitive_env)
    session = _StdioSession(argv, child_env, timeout_seconds)
    try:
        session.initialize()
        tools = session.list_tools(secrets)
        if target.name not in {tool["name"] for tool in tools}:
            raise _RunnerFailure()
        result = session._request(
            "tools/call", {"name": target.name, "arguments": target.arguments}
        )
        if not isinstance(result, dict):
            raise _RunnerFailure()
        is_error = result.get("isError", False)
        if not isinstance(is_error, bool):
            raise _RunnerFailure()
        if is_error:
            return _generic_tool_error()
        raw_content = result.get("content", [])
        if not isinstance(raw_content, list):
            raise _RunnerFailure()
        content = _clean_json(raw_content, secrets)
        structured = (
            _clean_json(result.get("structuredContent"), secrets)
            if "structuredContent" in result
            else None
        )
        payload: dict[str, Any] = {
            "is_error": False,
            "content": content,
            "structured_content": structured,
        }
        if _encoded_size(payload) > _MAX_RESPONSE_BYTES:
            raise _RunnerFailure()
        return payload
    except _RunnerFailure:
        raise
    except Exception:
        raise _RunnerFailure() from None
    finally:
        session.close()


def _bad_request(detail: str = _INVALID_REQUEST_DETAIL) -> HTTPException:
    return HTTPException(status_code=400, detail=detail)


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=401,
        detail=_UNAUTHORIZED_DETAIL,
        headers={"WWW-Authenticate": "Bearer"},
    )


async def _read_json_object(request: Request) -> dict[str, Any]:
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            declared_size = int(declared)
        except ValueError:
            raise _bad_request() from None
        if declared_size < 0:
            raise _bad_request()
        if declared_size > _MAX_REQUEST_BYTES:
            raise HTTPException(status_code=413, detail=_TOO_LARGE_DETAIL)
    chunks: list[bytes] = []
    total = 0
    try:
        async for chunk in request.stream():
            total += len(chunk)
            if total > _MAX_REQUEST_BYTES:
                raise HTTPException(status_code=413, detail=_TOO_LARGE_DETAIL)
            chunks.append(chunk)
    except HTTPException:
        raise
    except Exception:
        raise _bad_request() from None
    if total == 0:
        raise _bad_request()
    try:
        parsed = _strict_json_loads(b"".join(chunks))
    except Exception:
        raise _bad_request() from None
    if not isinstance(parsed, dict):
        raise _bad_request()
    return parsed


def create_app(
    *,
    service_token: str | None = None,
    timeout_seconds: float = _DEFAULT_OPERATION_SECONDS,
) -> FastAPI:
    """Build the standalone runner; a missing/weak token disables both POST routes."""
    if service_token is None:
        service_token = os.environ.get(SERVICE_TOKEN_ENV, "")
    configured_token = service_token if _strong_service_token(service_token) else ""
    operation_timeout = _bounded_timeout(timeout_seconds)
    app = FastAPI(
        title="slipstream-mcp-stdio-runner",
        version="0.1.0",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    app.state.service_token = configured_token
    app.state.operation_timeout_seconds = operation_timeout

    def require_service_token(request: Request) -> None:
        expected = getattr(request.app.state, "service_token", "")
        if not _strong_service_token(expected):
            raise HTTPException(status_code=503, detail=_DISABLED_DETAIL)
        authorization = request.headers.get("authorization")
        if not isinstance(authorization, str):
            raise _unauthorized()
        scheme, separator, supplied = authorization.partition(" ")
        if (
            scheme.lower() != "bearer"
            or not separator
            or not supplied
            or len(supplied) > 1024
            or any(ch.isspace() for ch in supplied)
        ):
            raise _unauthorized()
        supplied_digest = hashlib.sha256(supplied.encode("utf-8")).digest()
        expected_digest = hashlib.sha256(expected.encode("utf-8")).digest()
        if not compare_digest(supplied_digest, expected_digest):
            raise _unauthorized()

    @app.get("/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    async def _handle(request: Request, *, invoke: bool) -> JSONResponse:
        raw = await _read_json_object(request)
        try:
            target = _parse_target(raw, invoke=invoke)
        except _InvalidInput:
            raise _bad_request() from None
        worker = _run_invoke if invoke else _run_discover
        try:
            payload = await run_in_threadpool(worker, target, operation_timeout)
            return JSONResponse(payload)
        except _RunnerTimeout:
            return JSONResponse({"detail": _TIMEOUT_DETAIL}, status_code=504)
        except Exception:
            return JSONResponse({"detail": _FAILURE_DETAIL}, status_code=502)

    @app.post(ROUTE_PREFIX + "/discover", dependencies=[Depends(require_service_token)])
    async def discover(request: Request) -> JSONResponse:
        return await _handle(request, invoke=False)

    @app.post(ROUTE_PREFIX + "/invoke", dependencies=[Depends(require_service_token)])
    async def invoke(request: Request) -> JSONResponse:
        return await _handle(request, invoke=True)

    return app


__all__ = ["SERVICE_TOKEN_ENV", "create_app"]
