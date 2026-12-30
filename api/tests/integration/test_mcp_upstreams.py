"""Admin-configurable upstream MCPs: canonical public path, write-only auth and live RBAC."""

from __future__ import annotations

import json
import uuid

from sqlalchemy import select
from tests.conftest import give_funded_key, make_admin

from l03_adapters.http_mcp_upstream import UpstreamDiscovery
from l04_repo.orm import McpUpstreamORM
from l05_service import mcp_upstreams


def _name(prefix="search"):
    return prefix + "-" + uuid.uuid4().hex[:6]


def _http_payload(name, **extra):
    return {
        "service_name": name,
        "display_name": "真实搜索",
        "description": "管理员配置的远程搜索",
        "transport": "http",
        "url": "https://mcp.example.com/mcp",
        "auth": {"type": "bearer", "token": "tok_UPSTREAM_SYNTHETIC_91f3"},
        **extra,
    }


def _discovery():
    return UpstreamDiscovery(
        protocol_version="2025-03-26",
        server_name="real-search",
        tools=(
            {
                "name": "web_search",
                "description": "Search the public web",
                "input_schema": json.dumps(
                    {"type": "object", "properties": {"query": {"type": "string"}}}
                ),
            },
        ),
    )


def _fake_upstreams(monkeypatch, calls):
    def discover(row, creds):
        calls.append(
            (
                "discover",
                creds.get("type") or "env",
                creds.get("value") or tuple(creds.get("env", {})),
            )
        )
        return _discovery()

    def call(row, creds, method, name="", arguments=None):
        calls.append((method, name, arguments))
        if method == "discover":
            return _discovery()
        return {
            "is_error": False,
            "content": [{"type": "text", "text": "真实结果"}],
            "structured_content": {"ok": True},
        }

    monkeypatch.setattr(mcp_upstreams, "_discover_row", discover)
    monkeypatch.setattr(mcp_upstreams, "_call_upstream", call)


def test_admin_saves_write_only_credentials_and_real_probe_enables(
    client, engine_and_sessionmaker, monkeypatch
):
    calls = []
    _fake_upstreams(monkeypatch, calls)
    name = _name()
    created = client.post("/api/v1/mcp/upstreams", json=_http_payload(name))
    assert created.status_code == 201, created.text
    row = created.json()
    assert row["enabled"] is False and row["version"] == 1 and row["configured_secret"] is True
    assert row["endpoint_path"] == "/v1/mcp/" + name and row["tools"] == []
    assert "tok_UPSTREAM_SYNTHETIC_91f3" not in created.text
    assert calls == []
    _, factory = engine_and_sessionmaker
    with factory() as session:
        stored = session.scalars(
            select(McpUpstreamORM).where(McpUpstreamORM.service_name == name)
        ).one()
        assert "tok_UPSTREAM_SYNTHETIC_91f3" not in stored.credentials_enc
        assert "tok_UPSTREAM_SYNTHETIC_91f3" not in stored.config_json
    tested = client.post(f"/api/v1/mcp/upstreams/{row['id']}/test")
    assert tested.status_code == 200 and tested.json()["tool_count"] == 1
    enabled = client.patch(
        f"/api/v1/mcp/upstreams/{row['id']}", json={"version": 1, "enabled": True}
    )
    assert enabled.status_code == 200, enabled.text
    assert enabled.json()["enabled"] is True and enabled.json()["version"] == 2
    assert enabled.json()["tools"] == [
        {"name": "web_search", "description": "Search the public web"}
    ]
    assert "tok_UPSTREAM_SYNTHETIC_91f3" not in enabled.text


def test_public_name_service_routes_by_slug_and_old_implementation_paths_are_gone(
    client, engine_and_sessionmaker, monkeypatch
):
    calls = []
    _fake_upstreams(monkeypatch, calls)
    name = _name("web")
    created = client.post("/api/v1/mcp/upstreams", json=_http_payload(name))
    row = created.json()
    enabled = client.patch(
        f"/api/v1/mcp/upstreams/{row['id']}", json={"version": 1, "enabled": True}
    )
    assert enabled.status_code == 200 and enabled.json()["enabled"] is True
    _, factory = engine_and_sessionmaker
    admin_id = make_admin(factory, username="ups-admin-" + uuid.uuid4().hex[:8], role="admin")
    key = give_funded_key(factory, admin_id)["plaintext"]
    headers = {"Authorization": "Bearer " + key}
    listing = client.get("/v1/mcp", headers=headers)
    assert listing.status_code == 200, listing.text
    assert listing.json()["items"][0]["service_name"] == name
    assert (
        row["id"] not in listing.text
        and "mcp.example.com" not in listing.text
        and "tok_UPSTREAM" not in listing.text
    )
    init = client.post(
        f"/v1/mcp/{name}",
        headers=headers,
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"protocolVersion": "2025-03-26"},
        },
    )
    assert (
        init.status_code == 200
        and init.json()["result"]["serverInfo"]["name"] == "slipstream/" + name
    )
    listed = client.post(
        f"/v1/mcp/{name}", headers=headers, json={"jsonrpc": "2.0", "id": 2, "method": "tools/list"}
    )
    assert listed.status_code == 200 and listed.json()["result"]["tools"][0]["name"] == "web_search"
    called = client.post(
        f"/v1/mcp/{name}",
        headers=headers,
        json={
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "web_search", "arguments": {"query": "mcp"}},
        },
    )
    assert called.status_code == 200, called.text
    assert called.json()["result"]["content"][0]["text"] == "真实结果"
    assert called.json()["result"]["structuredContent"] == {"ok": True}
    for path in ("/mcp/v1/services", "/v1/mcp/services/" + name, "/v1/mcp/services/" + row["id"]):
        old = client.get(path, headers=headers)
        assert old.status_code == 404 and old.headers["content-type"].startswith("application/json")
    for retired_path in (
        "/v1/mcp/services",
        "/v1/mcp/services/" + name,
        "/mcp/v1",
        "/mcp/v1/services/" + name,
    ):
        for method in ("get", "post"):
            kwargs = {"headers": headers}
            if method == "post":
                kwargs["json"] = {"jsonrpc": "2.0", "id": 1, "method": "ping"}
            retired = getattr(client, method)(retired_path, **kwargs)
            assert retired.status_code == 404 and "not found" in retired.text, (
                retired_path,
                method,
                retired.status_code,
            )
    assert (
        client.post(
            "/v1/mcp/" + row["id"],
            headers=headers,
            json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
        ).status_code
        == 403
    )


def test_client_key_role_audience_and_admin_management_boundaries(
    client, engine_and_sessionmaker, monkeypatch, login_cookies
):
    calls = []
    _fake_upstreams(monkeypatch, calls)
    name = _name()
    created = client.post(
        "/api/v1/mcp/upstreams",
        json=_http_payload(name, audience_mode="restricted_roles", audience_roles=["admin"]),
    ).json()
    enabled = client.patch(
        f"/api/v1/mcp/upstreams/{created['id']}", json={"version": 1, "enabled": True}
    )
    assert enabled.json()["enabled"] is True
    _, factory = engine_and_sessionmaker
    admin_id = make_admin(factory, username="ups-admin-" + uuid.uuid4().hex[:8], role="admin")
    admin_key = give_funded_key(factory, admin_id)["plaintext"]
    customer_id = make_admin(factory, username="ups-" + uuid.uuid4().hex[:8], role="customer")
    customer_key = give_funded_key(factory, customer_id)["plaintext"]
    allowed = client.get("/v1/mcp", headers={"Authorization": "Bearer " + admin_key})
    assert [item["service_name"] for item in allowed.json()["items"]] == [name]
    denied = client.get("/v1/mcp", headers={"Authorization": "Bearer " + customer_key})
    assert denied.status_code == 200 and denied.json()["items"] == []
    denied_rpc = client.post(
        f"/v1/mcp/{name}",
        headers={"Authorization": "Bearer " + customer_key},
        json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
    )
    assert denied_rpc.status_code == 403 and "真实搜索" not in denied_rpc.text
    assert client.get("/v1/mcp").status_code == 401
    assert (
        client.get(
            f"/v1/mcp/{name}?token=x", headers={"Authorization": "Bearer " + admin_key}
        ).status_code
        == 405
    )
    # A valid consumer key is not an admin management credential.
    admin_api = client.get(
        "/api/v1/mcp/upstreams", headers={"Authorization": "Bearer " + admin_key}
    )
    assert admin_api.status_code == 200
    # Invalid names/credentials are rejected without echo.
    bad = client.post(
        "/api/v1/mcp/upstreams",
        json=_http_payload("Bad Name", auth={"type": "bearer", "token": "tok_NEVER_ECHO_THIS"}),
    )
    assert bad.status_code == 422 and "tok_NEVER_ECHO_THIS" not in bad.text
    invalid_role = client.post(
        "/api/v1/mcp/upstreams",
        json=_http_payload(
            _name(), audience_mode="restricted_roles", audience_roles=["no-such-role"]
        ),
    )
    assert invalid_role.status_code == 422


def test_stdio_saving_keeps_env_values_encrypted_and_clear_replacement_semantics(
    client, engine_and_sessionmaker, monkeypatch
):
    from l01_core.settings import reset_settings_cache

    monkeypatch.setenv("SLIPSTREAM_MCP_RUNNER_URL", "http://mcp-runner:3720")
    monkeypatch.setenv("SLIPSTREAM_MCP_RUNNER_SERVICE_TOKEN", "r" * 48)
    reset_settings_cache()
    calls = []
    _fake_upstreams(monkeypatch, calls)
    name = _name("local")
    payload = {
        "service_name": name,
        "transport": "stdio",
        "command": "python",
        "args": ["-m", "mcp_9rt_search"],
        "env": {
            "NINEROUTER_URL": "http://9router:20128/v1",
            "NINEROUTER_KEY": "tok_STDIO_SECRET_123456",
        },
    }
    row = client.post("/api/v1/mcp/upstreams", json=payload).json()
    assert (
        row["env_names"] == ["NINEROUTER_KEY", "NINEROUTER_URL"]
        and row["configured_secret"] is True
    )
    assert "tok_STDIO_SECRET_123456" not in json.dumps(row)
    changed = client.patch(
        f"/api/v1/mcp/upstreams/{row['id']}",
        json={
            "version": 1,
            "args": ["-m", "mcp_9rt_search", "--check"],
            "env": {"NINEROUTER_MODEL": "default"},
            "clear_env": ["NINEROUTER_URL"],
        },
    )
    assert changed.status_code == 200, changed.text
    assert (
        changed.json()["env_names"] == ["NINEROUTER_KEY", "NINEROUTER_MODEL"]
        and changed.json()["version"] == 2
    )
    assert calls == []
    enabled = client.patch(
        f"/api/v1/mcp/upstreams/{row['id']}", json={"version": 2, "enabled": True}
    )
    assert enabled.status_code == 200 and enabled.json()["enabled"] is True, enabled.text
    assert any(call[0] == "discover" for call in calls)
    removed = client.delete(f"/api/v1/mcp/upstreams/{row['id']}?version=3")
    assert removed.status_code == 409
    disabled = client.patch(
        f"/api/v1/mcp/upstreams/{row['id']}", json={"version": 3, "enabled": False}
    )
    assert disabled.json()["enabled"] is False and disabled.json()["version"] == 4
    assert client.delete(f"/api/v1/mcp/upstreams/{row['id']}?version=4").status_code == 204
