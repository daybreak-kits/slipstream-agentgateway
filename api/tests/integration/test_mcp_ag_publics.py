"""AG-native public MCP configuration and per-request shared-key hook."""

from __future__ import annotations

import json
import uuid

from sqlalchemy import select
from tests.conftest import give_funded_key, make_admin

from l03_adapters.http_mcp_upstream import UpstreamDiscovery
from l04_repo.orm import ApiKeyORM, McpPublicORM, McpUpstreamORM
from l05_service import mcp_consumer, mcp_upstreams


def _name(prefix="ag"):
    return prefix + "-" + uuid.uuid4().hex[:6]


def _discovery():
    return UpstreamDiscovery(
        protocol_version="2025-03-26",
        server_name="real-search",
        tools=(
            {
                "name": "web_search",
                "description": "Search the public web",
                "input_schema": json.dumps({"type": "object"}),
            },
        ),
    )


def _seed_enabled_upstream(client, monkeypatch, prefix="search"):
    monkeypatch.setattr(mcp_upstreams, "_discover_row", lambda row, creds: _discovery())
    name = _name(prefix)
    created = client.post(
        "/api/v1/mcp/upstreams",
        json={
            "service_name": name,
            "display_name": "真实搜索",
            "transport": "http",
            "url": "https://mcp.example.com/mcp",
            "auth": {"type": "bearer", "token": "synthetic-upstream-token"},
        },
    )
    assert created.status_code == 201, created.text
    row = created.json()
    assert client.post(f"/api/v1/mcp/upstreams/{row['id']}/test").status_code == 200
    enabled = client.patch(
        f"/api/v1/mcp/upstreams/{row['id']}", json={"version": 1, "enabled": True}
    )
    assert enabled.status_code == 200, enabled.text
    return row["id"]


def test_admin_composes_public_mcp_from_upstream_tools_and_routes_config(
    client, engine_and_sessionmaker, monkeypatch
):
    upstream_id = _seed_enabled_upstream(client, monkeypatch)
    public_name = _name("public")
    payload = {
        "name": public_name,
        "display_name": "全部工具",
        "description": "由管理员挑选开放工具",
        "enabled": True,
        "tools": [{"upstream_id": upstream_id, "tool_name": "web_search"}],
    }
    created = client.post("/api/v1/mcp/publics", json=payload)
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["endpoint_path"] == "/mcp/" + public_name
    assert body["version"] == 1 and body["enabled"] is True
    assert body["tools"][0]["exposed_name"] == "web_search"
    public_id = body["id"]

    # Invalid tool selection fails before a row or apply is written.
    invalid = client.post(
        "/api/v1/mcp/publics",
        json={
            **payload,
            "name": _name("bad"),
            "tools": [{"upstream_id": upstream_id, "tool_name": "not_real"}],
        },
    )
    assert invalid.status_code == 422

    changed = client.patch(
        f"/api/v1/mcp/publics/{public_id}",
        json={"version": 1, "description": "已更新"},
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["version"] == 2 and changed.json()["description"] == "已更新"
    stale = client.patch(
        f"/api/v1/mcp/publics/{public_id}", json={"version": 1, "description": "旧版本"}
    )
    assert stale.status_code == 409
    listed = client.get("/api/v1/mcp/publics").json()
    assert [item["id"] for item in listed["items"]] == [public_id]

    deleted = client.delete(f"/api/v1/mcp/publics/{public_id}", params={"version": 2})
    assert deleted.status_code == 204
    _, factory = engine_and_sessionmaker
    with factory() as session:
        assert session.scalars(select(McpPublicORM)).all() == []
        upstream = session.scalars(select(McpUpstreamORM)).one()
        assert upstream.id == upstream_id


def test_shared_key_hook_reads_live_state_and_fails_closed(
    client, engine_and_sessionmaker, monkeypatch
):
    _, factory = engine_and_sessionmaker
    user_id = make_admin(factory, username="mcp-hook-" + uuid.uuid4().hex[:8], role="admin")
    key = give_funded_key(factory, user_id)["plaintext"]
    good = client.post(
        "/internal/agentgateway/mcp-authz", headers={"Authorization": "Bearer " + key}
    )
    assert good.status_code == 200 and good.content == b""
    bad = client.post(
        "/internal/agentgateway/mcp-authz", headers={"Authorization": "Bearer sk-wrong"}
    )
    assert bad.status_code == 401 and bad.content == b""

    orig = mcp_consumer.require_use_permission

    def no_grant(session, principal):
        raise mcp_consumer.McpConsumerError(403, "forbidden")

    monkeypatch.setattr(mcp_consumer, "require_use_permission", no_grant)
    denied = client.post(
        "/internal/agentgateway/mcp-authz", headers={"Authorization": "Bearer " + key}
    )
    assert denied.status_code == 403 and denied.content == b""
    monkeypatch.setattr(mcp_consumer, "require_use_permission", orig)

    # No cached decision: disabling the shared key takes effect next request.
    with factory() as session:
        key_row = session.scalars(select(ApiKeyORM).where(ApiKeyORM.user_id == user_id)).one()
        key_row.status = "disabled"
        session.commit()
    after = client.post(
        "/internal/agentgateway/mcp-authz", headers={"Authorization": "Bearer " + key}
    )
    assert after.status_code == 401 and after.content == b""
