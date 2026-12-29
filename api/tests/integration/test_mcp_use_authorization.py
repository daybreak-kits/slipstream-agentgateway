"""Ticket 06: default-open consumer catalog, live runtime use authorization and audit trace."""

from __future__ import annotations

import json

import pytest
from sqlalchemy import func, select
from tests.conftest import _app_client, make_admin, new_session_token

from l01_core.settings import reset_settings_cache
from l01_core.timeutil import now_ms
from l02_domain.mcp import McpObservedTool, McpRuntimePhase
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime, default_fake_sources
from l03_adapters.mcp_runtime import UnconfiguredMcpRuntime
from l04_repo.orm import (
    AuditLogORM,
    ConfigRevisionORM,
    McpSecretBindingORM,
    McpServiceORM,
    McpServiceVersionORM,
    UserORM,
)
from l06_api.deps import SESSION_COOKIE
from l06_api.mcp_runtime_factory import get_mcp_runtime

RUNTIME_HEADER = "X-Slipstream-Mcp-Runtime-Token"
STRONG_TOKEN = "mcp-runtime-token-TEST-0123456789abcdef-SYNTHETIC"
SECRET_VALUE = "tok_TICKET06_BOUND_SECRET_7f3c9a2e1b4d6f80"
PARAM_MARKER = "catalog-param-SENTINEL-91a7"


@pytest.fixture(autouse=True)
def _runtime_service_token(monkeypatch):
    monkeypatch.setenv("SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN", STRONG_TOKEN)
    reset_settings_cache()
    yield
    reset_settings_cache()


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


def _client_with_role(
    admin_client,
    factory,
    *,
    role_name: str,
    permissions: list[str],
    username: str,
    status: str = "active",
):
    created = admin_client.post(
        "/api/v1/roles", json={"name": role_name, "permissions": permissions}
    )
    assert created.status_code == 201, created.text
    role = created.json()
    user_id = make_admin(factory, username=username, role=role["key"], status=status)
    actor = _app_client(factory)
    actor.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return actor, user_id, role


def _builtin_client(factory, role: str, username: str):
    user_id = make_admin(factory, username=username, role=role)
    actor = _app_client(factory)
    actor.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return actor, user_id


def _runtime_query(
    client,
    *,
    final_user_id,
    service_id,
    tool_name="search_docs",
    correlation_id="corr-t06-001",
    token=STRONG_TOKEN,
    extra_headers=None,
):
    headers = {} if token is None else {RUNTIME_HEADER: token}
    if extra_headers:
        headers.update(extra_headers)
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


def _set_user_status(factory, user_id: str, status: str) -> None:
    with factory() as session:
        row = session.get(UserORM, user_id)
        assert row is not None
        row.status = status
        session.commit()


def _delete_user(factory, user_id: str) -> None:
    with factory() as session:
        row = session.get(UserORM, user_id)
        assert row is not None
        session.delete(row)
        session.commit()


def _audit_rows(factory, *, action: str = "authorize_use") -> list[AuditLogORM]:
    with factory() as session:
        return list(
            session.scalars(
                select(AuditLogORM)
                .where(AuditLogORM.action == action)
                .order_by(AuditLogORM.created_at_ms, AuditLogORM.id)
            ).all()
        )


class _CountingRuntime:
    """Thin contract wrapper around FakeMcpRuntime that counts every port call."""

    def __init__(self, inner: FakeMcpRuntime):
        self.inner = inner
        self.catalog_calls = 0
        self.observe_calls = 0
        self.ensure_calls = 0
        self.recycle_calls = 0

    def source_catalog(self):
        self.catalog_calls += 1
        return self.inner.source_catalog()

    def observe_service(self, service_id: str):
        self.observe_calls += 1
        return self.inner.observe_service(service_id)

    def ensure_instance(self, spec):
        self.ensure_calls += 1
        return self.inner.ensure_instance(spec)

    def recycle_instance(self, service_id: str, **kwargs):
        self.recycle_calls += 1
        return self.inner.recycle_instance(service_id, **kwargs)


# --------------------------------------------------------------- catalog access


def test_catalog_available_to_all_builtin_active_roles_with_minimal_projection(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    client.app.dependency_overrides[get_mcp_runtime] = lambda: runtime
    admin_catalog = client.get("/api/v1/mcp/catalog")
    assert admin_catalog.status_code == 200, admin_catalog.text
    # Also built-in customer and reseller (active, default mcp:use) can discover it.
    for role in ("customer", "reseller"):
        actor, _ = _builtin_client(factory, role, username=f"t06-{role}")
        _use_runtime(actor, runtime)
        response = actor.get("/api/v1/mcp/catalog")
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["total"] == 1 and len(body["items"]) == 1
        assert set(body) == {"items", "total"}
        item = body["items"][0]
        assert item["id"] == service_id
        assert item["name"] == "文档检索"
        assert item["description"] == "搜索团队知识库"
        assert item["source_publisher"] == "Slipstream 官方"
        assert item["source_version"] == "1.2.0"
        assert item["ready"] is True
        assert set(item) == {
            "id",
            "name",
            "description",
            "source_publisher",
            "source_version",
            "ready",
            "tools",
        }
        assert [tool["name"] for tool in item["tools"]] == ["search_docs", "summarize_docs"]
        assert all(set(tool) == {"name", "description", "input_schema"} for tool in item["tools"])
        # Whole-response leak scan: no secret, template params, binding metadata,
        # runtime refs/generations or internal management state.
        text = response.text
        forbidden = [
            SECRET_VALUE,
            PARAM_MARKER,
            "access_token",
            "secret_bindings",
            "runtime_instance_ref",
            "runtime_generation",
            "fake-inst:",
            "official-docs",
            "cleanup_state",
            "desired_state",
            "effective_state",
            "Window",
            "template",
            "env",
            "cmd",
            STRONG_TOKEN,
        ]
        for marker in forbidden:
            assert marker not in text, (marker, text)
    admin_body = admin_catalog.json()
    assert admin_body["total"] == 1 and admin_body["items"][0]["id"] == service_id


def test_catalog_denies_anonymous_inactive_deleted_and_missing_use(
    client, anon_client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    service_id = _enable_service(client, runtime)["id"]
    _use_runtime(anon_client, runtime)
    assert anon_client.get("/api/v1/mcp/catalog").status_code == 401

    # Omitted permissions defaults to mcp:use; explicit list without it loses access.
    no_use, no_use_id, _ = _client_with_role(
        client,
        factory,
        role_name="T06 无使用权",
        permissions=["reports:read"],
        username="t06-no-use",
    )
    _use_runtime(no_use, runtime)
    denied = no_use.get("/api/v1/mcp/catalog")
    assert denied.status_code == 403, denied.text
    assert denied.json()["code"] == "FORBIDDEN"
    assert no_use.get("/api/v1/mcp/admin/services").status_code == 403

    manage_only, manage_id, _ = _client_with_role(
        client,
        factory,
        role_name="T06 仅管理",
        permissions=["mcp:manage"],
        username="t06-manage-only",
    )
    _use_runtime(manage_only, runtime)
    assert manage_only.get("/api/v1/mcp/admin/services").status_code == 200
    manage_catalog = manage_only.get("/api/v1/mcp/catalog")
    assert manage_catalog.status_code == 403, manage_catalog.text
    manage_query = _runtime_query(
        anon_client,
        final_user_id=manage_id,
        service_id=service_id,
        correlation_id="corr-manage-only",
    )
    assert manage_query.status_code == 200, manage_query.text
    assert manage_query.json()["allowed"] is False
    assert manage_query.json()["reason_code"] == "use_permission_missing"

    # Disabled account: old session stops working and live authorization denies.
    customer, customer_id = _builtin_client(factory, "customer", "t06-disabled")
    _use_runtime(customer, runtime)
    assert customer.get("/api/v1/mcp/catalog").status_code == 200
    _set_user_status(factory, customer_id, "disabled")
    assert customer.get("/api/v1/mcp/catalog").status_code == 401
    disabled_query = _runtime_query(
        anon_client,
        final_user_id=customer_id,
        service_id=service_id,
        correlation_id="corr-disabled",
    )
    assert disabled_query.json()["allowed"] is False
    assert disabled_query.json()["reason_code"] == "account_inactive"
    _set_user_status(factory, customer_id, "active")
    assert customer.get("/api/v1/mcp/catalog").status_code == 200
    restored = _runtime_query(
        anon_client,
        final_user_id=customer_id,
        service_id=service_id,
        correlation_id="corr-restored",
    )
    assert restored.json()["allowed"] is True

    # Deleted account: old session is invalid and authorization has no such user.
    gone, gone_id = _builtin_client(factory, "customer", "t06-deleted")
    _use_runtime(gone, runtime)
    assert gone.get("/api/v1/mcp/catalog").status_code == 200
    _delete_user(factory, gone_id)
    assert gone.get("/api/v1/mcp/catalog").status_code == 401
    gone_query = _runtime_query(
        anon_client, final_user_id=gone_id, service_id=service_id, correlation_id="corr-deleted"
    )
    assert gone_query.json()["allowed"] is False
    assert gone_query.json()["reason_code"] == "unauthenticated"


def test_catalog_shows_only_enabled_clean_ready_services_and_current_tools(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    _use_runtime(client, runtime)
    # Disabled draft is never shown.
    draft = _create_draft(client)
    customer, customer_id = _builtin_client(factory, "customer", "t06-catalog-states")
    _use_runtime(customer, runtime)
    assert customer.get("/api/v1/mcp/catalog").json() == {"items": [], "total": 0}
    bound = client.put(
        f"/api/v1/mcp/admin/services/{draft['id']}/secret-bindings",
        json={
            "version": draft["version"],
            "changes": [{"slot_key": "access_token", "action": "set", "value": SECRET_VALUE}],
        },
    )
    assert bound.status_code == 200
    enabled = client.post(
        f"/api/v1/mcp/admin/services/{draft['id']}/enable", json={"version": draft["version"]}
    )
    assert enabled.status_code == 200, enabled.text
    service_id = draft["id"]
    assert customer.get("/api/v1/mcp/catalog").json()["total"] == 1

    # Stale report (TTL 30s) is not displayed as available.
    runtime.set_observed_at_ms(service_id, now_ms() - 31_000)
    stale = customer.get("/api/v1/mcp/catalog")
    assert stale.status_code == 200
    assert stale.json() == {"items": [], "total": 0}
    runtime.refresh_observation(service_id)
    assert customer.get("/api/v1/mcp/catalog").json()["total"] == 1

    # Non-ready runtime phases are omitted.
    for phase in (McpRuntimePhase.OFFLINE, McpRuntimePhase.UPDATING, McpRuntimePhase.FAILED):
        runtime.set_service_phase(service_id, phase)
        assert customer.get("/api/v1/mcp/catalog").json() == {"items": [], "total": 0}
    runtime.set_service_phase(service_id, McpRuntimePhase.READY)
    runtime.refresh_observation(service_id)
    assert customer.get("/api/v1/mcp/catalog").json()["total"] == 1

    # Tampered definition fingerprint invalidates the whole report.
    runtime.set_fingerprint_override(service_id, "sha256:" + "0" * 64)
    assert customer.get("/api/v1/mcp/catalog").json() == {"items": [], "total": 0}
    runtime.set_tools(
        [McpObservedTool(name="other_tool", description="另一个工具", input_schema="{}")],
        service_id=service_id,
    )
    body = customer.get("/api/v1/mcp/catalog").json()
    assert body["total"] == 1
    assert [tool["name"] for tool in body["items"][0]["tools"]] == ["other_tool"]

    # Revoked/unavailable approved source hides the service.
    runtime.set_sources(tuple(s for s in default_fake_sources() if s.source_id != "official-docs"))
    assert customer.get("/api/v1/mcp/catalog").json() == {"items": [], "total": 0}
    runtime.set_sources(default_fake_sources())
    assert customer.get("/api/v1/mcp/catalog").json()["total"] == 1

    # Unconfigured/default runtime capability is closed.
    _use_runtime(customer, UnconfiguredMcpRuntime())
    closed = customer.get("/api/v1/mcp/catalog")
    assert closed.status_code == 200
    assert closed.json() == {"items": [], "total": 0}
    _use_runtime(customer, runtime)

    # Disable persists first; unconfirmed cleanup stays hidden.
    runtime.set_recycle_behavior("pending")
    disabled = client.post(
        f"/api/v1/mcp/admin/services/{service_id}/disable",
        json={"version": enabled.json()["version"]},
    )
    assert disabled.status_code == 200, disabled.text
    assert disabled.json()["cleanup_state"] == "pending_recycle"
    assert customer.get("/api/v1/mcp/catalog").json() == {"items": [], "total": 0}


# ---------------------------------------------------------- runtime authorization boundary


def test_runtime_authorization_endpoint_requires_real_service_credentials_and_is_isolated(
    client, anon_client, engine_and_sessionmaker, monkeypatch
):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    service_id = _enable_service(client, runtime)["id"]
    _use_runtime(anon_client, runtime)
    customer, customer_id = _builtin_client(factory, "customer", "t06-boundary")
    _use_runtime(customer, runtime)
    kwargs = dict(
        final_user_id=customer_id,
        service_id=service_id,
        tool_name="search_docs",
        correlation_id="corr-auth-boundary",
    )

    # No credential / wrong credential / ordinary sessions (including admin) are rejected.
    for token in (None, "", "wrong", "x" * len(STRONG_TOKEN)):
        response = _runtime_query(anon_client, **kwargs, token=token)
        assert response.status_code == 401, (token, response.text)
        assert response.json()["code"] == "UNAUTHORIZED"
    admin_cookie_only = _runtime_query(
        client,
        **kwargs,
        token=None,
        extra_headers={
            "X-User-Id": customer_id,
            "X-Admin-Role": "admin",
            "X-Forwarded-User": "t06-boundary",
            "Authorization": "Bearer " + STRONG_TOKEN,
        },
    )
    assert admin_cookie_only.status_code == 401, admin_cookie_only.text
    customer_cookie_only = _runtime_query(customer, **kwargs, token=None)
    assert customer_cookie_only.status_code == 401, customer_cookie_only.text
    # Responses never echo presented credentials.
    for presented in ("wrong", "x" * len(STRONG_TOKEN)):
        response = _runtime_query(anon_client, **kwargs, token=presented)
        assert presented not in response.text
    # A missing or weak deployment secret disables the capability (fail closed),
    # and the weak value is not echoed.
    weak = "weak-short-token"
    monkeypatch.setenv("SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN", weak)
    reset_settings_cache()
    weak_response = _runtime_query(anon_client, **kwargs, token=weak)
    assert weak_response.status_code == 503, weak_response.text
    assert weak not in weak_response.text
    assert weak_response.json()["code"] == "DATA_PLANE_UNAVAILABLE"
    monkeypatch.delenv("SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN", raising=False)
    reset_settings_cache()
    disabled_response = _runtime_query(anon_client, **kwargs, token=STRONG_TOKEN)
    assert disabled_response.status_code == 503, disabled_response.text
    assert STRONG_TOKEN not in disabled_response.text
    assert _runtime_query(anon_client, **kwargs, token=None).status_code == 401
    # Restore configured high-strength secret.
    monkeypatch.setenv("SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN", STRONG_TOKEN)
    reset_settings_cache()

    # Runtime credential cannot read consumer catalog or touch admin endpoints.
    for method, path, body in (
        ("get", "/api/v1/mcp/catalog", None),
        ("get", "/api/v1/mcp/admin/services", None),
        (
            "post",
            "/api/v1/mcp/admin/services",
            {"name": "x", "source_id": "official-docs", "source_version": "1.2.0", "params": {}},
        ),
        ("get", "/api/v1/audit-logs", None),
    ):
        response = anon_client.request(
            method, path, json=body, headers={RUNTIME_HEADER: STRONG_TOKEN}
        )
        assert response.status_code == 401, (path, response.text)
    # Even a real low-privilege session cookie does not promote the runtime header
    # to an admin/consumer capability.
    assert (
        customer.request(
            "GET", "/api/v1/mcp/admin/services", headers={RUNTIME_HEADER: STRONG_TOKEN}
        ).status_code
        == 403
    )
    # No final user or forged identity/permission fields are never accepted.
    for body in (
        {"service_id": service_id, "tool_name": "search_docs", "correlation_id": "corr-no-user"},
        {**kwargs, "role": "admin"},
        {**kwargs, "permissions": ["mcp:use", "mcp:manage"]},
        {**kwargs, "final_user_id": "mcp-runtime"},
    ):
        response = anon_client.post(
            "/api/v1/mcp/runtime/use-authorizations",
            json=body,
            headers={RUNTIME_HEADER: STRONG_TOKEN},
        )
        if "final_user_id" in body and body["final_user_id"] == "mcp-runtime":
            assert response.status_code == 200, response.text
            assert response.json()["allowed"] is False
            assert response.json()["reason_code"] == "unauthenticated"
        else:
            assert response.status_code == 422, response.text
    # A valid admin cookie does not choose the final user; the explicit body user does.
    cookie_ignored = _runtime_query(client, **{**kwargs, "correlation_id": "corr-cookie-ignored"})
    assert cookie_ignored.status_code == 200, cookie_ignored.text
    assert cookie_ignored.json()["allowed"] is True
    assert cookie_ignored.json()["final_user_id"] == customer_id
    # Admin as an explicit final user is allowed by default (built-in admin has mcp:use),
    # but a custom mcp:manage-only account is not.
    admin_me = client.get("/api/v1/auth/me").json()
    admin_id = admin_me.get("id") or admin_me.get("user_id") or admin_me.get("admin_id")
    assert admin_id
    admin_final = _runtime_query(
        anon_client,
        final_user_id=admin_id,
        service_id=service_id,
        correlation_id="corr-admin-final",
    )
    assert admin_final.status_code == 200 and admin_final.json()["allowed"] is True, (
        admin_me,
        admin_final.text,
    )
    manage_only, manage_id, _ = _client_with_role(
        client,
        factory,
        role_name="T06 仅管理2",
        permissions=["mcp:manage"],
        username="t06-manage-only-2",
    )
    denied = _runtime_query(
        anon_client,
        final_user_id=manage_id,
        service_id=service_id,
        correlation_id="corr-manage-denied",
    )
    assert denied.json()["allowed"] is False
    assert denied.json()["reason_code"] == "use_permission_missing"


def test_authorization_reads_live_permissions_is_idempotent_and_never_reuses_allow(
    client, anon_client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    inner = FakeMcpRuntime()
    runtime = _CountingRuntime(inner)
    service_id = _enable_service(client, runtime)["id"]
    _use_runtime(anon_client, runtime)
    use_only, user_id, role = _client_with_role(
        client, factory, role_name="T06 仅使用", permissions=["mcp:use"], username="t06-use-only"
    )
    _use_runtime(use_only, runtime)
    # mcp:use-only cannot manage, mcp:manage-only cannot use.
    assert use_only.get("/api/v1/mcp/admin/services").status_code == 403
    assert (
        use_only.post(
            "/api/v1/mcp/admin/services",
            json={
                "name": "x",
                "source_id": "official-docs",
                "source_version": "1.2.0",
                "params": {"collection": "xx"},
            },
        ).status_code
        == 403
    )
    assert use_only.get("/api/v1/mcp/catalog").status_code == 200

    with factory() as session:
        before_version = session.get(McpServiceORM, service_id).version
        before_snapshots = int(
            session.scalar(
                select(func.count())
                .select_from(McpServiceVersionORM)
                .where(McpServiceVersionORM.service_id == service_id)
            )
            or 0
        )
        before_bindings = int(
            session.scalar(
                select(func.count())
                .select_from(McpSecretBindingORM)
                .where(McpSecretBindingORM.service_id == service_id)
            )
            or 0
        )
        before_config_revisions = int(
            session.scalar(select(func.count()).select_from(ConfigRevisionORM)) or 0
        )
    runtime.catalog_calls = runtime.observe_calls = runtime.ensure_calls = runtime.recycle_calls = 0
    first = _runtime_query(
        anon_client, final_user_id=user_id, service_id=service_id, correlation_id="corr-idem-1"
    )
    second = _runtime_query(
        anon_client, final_user_id=user_id, service_id=service_id, correlation_id="corr-idem-1"
    )
    assert first.status_code == second.status_code == 200
    assert first.json()["allowed"] is True and second.json()["allowed"] is True
    assert first.json()["reason_code"] == second.json()["reason_code"] == "allowed"
    for key in (
        "final_user_id",
        "service_id",
        "tool_name",
        "correlation_id",
        "decision",
        "allowed",
    ):
        assert first.json()[key] == second.json()[key]
    # Every query hits the live port and never mutates business state.
    assert runtime.catalog_calls == 2 and runtime.observe_calls == 2
    assert runtime.ensure_calls == 0 and runtime.recycle_calls == 0
    assert inner.active_instance_count(service_id) == 1
    with factory() as session:
        assert session.get(McpServiceORM, service_id).version == before_version
        assert (
            int(
                session.scalar(
                    select(func.count())
                    .select_from(McpServiceVersionORM)
                    .where(McpServiceVersionORM.service_id == service_id)
                )
                or 0
            )
            == before_snapshots
        )
        assert (
            int(
                session.scalar(
                    select(func.count())
                    .select_from(McpSecretBindingORM)
                    .where(McpSecretBindingORM.service_id == service_id)
                )
                or 0
            )
            == before_bindings
        )
        assert (
            int(session.scalar(select(func.count()).select_from(ConfigRevisionORM)) or 0)
            == before_config_revisions
        )

    # Revoke mcp:use from the live custom role; neither old session nor live query reuses allow.
    removed = client.patch(f"/api/v1/roles/{role['id']}", json={"permissions": ["reports:read"]})
    assert removed.status_code == 200, removed.text
    assert use_only.get("/api/v1/mcp/catalog").status_code == 403
    denied = _runtime_query(
        anon_client, final_user_id=user_id, service_id=service_id, correlation_id="corr-idem-1"
    )
    assert denied.json()["allowed"] is False
    assert denied.json()["reason_code"] == "use_permission_missing"
    # Granting it back is visible on the very next query as well.
    restored = client.patch(f"/api/v1/roles/{role['id']}", json={"permissions": ["mcp:use"]})
    assert restored.status_code == 200, restored.text
    allowed_again = _runtime_query(
        anon_client, final_user_id=user_id, service_id=service_id, correlation_id="corr-idem-1"
    )
    assert allowed_again.json()["allowed"] is True
    assert use_only.get("/api/v1/mcp/catalog").status_code == 200


def test_authorization_denies_disabled_tool_removed_and_unknown_targets(
    client, anon_client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    service_id = _enable_service(client, runtime)["id"]
    _use_runtime(anon_client, runtime)
    customer, customer_id = _builtin_client(factory, "customer", "t06-deny-targets")
    _use_runtime(customer, runtime)
    base = dict(final_user_id=customer_id, service_id=service_id, correlation_id="corr-targets")

    allowed = _runtime_query(anon_client, **base, tool_name="search_docs")
    assert allowed.status_code == 200 and allowed.json()["allowed"] is True
    # Unknown tool / service / final user produce finite stable deny categories.
    missing_tool = _runtime_query(anon_client, **base, tool_name="not_a_reported_tool")
    assert (
        missing_tool.json()["allowed"] is False
        and missing_tool.json()["reason_code"] == "tool_not_found"
    )
    missing_service = _runtime_query(
        anon_client, **{**base, "service_id": "mcp_missing"}, tool_name="search_docs"
    )
    assert (
        missing_service.json()["allowed"] is False
        and missing_service.json()["reason_code"] == "service_not_found"
    )
    missing_user = _runtime_query(
        anon_client, **{**base, "final_user_id": "user_missing"}, tool_name="search_docs"
    )
    assert (
        missing_user.json()["allowed"] is False
        and missing_user.json()["reason_code"] == "unauthenticated"
    )
    # Tool removed from the current trusted report is denied immediately.
    runtime.set_tools(
        [McpObservedTool(name="summarize_docs", description="只保留汇总", input_schema="{}")],
        service_id=service_id,
    )
    removed = _runtime_query(anon_client, **base, tool_name="search_docs")
    assert removed.json()["allowed"] is False and removed.json()["reason_code"] == "tool_not_found"
    still = _runtime_query(anon_client, **base, tool_name="summarize_docs")
    assert still.json()["allowed"] is True
    # Disabled service denies immediately (including pending cleanup).
    runtime.set_recycle_behavior("pending")
    enabled_version = client.get(f"/api/v1/mcp/admin/services/{service_id}").json()["version"]
    disabled = client.post(
        f"/api/v1/mcp/admin/services/{service_id}/disable", json={"version": enabled_version}
    )
    assert disabled.status_code == 200, disabled.text
    denied = _runtime_query(anon_client, **base, tool_name="summarize_docs")
    assert denied.json()["allowed"] is False and denied.json()["reason_code"] == "service_disabled"
    assert customer.get("/api/v1/mcp/catalog").json() == {"items": [], "total": 0}


def test_authorization_fails_closed_on_runtime_failures_and_never_leaks_markers(
    client, anon_client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    service_id = _enable_service(client, runtime)["id"]
    _use_runtime(anon_client, runtime)
    customer, customer_id = _builtin_client(factory, "customer", "t06-fail-closed")
    _use_runtime(customer, runtime)
    base = dict(final_user_id=customer_id, service_id=service_id, tool_name="search_docs")
    assert (
        _runtime_query(anon_client, **base, correlation_id="corr-baseline").json()["allowed"]
        is True
    )
    marker = "RAW_RUNTIME_FAILURE_MARKER_5f7e9a"

    # Provider timeout / exception: deny, never allow; marker stays out of response/audit.
    for behavior in ("timeout", "raise"):
        runtime.set_observe_error(marker)
        runtime.set_observe_behavior(behavior)
        response = _runtime_query(anon_client, **base, correlation_id=f"corr-observe-{behavior}")
        assert response.status_code == 200, response.text
        assert response.json()["allowed"] is False
        assert response.json()["reason_code"] == "runtime_unavailable"
        assert marker not in response.text
        catalog = customer.get("/api/v1/mcp/catalog")
        assert catalog.status_code == 200 and catalog.json() == {"items": [], "total": 0}
        assert marker not in catalog.text
    runtime.set_observe_behavior("normal")
    assert (
        _runtime_query(anon_client, **base, correlation_id="corr-recovered").json()["allowed"]
        is True
    )

    # Catalog source_catalog exception also fails closed.
    runtime.set_catalog_error(marker)
    runtime.set_catalog_behavior("raise")
    response = _runtime_query(anon_client, **base, correlation_id="corr-catalog-raise")
    assert response.status_code == 200 and response.json()["allowed"] is False
    assert response.json()["reason_code"] == "runtime_unavailable"
    assert marker not in response.text
    catalog = customer.get("/api/v1/mcp/catalog")
    assert catalog.status_code == 200 and catalog.json() == {"items": [], "total": 0}
    assert marker not in catalog.text
    runtime.set_catalog_behavior("normal")

    # Ambiguous/tampered report (fingerprint mismatch) is invalid and denied.
    runtime.set_fingerprint_override(service_id, "sha256:" + "f" * 64)
    invalid = _runtime_query(anon_client, **base, correlation_id="corr-invalid-report")
    assert invalid.status_code == 200 and invalid.json()["allowed"] is False
    assert invalid.json()["reason_code"] in {"runtime_unavailable", "service_not_ready"}
    assert marker not in invalid.text
    runtime.set_tools(
        [McpObservedTool(name="search_docs", description="恢复工具", input_schema="{}")],
        service_id=service_id,
    )

    # Expired observation is denied as not ready.
    runtime.set_observed_at_ms(service_id, now_ms() - 31_000)
    stale = _runtime_query(anon_client, **base, correlation_id="corr-stale")
    assert stale.status_code == 200 and stale.json()["allowed"] is False
    assert stale.json()["reason_code"] == "service_not_ready"
    runtime.refresh_observation(service_id)
    assert (
        _runtime_query(anon_client, **base, correlation_id="corr-fresh-again").json()["allowed"]
        is True
    )

    # Source revoked/unavailable is denied without falling back to another version.
    runtime.set_sources(tuple(s for s in default_fake_sources() if s.source_id != "official-docs"))
    revoked = _runtime_query(anon_client, **base, correlation_id="corr-source-revoked")
    assert (
        revoked.json()["allowed"] is False and revoked.json()["reason_code"] == "source_unavailable"
    )
    runtime.set_sources(default_fake_sources())

    # Default real runtime adapter remains unconfigured => capability closed.
    _use_runtime(anon_client, UnconfiguredMcpRuntime())
    closed = _runtime_query(anon_client, **base, correlation_id="corr-unconfigured")
    assert closed.status_code == 200 and closed.json()["allowed"] is False
    assert closed.json()["reason_code"] == "runtime_unavailable"
    _use_runtime(anon_client, runtime)

    # All failure decisions left safe audit rows without raw runtime text.
    rows = _audit_rows(factory)
    failed_corrs = {
        json.loads(row.detail_json)["correlation_id"]
        for row in rows
        if json.loads(row.detail_json)["allowed"] is False
    }
    assert {
        "corr-observe-timeout",
        "corr-observe-raise",
        "corr-catalog-raise",
        "corr-invalid-report",
        "corr-stale",
        "corr-source-revoked",
        "corr-unconfigured",
    } <= failed_corrs
    for row in rows:
        text = (row.detail_json or "") + (row.actor or "") + (row.entity_id or "")
        assert marker not in text
        assert SECRET_VALUE not in text and STRONG_TOKEN not in text
        parsed = json.loads(row.detail_json)
        assert parsed["allowed"] is False or parsed["allowed"] is True
        assert parsed["reason_code"]


def test_authorization_decisions_are_auditable_only_by_audit_permission(
    client, anon_client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    service_id = _enable_service(client, runtime)["id"]
    _use_runtime(anon_client, runtime)
    customer, customer_id = _builtin_client(factory, "customer", "t06-audit-subject")
    _use_runtime(customer, runtime)
    correlation = "corr-audit-trace-77"
    allowed = _runtime_query(
        anon_client,
        final_user_id=customer_id,
        service_id=service_id,
        tool_name="search_docs",
        correlation_id=correlation,
    )
    assert allowed.json()["allowed"] is True
    denied = _runtime_query(
        anon_client,
        final_user_id=customer_id,
        service_id=service_id,
        tool_name="not_a_tool",
        correlation_id="corr-audit-deny-78",
    )
    assert denied.json()["allowed"] is False

    rows = _audit_rows(factory)
    assert len(rows) >= 2
    allow_row = next(r for r in rows if json.loads(r.detail_json)["correlation_id"] == correlation)
    detail = json.loads(allow_row.detail_json)
    assert allow_row.actor == "t06-audit-subject"
    assert allow_row.entity_type == "mcp_use_decision"
    assert allow_row.entity_id == service_id
    assert detail == {
        "allowed": True,
        "correlation_id": correlation,
        "decision": "allow",
        "final_user_id": customer_id,
        "reason_code": "allowed",
        "service_id": service_id,
        "tool_name": "search_docs",
    }
    deny_row = next(
        r for r in rows if json.loads(r.detail_json)["correlation_id"] == "corr-audit-deny-78"
    )
    deny_detail = json.loads(deny_row.detail_json)
    assert deny_detail["decision"] == "deny" and deny_detail["allowed"] is False
    assert deny_detail["reason_code"] == "tool_not_found"

    # Authorized auditor (built-in admin has audits:read) can trace decisions,
    # including Chinese label/category and service display name.
    listing = client.get("/api/v1/audit-logs", params={"action": "authorize_use"})
    assert listing.status_code == 200, listing.text
    items = listing.json()["items"]
    assert any(item["action"] == "authorize_use" and item["target"] == service_id for item in items)
    trace = next(
        item
        for item in items
        if item["action"] == "authorize_use"
        and json.loads(item["detail"])["correlation_id"] == correlation
    )
    assert trace["action_label"] != "authorize_use" and trace["action_label"]
    assert trace["category"] == "mcp"
    assert trace["target_name"] == "文档检索"
    assert trace["actor"] == "t06-audit-subject"
    assert trace["created_at"]
    audit_text = listing.text
    for forbidden in (
        SECRET_VALUE,
        PARAM_MARKER,
        "access_token",
        STRONG_TOKEN,
        "runtime_instance_ref",
        "fake-inst:",
    ):
        assert forbidden not in audit_text, (forbidden, audit_text)

    # Ordinary mcp:use users (customer and custom use-only role) cannot read
    # global audit or other users' activity; mcp:use grants no audit visibility.
    assert customer.get("/api/v1/audit-logs").status_code == 403
    assert (
        anon_client.get("/api/v1/audit-logs", headers={RUNTIME_HEADER: STRONG_TOKEN}).status_code
        == 401
    )
    use_only, _, _ = _client_with_role(
        client,
        factory,
        role_name="T06 仅使用审计边界",
        permissions=["mcp:use"],
        username="t06-use-audit-denied",
    )
    assert use_only.get("/api/v1/audit-logs").status_code == 403
    # The generated MCP category remains visible only under existing audits:read.
    counts = client.get("/api/v1/audit-logs/filter-counts")
    assert counts.status_code == 200, counts.text


def test_denial_category_contract_includes_reserved_not_in_audience():
    from l05_service.mcp_use import McpUseReasonCode

    values = {item.value for item in McpUseReasonCode}
    assert "allowed" in values
    for expected in (
        "unauthenticated",
        "account_inactive",
        "use_permission_missing",
        "service_not_found",
        "service_disabled",
        "not_in_audience",
        "source_unavailable",
        "runtime_unavailable",
        "service_not_ready",
        "tool_not_found",
        "authorization_unavailable",
    ):
        assert expected in values, expected


def test_authorization_audit_failure_fails_closed_without_500_or_marker_leak(
    client, anon_client, engine_and_sessionmaker, monkeypatch
):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    service_id = _enable_service(client, runtime)["id"]
    _use_runtime(anon_client, runtime)
    customer, customer_id = _builtin_client(factory, "customer", "t06-audit-failure")
    from l05_service import mcp_use

    marker = "AUDIT_STORE_RAW_FAILURE_MARKER_71a9"

    def _boom(*args, **kwargs):
        raise RuntimeError(marker)

    monkeypatch.setattr(mcp_use, "write_audit", _boom)
    response = _runtime_query(
        anon_client,
        final_user_id=customer_id,
        service_id=service_id,
        correlation_id="corr-audit-failure",
    )
    assert response.status_code == 200, response.text
    assert response.json()["allowed"] is False
    assert response.json()["reason_code"] == "authorization_unavailable"
    assert marker not in response.text
    assert STRONG_TOKEN not in response.text
