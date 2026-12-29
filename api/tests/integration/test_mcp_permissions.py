"""Ticket 01: independent MCP manage/use permissions over the real HTTP API."""

from __future__ import annotations

import pytest
from tests.conftest import _app_client, make_admin, new_session_token

from l06_api.deps import SESSION_COOKIE


def _client_with_custom_role(
    admin_client,
    factory,
    *,
    role_name: str,
    permissions: list[str],
    username: str,
):
    created = admin_client.post(
        "/api/v1/roles",
        json={"name": role_name, "permissions": permissions},
    )
    assert created.status_code == 201, created.text
    role = created.json()
    assert role["permissions"] == sorted(permissions)
    user_id = make_admin(factory, username=username, role=role["key"])
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return client, role


def test_builtin_roles_default_mcp_grants_and_stay_locked(client):
    rows = client.get("/api/v1/roles").json()["items"]
    by_key = {row["key"]: row for row in rows}
    assert {"mcp:manage", "mcp:use"} <= set(by_key["admin"]["permissions"])
    for key in ("customer", "reseller"):
        granted = set(by_key[key]["permissions"])
        assert "mcp:use" in granted
        assert "mcp:manage" not in granted
    # 内置角色仍不可编辑：不能通过 PATCH 去掉默认授予的 mcp:use。
    for key in ("admin", "customer", "reseller"):
        patched = client.patch("/api/v1/roles/" + by_key[key]["id"], json={"permissions": []})
        assert patched.status_code == 409, (key, patched.text)


def test_new_custom_role_defaults_to_mcp_use_and_explicit_exclusion_is_respected(client):
    omitted = client.post("/api/v1/roles", json={"name": "默认使用权"})
    assert omitted.status_code == 201, omitted.text
    role = omitted.json()
    assert role["permissions"] == ["mcp:use"]

    empty = client.post("/api/v1/roles", json={"name": "显式排除", "permissions": []})
    assert empty.status_code == 201, empty.text
    assert empty.json()["permissions"] == []

    explicit = client.post(
        "/api/v1/roles",
        json={"name": "显式只读报表", "permissions": ["reports:read"]},
    )
    assert explicit.status_code == 201, explicit.text
    assert explicit.json()["permissions"] == ["reports:read"]

    # 创建后可以明确去掉，再明确加回。
    removed = client.patch(
        "/api/v1/roles/" + role["id"],
        json={"permissions": ["reports:read"]},
    )
    assert removed.status_code == 200, removed.text
    assert removed.json()["permissions"] == ["reports:read"]
    restored = client.patch(
        "/api/v1/roles/" + role["id"],
        json={"permissions": ["reports:read", "mcp:use"]},
    )
    assert restored.status_code == 200, restored.text
    assert restored.json()["permissions"] == ["mcp:use", "reports:read"]


@pytest.mark.parametrize(
    "granted",
    [
        ["policies:write"],
        ["config:write"],
        ["settings:write"],
        ["mcp:use"],
        ["policies:read", "policies:write", "config:write", "settings:write", "mcp:use"],
    ],
)
def test_legacy_mcp_paths_stay_retired_for_ordinary_governance_roles(
    client, engine_and_sessionmaker, granted
):
    _, factory = engine_and_sessionmaker
    actor, _ = _client_with_custom_role(
        client,
        factory,
        role_name="普通治理非 MCP 管理",
        permissions=granted,
        username="mcp-denied",
    )
    server = {"name": "blocked", "transport": "sse", "host": "https://mcp.example/sse"}
    for response in (
        actor.get("/api/v1/mcp-servers"),
        actor.put("/api/v1/mcp-servers", json={"servers": [server]}),
        actor.post("/api/v1/mcp-servers/validate", json={"servers": [server]}),
    ):
        assert response.status_code == 410, response.text
        assert response.json()["code"] == "ENDPOINT_RETIRED"
    bundle = actor.put(
        "/api/v1/policy-bundle",
        json={"mcp": {"version": 1, "config": {"servers": [server]}}},
    )
    assert bundle.status_code in {403, 422}, bundle.text
    assert bundle.json()["code"] in {"FORBIDDEN", "VALIDATION_ERROR"}
    # 旧定义不可能借这些角色落库：管理员看到的仍是退场拒绝，设置行 MCP 版本未推进。
    assert client.get("/api/v1/mcp-servers").status_code == 410
    row = client.get("/api/v1/settings").json()
    assert set(row["versions"]) == {"ops", "policy", "guardrail"}


def test_mcp_manage_only_keeps_permission_separation_but_legacy_path_is_retired(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    manager, _ = _client_with_custom_role(
        client,
        factory,
        role_name="仅 MCP 管理",
        permissions=["mcp:manage"],
        username="mcp-manager",
    )
    me = manager.get("/api/v1/auth/me").json()
    assert me["permissions"] == ["mcp:manage"]
    assert "mcp:use" not in me["permissions"]
    assert manager.get("/api/v1/policies").status_code == 403
    server = {"name": "search", "transport": "sse", "host": "https://mcp.example/sse"}
    for response in (
        manager.get("/api/v1/mcp-servers"),
        manager.put("/api/v1/mcp-servers", json={"servers": [server]}),
        manager.post("/api/v1/mcp-servers/validate", json={"servers": [server]}),
    ):
        assert response.status_code == 410, response.text
        assert response.json()["code"] == "ENDPOINT_RETIRED"
    assert manager.put(
        "/api/v1/policy-bundle",
        json={"mcp": {"version": 1, "config": {"servers": [server]}}},
    ).status_code in {403, 422}


def test_mcp_use_only_grants_no_management_capability(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    user, _ = _client_with_custom_role(
        client,
        factory,
        role_name="仅 MCP 使用",
        permissions=["mcp:use"],
        username="mcp-user-only",
    )
    me = user.get("/api/v1/auth/me").json()
    assert me["permissions"] == ["mcp:use"]
    legacy = user.get("/api/v1/mcp-servers")
    assert legacy.status_code == 410
    assert legacy.json()["code"] == "ENDPOINT_RETIRED"
    for path in (
        "/api/v1/policies",
        "/api/v1/roles",
        "/api/v1/permissions",
        "/api/v1/users",
        "/api/v1/audit-logs",
    ):
        assert user.get(path).status_code == 403, path
    patch = user.patch("/api/v1/roles/anything", json={"permissions": ["mcp:manage"]})
    assert patch.status_code == 403


def test_policies_write_only_saves_without_echoing_legacy_mcp_and_admin_cannot_read_it(
    client, engine_and_sessionmaker
):
    """治理写权仍可保存流量策略；旧 MCP 原文对管理员与普通角色都不再回显。"""
    import json

    from l04_repo.orm import SettingsORM
    from l04_repo.repository import ensure_settings_row

    _, factory = engine_and_sessionmaker
    secret_value = "mcp-env-sentinel-7f3c"
    with factory() as session:
        row = ensure_settings_row(session)
        row.mcp_json = json.dumps(
            {
                "servers": [
                    {
                        "name": "private-search",
                        "transport": "stdio",
                        "cmd": "/opt/private/mcp-server",
                        "args": ["--secret-mode"],
                        "env": {"API_TOKEN": secret_value},
                    }
                ]
            }
        )
        session.commit()
    policy = client.get("/api/v1/policies").json()
    writer, _ = _client_with_custom_role(
        client,
        factory,
        role_name="仅策略治理写",
        permissions=["policies:read", "policies:write"],
        username="policies-writer",
    )
    assert writer.get("/api/v1/mcp-servers").status_code == 410
    response = writer.put(
        "/api/v1/policy-bundle",
        json={"policies": {"version": policy["version"], "config": policy["config"]}},
    )
    assert response.status_code == 200, response.text
    assert "mcp" not in response.json()
    for forbidden in (secret_value, "private-search", "/opt/private/mcp-server", "--secret-mode"):
        assert forbidden not in response.text
    admin_view = client.get("/api/v1/mcp-servers")
    assert admin_view.status_code == 410
    for forbidden in (secret_value, "private-search", "/opt/private/mcp-server", "--secret-mode"):
        assert forbidden not in admin_view.text
    with factory() as session:
        row = session.get(SettingsORM, 1)
        assert row is not None and secret_value in row.mcp_json, "运行时不得读改写隐藏墓碑列"


def test_legacy_mcp_admin_endpoints_reject_anonymous(anon_client):
    assert anon_client.get("/api/v1/mcp-servers").status_code == 401
    saved = anon_client.put("/api/v1/mcp-servers", json={"servers": []})
    validated = anon_client.post("/api/v1/mcp-servers/validate", json={"servers": []})
    assert saved.status_code == 401
    assert validated.status_code == 401


def test_default_mcp_use_does_not_survive_disabled_or_deleted_account(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    active_id = make_admin(factory, username="mcp-customer", role="customer")
    customer = _app_client(factory)
    customer.cookies.set(SESSION_COOKIE, new_session_token(factory, active_id))
    me = customer.get("/api/v1/auth/me").json()
    assert "mcp:use" in me["permissions"]
    assert "mcp:manage" not in me["permissions"]

    # 即使直接为停用账号造了会话行，中间件也拒绝按默认角色授予使用权。
    disabled_id = make_admin(factory, username="mcp-disabled", role="customer", status="disabled")
    disabled = _app_client(factory)
    disabled.cookies.set(SESSION_COOKIE, new_session_token(factory, disabled_id))
    assert disabled.get("/api/v1/auth/me").status_code == 401

    deleted = client.delete("/api/v1/users/" + active_id)
    assert deleted.status_code == 200, deleted.text
    assert customer.get("/api/v1/auth/me").status_code == 401
    stale = _app_client(factory)
    stale.cookies.set(SESSION_COOKIE, new_session_token(factory, active_id))
    assert stale.get("/api/v1/auth/me").status_code == 401
