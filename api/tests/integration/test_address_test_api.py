"""W10 ticket 65: the read-only address probe endpoint.

Seam: POST /api/v1/settings/addresses/test against a scripted local HTTP
server. Assertions pin the operator contract: JSON (even 4xx/5xx) means the
address is reachable, HTML/transport failures do not, and a probe never writes
settings, bumps the ops version or creates a config revision.
"""

from __future__ import annotations

import socket
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from sqlalchemy import func, select

from l04_repo.orm import ConfigRevisionORM
from l06_api import routers_meta

TEST_PATH = "/api/v1/settings/addresses/test"


@contextmanager
def _server(
    answer: Callable[[], tuple[int, str, str]],
) -> Iterator[tuple[str, list[str]]]:
    """Serve one scripted GET; records every requested path."""
    seen: list[str] = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802 - http.server naming
            seen.append(self.path)
            status, body, content_type = answer()
            raw = body.encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", content_type)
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
        yield f"http://{host}:{port}", seen
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def _post(client, key: str, base_url: str):
    return client.post(TEST_PATH, json={"key": key, "base_url": base_url})


def _settings(client) -> tuple[dict, dict[str, str]]:
    body = client.get("/api/v1/settings").json()
    return body, {item["key"]: item["value"] for item in body["items"]}


def test_the_probe_requires_settings_read(anon_client, login_cookies):
    assert _post(anon_client, "gateway_base_url", "http://gw:3600").status_code == 401

    customer = login_cookies("customer")
    denied = anon_client.post(
        TEST_PATH,
        cookies=customer,
        json={"key": "gateway_base_url", "base_url": "http://gw:3600"},
    )
    assert denied.status_code == 403


def test_json_200_returns_the_probe_facts_for_the_public_address(client):
    with _server(lambda: (200, '{"data": [{"id": "glm"}]}', "application/json")) as (
        address,
        seen,
    ):
        response = _post(client, "gateway_base_url", address + "/slipstream/")

    assert response.status_code == 200, response.text
    body = response.json()
    assert seen == ["/slipstream/v1/models"]
    assert body["probe_url"] == address + "/slipstream/v1/models"
    assert body["http_status"] == 200
    assert body["content_type"] == "application/json"
    assert body["is_json"] is True
    assert body["ok"] is True
    assert "连接正常" in body["message"]
    assert body["elapsed_ms"] >= 0


def test_json_404_counts_as_reachable(client):
    with _server(lambda: (404, '{"error": {"message": "missing"}}', "application/json")) as (
        address,
        _seen,
    ):
        response = _post(client, "gateway_internal_url", address)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["http_status"] == 404
    assert body["is_json"] is True
    assert body["ok"] is True
    assert "HTTP 404" in body["message"]


def test_html_200_is_reported_as_not_json(client):
    with _server(lambda: (200, "<html>portal</html>", "text/html; charset=utf-8")) as (
        address,
        _seen,
    ):
        response = _post(client, "gateway_internal_url", address)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["http_status"] == 200
    assert body["content_type"] == "text/html; charset=utf-8"
    assert body["is_json"] is False
    assert body["ok"] is False
    assert "不是 JSON" in body["message"]


def test_unreachable_address_is_a_failed_probe_not_a_5xx(client):
    holder = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    holder.bind(("127.0.0.1", 0))
    port = holder.getsockname()[1]
    holder.close()

    response = _post(client, "gateway_internal_url", f"http://127.0.0.1:{port}")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["ok"] is False
    assert body["http_status"] is None
    assert body["is_json"] is False
    assert "连接失败" in body["message"]


def test_the_management_address_uses_api_runtime(client):
    with _server(lambda: (200, '{"version": "1.7.0"}', "application/json")) as (
        address,
        seen,
    ):
        response = _post(client, "gateway_admin_url", address + "/gateway/")

    assert response.status_code == 200, response.text
    body = response.json()
    assert seen == ["/gateway/api/runtime"]
    assert body["probe_url"] == address + "/gateway/api/runtime"
    assert body["ok"] is True


def test_an_empty_address_is_rejected_before_any_probe(client):
    response = _post(client, "gateway_base_url", "  ")

    assert response.status_code == 422, response.text
    assert response.json()["code"] == "VALIDATION_ERROR"
    assert "地址为空" in response.json()["message"]


def test_an_invalid_address_reuses_the_save_rule(client):
    for key, bad in (
        ("gateway_base_url", "http://gw:3600/v1"),
        ("gateway_internal_url", "ftp://gw:3600"),
        ("gateway_admin_url", "http://gw:15000/api"),
    ):
        response = _post(client, key, bad)
        assert response.status_code == 422, (key, response.text)
        assert response.json()["code"] == "VALIDATION_ERROR"


def test_an_unknown_address_key_is_rejected(client):
    response = _post(client, "report_currency", "http://gw:3600")

    assert response.status_code == 422, response.text
    assert "未知的地址项" in response.json()["message"]


def test_a_probe_never_writes_settings_versions_or_revisions(
    client, engine_and_sessionmaker, monkeypatch
):
    _engine, factory = engine_and_sessionmaker
    before, before_values = _settings(client)
    with factory() as session:
        revisions_before = session.scalar(select(func.count()).select_from(ConfigRevisionORM))

    def forbidden(*_args, **_kwargs):
        raise AssertionError("probe must never call save_and_apply")

    monkeypatch.setattr(routers_meta, "save_and_apply", forbidden)

    with _server(lambda: (200, '{"data": []}', "application/json")) as (address, _seen):
        response = _post(client, "gateway_base_url", address)
    assert response.status_code == 200, response.text

    after, after_values = _settings(client)
    assert after_values == before_values
    assert after["versions"] == before["versions"]
    assert after["updated_at_ms"] == before["updated_at_ms"]
    with factory() as session:
        revisions_after = session.scalar(select(func.count()).select_from(ConfigRevisionORM))
    assert revisions_after == revisions_before
