"""票 217（ADR-067）：响应体直通端到端，钉在真实 1.8.0 基座网关上。

运行方式与真实网关门禁一致（默认套件不收集本目录）：

    cd api && AG_BINARY=<copy of agentgateway.exe> python -m pytest tests/real_gateway

一个端到端用例覆盖两点（票面「核验接缝」：真实网关联调）：

1. 响应体段在网关策略 › 流量策略 › 全局改写规则里切到直通并保存下发，真实网关上
   生效：客户端收到的响应正文就是直通表达式求值后的结果。
2. 响应体直通与同一响应相位的响应头规则能共存：响应头按结构化行改写、响应体按
   直通文本改写，两者同时生效（票面要求实测；若实测不能共存则改为保存期拒绝并
   在回执写明）。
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
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

import dialect
from conftest import make_admin, new_session_token
from l01_core.settings import reset_settings_cache
from l03_adapters.agentgateway.deployment import reset_deployment_cache
from l06_api.deps import SESSION_COOKIE
from server import create_app as create_platform_app

pytestmark = pytest.mark.real_gateway

#: 语法合法、运行时也成立的正例：在响应正文里加一个标记字段，其余正文原样保留。
RAW_RESPONSE = 'toJson(json(response.body).with(b, b.merge({"x-slipstream": "raw-applied"})))'
RAW_RESPONSE_HEADER = "x-slipstream-raw"


@dataclass(slots=True)
class Reply:
    status: int
    payload: dict[str, Any]
    headers: dict[str, str]


class RecordingUpstream:
    """最小 OpenAI 兼容上游：记录收到的正文，固定回答一段补全。"""

    def __init__(self, port: int) -> None:
        self._calls: list[dict[str, Any]] = []
        self._lock = threading.Lock()
        self._server = ThreadingHTTPServer(("127.0.0.1", port), self._handler())
        self._server.daemon_threads = True
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    @property
    def calls(self) -> tuple[dict[str, Any], ...]:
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
                    owner._calls.append({"path": self.path, "body": body})
                payload = {
                    "id": "chatcmpl-resp-raw",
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
    config_dir: Path
    llm_port: int
    api_key: str
    upstream: RecordingUpstream
    upstream_id: str
    model: str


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


def _chat(llm_port: int, api_key: str, model: str) -> Reply:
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
            raw = response.read()
            headers = {key.lower(): value for key, value in response.headers.items()}
            return Reply(status=int(response.status), payload=json.loads(raw), headers=headers)
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        headers = {key.lower(): value for key, value in exc.headers.items()}
        try:
            payload = json.loads(raw)
        except ValueError:
            payload = {}
        return Reply(status=int(exc.code), payload=payload, headers=headers)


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


def _policy_payload(global_rules: dict[str, Any]) -> dict:
    return {"config": {"transformations": {"global_rules": global_rules}}}


@pytest.fixture(scope="module")
def gateway_run(tmp_path_factory: pytest.TempPathFactory) -> Iterator[GatewayRun]:
    binary = _resolve_binary()
    work = tmp_path_factory.mktemp("response-body-raw")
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
            admin_id = make_admin(factory, username="resp-pass-" + suffix)
            with TestClient(app) as client:
                client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
                created = client.post(
                    "/api/v1/upstreams",
                    json={
                        "name": "resp-raw",
                        "alias": "响应体直通",
                        "base_url": f"http://127.0.0.1:{upstream_port}/v1",
                        "api_style": "openai_chat",
                        "api_key": "sk-response-raw-passthrough",
                    },
                )
                assert created.status_code == 201, created.text
                upstream_id = str(created.json()["id"])
                imported = client.post(
                    f"/api/v1/upstreams/{upstream_id}/import-models",
                    json={"names": ["chat-a"], "model_type": "chat"},
                )
                assert imported.status_code == 200, imported.text
                applied = client.post(
                    "/api/v1/config/apply", json={"reason": "票217 响应体直通初始化"}
                )
                assert applied.status_code == 200, applied.text

                user = client.post(
                    "/api/v1/users",
                    json={
                        "name": "响应体直通调用方",
                        "username": "resp-call-" + suffix,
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
                    json={"user_id": user_id, "name": "response-raw-passthrough"},
                )
                assert issued.status_code == 201, issued.text
                yield GatewayRun(
                    client=client,
                    config_dir=config_dir,
                    llm_port=llm_port,
                    api_key=str(issued.json()["key"]),
                    upstream=upstream,
                    upstream_id=upstream_id,
                    model="resp-raw/chat-a",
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


def test_response_body_raw_and_response_header_rules_coexist_on_the_real_gateway(
    gateway_run: GatewayRun,
) -> None:
    """全局响应体直通保存下发后生效，并可与同相位的响应头规则共存（票 217）。"""
    saved = gateway_run.client.put(
        "/api/v1/policies",
        json=_policy_payload(
            {
                "response_body_raw": RAW_RESPONSE,
                "response_headers": [{"op": "update", "name": RAW_RESPONSE_HEADER, "value": "on"}],
            }
        ),
    )
    assert saved.status_code == 200, saved.text
    got = gateway_run.client.get("/api/v1/policies").json()["config"]["transformations"][
        "global_rules"
    ]
    assert got["response_body_raw"] == RAW_RESPONSE
    assert got["response_headers"][0]["name"] == RAW_RESPONSE_HEADER
    assert got["response_body"] == []

    gateway_run.upstream.clear()
    reply = _chat(gateway_run.llm_port, gateway_run.api_key, gateway_run.model)
    assert reply.status == 200, reply
    assert len(gateway_run.upstream.calls) == 1, gateway_run.upstream.calls
    # 响应体直通生效：直通表达式在网关运行时求值，客户端收到的正文被加上标记字段，
    # 原始正文的其余字段原样保留。
    assert reply.payload.get("x-slipstream") == "raw-applied", reply.payload
    assert reply.payload.get("id") == "chatcmpl-resp-raw", reply.payload
    assert reply.payload.get("model") == "chat-a", reply.payload
    # 同相位的响应头结构化规则同时生效：头与体挂在不同字段，可以共存。
    assert reply.headers.get(RAW_RESPONSE_HEADER) == "on", reply.headers
