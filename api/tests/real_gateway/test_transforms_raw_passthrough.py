"""票 211（ADR-067）：请求体直通端到端，钉在真实 1.8.0 基座网关上。

运行方式与真实网关门禁一致（默认套件不收集本目录）：

    cd api && AG_BINARY=<copy of agentgateway.exe> python -m pytest tests/real_gateway

三个用例（票面「核验接缝」第 2 条）：

1. 请求体段切到直通并保存下发，真实网关上生效：上游收到的正文就是直通表达式
   求值后的结果（结构化行不参与——同段二选一）。
2. 「语法合法但运行时失败」的反例：--validate-only 通过（保存 200）、运行时求值
   失败、请求 503、上游收不到请求。ADR-067 已实测「预检通过不等于运行时不报错」，
   这里把它钉成常驻断言。
3. 语法非法的直通文本保存被拒（422 + 网关校验器原文），config.yaml 一个字节未写
   （保持现有原子写），读回仍是旧配置，也不记失败版本。
"""

from __future__ import annotations

import json
import os
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

import dialect
from conftest import make_admin, new_session_token
from l01_core.settings import reset_settings_cache
from l03_adapters.agentgateway.deployment import reset_deployment_cache
from l04_repo.orm import ConfigRevisionORM
from l06_api.deps import SESSION_COOKIE
from server import create_app as create_platform_app

pytestmark = pytest.mark.real_gateway

#: 语法合法、运行时失败的反例：messages 存在，map 里访问不存在的键在运行时才报错。
RAW_RUNTIME_FAIL = (
    'toJson(json(request.body).with(b, b.merge({"messages": b.messages.map(m, m.nosuch.deep)})))'
)
#: 语法合法、运行时也成立的正例：把客户端的 temperature 覆盖成 0.0。
RAW_OK = 'toJson(json(request.body).with(b, b.merge({"temperature": 0.0})))'
#: 语法非法：括号不配对，--validate-only 直接拒绝。
RAW_BAD_SYNTAX = "toJson(json(request.body).with(b, "


@dataclass(slots=True)
class RecordedCall:
    """上游真实收到的一次请求。"""

    path: str
    body: dict[str, Any] = field(default_factory=dict)


class RecordingUpstream:
    """最小 OpenAI 兼容上游：记录收到的 JSON 正文，固定回答一段补全。"""

    def __init__(self, port: int) -> None:
        self._calls: list[RecordedCall] = []
        self._lock = threading.Lock()
        self._server = ThreadingHTTPServer(("127.0.0.1", port), self._handler())
        self._server.daemon_threads = True
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    @property
    def calls(self) -> tuple[RecordedCall, ...]:
        with self._lock:
            return tuple(self._calls)

    def clear(self) -> None:
        with self._lock:
            self._calls.clear()

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5.0)

    def _handler(self) -> type[BaseHTTPRequestHandler]:
        owner = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b"{}"
                try:
                    body = json.loads(raw)
                except ValueError:
                    body = {}
                with owner._lock:
                    owner._calls.append(RecordedCall(path=self.path, body=body))
                payload = {
                    "id": "chatcmpl-raw",
                    "object": "chat.completion",
                    "model": "chat-a",
                    "choices": [
                        {
                            "index": 0,
                            "message": {"role": "assistant", "content": "pong"},
                            "finish_reason": "stop",
                        }
                    ],
                    "usage": {"prompt_tokens": 5, "completion_tokens": 3, "total_tokens": 8},
                }
                data = json.dumps(payload).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        return Handler


@dataclass(slots=True)
class GatewayRun:
    client: TestClient
    factory: sessionmaker
    config_dir: Path
    llm_port: int
    admin_addr: str
    api_key: str
    upstream: RecordingUpstream
    ok_upstream_id: str
    ok_model: str
    fail_upstream_id: str
    fail_model: str


_NEXT_PORT = 3800


def _free_port(allocated: set[int]) -> int:
    global _NEXT_PORT
    for _ in range(200):
        port = _NEXT_PORT
        _NEXT_PORT = 3800 if port >= 3999 else port + 1
        if port in allocated:
            continue
        with socket.socket() as probe:
            try:
                probe.bind(("127.0.0.1", port))
            except OSError:
                continue
        allocated.add(port)
        return port
    raise RuntimeError("在 3800-3999 里找不到空闲端口")


def _resolve_binary() -> Path:
    explicit = os.environ.get("AG_BINARY", "").strip()
    if not explicit:
        pytest.fail("未设置 AG_BINARY：真实网关联调要求显式指定钉住的二进制，不会跳过。")
    path = Path(explicit)
    if not path.is_file():
        pytest.fail("AG_BINARY 指向的基座网关二进制不存在：" + str(path))
    return path.resolve()


def _terminate(process: subprocess.Popen[bytes] | None) -> None:
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=10)


def _wait_listening(port: int, process: subprocess.Popen[bytes], deadline_s: float = 30.0) -> None:
    deadline = time.monotonic() + deadline_s
    while time.monotonic() < deadline:
        if process.poll() is not None:
            break
        with socket.socket() as probe:
            probe.settimeout(0.2)
            if probe.connect_ex(("127.0.0.1", port)) == 0:
                return
        time.sleep(0.05)
    pytest.fail(f"真实网关没有在 127.0.0.1:{port} 起监听（exit={process.poll()}）")


def _chat(llm_port: int, api_key: str, model: str) -> int:
    request = urllib.request.Request(
        f"http://127.0.0.1:{llm_port}/v1/chat/completions",
        data=json.dumps(
            {
                "model": model,
                "temperature": 0.7,
                "messages": [{"role": "user", "content": "ping"}],
            }
        ).encode(),
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + api_key},
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            response.read()
            return int(response.status)
    except urllib.error.HTTPError as exc:
        exc.read()
        return int(exc.code)


_ENV_KEYS = (
    "AG_BINARY",
    "SLIPSTREAM_AG_BINARY",
    "SLIPSTREAM_AG_CONFIG_DIR",
    "SLIPSTREAM_AG_LLM_PORT",
    "SLIPSTREAM_AG_TRACE_HOST",
    "SLIPSTREAM_AG_TRACE_BIND",
    "SLIPSTREAM_AG_TRACE_PORT",
    "SLIPSTREAM_AG_ADMIN_ADDR",
    "SLIPSTREAM_AG_STATS_ADDR",
    "SLIPSTREAM_AG_READINESS_ADDR",
)


def _make_upstream(client: TestClient, upstream_port: int, name: str, alias: str, raw: str) -> str:
    created = client.post(
        "/api/v1/upstreams",
        json={
            "name": name,
            "alias": alias,
            "base_url": f"http://127.0.0.1:{upstream_port}/v1",
            "api_style": "openai_chat",
            "api_key": "sk-raw-passthrough",
            "transforms": {"request_body_raw": raw},
        },
    )
    assert created.status_code == 201, created.text
    upstream_id = str(created.json()["id"])
    imported = client.post(
        f"/api/v1/upstreams/{upstream_id}/import-models",
        json={"names": ["chat-a"], "model_type": "chat"},
    )
    assert imported.status_code == 200, imported.text
    return upstream_id


@pytest.fixture(scope="module")
def gateway_run(tmp_path_factory: pytest.TempPathFactory) -> Iterator[GatewayRun]:
    binary = _resolve_binary()
    work = tmp_path_factory.mktemp("raw-passthrough")
    config_dir = work / "ag-config"
    config_dir.mkdir()
    allocated: set[int] = set()
    upstream_port = _free_port(allocated)
    llm_port = _free_port(allocated)
    admin_port = _free_port(allocated)
    trace_port = _free_port(allocated)
    admin_addr = f"127.0.0.1:{admin_port}"

    previous = {key: os.environ.get(key) for key in _ENV_KEYS}
    os.environ["AG_BINARY"] = str(binary)
    os.environ["SLIPSTREAM_AG_CONFIG_DIR"] = str(config_dir)
    os.environ["SLIPSTREAM_AG_LLM_PORT"] = str(llm_port)
    os.environ["SLIPSTREAM_AG_ADMIN_ADDR"] = admin_addr
    os.environ["SLIPSTREAM_AG_STATS_ADDR"] = "off"
    os.environ["SLIPSTREAM_AG_READINESS_ADDR"] = "off"
    os.environ["SLIPSTREAM_AG_TRACE_HOST"] = f"http://127.0.0.1:{trace_port}"
    os.environ["SLIPSTREAM_AG_TRACE_BIND"] = "127.0.0.1"
    os.environ["SLIPSTREAM_AG_TRACE_PORT"] = str(trace_port)
    reset_settings_cache()
    reset_deployment_cache()

    upstream = RecordingUpstream(upstream_port)
    suffix = uuid4().hex[:8]
    process: subprocess.Popen[bytes] | None = None
    try:
        # 网关先起（bootstrap 最小配置），随后平台第一次 apply 才能确认到位。
        (config_dir / "config.yaml").write_text(
            "gateways:\n"
            "  default:\n"
            f"    port: {llm_port}\n"
            "llm:\n"
            "  providers: []\n"
            "  models: []\n"
            "config:\n"
            f'  adminAddr: "{admin_addr}"\n'
            '  statsAddr: "off"\n'
            '  readinessAddr: "off"\n',
            encoding="utf-8",
        )
        process = subprocess.Popen(
            [str(binary), "-f", "config.yaml"],
            cwd=str(config_dir),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        _wait_listening(llm_port, process)
        _wait_listening(admin_port, process)
        with dialect.control_plane_engine() as engine:
            factory = sessionmaker(
                bind=engine, expire_on_commit=False, autoflush=False, future=True
            )
            app = create_platform_app(session_factory=factory, init_tables=False, jobs=False)
            admin_id = make_admin(factory, username="raw-pass-" + suffix)
            with TestClient(app) as client:
                client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
                ok_id = _make_upstream(client, upstream_port, "raw-ok", "直通正例", RAW_OK)
                fail_id = _make_upstream(
                    client, upstream_port, "raw-fail", "运行时反例", RAW_RUNTIME_FAIL
                )
                applied = client.post("/api/v1/config/apply", json={"reason": "票211 直通初始化"})
                assert applied.status_code == 200, applied.text

                user = client.post(
                    "/api/v1/users",
                    json={
                        "name": "直通调用方",
                        "username": "raw-call-" + suffix,
                        "password": "Gate-Pw-2026",
                        "balance_micro": 10_000_000,
                        "role": "customer",
                    },
                    headers={"Idempotency-Key": "gate-user-" + uuid4().hex},
                )
                assert user.status_code == 201, user.text
                user_id = str(user.json()["id"])
                issued = client.post(
                    f"/api/v1/users/{user_id}/api-keys",
                    json={"user_id": user_id, "name": "raw-passthrough"},
                )
                assert issued.status_code == 201, issued.text
                yield GatewayRun(
                    client=client,
                    factory=factory,
                    config_dir=config_dir,
                    llm_port=llm_port,
                    admin_addr=admin_addr,
                    api_key=str(issued.json()["key"]),
                    upstream=upstream,
                    ok_upstream_id=ok_id,
                    ok_model="raw-ok/chat-a",
                    fail_upstream_id=fail_id,
                    fail_model="raw-fail/chat-a",
                )
    finally:
        _terminate(process)
        upstream.close()
        for key, value in previous.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        reset_settings_cache()
        reset_deployment_cache()


def test_request_body_raw_passthrough_takes_effect_on_the_real_gateway(
    gateway_run: GatewayRun,
) -> None:
    """请求体段切到直通并保存下发，真实网关上生效：上游收到求值后的整段正文。"""
    gateway_run.upstream.clear()
    assert _chat(gateway_run.llm_port, gateway_run.api_key, gateway_run.ok_model) == 200
    calls = gateway_run.upstream.calls
    assert len(calls) == 1, calls
    body = calls[0].body
    # 客户端 temperature 0.7 被直通表达式覆盖成 0.0；其余正文原样保留（直通是整段表达式）。
    assert body.get("temperature") == 0.0, body
    assert body.get("messages") == [{"role": "user", "content": "ping"}], body

    # 读回不丢：保存过的直通文本在 GET 里原样返回（IR 经存储往返）。
    got = gateway_run.client.get(
        f"/api/v1/upstreams/{gateway_run.ok_upstream_id}/transforms"
    ).json()["transforms"]
    assert got["request_body_raw"] == RAW_OK
    assert got["request_body"] == []


def test_syntax_valid_but_runtime_failing_expression_passes_precheck_and_fails_at_runtime(
    gateway_run: GatewayRun,
) -> None:
    """反例：--validate-only 通过（保存 200），运行时求值失败，请求 503、上游收不到。"""
    gateway_run.upstream.clear()
    status = _chat(gateway_run.llm_port, gateway_run.api_key, gateway_run.fail_model)
    assert status == 503, status
    assert gateway_run.upstream.calls == ()


def test_invalid_syntax_raw_is_rejected_at_save_without_touching_the_config_file(
    gateway_run: GatewayRun,
) -> None:
    """预检失败不写文件（保持现有原子写）：422 + 网关原文，config.yaml 字节不变。"""
    config_path = gateway_run.config_dir / "config.yaml"
    before = config_path.read_text(encoding="utf-8")
    with gateway_run.factory() as session:
        revisions_before = len(list(session.scalars(select(ConfigRevisionORM.id)).all()))
    rejected = gateway_run.client.put(
        f"/api/v1/upstreams/{gateway_run.ok_upstream_id}/transforms",
        json={"request_body_raw": RAW_BAD_SYNTAX},
    )
    assert rejected.status_code == 422, rejected.text
    detail = rejected.json()
    assert "未写入任何文件" in detail["message"]
    assert detail["details"]["errors"], detail
    assert config_path.read_text(encoding="utf-8") == before
    # 保存被拒：读回仍是旧配置，也不记失败版本。
    got = gateway_run.client.get(
        f"/api/v1/upstreams/{gateway_run.ok_upstream_id}/transforms"
    ).json()["transforms"]
    assert got["request_body_raw"] == RAW_OK
    with gateway_run.factory() as session:
        revisions_after = len(list(session.scalars(select(ConfigRevisionORM.id)).all()))
    assert revisions_after == revisions_before
