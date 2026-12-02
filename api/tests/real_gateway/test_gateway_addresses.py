"""W10 票 04：真实网关门禁覆盖三类地址的保存、探活、下发确认与模型测试。

Run explicitly with a real binary (the default suite ignores this directory):

    cd api && AG_BINARY=C:/.../agentgateway.exe pytest tests/real_gateway/test_gateway_addresses.py

The fixture starts one real agentgateway on loopback ports, a decoy HTTP server
that records any public-address traffic, and a proxy that records and forwards
the management endpoints to the real admin API. The platform settings then point
public at the decoy, internal at the real data plane and management at the proxy
prefix, and every platform path must take the address it claims: the probe and
apply confirmation go through the proxy, while model tests go to the internal
data plane and never to the public decoy.
"""

from __future__ import annotations

import http.client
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
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from mock_upstream import Behaviour, MockUpstreams
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

import dialect
from conftest import make_admin, new_session_token
from l01_core.settings import reset_settings_cache
from l03_adapters.agentgateway.deployment import reset_deployment_cache
from l04_repo.orm import ConfigRevisionORM, UpstreamModelORM
from l05_service import balances
from l06_api.deps import SESSION_COOKIE
from server import create_app as create_platform_app

pytestmark = pytest.mark.real_gateway

LANE = "address-lane"
MODELS = ("chat-a", "chat-b")

_ENV_KEYS = (
    "AG_BINARY",
    "SLIPSTREAM_AG_BINARY",
    "SLIPSTREAM_AG_CONFIG_DIR",
    "SLIPSTREAM_AG_LLM_PORT",
    "SLIPSTREAM_AG_TRACE_HOST",
    "SLIPSTREAM_AG_TRACE_BIND",
    "SLIPSTREAM_AG_TRACE_PORT",
    "SLIPSTREAM_AG_ADMIN_ADDR",
    "SLIPSTREAM_AG_ADMIN_URL",
    "SLIPSTREAM_DATA_PLANE_BASE_URL",
    "SLIPSTREAM_AG_STATS_ADDR",
    "SLIPSTREAM_AG_READINESS_ADDR",
)

_NEXT_PORT = 3800


@dataclass(slots=True)
class GatewayRun:
    client: TestClient
    factory: sessionmaker
    config_dir: Path
    llm_port: int
    admin_port: int
    proxy_port: int
    decoy_port: int
    upstream_id: str
    upstream_model_ids: dict[str, str]
    api_key: str
    mock: MockUpstreams


@dataclass
class _Recorder:
    hits: list[str] = field(default_factory=list)
    lock: threading.Lock = field(default_factory=threading.Lock)

    def add(self, path: str) -> None:
        with self.lock:
            self.hits.append(path)

    def snapshot(self) -> list[str]:
        with self.lock:
            return list(self.hits)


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
        pytest.fail(
            "未设置 AG_BINARY：真实网关门禁要求显式指定副本二进制，不会回退到仓库内路径。"
            "请把 agentgateway.exe 复制到仓库外并用 AG_BINARY 指过去"
            "（不要用 junction 路径，网关启动会报 sqlite code 14）。"
        )
    path = Path(explicit)
    if not path.is_file():
        pytest.fail(
            "AG_BINARY 指向的基座网关二进制不存在："
            + str(path)
            + "。这道门禁拿不到二进制就是失败，不会跳过。"
        )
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


def _start_gateway(
    binary: Path, config_dir: Path, ports: tuple[int, ...]
) -> subprocess.Popen[bytes]:
    process = subprocess.Popen(
        [str(binary), "-f", "config.yaml"],
        cwd=str(config_dir),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.STDOUT,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    try:
        for port in ports:
            _wait_listening(port, process)
    except BaseException:
        _terminate(process)
        raise
    return process


def _get_json(url: str) -> dict:
    with urllib.request.urlopen(url, timeout=5) as response:
        return json.loads(response.read().decode("utf-8"))


def _chat(llm_port: int, api_key: str, model: str) -> int:
    request = urllib.request.Request(
        f"http://127.0.0.1:{llm_port}/v1/chat/completions",
        data=json.dumps(
            {"model": model, "messages": [{"role": "user", "content": "ping"}]}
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


def _bootstrap_config(llm_port: int, admin_addr: str) -> str:
    return (
        "gateways:\n"
        "  default:\n"
        f"    port: {llm_port}\n"
        "llm:\n"
        "  providers: []\n"
        "  models: []\n"
        "config:\n"
        f'  adminAddr: "{admin_addr}"\n'
        '  statsAddr: "off"\n'
        '  readinessAddr: "off"\n'
    )


class _RecordingProxy(BaseHTTPRequestHandler):
    """Forward /gw/api/* to the real admin API and record every path."""

    admin_port = 0
    recorder = _Recorder()

    def do_GET(self) -> None:  # noqa: N802 - http.server API
        type(self).recorder.add(self.path)
        if not self.path.startswith("/gw/"):
            self.send_error(404)
            return
        connection = http.client.HTTPConnection("127.0.0.1", type(self).admin_port, timeout=5)
        try:
            connection.request("GET", self.path[len("/gw") :])
            response = connection.getresponse()
            body = response.read()
            self.send_response(response.status)
            content_type = response.getheader("Content-Type") or "application/json"
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except OSError:
            self.send_error(502, "management proxy could not reach the gateway")
        finally:
            connection.close()

    def log_message(self, *_args) -> None:
        return


class _RecordingDecoy(BaseHTTPRequestHandler):
    """A public-address stand-in: anything reaching it is a routing defect."""

    recorder = _Recorder()

    def _record_and_refuse(self) -> None:
        type(self).recorder.add(self.path)
        self.send_response(404)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802 - http.server API
        self._record_and_refuse()

    def do_POST(self) -> None:  # noqa: N802 - http.server API
        self._record_and_refuse()

    def log_message(self, *_args) -> None:
        return


def _start_http(
    handler: type[BaseHTTPRequestHandler], port: int
) -> tuple[ThreadingHTTPServer, threading.Thread]:
    server = ThreadingHTTPServer(("127.0.0.1", port), handler)
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, name="address-gate-http", daemon=True)
    thread.start()
    return server, thread


def _stop_http(server: ThreadingHTTPServer, thread: threading.Thread) -> None:
    server.shutdown()
    server.server_close()
    thread.join(timeout=5)


def _revision_count(factory) -> int:
    with factory() as session:
        return len(session.scalars(select(ConfigRevisionORM)).all())


def _save_addresses(client, values: dict[str, str]) -> dict:
    response = client.put("/api/v1/settings", json={"values": values})
    assert response.status_code == 200, response.text
    return response.json()


def _address_items(client) -> dict[str, dict]:
    response = client.get("/api/v1/settings/addresses")
    assert response.status_code == 200, response.text
    return {item["key"]: item for item in response.json()["items"]}


@pytest.fixture(scope="module")
def gateway_run(tmp_path_factory: pytest.TempPathFactory) -> Iterator[GatewayRun]:
    binary = _resolve_binary()
    work = tmp_path_factory.mktemp("gateway-addresses")
    config_dir = work / "ag-config"
    config_dir.mkdir()
    allocated: set[int] = set()
    upstream_port = _free_port(allocated)
    llm_port = _free_port(allocated)
    admin_port = _free_port(allocated)
    proxy_port = _free_port(allocated)
    decoy_port = _free_port(allocated)
    trace_port = _free_port(allocated)
    admin_addr = f"127.0.0.1:{admin_port}"

    previous = {key: os.environ.get(key) for key in _ENV_KEYS}
    os.environ["AG_BINARY"] = str(binary)
    os.environ["SLIPSTREAM_AG_CONFIG_DIR"] = str(config_dir)
    os.environ["SLIPSTREAM_AG_LLM_PORT"] = str(llm_port)
    os.environ["SLIPSTREAM_AG_ADMIN_ADDR"] = admin_addr
    os.environ["SLIPSTREAM_AG_ADMIN_URL"] = ""
    os.environ["SLIPSTREAM_DATA_PLANE_BASE_URL"] = ""
    os.environ["SLIPSTREAM_AG_STATS_ADDR"] = "off"
    os.environ["SLIPSTREAM_AG_READINESS_ADDR"] = "off"
    os.environ["SLIPSTREAM_AG_TRACE_HOST"] = f"http://127.0.0.1:{trace_port}"
    os.environ["SLIPSTREAM_AG_TRACE_BIND"] = "127.0.0.1"
    os.environ["SLIPSTREAM_AG_TRACE_PORT"] = str(trace_port)
    reset_settings_cache()
    reset_deployment_cache()

    (config_dir / "config.yaml").write_text(
        _bootstrap_config(llm_port, admin_addr), encoding="utf-8"
    )

    _RecordingProxy.admin_port = admin_port
    _RecordingProxy.recorder = _Recorder()
    _RecordingDecoy.recorder = _Recorder()
    proxy_server, proxy_thread = _start_http(_RecordingProxy, proxy_port)
    decoy_server, decoy_thread = _start_http(_RecordingDecoy, decoy_port)

    mock = MockUpstreams({LANE: upstream_port}, {model: Behaviour() for model in MODELS})
    process: subprocess.Popen[bytes] | None = None
    try:
        process = _start_gateway(binary, config_dir, (llm_port, admin_port))
        with dialect.control_plane_engine() as engine:
            factory = sessionmaker(
                bind=engine, expire_on_commit=False, autoflush=False, future=True
            )
            app = create_platform_app(session_factory=factory, init_tables=False, jobs=False)
            admin_id = make_admin(factory, username="address-gate-" + uuid4().hex[:8])
            with factory() as session:
                balances.record_topup(
                    session,
                    user_id=admin_id,
                    amount_micro=50_000_000,
                    currency="USD",
                    created_by="pytest",
                    note="地址门禁模型测试余额",
                )
                session.commit()
            with TestClient(app) as client:
                client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
                created = client.post(
                    "/api/v1/upstreams",
                    json={
                        "name": LANE,
                        "alias": "三地址门禁上游",
                        "base_url": f"http://127.0.0.1:{upstream_port}/v1",
                        "api_style": "openai_chat",
                        "api_key": "sk-upstream-address-gate",
                    },
                )
                assert created.status_code == 201, created.text
                upstream_id = str(created.json()["id"])
                imported = client.post(
                    f"/api/v1/upstreams/{upstream_id}/import-models",
                    json={"names": list(MODELS), "model_type": "chat"},
                )
                assert imported.status_code == 200, imported.text
                with factory() as session:
                    rows = session.scalars(select(UpstreamModelORM)).all()
                    upstream_model_ids = {row.name: row.id for row in rows}
                assert set(upstream_model_ids) == set(MODELS)

                applied = client.post("/api/v1/config/apply", json={"reason": "票04 门禁初始化"})
                assert applied.status_code == 200, applied.text
                assert applied.json()["status"] == "active"

                issued = client.post(
                    f"/api/v1/users/{admin_id}/api-keys",
                    json={"user_id": admin_id, "name": "address-gate-operator"},
                )
                assert issued.status_code == 201, issued.text
                api_key = str(issued.json()["key"])

                yield GatewayRun(
                    client=client,
                    factory=factory,
                    config_dir=config_dir,
                    llm_port=llm_port,
                    admin_port=admin_port,
                    proxy_port=proxy_port,
                    decoy_port=decoy_port,
                    upstream_id=upstream_id,
                    upstream_model_ids=upstream_model_ids,
                    api_key=api_key,
                    mock=mock,
                )
    finally:
        _terminate(process)
        mock.close()
        _stop_http(proxy_server, proxy_thread)
        _stop_http(decoy_server, decoy_thread)
        for key, value in previous.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        reset_settings_cache()
        reset_deployment_cache()


def test_saving_the_three_addresses_reports_their_sources(gateway_run: GatewayRun) -> None:
    before = _revision_count(gateway_run.factory)
    saved = _save_addresses(
        gateway_run.client,
        {
            "gateway_base_url": f"http://127.0.0.1:{gateway_run.decoy_port}",
            "gateway_internal_url": f"http://127.0.0.1:{gateway_run.llm_port}",
            "gateway_admin_url": f"http://127.0.0.1:{gateway_run.proxy_port}/gw",
        },
    )
    assert saved["values"]["gateway_internal_url"] == f"http://127.0.0.1:{gateway_run.llm_port}"
    # Addresses never enter the rendered artifact: saving them cannot add a revision.
    assert _revision_count(gateway_run.factory) == before

    items = _address_items(gateway_run.client)
    assert items["gateway_base_url"]["source"] == "setting"
    assert items["gateway_base_url"]["effective"] == f"http://127.0.0.1:{gateway_run.decoy_port}"
    assert items["gateway_internal_url"]["source"] == "setting"
    assert items["gateway_internal_url"]["effective"] == f"http://127.0.0.1:{gateway_run.llm_port}"
    assert items["gateway_admin_url"]["source"] == "setting"
    assert (
        items["gateway_admin_url"]["effective"] == f"http://127.0.0.1:{gateway_run.proxy_port}/gw"
    )
    # The concrete binding is a deployment fact, never part of the snapshot.
    assert f"127.0.0.1:{gateway_run.admin_port}" not in json.dumps(items)


def test_runtime_probe_uses_the_saved_management_address(gateway_run: GatewayRun) -> None:
    before = len(_RecordingProxy.recorder.snapshot())
    # The monitor's provider re-reads settings on every probe; kicking one tick
    # manually avoids a 15-second sleep while still exercising the real loop path.
    gateway_run.client.app.state.runtime_probe.probe_once()
    runtime = gateway_run.client.get("/api/v1/gateway/runtime")
    assert runtime.status_code == 200, runtime.text
    body = runtime.json()
    assert body["online"] is True, body
    assert body["admin_enabled"] is True, body

    hits = _RecordingProxy.recorder.snapshot()[before:]
    assert "/gw/api/runtime" in hits, hits
    assert _RecordingDecoy.recorder.snapshot() == []


def test_apply_confirmation_uses_the_saved_management_address(gateway_run: GatewayRun) -> None:
    before = len(_RecordingProxy.recorder.snapshot())
    patched = gateway_run.client.patch(
        f"/api/v1/upstream-models/{gateway_run.upstream_model_ids['chat-b']}",
        json={"enabled": False},
    )
    assert patched.status_code == 200, patched.text

    hits = _RecordingProxy.recorder.snapshot()[before:]
    assert "/gw/api/runtime" in hits, hits
    assert "/gw/api/config/effective" in hits, hits

    effective = _get_json(f"http://127.0.0.1:{gateway_run.admin_port}/api/config/effective")
    assert "chat-b" not in json.dumps(effective["llm"])
    assert _chat(gateway_run.llm_port, gateway_run.api_key, f"{LANE}/chat-b") == 404
    assert _chat(gateway_run.llm_port, gateway_run.api_key, f"{LANE}/chat-a") == 200
    assert _RecordingDecoy.recorder.snapshot() == []


def test_model_test_uses_the_saved_internal_address(gateway_run: GatewayRun) -> None:
    before_decoy = len(_RecordingDecoy.recorder.snapshot())
    response = gateway_run.client.post(
        f"/api/v1/upstreams/{gateway_run.upstream_id}/models/probe",
        json={"model_ids": [gateway_run.upstream_model_ids["chat-a"]]},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert len(body["items"]) == 1, body
    item = body["items"][0]
    assert item["ok"] is True, item
    assert item["status"] == 200, item

    # The model test itself must use the internal address, never the public decoy.
    assert len(_RecordingDecoy.recorder.snapshot()) == before_decoy


def test_playground_stream_uses_the_saved_internal_address(gateway_run: GatewayRun) -> None:
    """模型试验（SSE）必须拨内网地址；公开地址只指向 decoy，命中即路由缺陷。"""
    _save_addresses(
        gateway_run.client,
        {
            "gateway_base_url": f"http://127.0.0.1:{gateway_run.decoy_port}",
            "gateway_internal_url": f"http://127.0.0.1:{gateway_run.llm_port}",
            "gateway_admin_url": f"http://127.0.0.1:{gateway_run.proxy_port}/gw",
        },
    )
    upstream_before = len(gateway_run.mock.calls_for(LANE))
    decoy_before = len(_RecordingDecoy.recorder.snapshot())

    response = gateway_run.client.post(
        "/api/v1/playground/stream",
        json={
            "model": f"{LANE}/chat-a",
            "messages": [{"role": "user", "content": "hi"}],
        },
    )

    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/event-stream")
    assert "c0" in response.text
    assert "[DONE]" in response.text

    calls = gateway_run.mock.calls_for(LANE)[upstream_before:]
    assert calls, "模型试验没有到达真实上游"
    assert calls[-1].model == "chat-a"
    assert calls[-1].stream is True
    # 模型试验走内网地址，公开 decoy 不应收到任何流量。
    assert len(_RecordingDecoy.recorder.snapshot()) == decoy_before


def test_internal_address_falls_back_to_the_saved_public_address(gateway_run: GatewayRun) -> None:
    _save_addresses(
        gateway_run.client,
        {
            "gateway_internal_url": "",
            "gateway_base_url": f"http://127.0.0.1:{gateway_run.llm_port}",
        },
    )
    items = _address_items(gateway_run.client)
    assert items["gateway_internal_url"]["source"] == "public"
    assert items["gateway_internal_url"]["effective"] == f"http://127.0.0.1:{gateway_run.llm_port}"

    before_decoy = len(_RecordingDecoy.recorder.snapshot())
    response = gateway_run.client.post(
        f"/api/v1/upstreams/{gateway_run.upstream_id}/models/probe",
        json={"model_ids": [gateway_run.upstream_model_ids["chat-a"]]},
    )
    assert response.status_code == 200, response.text
    item = response.json()["items"][0]
    assert item["ok"] is True, item
    assert item["status"] == 200, item
    # The public setting is now the real data plane, so the decoy sees nothing.
    assert len(_RecordingDecoy.recorder.snapshot()) == before_decoy


def test_deployment_management_address_is_used_when_the_setting_is_empty(
    gateway_run: GatewayRun, monkeypatch: pytest.MonkeyPatch
) -> None:
    """模拟 compose 的部署层管理地址：设置为空时用部署值解析并真的探活。

    compose 把 SLIPSTREAM_AG_ADMIN_URL 固定为 http://gateway:15000；这里把它指向
    转发到真实 AG 管理 API 的本地代理（与可拨号 bind 地址不同），从而证明探活走的
    是部署值而不是 bind 回退，且对真实网关可用。compose 文件的静态断言仍在
    api/tests/unit/test_deploy_assets.py（未实机跑 compose，见 docs/DELIVERY.md）。
    """
    deployment_admin = f"http://127.0.0.1:{gateway_run.proxy_port}/gw"
    monkeypatch.setenv("SLIPSTREAM_AG_ADMIN_URL", deployment_admin)
    reset_settings_cache()
    reset_deployment_cache()
    try:
        _save_addresses(gateway_run.client, {"gateway_admin_url": ""})

        items = _address_items(gateway_run.client)
        assert items["gateway_admin_url"]["source"] == "deployment"
        assert items["gateway_admin_url"]["effective"] == deployment_admin

        before = len(_RecordingProxy.recorder.snapshot())
        gateway_run.client.app.state.runtime_probe.probe_once()
        runtime = gateway_run.client.get("/api/v1/gateway/runtime")
        assert runtime.status_code == 200, runtime.text
        body = runtime.json()
        assert body["online"] is True, body
        assert body["admin_enabled"] is True, body
        hits = _RecordingProxy.recorder.snapshot()[before:]
        assert "/gw/api/runtime" in hits, hits
    finally:
        # 先撤环境变量再重读设置，避免把本用例的部署值缓存给后续用例。
        monkeypatch.undo()
        reset_settings_cache()
        reset_deployment_cache()
