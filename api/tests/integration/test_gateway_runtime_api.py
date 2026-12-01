"""W10 票 55：运行态探测与下发后的确认（接口侧）。

Seam: the console endpoints /api/v1/gateway/runtime and /api/v1/system-status,
fed by the 15-second probe loop. The gateway here is a scripted local HTTP
server on an ephemeral port, so the tests exercise the real adapter, the real
loop and the real routes without the gateway binary (票 55 asks for exactly
that; the binary check is a later ticket).
"""

from __future__ import annotations

import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from tests.otlp_builder import e19_export

from l01_core.settings import get_settings, reset_settings_cache
from l03_adapters.agentgateway.adapter import AgentgatewayAdapter
from l03_adapters.agentgateway.telemetry import (
    TRACE_PATH,
    create_telemetry_app,
    wire_telemetry,
)
from l04_repo.orm import ConfigRevisionORM
from l05_service import runtime_status
from l05_service.gateway_addresses import admin_base_url_provider
from server import startup_checks

RUNTIME_URL = "/api/v1/gateway/runtime"
SYSTEM_STATUS_URL = "/api/v1/system-status"
CONTENT_TYPE = {"content-type": "application/x-protobuf"}


def _admin_server(payload: dict, *, port: int = 0) -> ThreadingHTTPServer:
    """A scripted stand-in for the gateway management interface (GET /api/runtime)."""

    class Handler(BaseHTTPRequestHandler):
        current = dict(payload)

        def do_GET(self) -> None:
            if self.path != "/api/runtime":
                self.send_response(404)
                self.end_headers()
                return
            body = json.dumps(Handler.current).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def _address(server: ThreadingHTTPServer) -> str:
    return f"127.0.0.1:{server.server_address[1]}"


def _answer(server: ThreadingHTTPServer, payload: dict) -> None:
    server.RequestHandlerClass.current = dict(payload)


def _close(server: ThreadingHTTPServer | None) -> None:
    if server is None:
        return
    server.shutdown()
    server.server_close()


def _wait_until(check, *, timeout: float = 5.0, interval: float = 0.02):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        last = check()
        if last:
            return last
        time.sleep(interval)
    raise AssertionError(f"等待超时（{timeout} 秒）：最后一次结果是 {last!r}")


def _runtime(client) -> dict:
    response = client.get(RUNTIME_URL)
    assert response.status_code == 200, response.text
    return response.json()


def _wait_online(client, expected: bool, *, timeout: float = 5.0) -> dict:
    return _wait_until(
        lambda: (body := _runtime(client))["online"] is expected and body,
        timeout=timeout,
    )


@pytest.fixture()
def admin_address(monkeypatch):
    """Point the deployment setting at a scripted address; off means no probe."""

    def _set(address: str) -> None:
        monkeypatch.setenv("SLIPSTREAM_AG_ADMIN_ADDR", address)
        reset_settings_cache()

    yield _set
    reset_settings_cache()


@pytest.fixture()
def probe(client):
    """Start a real probe loop on the app state; always stop it afterwards."""
    started: list[runtime_status.RuntimeProbeMonitor] = []

    def _start(*, interval_s: float = 0.05) -> runtime_status.RuntimeProbeMonitor:
        adapter = AgentgatewayAdapter(config_dir=get_settings().data_plane_config_dir)
        monitor = runtime_status.RuntimeProbeMonitor(
            adapter,
            interval_s=interval_s,
            admin_base_url=admin_base_url_provider(client.app.state.session_factory),
        )
        client.app.state.runtime_probe = monitor
        monitor.start()
        started.append(monitor)
        return monitor

    yield _start
    for monitor in started:
        monitor.stop()


def _add_revision(factory, revision_id: str, status: str, created_at_ms: int) -> None:
    with factory() as session:
        session.add(
            ConfigRevisionORM(
                id=revision_id,
                artifact="active: yes\n",
                artifact_hash=f"hash-{revision_id}",
                adapter_id="stub",
                operator="seed",
                reason="seed",
                status=status,
                created_at_ms=created_at_ms,
            )
        )
        session.commit()


def test_runtime_requires_login(anon_client):
    assert anon_client.get(RUNTIME_URL).status_code == 401


def test_runtime_before_any_probe_cannot_be_confirmed(client):
    body = _runtime(client)
    assert body["admin_enabled"] is False
    assert body["online"] is False
    assert body["config_state"] == "unknown"
    assert body["config_state_label"] == "无法确认"
    assert body["checked_at_ms"] == 0
    assert body["checked_at"] == ""
    assert body["last_attempt_push_at_ms"] == 0
    assert body["last_attempt_push_at"] == ""


def test_runtime_loop_follows_the_gateway_offline_and_back(client, admin_address, probe):
    server = _admin_server({"version": "1.7.0", "synchronized": True})
    admin_address(_address(server))
    port = server.server_address[1]
    probe(interval_s=0.05)
    restarted = None
    try:
        online = _wait_online(client, True)
        assert online["admin_enabled"] is True
        assert online["version"] == "1.7.0"
        assert online["synchronized"] is True
        # 还没有任何下发记录：离线以外的条件都满足，但「最近一次下发已确认」未知。
        assert online["config_state"] == "abnormal"

        _close(server)
        offline = _wait_online(client, False)
        assert offline["admin_enabled"] is True
        assert offline["checked_at_ms"] >= online["checked_at_ms"]

        restarted = _admin_server({"version": "1.7.1", "synchronized": True}, port=port)
        back = _wait_online(client, True)
        assert back["version"] == "1.7.1"
    finally:
        _close(server)
        _close(restarted)


def test_default_interval_sees_the_gateway_leave_within_fifteen_seconds(
    client, admin_address, probe
):
    server = _admin_server({"version": "1.7.0", "synchronized": True})
    admin_address(_address(server))
    probe(interval_s=runtime_status.PROBE_INTERVAL_S)  # 用生产默认的 15 秒间隔。
    try:
        assert _wait_online(client, True)["online"] is True
        _close(server)
        started = time.monotonic()
        # 最坏情况 = 一个完整间隔再撞上一次探测超时（本机 Windows 对已关闭端口的
        # 连接拒绝本身要 ~2 秒；Linux/Docker 里是立即拒绝，所以实测更短）。
        budget = runtime_status.PROBE_INTERVAL_S + 3.0 + 1.0
        offline = _wait_online(client, False, timeout=budget + 1.5)
        elapsed = time.monotonic() - started
        assert offline["admin_enabled"] is True
        assert elapsed <= budget
    finally:
        _close(server)


def test_unsynchronized_or_erroring_gateway_is_abnormal(client, admin_address, probe):
    server = _admin_server({"version": "1.7.0", "synchronized": False})
    admin_address(_address(server))
    probe(interval_s=0.05)
    try:
        unsynced = _wait_online(client, True)
        assert unsynced["synchronized"] is False
        assert unsynced["config_state"] == "abnormal"
        assert unsynced["config_state_label"] == "异常"

        _answer(server, {"version": "1.7.0", "synchronized": True, "lastError": "热加载失败"})
        broken = _wait_until(
            lambda: (body := _runtime(client))["last_error"] == "热加载失败" and body
        )
        assert broken["synchronized"] is True
        assert broken["config_state"] == "abnormal"
    finally:
        _close(server)


def test_a_synchronized_gateway_with_a_confirmed_apply_is_normal(
    client, engine_and_sessionmaker, admin_address, probe
):
    _, factory = engine_and_sessionmaker
    _add_revision(factory, "rev_active", "active", 10)
    server = _admin_server({"version": "1.7.0", "synchronized": True})
    admin_address(_address(server))
    probe(interval_s=0.05)
    try:
        body = _wait_until(lambda: (b := _runtime(client))["config_state"] == "ok" and b)
        assert body["config_state_label"] == "正常"
        assert body["last_apply_confirmed"] is True
        assert body["online"] is True
    finally:
        _close(server)


def test_admin_off_is_unknown_and_probes_nothing(client, admin_address, probe):
    admin_address("off")
    monitor = probe(interval_s=0.05)
    assert monitor.snapshot().available is False
    body = _runtime(client)
    assert body["admin_enabled"] is False
    assert body["online"] is False
    assert body["config_state"] == "unknown"
    assert body["config_state_label"] == "无法确认"
    assert body["checked_at_ms"] == 0
    assert body["checked_at"] == ""


def test_last_apply_confirmed_follows_the_newest_revision(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _add_revision(factory, "rev_first", "active", 10)
    assert _runtime(client)["last_apply_confirmed"] is True
    _add_revision(factory, "rev_latest", "failed", 20)
    assert _runtime(client)["last_apply_confirmed"] is False


def test_system_status_keeps_notice_fields_and_adds_runtime_and_startup(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    client.app.state.telemetry_last_push_at_ms = 1_700_000_000_000
    response = client.get(SYSTEM_STATUS_URL)
    assert response.status_code == 200, response.text
    body = response.json()
    assert {"checked_at", "backend_version", "checks", "notices"} <= set(body)
    runtime = body["runtime"]
    assert runtime["config_state"] == "unknown"
    assert runtime["last_attempt_push_at_ms"] == 1_700_000_000_000
    assert runtime["last_attempt_push_at"].endswith("Z")
    assert body["startup"] is None

    client.app.state.startup_report = startup_checks(session_factory=factory)
    body = client.get(SYSTEM_STATUS_URL).json()
    startup = body["startup"]
    assert startup["necessary_ok"] is True
    degraded = {item["key"]: item for item in startup["degraded"]}
    assert degraded["gateway_online"]["ok"] is False
    assert "无法确认" in degraded["gateway_online"]["detail"]


def test_a_push_stamps_the_attempt_chain_time(monkeypatch):
    monkeypatch.setenv("SLIPSTREAM_AG_TRACE_TOKEN", "push-secret")
    pushes: list[int] = []
    app = create_telemetry_app(lambda attempts: len(attempts), on_push=pushes.append)
    assert app.state.last_attempt_push_at_ms == 0
    with TestClient(app) as client:
        rejected = client.post(
            TRACE_PATH,
            content=e19_export(),
            headers={**CONTENT_TYPE, "authorization": "Bearer wrong"},
        )
        assert rejected.status_code == 401
        assert app.state.last_attempt_push_at_ms == 0
        accepted = client.post(
            TRACE_PATH,
            content=e19_export(),
            headers={**CONTENT_TYPE, "authorization": "Bearer push-secret"},
        )
        assert accepted.status_code == 200
        stamped = app.state.last_attempt_push_at_ms
        assert stamped > 0
        assert pushes == [stamped]


def test_wire_telemetry_mirrors_the_push_time_onto_the_console(monkeypatch):
    monkeypatch.setenv("SLIPSTREAM_AG_TRACE_TOKEN", "push-secret")
    app = FastAPI()
    receiver = wire_telemetry(app, lambda attempts: len(attempts))
    assert app.state.telemetry_last_push_at_ms == 0
    with TestClient(receiver.app) as client:
        accepted = client.post(
            TRACE_PATH,
            content=e19_export(),
            headers={**CONTENT_TYPE, "authorization": "Bearer push-secret"},
        )
        assert accepted.status_code == 200
    assert app.state.telemetry_last_push_at_ms > 0


def test_the_app_lifespan_starts_and_stops_the_probe(client, admin_address):
    """W4 甲-3：循环挂在应用生命周期上，启动时先探测一次。"""
    server = _admin_server({"version": "1.7.0", "synchronized": True})
    admin_address(_address(server))
    try:
        with TestClient(client.app) as entered:
            monitor = entered.app.state.runtime_probe
            assert monitor.running is True
            entered.cookies.update(client.cookies)
            body = entered.get(RUNTIME_URL).json()
            assert body["online"] is True
            assert body["version"] == "1.7.0"
        assert client.app.state.runtime_probe.running is False
    finally:
        _close(server)
