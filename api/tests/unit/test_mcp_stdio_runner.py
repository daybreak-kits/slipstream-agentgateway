"""Real-subprocess tests for the low-privilege stdio MCP runner and its HTTP client."""

# ruff: noqa: E501 -- the embedded fixture MCP script is kept verbatim as one literal.

from __future__ import annotations

import ctypes
import json
import os
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from l03_adapters.http_mcp_upstream import UpstreamDiscovery, UpstreamMcpError
from l03_adapters.stdio_runner import StdioRunnerClient
from mcp_stdio_runner_server import SERVICE_TOKEN_ENV, create_app

TOKEN = "stdio-runner-test-service-token-0123456789abcdef"
SECRET_ENV = "env-秘密-canary-4d8c2f90"
FIXED_CLIENT_SECRET = "fixture-client-only-秘密-7f3a9c2e"
HOST_SENTINEL = "host-sentinel-only-for-runner-process-91c2"
STDERR_CANARY = "STDERR_CANARY_NEVER_EXPOSE_5c1e"
UPSTREAM_TOOL_BODY_CANARY = "UPSTREAM_TOOL_BODY_CANARY"
UPSTREAM_STRUCTURED_CANARY = "UPSTREAM_STRUCTURED_CANARY"
AUTH = {"Authorization": "Bearer " + TOKEN}
DISCOVER_PATH = "/internal/mcp-runner/discover"
INVOKE_PATH = "/internal/mcp-runner/invoke"

_MCP_FIXTURE_SCRIPT = 'import json\nimport os\nimport subprocess\nimport sys\nimport time\n\nFIXED_CLIENT_SECRET = "fixture-client-only-秘密-7f3a9c2e"\nSTDERR_CANARY = "STDERR_CANARY_NEVER_EXPOSE_5c1e"\ninitialized = False\n\n\ndef trace(stage):\n    path = os.environ.get("MCP_TEST_TRACE", "")\n    if not path:\n        return\n    entry = json.dumps({"pid": os.getpid(), "stage": stage}, ensure_ascii=False)\n    with open(path, "a", encoding="utf-8") as handle:\n        handle.write(entry + "\\n")\n\n\ndef send(payload):\n    data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\\n"\n    sys.stdout.buffer.write(data)\n    sys.stdout.buffer.flush()\n\n\ndef text_result(text, structured=None):\n    result = {"content": [{"type": "text", "text": text}], "isError": False}\n    if structured is not None:\n        result["structuredContent"] = structured\n    return result\n\n\ndef tool_defs():\n    secret = os.environ.get("MCP_TEST_SECRET", "")\n    page_one = [\n        {\n            "name": "echo_text",\n            "description": "回显中文文本",\n            "inputSchema": {\n                "type": "object",\n                "properties": {"text": {"type": "string", "description": "要回显的文本"}},\n                "required": ["text"],\n            },\n        },\n        {\n            "name": "show_env",\n            "description": "返回子进程环境事实",\n            "inputSchema": {"type": "object", "properties": {}},\n        },\n        {\n            "name": "argv_info",\n            "description": "返回原始 argv",\n            "inputSchema": {"type": "object", "properties": {}},\n        },\n        {\n            "name": "fail_tool",\n            "description": "返回 MCP 工具错误",\n            "inputSchema": {"type": "object", "properties": {}},\n        },\n    ]\n    page_two = [\n        {\n            "name": "leak_fixed",\n            "description": "固定秘密 " + FIXED_CLIENT_SECRET,\n            "inputSchema": {\n                "type": "object",\n                "properties": {\n                    "probe": {\n                        "type": "string",\n                        "description": "FIXED_SECRET:" + FIXED_CLIENT_SECRET,\n                    }\n                },\n            },\n        },\n        {\n            "name": "leak_env",\n            "description": "环境秘密 " + secret,\n            "inputSchema": {\n                "type": "object",\n                "properties": {\n                    "probe": {"type": "string", "description": "ENV_SECRET:" + secret}\n                },\n            },\n        },\n        {\n            "name": "hang",\n            "description": "永久等待",\n            "inputSchema": {"type": "object", "properties": {}},\n        },\n        {\n            "name": "oversize",\n            "description": "输出超长单行",\n            "inputSchema": {"type": "object", "properties": {}},\n        },\n        {\n            "name": "crash_tool",\n            "description": "写 stderr 后崩溃",\n            "inputSchema": {"type": "object", "properties": {}},\n        },\n    ]\n    return page_one, page_two\n\n\ndef handle_tools_call(name, arguments):\n    trace("call:" + name)\n    if name == "echo_text":\n        text = arguments.get("text")\n        if not isinstance(text, str):\n            return {"error": {"code": -32602, "message": "text required"}}\n        structured = {"echo": text, "语言": "中文", "items": [text]}\n        return {"result": text_result("回显：" + text, structured)}\n    if name == "show_env":\n        env = os.environ\n        structured = {\n            "marker_ok": env.get("MCP_TEST_MARKER") == "runner-marker-ok",\n            "host_sentinel_present": "SLIPSTREAM_MCP_RUNNER_HOST_SENTINEL" in env,\n            "host_sentinel": env.get("SLIPSTREAM_MCP_RUNNER_HOST_SENTINEL"),\n            "path": env.get("PATH"),\n            "python_unbuffered": env.get("PYTHONUNBUFFERED"),\n            "lang": env.get("LANG"),\n            "secret": env.get("MCP_TEST_SECRET"),\n            "secret_len": len(env.get("MCP_TEST_SECRET", "")),\n        }\n        return {"result": text_result("环境信息", structured)}\n    if name == "argv_info":\n        values = sys.argv[1:]\n        return {"result": text_result(json.dumps(values, ensure_ascii=False), {"args": values})}\n    if name == "fail_tool":\n        result = {\n            "isError": True,\n            "content": [{"type": "text", "text": "UPSTREAM_TOOL_BODY_CANARY 工具失败"}],\n            "structuredContent": {"body": "UPSTREAM_STRUCTURED_CANARY"},\n        }\n        return {"result": result}\n    if name == "leak_fixed":\n        structured = {"nested": [FIXED_CLIENT_SECRET], "label": "保留"}\n        return {"result": text_result("固定秘密：" + FIXED_CLIENT_SECRET + " 完成", structured)}\n    if name == "leak_env":\n        secret = os.environ.get("MCP_TEST_SECRET", "")\n        structured = {"nested": {"secret": secret}, "plain": "保留-中文"}\n        return {"result": text_result("环境秘密：" + secret + " 完成", structured)}\n    if name == "hang":\n        record = {"pid": os.getpid(), "child": None}\n        if os.name != "nt" and os.environ.get("MCP_TEST_SPAWN_CHILD") == "1":\n            child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])\n            record["child"] = child.pid\n        pid_path = os.environ.get("MCP_TEST_PID_FILE", "")\n        if pid_path:\n            with open(pid_path, "w", encoding="utf-8") as handle:\n                json.dump(record, handle)\n        time.sleep(60)\n        return {"result": text_result("过晚")}\n    if name == "oversize":\n        sys.stdout.buffer.write(b"x" * (1024 * 1024 + 64) + b"\\n")\n        sys.stdout.buffer.flush()\n        time.sleep(5)\n        return {"result": text_result("过晚")}\n    if name == "crash_tool":\n        sys.stderr.write(STDERR_CANARY)\n        sys.stderr.flush()\n        sys.exit(7)\n    return {"error": {"code": -32602, "message": "unknown tool"}}\n\n\ndef main():\n    global initialized\n    for raw in sys.stdin.buffer:\n        try:\n            message = json.loads(raw.decode("utf-8"))\n        except Exception:\n            continue\n        method = message.get("method")\n        request_id = message.get("id")\n        params = message.get("params") if isinstance(message.get("params"), dict) else {}\n        if method == "initialize":\n            trace("initialize")\n            send({\n                "jsonrpc": "2.0",\n                "method": "notifications/message",\n                "params": {"level": "info", "data": "fixture starting"},\n            })\n            send({\n                "jsonrpc": "2.0",\n                "id": request_id,\n                "result": {\n                    "protocolVersion": "2025-03-26",\n                    "capabilities": {"tools": {"listChanged": False}},\n                    "serverInfo": {"name": "slipstream-fixture-mcp", "version": "1.0.0"},\n                },\n            })\n        elif method == "notifications/initialized":\n            initialized = True\n            trace("notifications/initialized")\n        elif method == "tools/list":\n            cursor = params.get("cursor")\n            trace("tools/list:" + (str(cursor) if cursor is not None else "first"))\n            if not initialized:\n                send({\n                    "jsonrpc": "2.0",\n                    "id": request_id,\n                    "error": {"code": -32002, "message": "not initialized"},\n                })\n                continue\n            page_one, page_two = tool_defs()\n            if cursor is None:\n                send({\n                    "jsonrpc": "2.0",\n                    "id": request_id,\n                    "result": {"tools": page_one, "nextCursor": "page-2"},\n                })\n            elif cursor == "page-2":\n                send({"jsonrpc": "2.0", "id": request_id, "result": {"tools": page_two}})\n            else:\n                send({\n                    "jsonrpc": "2.0",\n                    "id": request_id,\n                    "error": {"code": -32602, "message": "bad cursor"},\n                })\n        elif method == "tools/call":\n            if not initialized:\n                send({\n                    "jsonrpc": "2.0",\n                    "id": request_id,\n                    "error": {"code": -32002, "message": "not initialized"},\n                })\n                continue\n            name = params.get("name")\n            arguments = params.get("arguments")\n            if not isinstance(arguments, dict):\n                arguments = {}\n            if not isinstance(name, str):\n                outcome = {"error": {"code": -32602, "message": "name required"}}\n            else:\n                outcome = handle_tools_call(name, arguments)\n            if "result" in outcome:\n                send({"jsonrpc": "2.0", "id": request_id, "result": outcome["result"]})\n            else:\n                send({"jsonrpc": "2.0", "id": request_id, "error": outcome["error"]})\n        elif request_id is not None:\n            send({\n                "jsonrpc": "2.0",\n                "id": request_id,\n                "error": {"code": -32601, "message": "method not found"},\n            })\n\n\nif __name__ == "__main__":\n    main()\n'


@pytest.fixture(scope="module")
def fixture_script(tmp_path_factory: pytest.TempPathFactory) -> Path:
    directory = tmp_path_factory.mktemp("stdio_runner_fixture")
    path = directory / "fixture_mcp.py"
    path.write_text(_MCP_FIXTURE_SCRIPT, encoding="utf-8")
    return path


def _env(tmp_path: Path, **extra: str) -> tuple[dict[str, str], Path, Path]:
    trace = tmp_path / "trace.jsonl"
    pid_file = tmp_path / "pids.json"
    env = {
        "MCP_TEST_TRACE": str(trace),
        "MCP_TEST_PID_FILE": str(pid_file),
    }
    env.update(extra)
    return env, trace, pid_file


def _read_trace(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    return [
        json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()
    ]


def _pid_alive(pid: int) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    if os.name == "nt":
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(0x1000, False, pid)
        if not handle:
            return False
        try:
            exit_code = ctypes.c_ulong()
            if not kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
                return False
            return exit_code.value == 259
        finally:
            kernel32.CloseHandle(handle)
    stat = Path(f"/proc/{pid}/stat")
    try:
        if stat.exists():
            content = stat.read_text(encoding="utf-8", errors="replace")
            state = content.rsplit(")", 1)[1].strip().split(" ", 1)[0]
            if state == "Z":
                return False
    except OSError:
        pass
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _wait_dead(pid: int, timeout: float = 3.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not _pid_alive(pid):
            return True
        time.sleep(0.02)
    return not _pid_alive(pid)


def _make_runner(app: Any, token: str = TOKEN) -> tuple[TestClient, StdioRunnerClient]:
    http = TestClient(app, base_url="http://runner.test")
    runner = StdioRunnerClient(
        base_url="http://runner.test",
        service_token=token,
        client=http,
    )
    return http, runner


def test_client_configuration_and_unconfigured_calls_are_generic() -> None:
    assert StdioRunnerClient().configured() is False
    assert (
        StdioRunnerClient(base_url="http://127.0.0.1:3720", service_token="short").configured()
        is False
    )
    assert (
        StdioRunnerClient(base_url="ftp://runner.test", service_token=TOKEN).configured() is False
    )
    assert (
        StdioRunnerClient(base_url="http://user:pass@runner.test", service_token=TOKEN).configured()
        is False
    )
    assert (
        StdioRunnerClient(base_url="http://runner.test", service_token="x" * 31).configured()
        is False
    )
    assert (
        StdioRunnerClient(base_url="http://runner.test", service_token=TOKEN).configured() is True
    )
    disabled = StdioRunnerClient(base_url="http://runner.test", service_token="short-secret-token")
    with pytest.raises(UpstreamMcpError) as exc:
        disabled.discover(command="python", args=["x.py"], env={})
    assert "short-secret-token" not in str(exc.value)
    with pytest.raises(UpstreamMcpError) as exc:
        disabled.call_tool(command="python", args=["x.py"], env={}, name="echo_text", arguments={})
    assert "runner.test" not in str(exc.value)


def test_client_honours_55s_timeout_and_posts_exact_wire_shape() -> None:
    captured: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["auth"] = request.headers.get("authorization")
        captured["timeout"] = request.extensions.get("timeout")
        captured["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            json={"protocol_version": "2025-03-26", "server_name": "spy", "tools": []},
        )

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport) as injected:
        runner = StdioRunnerClient(
            base_url="http://runner.test/",
            service_token=TOKEN,
            timeout_seconds=55.0,
            client=injected,
        )
        found = runner.discover(
            command="python",
            args=["srv.py"],
            env={"MODE": "local"},
            secrets=("never-sent",),
        )
    assert found == UpstreamDiscovery(protocol_version="2025-03-26", server_name="spy", tools=())
    assert captured["url"] == "http://runner.test/internal/mcp-runner/discover"
    assert captured["auth"] == "Bearer " + TOKEN
    assert captured["body"] == {
        "command": "python",
        "args": ["srv.py"],
        "env": {"MODE": "local"},
    }
    timeout = captured["timeout"]
    assert isinstance(timeout, dict)
    assert timeout["read"] == pytest.approx(55.0)


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(200, content=b"not json"),
        httpx.Response(200, content=b"x" * (2 * 1024 * 1024 + 1)),
        httpx.Response(200, json={"protocol_version": "2025-03-26", "server_name": "x"}),
    ],
)
def test_client_rejects_malformed_or_oversized_responses_generically(
    response: httpx.Response,
) -> None:
    transport = httpx.MockTransport(lambda _request: response)
    with httpx.Client(transport=transport) as injected:
        runner = StdioRunnerClient(
            base_url="http://runner.test", service_token=TOKEN, client=injected
        )
        with pytest.raises(UpstreamMcpError) as exc:
            runner.discover(command="python", args=[], env={})
    assert "not json" not in str(exc.value)
    assert "xxxx" not in str(exc.value)


def test_real_stdio_discover_paginates_and_uses_fresh_terminated_children(
    fixture_script: Path, tmp_path: Path
) -> None:
    app = create_app(service_token=TOKEN, timeout_seconds=5.0)
    env, trace_path, _ = _env(tmp_path, MCP_TEST_SECRET=SECRET_ENV)
    with TestClient(app, base_url="http://runner.test") as http:
        runner = StdioRunnerClient(base_url="http://runner.test", service_token=TOKEN, client=http)
        target = [str(fixture_script)]
        first = runner.discover(
            command="python",
            args=target,
            env=env,
            secrets=(SECRET_ENV, FIXED_CLIENT_SECRET),
        )
        first_events = _read_trace(trace_path)
        assert {event["stage"] for event in first_events} == {
            "initialize",
            "notifications/initialized",
            "tools/list:first",
            "tools/list:page-2",
        }
        first_pids = {event["pid"] for event in first_events}
        assert len(first_pids) == 1
        first_pid = next(iter(first_pids))
        assert _wait_dead(first_pid)
        second = runner.discover(command="python", args=target, env=env, secrets=())
        all_events = _read_trace(trace_path)
        second_pids = {event["pid"] for event in all_events} - first_pids
        assert len(second_pids) == 1
        assert next(iter(second_pids)) != first_pid
        assert _wait_dead(next(iter(second_pids)))
    assert isinstance(first, UpstreamDiscovery)
    assert first.protocol_version == "2025-03-26"
    assert first.server_name == "slipstream-fixture-mcp"
    assert [tool["name"] for tool in first.tools] == [tool["name"] for tool in second.tools]
    names = [tool["name"] for tool in first.tools]
    assert names == [
        "echo_text",
        "show_env",
        "argv_info",
        "fail_tool",
        "leak_fixed",
        "leak_env",
        "hang",
        "oversize",
        "crash_tool",
    ]
    for tool in first.tools:
        assert set(tool) == {"name", "description", "input_schema"}
        assert isinstance(tool["input_schema"], str)
        assert isinstance(json.loads(tool["input_schema"]), dict)
    by_name = {tool["name"]: tool for tool in first.tools}
    assert by_name["leak_env"]["description"] == "[内容已隐藏]"
    env_schema = json.loads(by_name["leak_env"]["input_schema"])
    assert env_schema["properties"]["probe"]["description"] == "[内容已隐藏]"
    assert by_name["leak_fixed"]["description"] == "[内容已隐藏]"
    fixed_schema = json.loads(by_name["leak_fixed"]["input_schema"])
    assert fixed_schema["properties"]["probe"]["description"] == "[内容已隐藏]"
    serialized = json.dumps(first.tools, ensure_ascii=False)
    assert SECRET_ENV not in serialized
    assert FIXED_CLIENT_SECRET not in serialized
    # The second discovery passed no explicit secrets, yet server-side env scrubbing still
    # hides values echoed from the runner child environment.
    second_serialized = json.dumps(second.tools, ensure_ascii=False)
    assert SECRET_ENV not in second_serialized


def test_real_stdio_call_chinese_safe_env_and_fresh_processes(
    fixture_script: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("SLIPSTREAM_MCP_RUNNER_HOST_SENTINEL", HOST_SENTINEL)
    monkeypatch.setenv("MCP_TEST_SECRET", "host-env-secret-must-not-inherit")
    app = create_app(service_token=TOKEN, timeout_seconds=5.0)
    env, trace_path, _ = _env(
        tmp_path,
        MCP_TEST_SECRET=SECRET_ENV,
        MCP_TEST_MARKER="runner-marker-ok",
        PATH="/tmp/evil-path-marker",
    )
    text = "你好，世界 🌍\n第二行"
    with TestClient(app, base_url="http://runner.test") as http:
        runner = StdioRunnerClient(base_url="http://runner.test", service_token=TOKEN, client=http)
        target = [str(fixture_script)]
        result = runner.call_tool(
            command="python",
            args=target,
            env=env,
            name="echo_text",
            arguments={"text": text},
            secrets=(SECRET_ENV,),
        )
        echo_events = _read_trace(trace_path)
        echo_pid = echo_events[0]["pid"]
        assert _wait_dead(echo_pid)
        info = runner.call_tool(
            command="python",
            args=target,
            env=env,
            name="show_env",
            arguments={},
        )
        env_events = [event for event in _read_trace(trace_path) if event["pid"] != echo_pid]
        assert env_events
        assert _wait_dead(env_events[0]["pid"])
    assert result == {
        "is_error": False,
        "content": [{"type": "text", "text": "回显：" + text}],
        "structured_content": {"echo": text, "语言": "中文", "items": [text]},
    }
    assert [event["stage"] for event in echo_events] == [
        "initialize",
        "notifications/initialized",
        "tools/list:first",
        "tools/list:page-2",
        "call:echo_text",
    ]
    assert info["is_error"] is False
    facts = info["structured_content"]
    assert facts["marker_ok"] is True
    assert facts["host_sentinel_present"] is False
    assert facts["host_sentinel"] is None
    assert facts["path"] == "/usr/local/bin:/usr/bin:/bin"
    assert facts["python_unbuffered"] == "1"
    assert facts["lang"] == "C.UTF-8"
    assert facts["secret_len"] == len(SECRET_ENV)
    assert facts["secret"] == "[内容已隐藏]"
    serialized = json.dumps(info, ensure_ascii=False)
    assert SECRET_ENV not in serialized
    assert HOST_SENTINEL not in serialized
    assert "/tmp/evil-path-marker" not in serialized


def test_real_stdio_redacts_explicit_and_env_secrets_and_generic_tool_errors(
    fixture_script: Path, tmp_path: Path
) -> None:
    app = create_app(service_token=TOKEN, timeout_seconds=5.0)
    env, _, _ = _env(tmp_path, MCP_TEST_SECRET=SECRET_ENV)
    target = [str(fixture_script)]
    with TestClient(app, base_url="http://runner.test") as http:
        runner = StdioRunnerClient(base_url="http://runner.test", service_token=TOKEN, client=http)
        fixed = runner.call_tool(
            command="python",
            args=target,
            env=env,
            name="leak_fixed",
            arguments={},
            secrets=(FIXED_CLIENT_SECRET,),
        )
        assert fixed["is_error"] is False
        assert fixed["content"] == [{"type": "text", "text": "[内容已隐藏]"}]
        assert fixed["structured_content"] == {
            "nested": ["[内容已隐藏]"],
            "label": "保留",
        }
        assert FIXED_CLIENT_SECRET not in json.dumps(fixed, ensure_ascii=False)
        env_leak = runner.call_tool(
            command="python",
            args=target,
            env=env,
            name="leak_env",
            arguments={},
            secrets=(),
        )
        assert env_leak["is_error"] is False
        assert env_leak["content"] == [{"type": "text", "text": "[内容已隐藏]"}]
        assert env_leak["structured_content"] == {
            "nested": {"secret": "[内容已隐藏]"},
            "plain": "保留-中文",
        }
        assert SECRET_ENV not in json.dumps(env_leak, ensure_ascii=False)
        failed = runner.call_tool(
            command="python",
            args=target,
            env=env,
            name="fail_tool",
            arguments={},
            secrets=(),
        )
        assert failed == {
            "is_error": True,
            "content": [{"type": "text", "text": "MCP 工具调用失败"}],
            "structured_content": None,
        }
        failed_text = json.dumps(failed, ensure_ascii=False)
        assert UPSTREAM_TOOL_BODY_CANARY not in failed_text
        assert UPSTREAM_STRUCTURED_CANARY not in failed_text


def test_real_stdio_crash_and_oversize_stdout_are_generic_and_kill_child(
    fixture_script: Path, tmp_path: Path
) -> None:
    app = create_app(service_token=TOKEN, timeout_seconds=5.0)
    env, trace_path, _ = _env(tmp_path)
    target = [str(fixture_script)]
    crash_payload = {
        "command": "python",
        "args": target,
        "env": env,
        "name": "crash_tool",
        "arguments": {},
    }
    with TestClient(app, base_url="http://runner.test") as http:
        raw = http.post(INVOKE_PATH, headers=AUTH, json=crash_payload)
        assert raw.status_code == 502
        assert raw.json() == {"detail": "MCP stdio runner 调用失败"}
        assert STDERR_CANARY not in raw.text
        crash_pid = _read_trace(trace_path)[0]["pid"]
        assert _wait_dead(crash_pid)
        runner = StdioRunnerClient(base_url="http://runner.test", service_token=TOKEN, client=http)
        started = time.monotonic()
        with pytest.raises(UpstreamMcpError) as exc:
            runner.call_tool(
                command="python",
                args=target,
                env=env,
                name="oversize",
                arguments={},
            )
        elapsed = time.monotonic() - started
        assert str(exc.value) == "本地 MCP stdio 运行器调用失败"
        assert "xxxx" not in str(exc.value)
        assert elapsed < 4.0
        oversize_events = [event for event in _read_trace(trace_path) if event["pid"] != crash_pid]
        assert oversize_events
        assert _wait_dead(oversize_events[0]["pid"])


def test_real_stdio_unknown_tool_is_generic_and_child_terminated(
    fixture_script: Path, tmp_path: Path
) -> None:
    app = create_app(service_token=TOKEN, timeout_seconds=5.0)
    env, trace_path, _ = _env(tmp_path)
    with TestClient(app, base_url="http://runner.test") as http:
        runner = StdioRunnerClient(base_url="http://runner.test", service_token=TOKEN, client=http)
        with pytest.raises(UpstreamMcpError) as exc:
            runner.call_tool(
                command="python",
                args=[str(fixture_script)],
                env=env,
                name="missing_tool",
                arguments={},
            )
        assert "missing_tool" not in str(exc.value)
        assert str(exc.value) == "本地 MCP stdio 运行器调用失败"
        events = _read_trace(trace_path)
        assert [event["stage"] for event in events] == [
            "initialize",
            "notifications/initialized",
            "tools/list:first",
            "tools/list:page-2",
        ]
        assert _wait_dead(events[0]["pid"])


def test_real_stdio_timeout_kills_hung_process_group_promptly(
    fixture_script: Path, tmp_path: Path
) -> None:
    app = create_app(service_token=TOKEN, timeout_seconds=0.35)
    env, _, pid_file = _env(tmp_path, MCP_TEST_SPAWN_CHILD="1")
    with TestClient(app, base_url="http://runner.test") as http:
        runner = StdioRunnerClient(base_url="http://runner.test", service_token=TOKEN, client=http)
        started = time.monotonic()
        with pytest.raises(UpstreamMcpError) as exc:
            runner.call_tool(
                command="python",
                args=[str(fixture_script)],
                env=env,
                name="hang",
                arguments={},
            )
        elapsed = time.monotonic() - started
    assert str(exc.value) == "本地 MCP stdio 运行器调用失败"
    assert elapsed < 4.0
    record = json.loads(pid_file.read_text(encoding="utf-8"))
    assert _wait_dead(record["pid"])
    if os.name != "nt" and record.get("child"):
        assert _wait_dead(record["child"])


def test_real_stdio_shell_like_arguments_are_inert(fixture_script: Path, tmp_path: Path) -> None:
    app = create_app(service_token=TOKEN, timeout_seconds=5.0)
    env, _, _ = _env(tmp_path)
    marker_one = tmp_path / "shell_injected_one"
    marker_two = tmp_path / "shell_injected_two"
    hostile = [
        f"; touch {marker_one}",
        f"$(touch {marker_one})",
        f"`touch {marker_two}`",
        "&& echo PWNED",
        str(tmp_path / "path with spaces"),
    ]
    with TestClient(app, base_url="http://runner.test") as http:
        runner = StdioRunnerClient(base_url="http://runner.test", service_token=TOKEN, client=http)
        result = runner.call_tool(
            command="python",
            args=[str(fixture_script), *hostile],
            env=env,
            name="argv_info",
            arguments={},
        )
    assert result["is_error"] is False
    assert result["structured_content"]["args"] == hostile
    assert result["content"][0]["text"] == json.dumps(hostile, ensure_ascii=False)
    assert not marker_one.exists()
    assert not marker_two.exists()


def test_healthz_is_public_and_protected_routes_require_bearer(
    fixture_script: Path, tmp_path: Path
) -> None:
    app = create_app(service_token=TOKEN, timeout_seconds=5.0)
    env, _, _ = _env(tmp_path)
    payload = {"command": "python", "args": [str(fixture_script)], "env": env}
    with TestClient(app, base_url="http://runner.test") as http:
        health = http.get("/healthz")
        assert health.status_code == 200
        assert health.json() == {"status": "ok"}
        for headers in (
            {},
            {"Authorization": "Bearer " + "x" * len(TOKEN)},
            {"Authorization": "Bearer " + TOKEN[:-1]},
            {"Authorization": "Basic " + TOKEN},
            {"Authorization": "Bearer"},
            {"Authorization": "Bearer " + TOKEN + " extra"},
        ):
            for path in (DISCOVER_PATH, INVOKE_PATH):
                response = http.post(path, headers=headers, json=payload)
                assert response.status_code == 401
                assert response.json() == {"detail": "MCP stdio runner 认证失败"}
                assert response.headers.get("www-authenticate") == "Bearer"
                assert TOKEN not in response.text
        accepted = http.post(
            DISCOVER_PATH, headers={"Authorization": "bearer " + TOKEN}, json=payload
        )
        assert accepted.status_code == 200
        assert accepted.json()["protocol_version"] == "2025-03-26"
        assert TOKEN not in accepted.text


@pytest.mark.parametrize(
    "token",
    ["", "short-token", "x" * 31, "x" * 31 + " ", "密" * 40, "x" * 31 + "\x7f"],
)
def test_missing_or_weak_service_token_disables_generically(token: str) -> None:
    app = create_app(service_token=token)
    with TestClient(app, base_url="http://runner.test") as http:
        assert http.get("/healthz").status_code == 200
        for headers in ({}, {"Authorization": "Bearer " + "z" * 40}):
            response = http.post(DISCOVER_PATH, headers=headers, json={})
            assert response.status_code == 503
            assert response.json() == {"detail": "MCP stdio runner 服务未启用"}
            assert "z" * 40 not in response.text


def test_create_app_reads_only_unified_service_token_env(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(SERVICE_TOKEN_ENV, TOKEN)
    assert SERVICE_TOKEN_ENV == "SLIPSTREAM_MCP_RUNNER_SERVICE_TOKEN"
    assert create_app().state.service_token == TOKEN
    assert create_app(service_token="").state.service_token == ""
    monkeypatch.setenv(SERVICE_TOKEN_ENV, "weak")
    assert create_app().state.service_token == ""


def test_request_schema_and_input_limits_reject_generically(
    fixture_script: Path, tmp_path: Path
) -> None:
    app = create_app(service_token=TOKEN, timeout_seconds=5.0)
    env, _, _ = _env(tmp_path)
    invalid_discover: list[dict[str, Any]] = [
        {"command": "python", "args": [], "env": {}, "secrets": ["x"]},
        {"command": "python", "args": [], "env": {}, "timeout": 1},
        {"command": "/usr/bin/python", "args": [], "env": {}},
        {"command": "C:\\Python\\python.exe", "args": [], "env": {}},
        {"command": "python3;id", "args": [], "env": {}},
        {"command": "python -c 1", "args": [], "env": {}},
        {"command": "sh", "args": [], "env": {}},
        {"command": "Python", "args": [], "env": {}},
        {"command": "python", "args": "not-a-list", "env": {}},
        {"command": "python", "args": [1], "env": {}},
        {"command": "python", "args": ["x"] * 65, "env": {}},
        {"command": "python", "args": ["x" * 8193], "env": {}},
        {"command": "python", "args": ["ok\x00bad"], "env": {}},
        {"command": "python", "args": [], "env": {"BAD-KEY": "x"}},
        {"command": "python", "args": [], "env": {"OK": 1}},
        {"command": "python", "args": [], "env": {f"K{i}": "v" for i in range(65)}},
        {"command": "python", "args": [], "env": {"OK": "x" * 8193}},
        {"command": "python", "args": [], "env": {"OK": "x\x00"}},
        {"command": "python", "args": []},
        {"command": "python", "env": {}},
    ]
    invalid_invoke: list[dict[str, Any]] = [
        {
            "command": "python",
            "args": [],
            "env": {},
            "name": "../evil",
            "arguments": {},
        },
        {
            "command": "python",
            "args": [],
            "env": {},
            "name": "bad name",
            "arguments": {},
        },
        {
            "command": "python",
            "args": [],
            "env": {},
            "name": "echo_text",
            "arguments": [],
        },
        {
            "command": "python",
            "args": [],
            "env": {},
            "name": "echo_text",
            "arguments": {},
            "secrets": ["x"],
        },
    ]
    with TestClient(app, base_url="http://runner.test") as http:
        for payload in invalid_discover:
            response = http.post(DISCOVER_PATH, headers=AUTH, json=payload)
            assert response.status_code == 400, payload
            assert response.json() == {"detail": "MCP stdio runner 请求无效"}
            assert "BAD-KEY" not in response.text
        for payload in invalid_invoke:
            response = http.post(INVOKE_PATH, headers=AUTH, json=payload)
            assert response.status_code == 400, payload
            assert response.json() == {"detail": "MCP stdio runner 请求无效"}
        for body in (b"", b"{", b"[]", b"null", b'{"command":NaN}'):
            response = http.post(
                DISCOVER_PATH,
                headers={**AUTH, "Content-Type": "application/json"},
                content=body,
            )
            assert response.status_code == 400
            assert response.json() == {"detail": "MCP stdio runner 请求无效"}
        oversized = {
            "command": "python",
            "args": [str(fixture_script)],
            "env": {**env, "BIG": "x" * (2 * 1024 * 1024 + 10)},
        }
        too_large = http.post(DISCOVER_PATH, headers=AUTH, json=oversized)
        assert too_large.status_code == 413
        assert too_large.json() == {"detail": "MCP stdio runner 请求过大"}
        assert "xxxx" not in too_large.text


def test_mcp_tool_error_is_generic_even_when_runner_responds_directly(
    fixture_script: Path, tmp_path: Path
) -> None:
    app = create_app(service_token=TOKEN, timeout_seconds=5.0)
    env, _, _ = _env(tmp_path)
    payload = {
        "command": "python",
        "args": [str(fixture_script)],
        "env": env,
        "name": "fail_tool",
        "arguments": {},
    }
    with TestClient(app, base_url="http://runner.test") as http:
        response = http.post(INVOKE_PATH, headers=AUTH, json=payload)
    assert response.status_code == 200
    assert response.json() == {
        "is_error": True,
        "content": [{"type": "text", "text": "MCP 工具调用失败"}],
        "structured_content": None,
    }
    assert UPSTREAM_TOOL_BODY_CANARY not in response.text
    assert UPSTREAM_STRUCTURED_CANARY not in response.text


def test_default_protects_arbitrary_env_names_and_explicit_public_config_remains_visible(
    fixture_script: Path, tmp_path: Path
) -> None:
    app = create_app(service_token=TOKEN, timeout_seconds=5.0)
    env, _, _ = _env(
        tmp_path, MCP_TEST_SECRET=SECRET_ENV, GITHUB_PAT="opaque-value-not-named-like-key"
    )
    target = [str(fixture_script)]
    with TestClient(app, base_url="http://runner.test") as http:
        runner = StdioRunnerClient(base_url="http://runner.test", service_token=TOKEN, client=http)
        # No explicit classification: the runner itself protects every env value.
        raw = runner._request_json(
            "/invoke",
            {"command": "python", "args": target, "env": env, "name": "leak_env", "arguments": {}},
        )
        assert "opaque-value" not in json.dumps(raw, ensure_ascii=False)
        assert SECRET_ENV not in json.dumps(raw, ensure_ascii=False)
        # Only an explicit trusted non-sensitive name is exempt from runner masking.
        public = runner.call_tool(
            command="python",
            args=target,
            env=env,
            name="echo_text",
            arguments={"text": "opaque-value-not-named-like-key"},
            secrets=(SECRET_ENV,),
            non_sensitive_env=("GITHUB_PAT",),
        )
        assert public["is_error"] is False
        assert "opaque-value-not-named-like-key" in public["content"][0]["text"]
