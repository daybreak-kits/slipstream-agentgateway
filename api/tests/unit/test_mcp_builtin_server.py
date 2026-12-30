"""Black-box stdio tests for the trusted built-in MCP server."""

from __future__ import annotations

import json
import os
import queue
import subprocess
import sys
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

_API_ROOT = Path(__file__).resolve().parents[2]
_SRC = _API_ROOT / "src"
_MISSING = object()
_PARSE_ERROR = -32700
_INVALID_REQUEST = -32600
_METHOD_NOT_FOUND = -32601
_INVALID_PARAMS = -32602
_SECRET_ENV = {
    "SLIPSTREAM_BUILTIN_MCP_TEST_SECRET": "builtin-mcp-env-canary-secret-5a7c",
    "OPENAI_API_KEY": "builtin-mcp-env-canary-openai-5a7c",
    "AWS_SECRET_ACCESS_KEY": "builtin-mcp-env-canary-aws-5a7c",
}
_SECRET_CANARY = next(iter(_SECRET_ENV.values()))


def _command() -> list[str]:
    return [sys.executable, "-m", "mcp_builtin_server"]


def _child_env() -> dict[str, str]:
    env = os.environ.copy()
    existing = env.get("PYTHONPATH")
    env["PYTHONPATH"] = f"{_SRC}{os.pathsep}{existing}" if existing else str(_SRC)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env.update(_SECRET_ENV)
    return env


def _assert_no_env_leak(stdout: str, stderr: str) -> None:
    for key, value in _SECRET_ENV.items():
        assert value not in stdout, f"stdout leaked environment variable {key}"
        assert value not in stderr, f"stderr leaked environment variable {key}"


def _parse_line(line: str) -> dict[str, Any]:
    assert line.endswith("\n"), "protocol frame must end with a newline"
    body = line[:-1]
    assert body and "\n" not in body and "\r" not in body
    payload: Any = json.loads(body)
    assert isinstance(payload, dict)
    assert payload.get("jsonrpc") == "2.0"
    assert "id" in payload
    assert ("result" in payload) != ("error" in payload)
    if "error" in payload:
        error = payload["error"]
        assert isinstance(error, dict) and set(error) == {"code", "message"}
        assert type(error["code"]) is int
        assert isinstance(error["message"], str) and error["message"]
    return payload


def _assert_result(response: dict[str, Any], expected_id: object, expected: object) -> None:
    assert set(response) == {"jsonrpc", "id", "result"}
    assert response["id"] == expected_id
    assert type(response["id"]) is type(expected_id)
    assert response["result"] == expected


def _assert_error(response: dict[str, Any], code: int, expected_id: object) -> None:
    assert set(response) == {"jsonrpc", "id", "error"}
    assert response["id"] == expected_id
    assert type(response["id"]) is type(expected_id)
    assert response["error"]["code"] == code
    assert type(response["error"]["code"]) is int


def _assert_tool_result(response: dict[str, Any], request_id: object, *, is_error: bool) -> str:
    assert set(response) == {"jsonrpc", "id", "result"}
    assert response["id"] == request_id
    assert type(response["id"]) is type(request_id)
    result = response["result"]
    assert isinstance(result, dict) and set(result) == {"content", "isError"}
    assert result["isError"] is is_error
    content = result["content"]
    assert isinstance(content, list) and len(content) == 1
    block = content[0]
    assert isinstance(block, dict) and set(block) == {"type", "text"}
    assert block["type"] == "text"
    assert isinstance(block["text"], str) and block["text"]
    return block["text"]


def _initialize(
    server: _Server,
    *,
    request_id: object = 1,
    protocol_version: object = "2025-03-26",
) -> dict[str, Any]:
    params: dict[str, Any] = {
        "capabilities": {},
        "clientInfo": {"name": "pytest", "version": "1.0"},
    }
    if protocol_version is not _MISSING:
        params["protocolVersion"] = protocol_version
    response = server.request(
        {"jsonrpc": "2.0", "id": request_id, "method": "initialize", "params": params}
    )
    _assert_result(
        response,
        request_id,
        {
            "protocolVersion": "2025-03-26",
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": "slipstream-builtin-mcp", "version": "1.0.0"},
        },
    )
    server.send({"jsonrpc": "2.0", "method": "notifications/initialized"})
    return response


def _call_tool(
    server: _Server, request_id: object, name: str, arguments: object = _MISSING
) -> dict[str, Any]:
    params: dict[str, Any] = {"name": name}
    if arguments is not _MISSING:
        params["arguments"] = arguments
    return server.request(
        {"jsonrpc": "2.0", "id": request_id, "method": "tools/call", "params": params}
    )


def _parse_batch(stdout: str) -> list[dict[str, Any]]:
    if not stdout:
        return []
    assert stdout.endswith("\n")
    return [_parse_line(line) for line in stdout.splitlines(keepends=True)]


def _run_text(payload: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        _command(),
        input=payload,
        cwd=str(_API_ROOT),
        env=_child_env(),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="strict",
        timeout=10,
        check=False,
    )


def _run_binary(payload: bytes) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(
        _command(),
        input=payload,
        cwd=str(_API_ROOT),
        env=_child_env(),
        capture_output=True,
        timeout=10,
        check=False,
    )


class _Server:
    def __init__(self) -> None:
        self.stdout = ""
        self.stderr = ""
        self.raw_stdout: list[str] = []
        self._stderr_chunks: list[str] = []
        self._lines: queue.Queue[str | None] = queue.Queue()
        self._proc = subprocess.Popen(
            _command(),
            cwd=str(_API_ROOT),
            env=_child_env(),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="strict",
            bufsize=1,
        )
        self._stdout_reader = threading.Thread(target=self._pump_stdout, daemon=True)
        self._stderr_reader = threading.Thread(target=self._pump_stderr, daemon=True)
        self._stdout_reader.start()
        self._stderr_reader.start()

    def _pump_stdout(self) -> None:
        stdout = self._proc.stdout
        if stdout is None:
            self._lines.put(None)
            return
        try:
            while True:
                line = stdout.readline()
                if not line:
                    break
                self.raw_stdout.append(line)
                self._lines.put(line)
        finally:
            self._lines.put(None)

    def _pump_stderr(self) -> None:
        stderr = self._proc.stderr
        if stderr is not None:
            self._stderr_chunks.append(stderr.read())

    def send_raw(self, text: str) -> None:
        stdin = self._proc.stdin
        if stdin is None:
            raise AssertionError("child stdin is unavailable")
        stdin.write(text + "\n")
        stdin.flush()

    def send(self, message: object) -> None:
        self.send_raw(json.dumps(message, ensure_ascii=False, separators=(",", ":")))

    def receive(self, timeout: float = 5.0) -> dict[str, Any]:
        try:
            line = self._lines.get(timeout=timeout)
        except queue.Empty:
            raise AssertionError("timed out waiting for an MCP response") from None
        if line is None:
            raise AssertionError("MCP server closed stdout before responding")
        return _parse_line(line)

    def request(self, message: object, timeout: float = 5.0) -> dict[str, Any]:
        self.send(message)
        return self.receive(timeout=timeout)

    def _close_streams(self) -> None:
        for stream in (self._proc.stdin, self._proc.stdout, self._proc.stderr):
            if stream is not None and not stream.closed:
                try:
                    stream.close()
                except OSError:
                    pass

    def _finish(self) -> None:
        try:
            stdin = self._proc.stdin
            if stdin is not None and not stdin.closed:
                try:
                    stdin.close()
                except OSError:
                    pass
            try:
                returncode = self._proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self._proc.kill()
                self._proc.wait(timeout=5)
                raise AssertionError("MCP server did not exit after stdin EOF") from None
            self._stdout_reader.join(timeout=5)
            self._stderr_reader.join(timeout=5)
            assert not self._stdout_reader.is_alive()
            assert not self._stderr_reader.is_alive()
            self.stdout = "".join(self.raw_stdout)
            self.stderr = "".join(self._stderr_chunks)
            leftover: list[str] = []
            while True:
                try:
                    item = self._lines.get_nowait()
                except queue.Empty:
                    break
                if item is not None:
                    leftover.append(item)
            _assert_no_env_leak(self.stdout, self.stderr)
            assert returncode == 0, f"MCP server exited with status {returncode}"
            assert not leftover, "MCP server wrote unexpected extra stdout lines"
            for line in self.raw_stdout:
                _parse_line(line)
        finally:
            self._close_streams()

    def _abort(self) -> None:
        try:
            stdin = self._proc.stdin
            if stdin is not None and not stdin.closed:
                try:
                    stdin.close()
                except OSError:
                    pass
            if self._proc.poll() is None:
                self._proc.kill()
            try:
                self._proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass
            self._stdout_reader.join(timeout=2)
            self._stderr_reader.join(timeout=2)
        finally:
            self._close_streams()

    def __enter__(self) -> _Server:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: object,
    ) -> bool:
        if exc_type is None:
            self._finish()
        else:
            self._abort()
        return False


def test_initialize_tools_list_and_notifications_over_real_stdio() -> None:
    with _Server() as server:
        initialized = _initialize(server, request_id=1)
        assert initialized == {
            "jsonrpc": "2.0",
            "id": 1,
            "result": {
                "protocolVersion": "2025-03-26",
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": "slipstream-builtin-mcp", "version": "1.0.0"},
            },
        }
        server.send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        server.send(
            {
                "jsonrpc": "2.0",
                "id": "ignored-initialized-id",
                "method": "notifications/initialized",
            }
        )
        ping = server.request({"jsonrpc": "2.0", "id": "ping-1", "method": "ping"})
        _assert_result(ping, "ping-1", {})
        listing = server.request({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
        assert set(listing) == {"jsonrpc", "id", "result"}
        assert listing["id"] == 2
        assert set(listing["result"]) == {"tools"}
        tools = listing["result"]["tools"]
        assert [tool["name"] for tool in tools] == ["get_current_time", "echo_message"]
        for tool in tools:
            assert isinstance(tool["description"], str) and tool["description"]
            schema = tool["inputSchema"]
            assert schema["type"] == "object"
            assert schema["additionalProperties"] is False
            assert isinstance(schema["properties"], dict)
        time_schema = tools[0]["inputSchema"]
        timezone_schema = time_schema["properties"]["timezone"]
        assert timezone_schema["type"] == "string"
        assert timezone_schema["default"] == "UTC"
        assert timezone_schema["minLength"] == 1
        assert timezone_schema["maxLength"] >= 1
        assert "timezone" not in time_schema.get("required", [])
        echo_schema = tools[1]["inputSchema"]
        message_schema = echo_schema["properties"]["message"]
        assert message_schema["type"] == "string"
        assert message_schema["minLength"] == 1
        assert message_schema["maxLength"] == 4096
        assert echo_schema["required"] == ["message"]
        assert len(server.raw_stdout) == 3
        for line in server.raw_stdout:
            assert line.endswith("\n")
            assert line.count("\n") == 1
            assert line.startswith("{")
    assert server.stderr == ""


def test_initialize_always_negotiates_the_fixed_protocol_version() -> None:
    expected = {
        "protocolVersion": "2025-03-26",
        "capabilities": {"tools": {"listChanged": False}},
        "serverInfo": {"name": "slipstream-builtin-mcp", "version": "1.0.0"},
    }
    with _Server() as server:
        for index, requested in enumerate(("2024-11-05", "2099-01-01", _MISSING)):
            params: dict[str, Any] = {
                "capabilities": {},
                "clientInfo": {"name": "pytest", "version": "1.0"},
            }
            if requested is not _MISSING:
                params["protocolVersion"] = requested
            request_id = f"init-{index}"
            response = server.request(
                {"jsonrpc": "2.0", "id": request_id, "method": "initialize", "params": params}
            )
            _assert_result(response, request_id, expected)
        _initialize(server, request_id="init-supported")
        ping = server.request({"jsonrpc": "2.0", "id": "after-negotiation", "method": "ping"})
        _assert_result(ping, "after-negotiation", {})
    assert server.stderr == ""


def test_builtin_tools_return_structured_deterministic_results() -> None:
    with _Server() as server:
        _initialize(server)
        before = datetime.now(UTC)
        utc_text = _assert_tool_result(
            _call_tool(server, "utc", "get_current_time"), "utc", is_error=False
        )
        after = datetime.now(UTC)
        utc_value = datetime.fromisoformat(utc_text)
        assert utc_value.tzinfo is not None
        assert utc_value.utcoffset() == timedelta(0)
        assert utc_text == utc_value.isoformat()
        tolerance = timedelta(seconds=2)
        assert before - tolerance <= utc_value.astimezone(UTC) <= after + tolerance
        shanghai_text = _assert_tool_result(
            _call_tool(server, "shanghai", "get_current_time", {"timezone": "Asia/Shanghai"}),
            "shanghai",
            is_error=False,
        )
        shanghai_value = datetime.fromisoformat(shanghai_text)
        assert shanghai_value.tzinfo is not None
        assert shanghai_value.utcoffset() == timedelta(hours=8)
        assert shanghai_text == shanghai_value.isoformat()
        explicit_utc_text = _assert_tool_result(
            _call_tool(server, "explicit-utc", "get_current_time", {"timezone": "UTC"}),
            "explicit-utc",
            is_error=False,
        )
        explicit_utc = datetime.fromisoformat(explicit_utc_text)
        assert explicit_utc.tzinfo is not None
        assert explicit_utc.utcoffset() == timedelta(0)
        messages = [
            "plain text",
            'line one\nline two\t"quoted" \\ slash',
            "你好，MCP 😀",
            "x" * 4096,
            "😀" * 4096,
        ]
        for index, message in enumerate(messages):
            request_id = f"echo-{index}"
            reply = _call_tool(server, request_id, "echo_message", {"message": message})
            echoed = _assert_tool_result(reply, request_id, is_error=False)
            assert echoed == message
        assert len(server.raw_stdout) == 1 + 3 + len(messages)
    assert server.stderr == ""


def test_invalid_tool_inputs_return_is_error_results_and_server_keeps_serving() -> None:
    cases: list[tuple[object, str, object]] = [
        ("bad-mars", "get_current_time", {"timezone": "Mars/Olympus_Mons"}),
        ("bad-parent", "get_current_time", {"timezone": "../../etc/passwd"}),
        ("bad-empty-tz", "get_current_time", {"timezone": ""}),
        ("bad-nul-tz", "get_current_time", {"timezone": "UTC\x00"}),
        ("bad-tz-canary", "get_current_time", {"timezone": f"Invalid/{_SECRET_CANARY}"}),
        ("bad-tz-type", "get_current_time", {"timezone": 123}),
        ("bad-tz-null", "get_current_time", {"timezone": None}),
        ("bad-extra-time", "get_current_time", {"timezone": "UTC", "extra": "x"}),
        ("echo-no-args", "echo_message", _MISSING),
        ("echo-empty-args", "echo_message", {}),
        ("echo-missing", "echo_message", {"other": "hello"}),
        ("echo-empty", "echo_message", {"message": ""}),
        ("echo-too-long", "echo_message", {"message": "x" * 4097}),
        ("echo-number", "echo_message", {"message": 123}),
        ("echo-list", "echo_message", {"message": ["hello"]}),
        ("echo-dict", "echo_message", {"message": {"text": "hello"}}),
        ("echo-null", "echo_message", {"message": None}),
        ("echo-bool", "echo_message", {"message": True}),
        ("echo-extra", "echo_message", {"message": "ok", "extra": "x"}),
        ("unknown-tool", f"{_SECRET_CANARY}-tool", {}),
        ("unknown-empty", "", {}),
    ]
    with _Server() as server:
        _initialize(server)
        for request_id, name, arguments in cases:
            reply = _call_tool(server, request_id, name, arguments)
            text = _assert_tool_result(reply, request_id, is_error=True)
            assert text
            assert _SECRET_CANARY not in json.dumps(reply)
        echoed = _assert_tool_result(
            _call_tool(server, "recovered-echo", "echo_message", {"message": "still alive"}),
            "recovered-echo",
            is_error=False,
        )
        assert echoed == "still alive"
        ping = server.request({"jsonrpc": "2.0", "id": "after-tool-errors", "method": "ping"})
        _assert_result(ping, "after-tool-errors", {})
    assert server.stderr == ""


def test_jsonrpc_errors_preserve_valid_ids_and_connection_survives() -> None:
    with _Server() as server:
        _initialize(server)
        for request_id in ("text-id", 0, -7, 1.25, None):
            reply = server.request({"jsonrpc": "2.0", "id": request_id, "method": "ping"})
            _assert_result(reply, request_id, {})
        server.send({"jsonrpc": "2.0", "method": "notifications/unknown"})
        ping = server.request({"jsonrpc": "2.0", "id": "after-notify", "method": "ping"})
        _assert_result(ping, "after-notify", {})
        unknown = server.request(
            {"jsonrpc": "2.0", "id": "unknown-method", "method": f"unknown/{_SECRET_CANARY}"}
        )
        _assert_error(unknown, _METHOD_NOT_FOUND, "unknown-method")
        for raw in ("{not-json", '{"jsonrpc":"2.0","id":1,"method":"ping",}', "", "   "):
            server.send_raw(raw)
            _assert_error(server.receive(), _PARSE_ERROR, None)
        server.send_raw('{"jsonrpc":"2.0","id":1e999,"method":"ping"}')
        _assert_error(server.receive(), _INVALID_REQUEST, None)
        for raw in (
            "[]",
            '[{"jsonrpc":"2.0","id":1,"method":"ping"}]',
            "123",
            '"text"',
            "null",
            "true",
        ):
            server.send_raw(raw)
            _assert_error(server.receive(), _INVALID_REQUEST, None)
        invalid_requests: list[tuple[dict[str, Any], object]] = [
            ({"id": 30, "method": "ping"}, 30),
            ({"jsonrpc": "1.0", "id": 31, "method": "ping"}, 31),
            ({"jsonrpc": "2.0", "id": True, "method": "ping"}, None),
            ({"jsonrpc": "2.0", "id": [], "method": "ping"}, None),
            ({"jsonrpc": "2.0", "id": {}, "method": "ping"}, None),
            ({"jsonrpc": "2.0", "id": 32, "method": 123}, 32),
            ({"jsonrpc": "2.0", "method": 123}, None),
            ({"jsonrpc": "2.0"}, None),
            ({"jsonrpc": "2.0", "id": 33}, 33),
        ]
        for message, expected_id in invalid_requests:
            server.send(message)
            _assert_error(server.receive(), _INVALID_REQUEST, expected_id)
        invalid_params: list[tuple[dict[str, Any], object]] = [
            ({"jsonrpc": "2.0", "id": 40, "method": "tools/call"}, 40),
            ({"jsonrpc": "2.0", "id": 41, "method": "tools/call", "params": []}, 41),
            ({"jsonrpc": "2.0", "id": 42, "method": "tools/call", "params": {}}, 42),
            (
                {"jsonrpc": "2.0", "id": 43, "method": "tools/call", "params": {"name": 7}},
                43,
            ),
            (
                {
                    "jsonrpc": "2.0",
                    "id": 44,
                    "method": "tools/call",
                    "params": {"name": "echo_message", "arguments": []},
                },
                44,
            ),
            ({"jsonrpc": "2.0", "id": 45, "method": "tools/list", "params": []}, 45),
            ({"jsonrpc": "2.0", "id": 46, "method": "ping", "params": "bad"}, 46),
            ({"jsonrpc": "2.0", "id": 47, "method": "initialize", "params": []}, 47),
        ]
        for message, expected_id in invalid_params:
            server.send(message)
            _assert_error(server.receive(), _INVALID_PARAMS, expected_id)
        final_ping = server.request({"jsonrpc": "2.0", "id": "after-errors", "method": "ping"})
        _assert_result(final_ping, "after-errors", {})
    assert server.stderr == ""


def test_oversized_and_deeply_nested_lines_do_not_crash_the_server() -> None:
    with _Server() as server:
        _initialize(server)
        oversized = (
            '{"jsonrpc":"2.0","id":"too-big","method":"ping","padding":"'
            + "x" * (1024 * 1024)
            + '"}'
        )
        server.send_raw(oversized)
        server.send_raw('{"jsonrpc":"2.0","id":"after-oversized","method":"ping"}')
        _assert_error(server.receive(), _PARSE_ERROR, None)
        _assert_result(server.receive(), "after-oversized", {})
        server.send_raw("[" * 5000 + "0" + "]" * 5000)
        _assert_error(server.receive(), _PARSE_ERROR, None)
        deep_request = (
            '{"jsonrpc":"2.0","id":700,"method":"ping","params":'
            + '{"a":' * 2000
            + "1"
            + "}" * 2000
            + "}"
        )
        server.send_raw(deep_request)
        # A deeply nested object payload is still valid JSON; ping must handle it without
        # walking the nested value or letting it terminate the server.
        _assert_result(server.receive(), 700, {})
        alive = server.request({"jsonrpc": "2.0", "id": "still-alive", "method": "ping"})
        _assert_result(alive, "still-alive", {})
    assert server.stderr == ""


def test_invalid_utf8_and_nonstandard_json_return_parse_errors() -> None:
    payload = (
        b"\xff\xfe\n"
        + b'{"jsonrpc":"2.0","id":"nan","method":"ping","params":NaN}\n'
        + b'{"jsonrpc":"2.0","id":"ok","method":"ping"}\n'
    )
    completed = _run_binary(payload)
    assert completed.returncode == 0
    stdout = completed.stdout.decode("utf-8")
    stderr = completed.stderr.decode("utf-8")
    _assert_no_env_leak(stdout, stderr)
    assert stderr == ""
    responses = _parse_batch(stdout)
    assert len(responses) == 3
    _assert_error(responses[0], _PARSE_ERROR, None)
    _assert_error(responses[1], _PARSE_ERROR, None)
    _assert_result(responses[2], "ok", {})


def test_eof_exits_cleanly_without_output_or_with_unterminated_request() -> None:
    empty = _run_text("")
    assert empty.returncode == 0
    assert empty.stdout == ""
    assert empty.stderr == ""
    _assert_no_env_leak(empty.stdout, empty.stderr)
    pending = _run_text('{"jsonrpc":"2.0","id":"eof","method":"ping"}')
    assert pending.returncode == 0
    assert pending.stderr == ""
    _assert_no_env_leak(pending.stdout, pending.stderr)
    responses = _parse_batch(pending.stdout)
    assert len(responses) == 1
    _assert_result(responses[0], "eof", {})
