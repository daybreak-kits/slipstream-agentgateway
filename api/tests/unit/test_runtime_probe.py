"""W10 ticket 55: read-only runtime probe of the gateway's own admin API (甲-3).

Seam: AgentgatewayAdapter.probe_runtime() and the SPI fallback probe_runtime().
The gateway answers are scripted by a local HTTP server, so the real binary is
never required. W10 ticket 01 moved the dial address to the caller: the system
layer resolves settings/deployment into one base URL and the adapter appends
its own /api/runtime and /api/config/effective paths.
"""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from l02_domain.ir import GatewayIR
from l03_adapters.agentgateway.adapter import AgentgatewayAdapter
from l03_adapters.agentgateway.render import render_config
from l03_adapters.spi import RuntimeInfo, probe_runtime


def _adapter(config_dir: str) -> AgentgatewayAdapter:
    return AgentgatewayAdapter(config_dir)


def _base(address: str, prefix: str = "") -> str:
    return f"http://{address}{prefix}"


@contextmanager
def _admin_api(answer: Callable[[], tuple[int, dict | str]]) -> Iterator[tuple[str, list[str]]]:
    """Serve GET /api/runtime on a loopback port; records every requested path."""
    seen: list[str] = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802 - http.server naming
            seen.append(self.path)
            status, body = answer()
            payload = body if isinstance(body, str) else json.dumps(body)
            raw = payload.encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def log_message(self, *args) -> None:  # silence the test log
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        host, port = server.server_address[:2]
        yield f"{host}:{port}", seen
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def test_probe_reads_version_sync_and_last_error(tmp_path):
    with _admin_api(lambda: (200, {"version": "1.7.0", "synchronized": True, "lastError": ""})) as (
        address,
        seen,
    ):
        started = int(time.time() * 1000)
        info = _adapter(str(tmp_path)).probe_runtime(_base(address))

    assert seen == ["/api/runtime"]
    assert isinstance(info, RuntimeInfo)
    assert info.available is True
    assert info.online is True
    assert info.version == "1.7.0"
    assert info.synchronized is True
    assert info.last_error == ""
    assert info.checked_at_ms >= started


def test_probe_tolerates_alias_field_names(tmp_path):
    with _admin_api(
        lambda: (
            200,
            {"runtime": {"buildVersion": "1.7.0", "synced": "true", "last_error": "配置有误"}},
        )
    ) as (address, _seen):
        info = _adapter(str(tmp_path)).probe_runtime(_base(address))

    assert (info.online, info.version, info.synchronized, info.last_error) == (
        True,
        "1.7.0",
        True,
        "配置有误",
    )


def test_probe_reads_the_real_pinned_body_shape(tmp_path):
    """AG 1.7 的真实响应：build.version 与 configReload.synchronized/lastError。"""

    with _admin_api(
        lambda: (
            200,
            {
                "user": None,
                "build": {
                    "version": "1.7.0",
                    "gitRevision": "26f5aebe99a36a037fe54f8080a608aca5547e15",
                    "rustVersion": "1.99.0",
                    "buildProfile": "release",
                    "buildTarget": "x86_64-pc-windows-msvc",
                },
                "ui": {"gatewayMode": "standalone", "configStoreMode": "file"},
                "configReload": {"synchronized": True, "lastError": None},
            },
        )
    ) as (address, _seen):
        info = _adapter(str(tmp_path)).probe_runtime(_base(address))

    assert (info.online, info.version, info.synchronized, info.last_error) == (
        True,
        "1.7.0",
        True,
        "",
    )


def test_probe_reports_offline_when_the_gateway_is_down(tmp_path):
    # Reserve then release one port: nothing is listening there any more.
    import socket

    holder = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    holder.bind(("127.0.0.1", 0))
    address = f"127.0.0.1:{holder.getsockname()[1]}"
    holder.close()

    info = _adapter(str(tmp_path)).probe_runtime(_base(address))

    assert info.available is True  # the interface is configured, we just cannot reach it
    assert info.online is False
    assert info.checked_at_ms > 0


def test_probe_without_a_dial_base_is_unavailable_without_any_request(tmp_path):
    with _admin_api(lambda: (200, {"version": "1.7.0"})) as (_address, seen):
        info = _adapter(str(tmp_path)).probe_runtime("")

    assert seen == []
    assert info.available is False
    assert info.online is False
    assert info.checked_at_ms == 0


def test_probe_uses_the_caller_supplied_base_and_keeps_its_path_prefix(tmp_path):
    """管理地址可以是反向代理下的基址：/gateway → /gateway/api/runtime。"""
    with _admin_api(lambda: (200, {"version": "1.7.0", "synchronized": True})) as (
        address,
        seen,
    ):
        info = _adapter(str(tmp_path)).probe_runtime(_base(address, "/gateway"))

    assert seen == ["/gateway/api/runtime"]
    assert info.online is True


def test_config_matches_uses_the_supplied_base_and_effective_config_path(tmp_path):
    ir = GatewayIR(revision="rev_probe", upstreams=(), models=(), public_models=(), api_keys=())
    expected = render_config(ir, 3600)
    expected["config"].pop("session", None)

    with _admin_api(lambda: (200, expected)) as (address, seen):
        matches = _adapter(str(tmp_path)).config_matches(ir, _base(address, "/prefix"))

    assert seen == ["/prefix/api/config/effective"]
    assert matches is True


def test_an_adapter_without_the_probe_defaults_to_unavailable():
    """The interface definition carries the default: fake adapters need no method."""
    assert probe_runtime(object(), "http://127.0.0.1:15000") == RuntimeInfo.unavailable()
