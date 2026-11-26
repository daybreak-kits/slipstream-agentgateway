"""Role/permission behavior over the HTTP admin API (ticket 03).

Covers the 403 gate, built-in role protection, /api/v1/auth/me permission lists,
custom roles granting exactly their own keys, and role assignment persistence.
"""

from __future__ import annotations

import json

from sqlalchemy import select
from tests.conftest import _app_client, make_admin, new_session_token

from l04_repo.orm import AdminRoleORM
from l05_service import rbac, roles
from l06_api.deps import SESSION_COOKIE


def _client_for(factory, role: str, username: str = "") -> tuple[object, str]:
    admin_id = make_admin(
        factory,
        username=username or ("rbac-" + role + "-x"),
        role=role,
    )
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
    return client, admin_id


def test_me_returns_permission_list_for_admin(client):
    body = client.get("/api/v1/auth/me").json()
    assert body["role"] == "admin"
    permissions = body["permissions"]
    assert isinstance(permissions, list) and permissions == sorted(permissions)
    assert {"users:read", "billing:cost", "roles:write", "playground:use"} <= set(permissions)


def test_customer_me_has_spend_but_no_cost(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    client, _ = _client_for(factory, "customer")
    me = client.get("/api/v1/auth/me").json()
    assert me["role"] == "customer"
    assert "billing:spend" in me["permissions"]
    assert "billing:cost" not in me["permissions"]
    assert "users:create" not in me["permissions"]


def test_customer_write_is_forbidden_with_403(client, login_cookies):
    response = client.post(
        "/api/v1/upstreams",
        json={"base_url": "https://v.example/v1", "api_style": "openai_chat", "api_key": "sk-v"},
        cookies=login_cookies("customer"),
    )
    assert response.status_code == 403
    assert response.json()["code"] == "FORBIDDEN"


def test_reseller_creates_client_users_but_not_admins(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    client, _ = _client_for(factory, "reseller")
    assert client.get("/api/v1/users").status_code == 200
    created = client.post("/api/v1/users", json={"name": "sub-user", "balance_micro": 0})
    assert created.status_code == 201
    # ADR-019: there is no separate admin table any more; the old separate admin
    # surface is gone and the guard moved to role grants (only 管理用户 may
    # anoint another admin).
    anointed = client.post("/api/v1/users", json={"name": "rogue-admin", "role": "admin"})
    assert anointed.status_code == 403


def test_builtin_roles_are_listed_and_protected(client):
    listed = client.get("/api/v1/roles")
    assert listed.status_code == 200
    rows = listed.json()["items"]
    by_key = {row["key"]: row for row in rows}
    assert {"admin", "customer", "reseller"} <= set(by_key)
    assert by_key["admin"]["name"] == "管理用户"
    assert by_key["customer"]["name"] == "客户"
    assert by_key["reseller"]["name"] == "分销商"
    assert by_key["admin"]["builtin"] is True
    assert by_key["admin"]["permissions"] == sorted(by_key["admin"]["permissions"])
    assert "billing:cost" in by_key["admin"]["permissions"]
    assert "billing:cost" not in by_key["customer"]["permissions"]

    deleted = client.delete("/api/v1/roles/" + by_key["admin"]["id"])
    assert deleted.status_code == 409
    assert deleted.json()["code"] == "CONFLICT"
    assert client.get("/api/v1/roles").json()["items"] == rows


def test_permission_matrix_is_readable(client):
    body = client.get("/api/v1/permissions").json()
    groups = {group["group"] for group in body["groups"]}
    assert "计费" in groups and "账号" in groups
    keys = {entry["key"] for group in body["groups"] for entry in group["permissions"]}
    assert {"billing:cost", "billing:spend", "users:read", "config:write"} <= keys
    assert set(body["keys"]) == keys


def test_custom_role_grants_exactly_its_permissions(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    created = client.post(
        "/api/v1/roles",
        json={
            "name": "财务",
            "description": "只看报表",
            "permissions": ["reports:read", "billing:cost", "billing:spend"],
        },
    )
    assert created.status_code == 201, created.text
    role = created.json()
    assert role["builtin"] is False
    assert role["key"].startswith("custom_")
    assert role["permissions"] == sorted(["reports:read", "billing:cost", "billing:spend"])

    accountant, _ = _client_for(factory, role["key"], username="accountant")
    assert accountant.get("/api/v1/reports/overview").status_code == 200
    assert accountant.get("/api/v1/upstreams").status_code == 403
    assert set(accountant.get("/api/v1/auth/me").json()["permissions"]) == {
        "reports:read",
        "billing:cost",
        "billing:spend",
    }

    # The built-in admin role can never be narrowed.
    admin_role = next(r for r in client.get("/api/v1/roles").json()["items"] if r["key"] == "admin")
    narrowed = client.patch("/api/v1/roles/" + admin_role["id"], json={"permissions": []})
    assert narrowed.status_code == 409


def test_unknown_permission_key_is_rejected(client):
    bad = client.post("/api/v1/roles", json={"name": "坏角色", "permissions": ["billing:teleport"]})
    assert bad.status_code == 422
    assert "billing:teleport" in bad.text


def test_role_assignment_persists_on_users(client, engine_and_sessionmaker):
    """ADR-019：角色分配走统一 users API，username 唯一且不可改。"""
    _, factory = engine_and_sessionmaker
    created = client.post(
        "/api/v1/users",
        json={
            "name": "代理一号",
            "username": "reseller-one",
            "password": "Adm1n-pw-2026",
            "role": "reseller",
        },
    )
    assert created.status_code == 201, created.text
    user = created.json()
    assert user["username"] == "reseller-one"
    assert user["role"] == "reseller"
    assert user["initial_password"] == "Adm1n-pw-2026"

    rows = [row for row in client.get("/api/v1/users").json()["items"] if row["id"] == user["id"]]
    assert rows and rows[0]["role"] == "reseller"

    patched = client.patch("/api/v1/users/" + user["id"], json={"role": "customer"})
    assert patched.status_code == 200
    assert patched.json()["role"] == "customer"
    assert (
        next(row for row in client.get("/api/v1/users").json()["items"] if row["id"] == user["id"])[
            "role"
        ]
        == "customer"
    )

    rejected = client.patch("/api/v1/users/" + user["id"], json={"role": "wizard"})
    assert rejected.status_code == 422
    # Retired keys are not aliases: assignment must fail closed with 422.
    for old in ("user", "agent", "owner", "operator", "viewer"):
        retired = client.patch("/api/v1/users/" + user["id"], json={"role": old})
        assert retired.status_code == 422, (old, retired.text)
    # username 是登录名，一经设定不可修改（ADR-019）。
    renamed = client.patch("/api/v1/users/" + user["id"], json={"username": "agent-two"})
    assert renamed.status_code == 422
    assert "username" in renamed.json()["message"]


def test_startup_seed_resyncs_builtin_role_rows(engine_and_sessionmaker):
    """内置角色的授予集以代码为准，既有库里的旧行随启动同步（票44 收窄生效）。"""
    _, factory = engine_and_sessionmaker
    with factory() as session:
        roles.ensure_builtin_roles(session)
        row = session.scalars(select(AdminRoleORM).where(AdminRoleORM.key == "customer")).one()
        row.permissions_json = json.dumps(["upstreams:read", "logs:read", "prices:read"])
        session.commit()
        stale_id = row.id

        roles.ensure_builtin_roles(session)
        refreshed = session.get(AdminRoleORM, stale_id)
        assert json.loads(refreshed.permissions_json) == sorted(
            rbac.role_definition("customer").permissions
        )


def test_duplicate_username_is_conflict_and_derived_one_is_suffixed(client):
    first = client.post("/api/v1/users", json={"name": "同名", "username": "dup"})
    assert first.status_code == 201, first.text
    second = client.post("/api/v1/users", json={"name": "同名", "username": "dup"})
    assert second.status_code == 409
    # 未提供 username 时由服务端从显示名派生；有冲突才追加后缀。
    derived = client.post("/api/v1/users", json={"name": "同名"})
    assert derived.status_code == 201, derived.text
    assert derived.json()["username"] == "同名"
    clash = client.post("/api/v1/users", json={"name": "同名"})
    assert clash.status_code == 201, clash.text
    assert clash.json()["username"] == "同名-2"
