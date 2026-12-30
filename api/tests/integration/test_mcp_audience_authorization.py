"""Ticket 07: restricted audience allowlists, immediate revocation and restore-to-default."""

from __future__ import annotations

import json

import pytest
from sqlalchemy import select, text
from tests.conftest import _app_client, make_admin, new_session_token

from l01_core.settings import reset_settings_cache
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime
from l04_repo.orm import (
    AuditLogORM,
    McpAudienceRoleORM,
    McpAudienceUserORM,
    McpSecretBindingORM,
    McpServiceORM,
    McpServiceVersionORM,
    UserORM,
)
from l06_api.deps import SESSION_COOKIE
from l06_api.mcp_runtime_factory import get_mcp_runtime

RUNTIME_HEADER = "X-Slipstream-Mcp-Runtime-Token"
STRONG_TOKEN = "mcp-runtime-token-TEST-0123456789abcdef-SYNTHETIC"
SECRET_VALUE = "tok_TICKET07_BOUND_SECRET_7f3c9a2e1b4d6f80"
PARAM_MARKER = "audience-param-SENTINEL-91a7"


@pytest.fixture(autouse=True)
def _runtime_service_token(monkeypatch):
    monkeypatch.setenv("SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN", STRONG_TOKEN)
    reset_settings_cache()
    yield
    reset_settings_cache()


class _CountingRuntime:
    """Contract wrapper around FakeMcpRuntime that counts every port call."""

    def __init__(self, inner: FakeMcpRuntime):
        self.inner = inner
        self.catalog_calls = 0
        self.observe_calls = 0
        self.ensure_calls = 0
        self.recycle_calls = 0
        self.ensure_specs = []

    def source_catalog(self):
        self.catalog_calls += 1
        return self.inner.source_catalog()

    def observe_service(self, service_id: str):
        self.observe_calls += 1
        return self.inner.observe_service(service_id)

    def ensure_instance(self, spec):
        self.ensure_calls += 1
        self.ensure_specs.append(spec)
        return self.inner.ensure_instance(spec)

    def recycle_instance(self, service_id: str, **kwargs):
        self.recycle_calls += 1
        return self.inner.recycle_instance(service_id, **kwargs)


def _use_runtime(client, runtime) -> None:
    client.app.dependency_overrides[get_mcp_runtime] = lambda: runtime


def _create_draft(client, *, name="文档检索", description="搜索团队知识库", params=None) -> dict:
    response = client.post(
        "/api/v1/mcp/admin/services",
        json={
            "name": name,
            "description": description,
            "source_id": "official-docs",
            "source_version": "1.2.0",
            "params": params if params is not None else {"collection": PARAM_MARKER},
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def _enable_service(client, runtime, *, name="文档检索", params=None) -> dict:
    _use_runtime(client, runtime)
    draft = _create_draft(client, name=name, params=params)
    bound = client.put(
        f"/api/v1/mcp/admin/services/{draft['id']}/secret-bindings",
        json={
            "version": draft["version"],
            "changes": [{"slot_key": "access_token", "action": "set", "value": SECRET_VALUE}],
        },
    )
    assert bound.status_code == 200, bound.text
    enabled = client.post(
        f"/api/v1/mcp/admin/services/{draft['id']}/enable",
        json={"version": draft["version"]},
    )
    assert enabled.status_code == 200, enabled.text
    return enabled.json()


def _actor(factory, user_id: str):
    actor = _app_client(factory)
    actor.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return actor


def _builtin_client(factory, role: str, username: str):
    user_id = make_admin(factory, username=username, role=role)
    return _actor(factory, user_id), user_id


def _create_role(admin_client, *, name: str, key: str, permissions: list[str]) -> dict:
    created = admin_client.post(
        "/api/v1/roles",
        json={"name": name, "key": key, "permissions": permissions},
    )
    assert created.status_code == 201, created.text
    return created.json()


def _create_member(admin_client, factory, *, role: dict, username: str, status: str = "active"):
    user_id = make_admin(factory, username=username, role=role["key"], status=status)
    return _actor(factory, user_id), user_id


def _put_audience(client, service_id: str, body: dict):
    return client.put(f"/api/v1/mcp/admin/services/{service_id}/audience", json=body)


def _audience(
    client,
    service_id: str,
    version: int,
    mode: str,
    *,
    role_keys: list[str] | None = None,
    user_ids: list[str] | None = None,
):
    body: dict = {"version": version, "mode": mode}
    if role_keys is not None:
        body["role_keys"] = role_keys
    if user_ids is not None:
        body["user_ids"] = user_ids
    return _put_audience(client, service_id, body)


def _runtime_query(
    client,
    *,
    final_user_id: str,
    service_id: str,
    tool_name: str = "search_docs",
    correlation_id: str = "corr-t07-001",
    token: str | None = STRONG_TOKEN,
):
    headers = {} if token is None else {RUNTIME_HEADER: token}
    return client.post(
        "/api/v1/mcp/runtime/use-authorizations",
        json={
            "final_user_id": final_user_id,
            "service_id": service_id,
            "tool_name": tool_name,
            "correlation_id": correlation_id,
        },
        headers=headers,
    )


def _decision(client, user_id: str, service_id: str, tool_name: str = "search_docs") -> dict:
    response = _runtime_query(
        client, final_user_id=user_id, service_id=service_id, tool_name=tool_name
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {
        "allowed",
        "decision",
        "reason_code",
        "final_user_id",
        "service_id",
        "tool_name",
        "correlation_id",
        "decided_at_ms",
    }
    assert body["allowed"] is (body["reason_code"] == "allowed")
    assert body["decision"] == ("allow" if body["allowed"] else "deny")
    return body


def _catalog_ids(client) -> list[str]:
    response = client.get("/api/v1/mcp/catalog")
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {"items", "total"}
    assert body["total"] == len(body["items"])
    return [item["id"] for item in body["items"]]


def _set_user_status(factory, user_id: str, status: str) -> None:
    with factory() as session:
        row = session.get(UserORM, user_id)
        assert row is not None
        row.status = status
        session.commit()


def _set_user_role(factory, user_id: str, role_key: str) -> None:
    with factory() as session:
        row = session.get(UserORM, user_id)
        assert row is not None
        row.role = role_key
        session.commit()


def _delete_user(factory, user_id: str) -> None:
    with factory() as session:
        row = session.get(UserORM, user_id)
        assert row is not None
        session.delete(row)
        session.commit()


def _patch_role_permissions(admin_client, role: dict, permissions: list[str]) -> dict:
    response = admin_client.patch(
        f"/api/v1/roles/{role['id']}",
        json={"version": role["version"], "permissions": permissions},
    )
    assert response.status_code == 200, response.text
    return response.json()


def _audit_rows(factory, *, action: str | None = None) -> list[AuditLogORM]:
    with factory() as session:
        statement = select(AuditLogORM).order_by(AuditLogORM.created_at_ms, AuditLogORM.id)
        if action is not None:
            statement = statement.where(AuditLogORM.action == action)
        return list(session.scalars(statement).all())


def _service_row(factory, service_id: str) -> McpServiceORM:
    with factory() as session:
        row = session.get(McpServiceORM, service_id)
        assert row is not None
        session.expunge(row)
        return row


def _binding_rows(factory, service_id: str) -> list[McpSecretBindingORM]:
    with factory() as session:
        rows = session.scalars(
            select(McpSecretBindingORM)
            .where(McpSecretBindingORM.service_id == service_id)
            .order_by(McpSecretBindingORM.slot_key)
        ).all()
        for row in rows:
            session.expunge(row)
        return list(rows)


def _snapshot_versions(factory, service_id: str) -> list[int]:
    with factory() as session:
        return [
            int(value)
            for value in session.scalars(
                select(McpServiceVersionORM.version)
                .where(McpServiceVersionORM.service_id == service_id)
                .order_by(McpServiceVersionORM.version)
            ).all()
        ]


def _allowlist_rows(factory, service_id: str) -> tuple[list[str], list[str]]:
    with factory() as session:
        roles = list(
            session.scalars(
                select(McpAudienceRoleORM.role_key)
                .where(McpAudienceRoleORM.service_id == service_id)
                .order_by(McpAudienceRoleORM.role_key)
            ).all()
        )
        users = list(
            session.scalars(
                select(McpAudienceUserORM.user_id)
                .where(McpAudienceUserORM.service_id == service_id)
                .order_by(McpAudienceUserORM.user_id)
            ).all()
        )
        return roles, users


def _diag(**overrides) -> dict:
    base = {
        "unknown_roles": [],
        "roles_without_use_permission": [],
        "missing_users": [],
        "inactive_users": [],
        "users_without_use_permission": [],
    }
    base.update(overrides)
    return base


def _assert_no_secret(text: str) -> None:
    for marker in (SECRET_VALUE, ciphertext_marker()):
        assert marker not in text, (marker, text)


def ciphertext_marker() -> str:
    return "mcps_"


# --------------------------------------------------------------- default & basic matrices


def test_default_audience_stays_open_for_builtin_and_custom_use_roles_only(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    assert enabled["audience_mode"] == "all_active_users"
    assert enabled["audience_roles"] == []
    assert enabled["audience_users"] == []
    assert enabled["audience_diagnostics"] == _diag()
    assert enabled["runtime_config_revision"] == enabled["version"] == 2
    _use_runtime(client, runtime)

    def actor_for(role_key: str, username: str, permissions: list[str] | None = None):
        if role_key in ("admin", "customer", "reseller"):
            return _builtin_client(factory, role_key, username)
        role = _create_role(
            client, name=f"角色-{username}", key=role_key, permissions=permissions or ["mcp:use"]
        )
        return _create_member(client, factory, role=role, username=username)

    for role_key, username, perms in (
        ("admin", "t07-admin", None),
        ("customer", "t07-cust", None),
        ("reseller", "t07-reseller", None),
        ("custom_use_only", "t07-useonly", ["mcp:use"]),
    ):
        actor, user_id = actor_for(role_key, username, perms)
        _use_runtime(actor, runtime)
        assert _catalog_ids(actor) == [service_id], role_key
        decision = _decision(client, user_id, service_id)
        assert decision["allowed"] is True and decision["reason_code"] == "allowed", role_key

    manage_only_role = _create_role(
        client, name="仅管理", key="custom_manage_only", permissions=["mcp:manage"]
    )
    manage_actor, manage_id = _create_member(
        client, factory, role=manage_only_role, username="t07-manage"
    )
    _use_runtime(manage_actor, runtime)
    assert manage_actor.get("/api/v1/mcp/admin/services").status_code == 200
    assert manage_actor.get("/api/v1/mcp/catalog").status_code == 403
    decision = _decision(client, manage_id, service_id)
    assert decision["allowed"] is False and decision["reason_code"] == "use_permission_missing"

    no_use_role = _create_role(client, name="无使用权", key="custom_no_use", permissions=[])
    no_use_actor, no_use_id = _create_member(
        client, factory, role=no_use_role, username="t07-nouse"
    )
    _use_runtime(no_use_actor, runtime)
    assert no_use_actor.get("/api/v1/mcp/catalog").status_code == 403
    decision = _decision(client, no_use_id, service_id)
    assert decision["allowed"] is False and decision["reason_code"] == "use_permission_missing"
    # Default-open is never a bypass for anonymous or missing accounts.
    assert (
        _runtime_query(client, final_user_id="ghost-user", service_id=service_id).json()[
            "reason_code"
        ]
        == "unauthenticated"
    )


def test_restricted_roles_take_effect_immediately_without_runtime_restart_or_secret_reinjection(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    fake = FakeMcpRuntime()
    runtime = _CountingRuntime(fake)
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    version = int(enabled["version"])
    runtime_revision = int(enabled["runtime_config_revision"])
    assert runtime_revision == version == 2
    instance_id = enabled["observation"]["instance_id"]
    assert enabled["usable"] is True and enabled["effective_state"] == "enabled_ready"
    before_bindings = _binding_rows(factory, service_id)
    assert len(before_bindings) == 1
    before_binding_meta = enabled["secret_bindings"]
    before_delivered = dict(fake.delivered_secrets(service_id))
    assert before_delivered == {"access_token": SECRET_VALUE}
    ensure_after_enable = runtime.ensure_calls
    recycle_after_enable = runtime.recycle_calls
    assert ensure_after_enable == 1 and recycle_after_enable == 0
    _use_runtime(client, runtime)

    admin, admin_id = _builtin_client(factory, "admin", "t07-owner-admin")
    customer, customer_id = _builtin_client(factory, "customer", "t07-customer")
    reseller, reseller_id = _builtin_client(factory, "reseller", "t07-reseller")
    for actor in (admin, customer, reseller):
        _use_runtime(actor, runtime)
    assert _catalog_ids(customer) == [service_id]
    assert _decision(client, admin_id, service_id)["allowed"] is True

    # Narrow to the built-in customer role only.
    narrowed = _audience(client, service_id, version, "restricted", role_keys=["customer"])
    assert narrowed.status_code == 200, narrowed.text
    body = narrowed.json()
    assert body["audience_mode"] == "restricted"
    assert body["audience_roles"] == ["customer"]
    assert body["audience_users"] == []
    assert body["audience_diagnostics"] == _diag()
    assert body["version"] == version + 1
    assert body["runtime_config_revision"] == runtime_revision
    assert body["desired_state"] == "enabled" and body["cleanup_state"] == "none"
    assert body["source_id"] == enabled["source_id"]
    assert body["source_version"] == enabled["source_version"]
    assert body["params"] == enabled["params"]
    assert body["secret_bindings"] == before_binding_meta
    assert body["usable"] is True and body["effective_state"] == "enabled_ready"
    assert body["observation"]["instance_id"] == instance_id
    assert body["observation"]["config_revision"] == runtime_revision
    after_bindings = _binding_rows(factory, service_id)
    assert len(after_bindings) == 1
    assert after_bindings[0].id == before_bindings[0].id
    assert after_bindings[0].ciphertext == before_bindings[0].ciphertext
    assert after_bindings[0].version_id == before_bindings[0].version_id
    assert after_bindings[0].version == before_bindings[0].version == 1
    assert after_bindings[0].service_version == version + 1
    assert runtime.ensure_calls == ensure_after_enable
    assert runtime.recycle_calls == recycle_after_enable
    assert dict(fake.delivered_secrets(service_id)) == before_delivered
    row = _service_row(factory, service_id)
    assert row.version == version + 1
    assert row.runtime_config_revision == runtime_revision
    assert row.desired_state == "enabled" and row.cleanup_state == "none"
    assert row.runtime_instance_ref and row.runtime_generation
    assert _snapshot_versions(factory, service_id) == [1, 2, version + 1]

    # The very next catalog query and live decision reflect the new audience.
    assert _catalog_ids(admin) == []
    assert _catalog_ids(reseller) == []
    assert _catalog_ids(customer) == [service_id]
    for _actor, uid in ((admin, admin_id), (reseller, reseller_id)):
        decision = _decision(client, uid, service_id)
        assert decision["allowed"] is False and decision["reason_code"] == "not_in_audience"
    assert _decision(client, customer_id, service_id)["allowed"] is True
    assert _decision(client, customer_id, service_id, tool_name="summarize_docs")["allowed"] is True
    assert (
        _decision(client, customer_id, service_id, "no_such_tool")["reason_code"]
        == "tool_not_found"
    )

    # Switching the list away from the customer role revokes the next request too.
    narrowed2 = _audience(
        client,
        service_id,
        version + 1,
        "restricted",
        role_keys=["reseller", "reseller"],
    )
    assert narrowed2.status_code == 200, narrowed2.text
    body2 = narrowed2.json()
    assert body2["audience_roles"] == ["reseller"]
    assert body2["version"] == version + 2
    assert body2["runtime_config_revision"] == runtime_revision
    assert body2["usable"] is True
    assert _catalog_ids(customer) == []
    assert _decision(client, customer_id, service_id)["reason_code"] == "not_in_audience"
    assert _catalog_ids(reseller) == [service_id]
    assert _decision(client, reseller_id, service_id)["allowed"] is True
    assert _catalog_ids(admin) == []
    assert runtime.ensure_calls == ensure_after_enable

    # Restore default: clears the restricted allowlists and opens the very next query.
    restored = _audience(client, service_id, version + 2, "all_active_users")
    assert restored.status_code == 200, restored.text
    body3 = restored.json()
    assert body3["audience_mode"] == "all_active_users"
    assert body3["audience_roles"] == [] and body3["audience_users"] == []
    assert body3["version"] == version + 3
    assert body3["runtime_config_revision"] == runtime_revision
    assert body3["usable"] is True and body3["observation"]["instance_id"] == instance_id
    assert _allowlist_rows(factory, service_id) == ([], [])
    for actor, uid in (
        (admin, admin_id),
        (customer, customer_id),
        (reseller, reseller_id),
    ):
        assert _catalog_ids(actor) == [service_id]
        assert _decision(client, uid, service_id)["allowed"] is True
    assert runtime.ensure_calls == ensure_after_enable
    assert runtime.recycle_calls == recycle_after_enable
    assert dict(fake.delivered_secrets(service_id)) == before_delivered
    final_binding = _binding_rows(factory, service_id)[0]
    assert final_binding.ciphertext == before_bindings[0].ciphertext
    assert final_binding.version_id == before_bindings[0].version_id
    assert final_binding.service_version == version + 3

    # Audience edits never unlock the ordinary config/secret edit paths while enabled.
    assert (
        client.patch(
            f"/api/v1/mcp/admin/services/{service_id}",
            json={"version": version + 3, "description": "x"},
        ).status_code
        == 409
    )
    assert (
        client.put(
            f"/api/v1/mcp/admin/services/{service_id}/secret-bindings",
            json={
                "version": version + 3,
                "changes": [
                    {
                        "slot_key": "access_token",
                        "action": "replace",
                        "value": "tok_NEW_SYNTHETIC_VALUE_4567890123456789",
                        "expected_binding_version": 1,
                    }
                ],
            },
        ).status_code
        == 409
    )

    # A real lifecycle re-enable still prepares a new runtime revision; the runtime
    # revision only advances when configuration is actually handed to the runtime.
    disabled = client.post(
        f"/api/v1/mcp/admin/services/{service_id}/disable", json={"version": version + 3}
    )
    assert disabled.status_code == 200, disabled.text
    disabled_body = disabled.json()
    assert disabled_body["desired_state"] == "disabled"
    assert disabled_body["runtime_config_revision"] == runtime_revision
    assert runtime.recycle_calls == recycle_after_enable + 1
    reenabled = client.post(
        f"/api/v1/mcp/admin/services/{service_id}/enable",
        json={"version": disabled_body["version"]},
    )
    assert reenabled.status_code == 200, reenabled.text
    re_body = reenabled.json()
    assert runtime.ensure_calls == ensure_after_enable + 1
    assert re_body["desired_state"] == "enabled" and re_body["usable"] is True
    assert re_body["version"] == re_body["runtime_config_revision"]
    assert re_body["observation"]["config_revision"] == re_body["runtime_config_revision"]
    assert runtime.ensure_specs[-1].config_revision == re_body["version"]
    # Secrets stayed bound across the audience saves and were delivered again only
    # for the genuine re-enable (never during audience edits).
    assert _binding_rows(factory, service_id)[0].service_version == re_body["version"]
    assert dict(fake.delivered_secrets(service_id)) == {"access_token": SECRET_VALUE}

    audits = _audit_rows(factory, action="update_audience")
    assert len(audits) == 3
    parsed = [json.loads(row.detail_json) for row in audits]
    assert parsed[0]["audience_mode_before"] == "all_active_users"
    assert parsed[0]["audience_mode_after"] == "restricted"
    assert parsed[0]["role_keys_before"] == [] and parsed[0]["role_keys_after"] == ["customer"]
    assert parsed[0]["user_ids_before"] == [] and parsed[0]["user_ids_after"] == []
    assert parsed[1]["role_keys_before"] == ["customer"] and parsed[1]["role_keys_after"] == [
        "reseller"
    ]
    assert parsed[2]["audience_mode_before"] == "restricted"
    assert parsed[2]["audience_mode_after"] == "all_active_users"
    assert parsed[2]["role_keys_before"] == ["reseller"] and parsed[2]["role_keys_after"] == []
    for detail in parsed:
        assert detail["result"] == "success"
        assert detail["changed_fields"] == ["audience"]
        assert detail["version_after"] == detail["version_before"] + 1
        serialized = json.dumps(detail)
        for marker in (SECRET_VALUE, PARAM_MARKER, "access_token", "ciphertext", "collection"):
            assert marker not in serialized
    for row in audits:
        assert row.actor == "test-admin" or row.actor  # admin username recorded
        assert row.entity_type == "mcp_service" and row.entity_id == service_id
        assert row.action == "update_audience"


def test_users_mixed_union_and_empty_restricted_allowlist_fail_closed(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    version = int(enabled["version"])
    _use_runtime(client, runtime)
    admin, admin_id = _builtin_client(factory, "admin", "t07-admin")
    c1, c1_id = _builtin_client(factory, "customer", "t07-c1")
    c2, c2_id = _builtin_client(factory, "customer", "t07-c2")
    r1, r1_id = _builtin_client(factory, "reseller", "t07-r1")
    for actor in (admin, c1, c2, r1):
        _use_runtime(actor, runtime)

    # Users only, with duplicate IDs normalized.
    by_users = _audience(client, service_id, version, "restricted", user_ids=[c1_id, c1_id])
    assert by_users.status_code == 200, by_users.text
    assert by_users.json()["audience_roles"] == []
    assert by_users.json()["audience_users"] == [c1_id]
    assert _catalog_ids(c1) == [service_id]
    assert _decision(client, c1_id, service_id)["allowed"] is True
    for actor, uid in ((admin, admin_id), (c2, c2_id), (r1, r1_id)):
        assert _catalog_ids(actor) == []
        assert _decision(client, uid, service_id)["reason_code"] == "not_in_audience"

    # Mixed role + user is a union: explicit user c1 plus every reseller.
    mixed = _audience(
        client,
        service_id,
        version + 1,
        "restricted",
        role_keys=["reseller"],
        user_ids=[c1_id],
    )
    assert mixed.status_code == 200, mixed.text
    assert mixed.json()["audience_roles"] == ["reseller"]
    assert mixed.json()["audience_users"] == [c1_id]
    for actor, uid in ((c1, c1_id), (r1, r1_id)):
        assert _catalog_ids(actor) == [service_id], uid
        assert _decision(client, uid, service_id)["allowed"] is True, uid
    for actor, uid in ((admin, admin_id), (c2, c2_id)):
        assert _catalog_ids(actor) == [], uid
        assert _decision(client, uid, service_id)["reason_code"] == "not_in_audience", uid

    # Removing the explicit user keeps only the role path; the removed user is
    # denied on the next request even while the role remains allowed.
    role_only = _audience(client, service_id, version + 2, "restricted", role_keys=["reseller"])
    assert role_only.status_code == 200, role_only.text
    assert role_only.json()["audience_users"] == []
    assert _catalog_ids(c1) == []
    assert _decision(client, c1_id, service_id)["reason_code"] == "not_in_audience"
    assert _catalog_ids(r1) == [service_id] and _decision(client, r1_id, service_id)["allowed"]

    # Empty restricted allowlist is nobody — never interpreted as everyone.
    empty = _audience(client, service_id, version + 3, "restricted", role_keys=[], user_ids=[])
    assert empty.status_code == 200, empty.text
    empty_body = empty.json()
    assert empty_body["audience_mode"] == "restricted"
    assert empty_body["audience_roles"] == [] and empty_body["audience_users"] == []
    assert empty_body["effective_state"] == "enabled_ready" and empty_body["usable"] is True
    for actor, uid in (
        (admin, admin_id),
        (c1, c1_id),
        (c2, c2_id),
        (r1, r1_id),
    ):
        assert _catalog_ids(actor) == [], uid
        decision = _decision(client, uid, service_id)
        assert decision["allowed"] is False, uid
        assert decision["reason_code"] == "not_in_audience", uid

    # Restoring default clears empty/restricted state and opens everyone eligible again.
    restored = _audience(
        client, service_id, version + 4, "all_active_users", role_keys=[], user_ids=[]
    )
    assert restored.status_code == 200, restored.text
    assert restored.json()["version"] == version + 5
    for actor, uid in ((admin, admin_id), (c1, c1_id), (c2, c2_id), (r1, r1_id)):
        assert _catalog_ids(actor) == [service_id], uid
        assert _decision(client, uid, service_id)["allowed"] is True, uid


def test_restricted_mode_still_requires_current_active_account_and_mcp_use(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    version = int(enabled["version"])
    _use_runtime(client, runtime)

    support = _create_role(client, name="支持值班", key="custom_support", permissions=["mcp:use"])
    other = _create_role(client, name="其他使用角色", key="custom_other", permissions=["mcp:use"])
    manage_only = _create_role(
        client, name="仅管理", key="custom_manage_only", permissions=["mcp:manage"]
    )
    support_actor, support_id = _create_member(
        client, factory, role=support, username="t07-support"
    )
    other_actor, other_id = _create_member(client, factory, role=other, username="t07-other")
    manage_actor, manage_id = _create_member(
        client, factory, role=manage_only, username="t07-manage"
    )
    customer_actor, customer_id = _builtin_client(factory, "customer", "t07-explicit-customer")
    for actor in (support_actor, other_actor, manage_actor, customer_actor):
        _use_runtime(actor, runtime)

    listed = _audience(
        client,
        service_id,
        version,
        "restricted",
        role_keys=[support["key"]],
        user_ids=[manage_id, customer_id],
    )
    assert listed.status_code == 200, listed.text

    # Role member allowed; explicitly listed customer allowed; explicitly listed
    # manage-only account still lacks mcp:use and is denied.
    assert _catalog_ids(support_actor) == [service_id]
    assert _decision(client, support_id, service_id)["allowed"] is True
    assert _catalog_ids(customer_actor) == [service_id]
    assert _decision(client, customer_id, service_id)["allowed"] is True
    assert manage_actor.get("/api/v1/mcp/catalog").status_code == 403
    assert _decision(client, manage_id, service_id)["reason_code"] == "use_permission_missing"

    # Removing mcp:use from the allowlisted role denies its members immediately.
    support = _patch_role_permissions(client, support, ["mcp:use", "logs:read"])
    support = _patch_role_permissions(client, support, [])
    assert support_actor.get("/api/v1/mcp/catalog").status_code == 403
    assert _decision(client, support_id, service_id)["reason_code"] == "use_permission_missing"
    # The explicitly listed customer is unaffected by the role permission change.
    assert _catalog_ids(customer_actor) == [service_id]
    support = _patch_role_permissions(client, support, ["mcp:use"])
    assert _catalog_ids(support_actor) == [service_id]
    assert _decision(client, support_id, service_id)["allowed"] is True

    # Moving a member from the still-allowed role to another role that has mcp:use
    # but is not allowlisted revokes immediately; moving back restores immediately.
    _set_user_role(factory, support_id, other["key"])
    assert support_actor.get("/api/v1/mcp/catalog").status_code == 200
    assert _catalog_ids(support_actor) == []
    assert _decision(client, support_id, service_id)["reason_code"] == "not_in_audience"
    _set_user_role(factory, support_id, support["key"])
    assert _catalog_ids(support_actor) == [service_id]
    assert _decision(client, support_id, service_id)["allowed"] is True
    # A new member joining the allowed role is allowed on the very next query.
    assert other_actor.get("/api/v1/mcp/catalog").status_code == 200
    assert _catalog_ids(other_actor) == []
    _set_user_role(factory, other_id, support["key"])
    assert _catalog_ids(other_actor) == [service_id]
    assert _decision(client, other_id, service_id)["allowed"] is True
    _set_user_role(factory, other_id, other["key"])
    assert _decision(client, other_id, service_id)["reason_code"] == "not_in_audience"
    assert _catalog_ids(other_actor) == []

    # Account status changes apply to the allowlisted role and explicit user.
    _set_user_status(factory, support_id, "disabled")
    assert support_actor.get("/api/v1/mcp/catalog").status_code == 401
    decision = _decision(client, support_id, service_id)
    assert decision["allowed"] is False and decision["reason_code"] == "account_inactive"
    _set_user_status(factory, support_id, "active")
    assert _decision(client, support_id, service_id)["allowed"] is True
    assert _catalog_ids(support_actor) == [service_id]

    _set_user_status(factory, customer_id, "disabled")
    decision = _decision(client, customer_id, service_id)
    assert decision["reason_code"] == "account_inactive"
    assert customer_actor.get("/api/v1/mcp/catalog").status_code == 401
    _delete_user(factory, customer_id)
    decision = _decision(client, customer_id, service_id)
    assert decision["reason_code"] == "unauthenticated"
    # Deleting the explicitly listed account removes its allowlist entry too.
    assert _allowlist_rows(factory, service_id)[1] == [manage_id]

    # Default mode still requires mcp:use: the manage-only account never passes.
    restored = _audience(client, service_id, version + 1, "all_active_users")
    assert restored.status_code == 200, restored.text
    assert _decision(client, manage_id, service_id)["reason_code"] == "use_permission_missing"
    assert manage_actor.get("/api/v1/mcp/catalog").status_code == 403
    assert _catalog_ids(support_actor) == [service_id]


def test_deleting_allowed_role_cascades_allowlist_and_unknown_mode_fails_closed(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    version = int(enabled["version"])
    _use_runtime(client, runtime)
    admin, admin_id = _builtin_client(factory, "admin", "t07-admin")
    _use_runtime(admin, runtime)

    temp_role = _create_role(client, name="临时角色", key="custom_temp", permissions=["mcp:use"])
    keep_role = _create_role(client, name="保留角色", key="custom_keep", permissions=["mcp:use"])
    member_actor, member_id = _create_member(client, factory, role=temp_role, username="t07-member")
    _use_runtime(member_actor, runtime)
    listed = _audience(client, service_id, version, "restricted", role_keys=[temp_role["key"]])
    assert listed.status_code == 200, listed.text
    assert _catalog_ids(member_actor) == [service_id]

    # Move the only member to another (also mcp:use) role, then delete the now
    # unused allowed role: its allowlist row must disappear with it.
    _set_user_role(factory, member_id, keep_role["key"])
    assert _catalog_ids(member_actor) == []
    assert _decision(client, member_id, service_id)["reason_code"] == "not_in_audience"
    deleted = client.delete(f"/api/v1/roles/{temp_role['id']}")
    assert deleted.status_code == 204, deleted.text
    assert _allowlist_rows(factory, service_id) == ([], [])
    draft = client.get(f"/api/v1/mcp/admin/services/{service_id}").json()
    assert draft["audience_mode"] == "restricted"
    assert draft["audience_roles"] == []
    assert draft["audience_diagnostics"]["unknown_roles"] == []

    # Explicit user entries survive role deletion only for the user still listed.
    draft2 = _audience(
        client,
        service_id,
        version + 1,
        "restricted",
        role_keys=[],
        user_ids=[member_id],
    )
    assert draft2.status_code == 200, draft2.text
    assert _catalog_ids(member_actor) == [service_id]
    assert _decision(client, member_id, service_id)["allowed"] is True

    # Unknown persisted mode fails closed for both catalog and live authorization,
    # while the admin view still reads the actual (corrupt) value and lists.
    # The production CHECK rejects this value. Only this fail-closed regression
    # temporarily lifts that one database guard to model a legacy/corrupt row.
    if engine.dialect.name == "sqlite":
        with factory() as session:
            session.execute(text("PRAGMA ignore_check_constraints=ON"))
            row = session.get(McpServiceORM, service_id)
            assert row is not None
            row.audience_mode = "everybody_and_their_cat"
            session.flush()
            session.execute(text("PRAGMA ignore_check_constraints=OFF"))
            session.commit()
    else:
        assert engine.dialect.name == "postgresql"
        with engine.begin() as connection:
            connection.execute(
                text("ALTER TABLE mcp_services DROP CONSTRAINT ck_mcp_services_audience_mode_valid")
            )
        with factory() as session:
            row = session.get(McpServiceORM, service_id)
            assert row is not None
            row.audience_mode = "everybody_and_their_cat"
            session.commit()
    assert _catalog_ids(member_actor) == []
    assert _catalog_ids(admin) == []
    decision = _decision(client, member_id, service_id)
    assert decision["allowed"] is False and decision["reason_code"] == "not_in_audience"
    admin_get = client.get(f"/api/v1/mcp/admin/services/{service_id}")
    assert admin_get.status_code == 200, admin_get.text
    bad = admin_get.json()
    assert bad["audience_mode"] == "everybody_and_their_cat"
    assert bad["audience_users"] == [member_id]
    assert bad["usable"] is True and bad["effective_state"] == "enabled_ready"

    # Administrator repairs it through the ordinary versioned route.
    repaired = _audience(client, service_id, version + 2, "all_active_users")
    assert repaired.status_code == 200, repaired.text
    assert repaired.json()["audience_mode"] == "all_active_users"
    if engine.dialect.name == "postgresql":
        with engine.begin() as connection:
            connection.execute(
                text(
                    "ALTER TABLE mcp_services ADD CONSTRAINT "
                    "ck_mcp_services_audience_mode_valid CHECK "
                    "(audience_mode IN ('all_active_users', 'restricted'))"
                )
            )
    assert _catalog_ids(member_actor) == [service_id]
    assert _decision(client, member_id, service_id)["allowed"] is True


def test_audience_edits_are_isolated_per_service(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    first = _enable_service(client, runtime, name="文档检索")
    second = _enable_service(client, runtime, name="知识库乙")
    first_id, second_id = first["id"], second["id"]
    _use_runtime(client, runtime)
    admin, admin_id = _builtin_client(factory, "admin", "t07-admin")
    c1, c1_id = _builtin_client(factory, "customer", "t07-c1")
    c2, c2_id = _builtin_client(factory, "customer", "t07-c2")
    reseller, reseller_id = _builtin_client(factory, "reseller", "t07-reseller")
    for actor in (admin, c1, c2, reseller):
        _use_runtime(actor, runtime)

    assert sorted(_catalog_ids(admin)) == sorted([first_id, second_id])
    r1 = _audience(client, first_id, int(first["version"]), "restricted", role_keys=["reseller"])
    assert r1.status_code == 200, r1.text
    assert _catalog_ids(admin) == [second_id]
    assert _catalog_ids(c1) == [second_id]
    assert _catalog_ids(c2) == [second_id]
    assert sorted(_catalog_ids(reseller)) == sorted([first_id, second_id])
    assert _decision(client, admin_id, first_id)["reason_code"] == "not_in_audience"
    assert _decision(client, admin_id, second_id)["allowed"] is True
    assert _decision(client, c1_id, first_id)["reason_code"] == "not_in_audience"
    assert _decision(client, c1_id, second_id)["allowed"] is True
    assert _decision(client, reseller_id, first_id)["allowed"] is True

    # Narrow the second service to one customer; the first service's audience is
    # untouched and still only resellers.
    r2 = _audience(client, second_id, int(second["version"]), "restricted", user_ids=[c1_id])
    assert r2.status_code == 200, r2.text
    assert _catalog_ids(c1) == [second_id]
    assert _catalog_ids(c2) == []
    assert _catalog_ids(reseller) == [first_id]
    assert _catalog_ids(admin) == []
    assert _decision(client, c2_id, second_id)["reason_code"] == "not_in_audience"
    assert _decision(client, reseller_id, second_id)["reason_code"] == "not_in_audience"
    assert _decision(client, reseller_id, first_id)["allowed"] is True
    assert _catalog_ids(reseller) == [first_id]

    first_after = client.get(f"/api/v1/mcp/admin/services/{first_id}").json()
    second_after = client.get(f"/api/v1/mcp/admin/services/{second_id}").json()
    assert first_after["audience_mode"] == "restricted"
    assert first_after["audience_roles"] == ["reseller"]
    assert first_after["audience_users"] == []
    assert first_after["version"] == int(first["version"]) + 1
    assert second_after["audience_mode"] == "restricted"
    assert second_after["audience_roles"] == []
    assert second_after["audience_users"] == [c1_id]
    assert second_after["version"] == int(second["version"]) + 1

    # Adding a role to the second service allows that role immediately without
    # changing the first service's restriction.
    r3 = _audience(
        client,
        second_id,
        second_after["version"],
        "restricted",
        role_keys=["customer"],
        user_ids=[c1_id],
    )
    assert r3.status_code == 200, r3.text
    assert _catalog_ids(c2) == [second_id]
    assert _decision(client, c2_id, second_id)["allowed"] is True
    assert _catalog_ids(c1) == [second_id]
    assert _catalog_ids(reseller) == [first_id]
    assert _catalog_ids(admin) == []

    # Restore only the first service to default; the second stays restricted.
    r4 = _audience(client, first_id, first_after["version"], "all_active_users")
    assert r4.status_code == 200, r4.text
    # First is default-open again; second remains restricted to customer role + c1,
    # so admin (not a customer) and reseller see only the first service.
    assert _catalog_ids(admin) == [first_id]
    assert sorted(_catalog_ids(c2)) == sorted([first_id, second_id])
    assert _catalog_ids(reseller) == [first_id]
    assert sorted(_catalog_ids(c1)) == sorted([first_id, second_id])
    second_final = client.get(f"/api/v1/mcp/admin/services/{second_id}").json()
    assert second_final["audience_mode"] == "restricted"
    assert second_final["audience_roles"] == ["customer"]
    assert second_final["audience_users"] == [c1_id]


# ------------------------------------------------------- versioning, validation, concurrency


def test_audience_update_validation_cas_conflict_and_atomicity(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    version = int(enabled["version"])
    _use_runtime(client, runtime)
    _, user_id = _builtin_client(factory, "customer", "t07-customer")
    snapshots_before = _snapshot_versions(factory, service_id)
    audits_before = len(_audit_rows(factory, action="update_audience"))

    def assert_unchanged():
        draft = client.get(f"/api/v1/mcp/admin/services/{service_id}").json()
        assert draft["version"] == version
        assert draft["audience_mode"] == "all_active_users"
        assert draft["audience_roles"] == [] and draft["audience_users"] == []
        assert draft["runtime_config_revision"] == version
        assert _snapshot_versions(factory, service_id) == snapshots_before
        assert len(_audit_rows(factory, action="update_audience")) == audits_before
        assert _allowlist_rows(factory, service_id) == ([], [])
        assert draft["usable"] is True

    # Unknown role/user rejects the whole request with field errors and no writes.
    validation_bodies = [
        {"version": version, "mode": "restricted", "role_keys": ["customer", "ghost_role"]},
        {"version": version, "mode": "restricted", "user_ids": ["user_ghost_t07"]},
        {
            "version": version,
            "mode": "restricted",
            "role_keys": ["customer"],
            "user_ids": [user_id, "user_ghost_t07"],
        },
        {"version": version, "mode": "restricted", "role_keys": ["CUSTOMER"]},
        {"version": version, "mode": "all_active_users", "role_keys": ["customer"]},
        {"version": version, "mode": "all_active_users", "user_ids": [user_id]},
        {"version": version, "mode": "everyone"},
        {"version": version, "mode": "restricted", "role_keys": [123]},
        {"version": version, "mode": "restricted", "user_ids": "not-a-list"},
        {"version": version, "mode": "restricted", "unknown_field": True},
        {"version": version, "mode": "restricted", "desired_state": "disabled"},
        {"mode": "restricted"},
        {"version": 0, "mode": "restricted"},
        {"version": True, "mode": "restricted"},
        {"version": str(version), "mode": "restricted"},
        {"version": version, "mode": "restricted", "role_keys": [""]},
    ]
    for index, body in enumerate(validation_bodies):
        response = _put_audience(client, service_id, body)
        assert response.status_code == 422, (body, response.text)
        details = response.json().get("details") or {}
        if index < 6 or index == len(validation_bodies) - 1:
            # Domain validation answers field_errors; schema-level rejections use the
            # existing standard validation envelope with an errors list.
            assert "field_errors" in details, response.text
        else:
            assert "errors" in details, response.text
        assert_unchanged()

    # Duplicates are normalized and stored once in canonical sorted order.
    normalized = _put_audience(
        client,
        service_id,
        {
            "version": version,
            "mode": "restricted",
            "role_keys": ["customer", "customer"],
            "user_ids": [user_id, user_id],
        },
    )
    assert normalized.status_code == 200, normalized.text
    first = normalized.json()
    assert first["audience_roles"] == ["customer"]
    assert first["audience_users"] == [user_id]
    assert first["version"] == version + 1
    assert _allowlist_rows(factory, service_id) == (["customer"], [user_id])
    assert _snapshot_versions(factory, service_id) == snapshots_before + [version + 1]
    assert len(_audit_rows(factory, action="update_audience")) == audits_before + 1
    first_audit = json.loads(_audit_rows(factory, action="update_audience")[-1].detail_json)
    assert first_audit["role_keys_after"] == ["customer"]
    assert first_audit["user_ids_after"] == [user_id]

    # Stale expected version conflicts as a whole and never overwrites the winner.
    stale = _audience(
        client,
        service_id,
        version,
        "restricted",
        role_keys=["reseller"],
        user_ids=[],
    )
    assert stale.status_code == 409, stale.text
    conflict = stale.json()
    details = conflict.get("details") or {}
    assert details.get("latest_version") == version + 1
    assert details.get("your_version") == version
    current = client.get(f"/api/v1/mcp/admin/services/{service_id}").json()
    assert current["version"] == version + 1
    assert current["audience_mode"] == "restricted"
    assert current["audience_roles"] == ["customer"]
    assert current["audience_users"] == [user_id]
    assert _allowlist_rows(factory, service_id) == (["customer"], [user_id])
    assert _snapshot_versions(factory, service_id) == snapshots_before + [version + 1]
    assert len(_audit_rows(factory, action="update_audience")) == audits_before + 1

    # A second genuine change from the new version supersedes the allowlist in
    # one atomic transaction and records the before state accurately.
    second = _audience(
        client,
        service_id,
        version + 1,
        "restricted",
        role_keys=[],
        user_ids=[user_id],
    )
    assert second.status_code == 200, second.text
    assert second.json()["version"] == version + 2
    assert second.json()["audience_roles"] == []
    assert _allowlist_rows(factory, service_id) == ([], [user_id])
    second_audit = json.loads(_audit_rows(factory, action="update_audience")[-1].detail_json)
    assert second_audit["role_keys_before"] == ["customer"]
    assert second_audit["role_keys_after"] == []
    assert second_audit["user_ids_before"] == [user_id]
    assert second_audit["user_ids_after"] == [user_id]
    assert second_audit["version_before"] == version + 1
    assert second_audit["version_after"] == version + 2

    # Restoring default clears every allowlist row in the same versioned change.
    restored = _audience(client, service_id, version + 2, "all_active_users")
    assert restored.status_code == 200, restored.text
    assert restored.json()["audience_mode"] == "all_active_users"
    assert restored.json()["version"] == version + 3
    assert _allowlist_rows(factory, service_id) == ([], [])
    third_audit = json.loads(_audit_rows(factory, action="update_audience")[-1].detail_json)
    assert third_audit["audience_mode_before"] == "restricted"
    assert third_audit["audience_mode_after"] == "all_active_users"
    assert third_audit["user_ids_before"] == [user_id]
    assert third_audit["user_ids_after"] == []

    # Missing service is 404 and stale versions on default restore conflict too.
    assert _audience(client, "mcp_missing_t07", 1, "restricted").status_code == 404
    assert _audience(client, service_id, version, "all_active_users").status_code == 409


def test_pending_delete_cannot_restore_or_edit_audience(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    version = int(enabled["version"])
    _use_runtime(client, runtime)
    runtime.set_recycle_behavior("pending")
    disabled = client.post(
        f"/api/v1/mcp/admin/services/{service_id}/disable", json={"version": version}
    )
    assert disabled.status_code == 200, disabled.text
    assert disabled.json()["cleanup_state"] == "pending_recycle"
    pending_version = int(disabled.json()["version"])
    deleted = client.request(
        "DELETE",
        f"/api/v1/mcp/admin/services/{service_id}",
        json={"version": pending_version},
    )
    assert deleted.status_code == 200, deleted.text
    deletion = deleted.json()
    assert deletion["deleted"] is False
    assert deletion["cleanup_complete"] is False
    pending_delete = deletion["service"]
    assert pending_delete["cleanup_state"] == "pending_delete"
    pd_version = int(pending_delete["version"])

    attempts = [
        _audience(client, service_id, pd_version, "all_active_users"),
        _audience(client, service_id, pd_version, "restricted", role_keys=["customer"]),
    ]
    for response in attempts:
        assert response.status_code == 409, response.text
        details = response.json()["details"]
        assert details["reason"] == "pending_delete"
        assert details["latest_version"] == pd_version
    current = client.get(f"/api/v1/mcp/admin/services/{service_id}").json()
    assert current["cleanup_state"] == "pending_delete"
    assert current["audience_mode"] == "all_active_users"
    assert current["audience_roles"] == [] and current["audience_users"] == []
    assert current["version"] == pd_version
    assert _allowlist_rows(factory, service_id) == ([], [])
    assert len(_audit_rows(factory, action="update_audience")) == 0


# --------------------------------------------- permissions, options, diagnostics, redaction


def test_audience_api_is_manage_only_and_options_are_a_dedicated_minimal_projection(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    version = int(enabled["version"])
    _use_runtime(client, runtime)

    manage = _create_role(client, name="仅管理", key="custom_manage", permissions=["mcp:manage"])
    manage_actor, manage_id = _create_member(client, factory, role=manage, username="t07-manage")
    use_only = _create_role(client, name="仅使用", key="custom_use", permissions=["mcp:use"])
    use_actor, use_id = _create_member(client, factory, role=use_only, username="t07-use")
    audit_only = _create_role(
        client, name="仅审计", key="custom_audit", permissions=["audits:read"]
    )
    audit_actor, audit_id = _create_member(client, factory, role=audit_only, username="t07-audit")
    customer, customer_id = _builtin_client(factory, "customer", "t07-customer")
    for actor in (manage_actor, use_actor, audit_actor, customer):
        _use_runtime(actor, runtime)

    # mcp:manage-only can read options and save audience without roles:read/users:read.
    options = manage_actor.get("/api/v1/mcp/admin/audience-options")
    assert options.status_code == 200, options.text
    payload = options.json()
    assert set(payload) == {"roles", "users"}
    roles_by_key = {item["key"]: item for item in payload["roles"]}
    assert {"admin", "customer", "reseller", "custom_manage", "custom_use", "custom_audit"} <= set(
        roles_by_key
    )
    assert all(
        set(item) == {"key", "name", "builtin", "has_use_permission"} for item in payload["roles"]
    )
    assert roles_by_key["admin"]["has_use_permission"] is True
    assert roles_by_key["customer"]["has_use_permission"] is True
    assert roles_by_key["custom_manage"]["has_use_permission"] is False
    assert roles_by_key["custom_use"]["has_use_permission"] is True
    users_by_id = {item["id"]: item for item in payload["users"]}
    assert {manage_id, use_id, audit_id, customer_id} <= set(users_by_id)
    assert all(
        set(item) == {"id", "name", "username", "role", "status", "has_use_permission"}
        for item in payload["users"]
    )
    assert users_by_id[manage_id]["has_use_permission"] is False
    assert users_by_id[manage_id]["role"] == "custom_manage"
    assert users_by_id[use_id]["has_use_permission"] is True
    assert users_by_id[customer_id]["status"] == "active"
    options_text = options.text
    for forbidden in (
        "password_hash",
        "balance_micro",
        "parent_user_id",
        "preferences_json",
        SECRET_VALUE,
    ):
        assert forbidden not in options_text

    saved = _audience(
        manage_actor,
        service_id,
        version,
        "restricted",
        role_keys=["custom_use"],
        user_ids=[manage_id],
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["audience_mode"] == "restricted"
    assert saved.json()["audience_roles"] == ["custom_use"]
    assert saved.json()["audience_users"] == [manage_id]
    saved_text = saved.text
    assert SECRET_VALUE not in saved_text
    assert "ciphertext" not in saved_text
    assert "password_hash" not in saved_text
    # manage-only still cannot read roles, users or global audit logs.
    assert manage_actor.get("/api/v1/roles").status_code == 403
    assert manage_actor.get("/api/v1/users").status_code == 403
    assert manage_actor.get("/api/v1/audit-logs").status_code == 403
    assert manage_actor.get(f"/api/v1/mcp/admin/services/{service_id}").status_code == 200

    # mcp:use-only, plain customer and audits:read-only cannot edit/read this admin surface.
    for actor in (use_actor, customer, audit_actor):
        assert (
            actor.put(
                f"/api/v1/mcp/admin/services/{service_id}/audience",
                json={"version": int(saved.json()["version"]), "mode": "all_active_users"},
            ).status_code
            == 403
        )
        assert actor.get("/api/v1/mcp/admin/audience-options").status_code == 403
        assert actor.get("/api/v1/mcp/admin/services").status_code == 403
        assert actor.get(f"/api/v1/mcp/admin/services/{service_id}").status_code == 403
    # audits:read can read the global audit trail (including the audience action)
    # but does not become an MCP manager or gain secret access.
    audit_list = audit_actor.get("/api/v1/audit-logs", params={"action": "update_audience"})
    assert audit_list.status_code == 200, audit_list.text
    assert audit_list.json()["total"] >= 1
    assert SECRET_VALUE not in audit_list.text
    assert audit_actor.get("/api/v1/mcp/catalog").status_code == 403
    # use-only and customer cannot read the audit trail either.
    assert use_actor.get("/api/v1/audit-logs").status_code == 403
    assert customer.get("/api/v1/audit-logs").status_code == 403
    # No new route is anonymous: the session middleware requires login first.
    for method, path in (
        ("GET", "/api/v1/mcp/admin/audience-options"),
        ("PUT", f"/api/v1/mcp/admin/services/{service_id}/audience"),
    ):
        anonymous = client.app
        anon = _app_client(factory)
        response = anon.request(method, path, json={"version": 1, "mode": "restricted"})
        assert response.status_code == 401, (path, response.text)
        del anonymous


def test_admin_projection_exposes_live_audience_and_denial_diagnostics_without_secrets(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    version = int(enabled["version"])
    _use_runtime(client, runtime)
    support = _create_role(client, name="支持值班", key="custom_support", permissions=["mcp:use"])
    manage_only = _create_role(
        client, name="仅管理", key="custom_manage", permissions=["mcp:manage"]
    )
    support_actor, support_id = _create_member(
        client, factory, role=support, username="t07-support"
    )
    manage_actor, manage_id = _create_member(
        client, factory, role=manage_only, username="t07-manage"
    )
    inactive_actor, inactive_id = _builtin_client(factory, "customer", "t07-inactive")
    _set_user_status(factory, inactive_id, "disabled")
    active_customer, customer_id = _builtin_client(factory, "customer", "t07-customer")
    for actor in (support_actor, manage_actor, inactive_actor, active_customer):
        _use_runtime(actor, runtime)

    saved = _audience(
        client,
        service_id,
        version,
        "restricted",
        role_keys=[support["key"]],
        user_ids=[manage_id, inactive_id, customer_id],
    )
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["audience_mode"] == "restricted"
    assert body["audience_roles"] == ["custom_support"]
    assert body["audience_users"] == sorted([manage_id, inactive_id, customer_id])
    assert body["audience_diagnostics"] == _diag(
        inactive_users=[inactive_id],
        users_without_use_permission=[manage_id],
    )
    assert SECRET_VALUE not in saved.text and "ciphertext" not in saved.text

    # Removing mcp:use from the allowlisted role is reflected live in both the
    # diagnostics and the options projection on the next admin read.
    support = _patch_role_permissions(client, support, [])
    refreshed = client.get(f"/api/v1/mcp/admin/services/{service_id}").json()
    assert refreshed["audience_diagnostics"] == _diag(
        roles_without_use_permission=["custom_support"],
        inactive_users=[inactive_id],
        users_without_use_permission=[manage_id],
    )
    options = client.get("/api/v1/mcp/admin/audience-options").json()
    roles_by_key = {item["key"]: item for item in options["roles"]}
    users_by_id = {item["id"]: item for item in options["users"]}
    assert roles_by_key["custom_support"]["has_use_permission"] is False
    assert users_by_id[support_id]["has_use_permission"] is False
    assert users_by_id[manage_id]["has_use_permission"] is False
    assert users_by_id[inactive_id]["status"] == "disabled"
    assert users_by_id[inactive_id]["has_use_permission"] is True
    assert SECRET_VALUE not in json.dumps(options)

    # Denials are traceable by the trusted runtime/audit categories.
    assert _decision(client, support_id, service_id)["reason_code"] == "use_permission_missing"
    assert _decision(client, manage_id, service_id)["reason_code"] == "use_permission_missing"
    assert _decision(client, inactive_id, service_id)["reason_code"] == "account_inactive"
    assert _decision(client, customer_id, service_id)["allowed"] is True
    decisions = _audit_rows(factory, action="authorize_use")
    by_user = {
        json.loads(row.detail_json)["final_user_id"]: json.loads(row.detail_json)
        for row in decisions
    }
    assert by_user[support_id]["reason_code"] == "use_permission_missing"
    assert by_user[manage_id]["reason_code"] == "use_permission_missing"
    assert by_user[inactive_id]["reason_code"] == "account_inactive"
    assert by_user[customer_id]["reason_code"] == "allowed"

    # An allowed role whose member is moved away shows the denial as not_in_audience.
    support = _patch_role_permissions(client, support, ["mcp:use"])
    assert _decision(client, support_id, service_id)["allowed"] is True
    _set_user_role(factory, support_id, "customer")
    assert _decision(client, support_id, service_id)["reason_code"] == "not_in_audience"
    # Audit list is readable by admin (audits:read) and shows the human action label.
    listed = client.get("/api/v1/audit-logs", params={"action": "authorize_use"})
    assert listed.status_code == 200
    assert any(item["action_label"] == "授权使用受管服务" for item in listed.json()["items"])
    assert SECRET_VALUE not in listed.text


def test_restricted_service_is_not_enumerable_by_regular_users(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    _use_runtime(client, runtime)
    customer, customer_id = _builtin_client(factory, "customer", "t07-customer")
    _use_runtime(customer, runtime)
    # Restrict to resellers only: the customer is active with mcp:use but outside.
    saved = _audience(
        client, service_id, int(enabled["version"]), "restricted", role_keys=["reseller"]
    )
    assert saved.status_code == 200, saved.text

    restricted_catalog = customer.get("/api/v1/mcp/catalog")
    assert restricted_catalog.status_code == 200
    assert restricted_catalog.text == '{"items":[],"total":0}'
    # Guessing the id on user-facing endpoints reveals nothing distinct: the admin
    # detail path is uniformly 403 before lookup and there is no per-id consumer route.
    existing_guess = customer.get(f"/api/v1/mcp/admin/services/{service_id}")
    missing_guess = customer.get("/api/v1/mcp/admin/services/mcp_does_not_exist")
    assert existing_guess.status_code == missing_guess.status_code == 403
    existing_body = existing_guess.json()
    missing_body = missing_guess.json()
    existing_body.pop("request_id")
    missing_body.pop("request_id")
    assert existing_body == missing_body
    assert customer.get("/api/v1/mcp/admin/audience-options").status_code == 403

    # Trusted runtime gets stable internal categories: not_in_audience for the
    # restricted service vs service_not_found for an unknown identifier, both
    # generic deny decisions with identical response shape and no audience detail.
    denied = _decision(client, customer_id, service_id)
    unknown = _decision(client, customer_id, "mcp_does_not_exist")
    assert denied["allowed"] is False and denied["reason_code"] == "not_in_audience"
    assert unknown["allowed"] is False and unknown["reason_code"] == "service_not_found"
    assert set(denied) == set(unknown)
    denied_text = json.dumps(denied)
    for leaked in ("audience_roles", "audience_users", "role_keys", "user_ids", "reseller"):
        assert leaked not in denied_text
    assert SECRET_VALUE not in json.dumps(denied)
    # Anonymous runtime query without credentials is rejected uniformly.
    assert (
        _runtime_query(
            client, final_user_id=customer_id, service_id=service_id, token=None
        ).status_code
        == 401
    )
    assert (
        _runtime_query(
            client, final_user_id=customer_id, service_id=service_id, token="wrong-token" * 4
        ).status_code
        == 401
    )
