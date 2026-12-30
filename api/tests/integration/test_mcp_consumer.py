"""API-key protected MCP consumer: real DB + TestClient coverage.

Covers Bearer sk- authentication (missing/bad/disabled/rotated/deleted key,
invalid owner/balance), live role/audience/readiness/tool revocation, generic
403 non-enumeration, simulated/unconfigured/non-port 503s, atomic single
observation + exact runtime fence fields, JSON-RPC protocol errors, normal
isError preservation, upstream timeout/exception/malformed generic errors with
no secret/stack/target leakage, safe invocation audit metadata and no billing
or synthetic model usage on free unmetered tool calls.
"""

from __future__ import annotations

import json
import logging
import uuid
from dataclasses import replace

import pytest
from sqlalchemy import func, select
from tests.conftest import give_funded_key, make_admin

from l01_core.settings import reset_settings_cache
from l02_domain.mcp import (
    McpObservedTool,
    McpSourceCatalog,
    compute_definition_fingerprint,
)
from l03_adapters.fake_mcp_runtime import (
    FakeMcpRuntime,
    default_fake_tools,
)
from l03_adapters.mcp_runtime import UnconfiguredMcpRuntime
from l03_adapters.spi import (
    McpToolInvocationPort,
    McpToolInvocationRequest,
    McpToolInvocationResult,
)
from l04_repo.orm import (
    ApiKeyORM,
    AuditLogORM,
    GatewayUsageEventORM,
    McpServiceORM,
    UserORM,
)
from l06_api.mcp_runtime_factory import get_mcp_runtime

RUNTIME_HEADER = "X-Slipstream-Mcp-Runtime-Token"
STRONG_TOKEN = "mcp-runtime-token-TEST-0123456789abcdef-SYNTHETIC"
SECRET_VALUE = "tok_TICKET_CONSUMER_SECRET_7f3c9a2e1b4d6f80"
PARAM_MARKER = "catalog-param-SENTINEL-91a7"
RESULT_TEXT = "tool-result-SENTINEL-5b2f"
ARG_SECRET = "argument-SENTINEL-do-not-audit"
STRUCTURED_MARKER = "structured-SENTINEL-e18c"


@pytest.fixture(autouse=True)
def _runtime_service_token(monkeypatch):
    monkeypatch.setenv("SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN", STRONG_TOKEN)
    reset_settings_cache()
    yield
    reset_settings_cache()


class _InvokableRuntime(FakeMcpRuntime):
    """Real-shape runtime mock: non-simulated catalog and callable invocation port."""

    def __init__(self) -> None:
        super().__init__()
        self.catalog_calls = 0
        self.observe_calls = 0
        self.calls: list[McpToolInvocationRequest] = []
        self.simulated = False
        self.error: BaseException | None = None
        self.result: object = McpToolInvocationResult(
            is_error=False,
            content=({"type": "text", "text": RESULT_TEXT},),
            structured_content={"answer": STRUCTURED_MARKER},
        )

    def source_catalog(self) -> McpSourceCatalog:
        self.catalog_calls += 1
        catalog = super().source_catalog()
        state = replace(
            catalog.state, simulated=self.simulated, runtime_id="invokable-mock-runtime"
        )
        return McpSourceCatalog(state=state, sources=catalog.sources)

    def observe_service(self, service_id: str):
        self.observe_calls += 1
        return super().observe_service(service_id)

    def invoke_tool(self, request: McpToolInvocationRequest):
        self.calls.append(request)
        if self.error is not None:
            raise self.error
        return self.result


class _NonInvokableRuntime(FakeMcpRuntime):
    """Catalog/observe-only mock advertised as non-simulated but no invoke_tool port."""

    def __init__(self) -> None:
        super().__init__()
        self.catalog_calls = 0
        self.observe_calls = 0

    def source_catalog(self) -> McpSourceCatalog:
        self.catalog_calls += 1
        catalog = super().source_catalog()
        state = replace(catalog.state, simulated=False, runtime_id="observe-only-runtime")
        return McpSourceCatalog(state=state, sources=catalog.sources)

    def observe_service(self, service_id: str):
        self.observe_calls += 1
        return super().observe_service(service_id)


def _use_runtime(client, runtime) -> None:
    client.app.dependency_overrides[get_mcp_runtime] = lambda: runtime


def _create_draft(client, *, name: str, params: dict | None = None) -> dict:
    response = client.post(
        "/api/v1/mcp/admin/services",
        json={
            "name": name,
            "description": "consumer test service",
            "source_id": "official-docs",
            "source_version": "1.2.0",
            "params": params if params is not None else {"collection": PARAM_MARKER},
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def _enable_service(
    client, runtime, *, name: str = "消费测试服务", params: dict | None = None
) -> dict:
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


def _customer(factory, username: str, *, role: str = "customer", balance: int = 50_000_000):
    user_id = make_admin(factory, username=username, role=role)
    funded = give_funded_key(factory, user_id, balance_micro=balance)
    return user_id, funded


def _create_role_user(admin_client, factory, username: str, permissions: list[str]):
    created = admin_client.post(
        "/api/v1/roles",
        json={"name": "角色-" + username, "permissions": permissions},
    )
    assert created.status_code == 201, created.text
    role = created.json()
    user_id = make_admin(factory, username=username, role=role["key"])
    funded = give_funded_key(factory, user_id)
    return user_id, funded, role


def _patch_role(admin_client, role: dict, permissions: list[str]):
    response = admin_client.patch(
        f"/api/v1/roles/{role['id']}",
        json={"version": role["version"], "permissions": permissions},
    )
    assert response.status_code == 200, response.text
    return response.json()


def _service_row(factory, service_id: str) -> McpServiceORM:
    with factory() as session:
        row = session.get(McpServiceORM, service_id)
        assert row is not None
        session.expunge(row)
        return row


def _set_balance(factory, user_id: str, balance_micro: int) -> None:
    with factory() as session:
        row = session.get(UserORM, user_id)
        assert row is not None
        row.balance_micro = balance_micro
        session.commit()


def _set_user_status(factory, user_id: str, status: str) -> None:
    with factory() as session:
        row = session.get(UserORM, user_id)
        assert row is not None
        row.status = status
        session.commit()


def _balance_of(factory, user_id: str) -> int:
    with factory() as session:
        row = session.get(UserORM, user_id)
        assert row is not None
        return int(row.balance_micro)


def _audit_rows(factory, *, action: str | None = None) -> list[AuditLogORM]:
    with factory() as session:
        statement = select(AuditLogORM).order_by(AuditLogORM.created_at_ms, AuditLogORM.id)
        if action is not None:
            statement = statement.where(AuditLogORM.action == action)
        rows = list(session.scalars(statement).all())
        for row in rows:
            session.expunge(row)
        return rows


def _headers(key: str | None) -> dict[str, str]:
    return {"Authorization": f"Bearer {key}"} if key else {}


def _get_services(client, key: str | None, *, headers: dict[str, str] | None = None):
    merged = _headers(key)
    if headers:
        merged.update(headers)
    return client.get("/mcp/v1/services", headers=merged)


def _rpc(
    client,
    service_id: str,
    key: str | None,
    *,
    method: str | None = None,
    params: dict | None = None,
    rpc_id=1,
    payload: object | None = None,
    raw: bytes | None = None,
    headers: dict[str, str] | None = None,
):
    merged = _headers(key)
    if headers:
        merged.update(headers)
    if raw is not None:
        return client.post(
            f"/mcp/v1/services/{service_id}",
            content=raw,
            headers={**merged, "Content-Type": "application/json"},
        )
    if payload is not None:
        return client.post(f"/mcp/v1/services/{service_id}", json=payload, headers=merged)
    body = {
        "jsonrpc": "2.0",
        "id": rpc_id,
        "method": method,
        "params": params if params is not None else {},
    }
    return client.post(f"/mcp/v1/services/{service_id}", json=body, headers=merged)


def _call(
    client,
    service_id: str,
    key: str,
    tool_name: str = "search_docs",
    arguments=None,
    rpc_id=1,
    headers: dict[str, str] | None = None,
):
    params = {"name": tool_name}
    if arguments is not None:
        params["arguments"] = arguments
    return _rpc(
        client,
        service_id,
        key,
        method="tools/call",
        params=params,
        rpc_id=rpc_id,
        headers=headers,
    )


# ------------------------------------------------------------------ auth + keys


def test_consumer_auth_key_lifecycle_owner_balance_and_no_bypass(
    client, anon_client, engine_and_sessionmaker, caplog
):
    _, factory = engine_and_sessionmaker
    runtime = _InvokableRuntime()
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    _use_runtime(anon_client, runtime)

    caplog.set_level(logging.DEBUG)
    user_id, funded = _customer(factory, "consumer-auth-owner")
    key_id = funded["key_id"]
    key = funded["plaintext"]
    key_hash = funded["key_hash"]

    # Key auth uses the stored hash only: clearing the recoverable ciphertext copy
    # (as if reveal/decrypt were impossible) must not break authentication.
    with factory() as session:
        row = session.get(ApiKeyORM, key_id)
        assert row is not None
        row.key_enc = ""
        session.commit()

    ok = _get_services(anon_client, key)
    assert ok.status_code == 200, ok.text
    body = ok.json()
    assert body["total"] == 1 and body["items"][0]["id"] == service_id
    assert [t["name"] for t in body["items"][0]["tools"]] == ["search_docs", "summarize_docs"]
    text = ok.text
    for forbidden in (
        key,
        key_hash,
        SECRET_VALUE,
        PARAM_MARKER,
        "runtime_generation",
        "runtime_instance_ref",
        "fake-inst:",
        "official-docs",
    ):
        assert forbidden not in text, (forbidden, text)

    init = _rpc(
        anon_client, service_id, key, method="initialize", params={"protocolVersion": "2025-03-26"}
    )
    assert init.status_code == 200 and init.json()["result"]["protocolVersion"] == "2025-03-26"
    ping = _rpc(anon_client, service_id, key, method="ping", rpc_id=2)
    assert ping.status_code == 200 and ping.json()["result"] == {}
    note = anon_client.post(
        f"/mcp/v1/services/{service_id}",
        json={"jsonrpc": "2.0", "method": "notifications/initialized"},
        headers=_headers(key),
    )
    assert note.status_code == 202 and note.content == b""

    # Missing / malformed / oversized / wrong-prefix / unknown credentials: one 401.
    header_variants = [
        None,
        "",
        "Bearer",
        "Bearer ",
        "Basic " + key,
        "Bearer not-a-key",
        "Bearer sk-short",
        "Bearer sk-" + "A" * 5001,
        "Bearer sk-bad!char",
        "Bearer " + key + " extra",
        "Bearer " + "A" * 300,
    ]
    for variant in header_variants:
        headers = {"Authorization": variant} if variant is not None else {}
        for response in (
            anon_client.get("/mcp/v1/services", headers=headers),
            anon_client.post(
                f"/mcp/v1/services/{service_id}",
                json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
                headers=headers,
            ),
        ):
            assert response.status_code == 401, (variant, response.text)
            assert response.headers.get("www-authenticate") == "Bearer"
            assert key not in response.text and key_hash not in response.text
            assert "sk-" not in response.text

    # Cookie, runtime service token, forged identity headers and query parameters
    # never authenticate or choose a different user.
    cookie_bypass = client.get("/mcp/v1/services")
    assert (
        cookie_bypass.status_code == 401
        and cookie_bypass.headers.get("www-authenticate") == "Bearer"
    )
    forged_headers = {
        RUNTIME_HEADER: STRONG_TOKEN,
        "X-User-Id": user_id,
        "X-Admin-Role": "admin",
        "X-Forwarded-User": "consumer-auth-owner",
    }
    forged = client.get(
        f"/mcp/v1/services?api_key={key}&token={key}",
        headers=forged_headers,
    )
    assert forged.status_code == 401 and forged.headers.get("www-authenticate") == "Bearer"
    forged_rpc = client.post(
        f"/mcp/v1/services/{service_id}?key={key}",
        json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
        headers=forged_headers,
    )
    assert forged_rpc.status_code == 401 and forged_rpc.headers.get("www-authenticate") == "Bearer"
    # Even a valid key plus an admin cookie still authenticates only the key owner.
    mixed = _get_services(client, key, headers={"X-User-Id": "someone-else"})
    assert mixed.status_code == 200 and mixed.json()["total"] == 1
    # A wrong key is not rescued by an admin cookie or the runtime token.
    wrong_mixed = _get_services(client, "sk-WRONGKEY0123456789", headers=forged_headers)
    assert wrong_mixed.status_code == 401

    # Disabled key -> 401; re-enabled -> works again.
    with factory() as session:
        key_row = session.get(ApiKeyORM, key_id)
        assert key_row is not None
        version = key_row.version
    disabled = client.patch(
        f"/api/v1/api-keys/{key_id}/status",
        json={"version": version, "status": "disabled"},
    )
    assert disabled.status_code == 200, disabled.text
    assert _get_services(anon_client, key).status_code == 401
    denied = _rpc(anon_client, service_id, key, method="ping")
    assert denied.status_code == 401 and denied.headers.get("www-authenticate") == "Bearer"
    enabled_key = client.patch(
        f"/api/v1/api-keys/{key_id}/status",
        json={"version": disabled.json()["version"], "status": "active"},
    )
    assert enabled_key.status_code == 200, enabled_key.text
    assert _get_services(anon_client, key).status_code == 200

    # Rotation invalidates the old material immediately; only the new key works.
    rotated = client.post(
        f"/api/v1/api-keys/{key_id}/rotate",
        headers={"Idempotency-Key": "consumer-rotate-" + uuid.uuid4().hex},
    )
    assert rotated.status_code == 200, rotated.text
    new_key = rotated.json()["key"]
    assert new_key != key
    old_rotated = _get_services(anon_client, key)
    assert (
        old_rotated.status_code == 401 and old_rotated.headers.get("www-authenticate") == "Bearer"
    )
    assert _get_services(anon_client, new_key).status_code == 200
    assert _rpc(anon_client, service_id, key, method="ping").status_code == 401
    assert _rpc(anon_client, service_id, new_key, method="ping").status_code == 200

    # Deletion invalidates the key immediately.
    deleted = client.delete(f"/api/v1/api-keys/{key_id}")
    assert deleted.status_code in (200, 204), deleted.text
    gone = _get_services(anon_client, new_key)
    assert gone.status_code == 401 and gone.headers.get("www-authenticate") == "Bearer"
    assert _rpc(anon_client, service_id, new_key, method="tools/list").status_code == 401

    # Invalid owner -> 401; valid owner at/below balance line -> generic 403.
    owner_id, owner_key = _customer(factory, "consumer-auth-owner2")
    _set_user_status(factory, owner_id, "disabled")
    owner_disabled = _get_services(anon_client, owner_key["plaintext"])
    assert owner_disabled.status_code == 401
    assert owner_disabled.headers.get("www-authenticate") == "Bearer"
    _set_user_status(factory, owner_id, "active")
    with factory() as session:
        row = session.get(UserORM, owner_id)
        assert row is not None
        row.status = "deleted"
        session.commit()
    owner_deleted = _rpc(anon_client, service_id, owner_key["plaintext"], method="ping")
    assert (
        owner_deleted.status_code == 401
        and owner_deleted.headers.get("www-authenticate") == "Bearer"
    )
    _set_user_status(factory, owner_id, "active")
    _set_balance(factory, owner_id, 10_000)
    low_balance = _get_services(anon_client, owner_key["plaintext"])
    assert low_balance.status_code == 403
    assert low_balance.headers.get("www-authenticate") is None
    low_rpc = _rpc(anon_client, service_id, owner_key["plaintext"], method="ping")
    assert low_rpc.status_code == 403 and low_rpc.headers.get("www-authenticate") is None
    assert "forbidden" in low_rpc.text.lower()
    _set_balance(factory, owner_id, 10_001)
    assert _get_services(anon_client, owner_key["plaintext"]).status_code == 200
    assert _rpc(anon_client, service_id, owner_key["plaintext"], method="ping").status_code == 200

    # No presented credential or hash ever reaches application logs. (The test
    # HTTP client itself logs request URLs, including query strings the caller
    # chose to send; filter those third-party loggers and inspect app records.)
    _get_services(anon_client, "sk-LEAKCHECK" + "X" * 20)
    app_log_text = "\n".join(
        record.getMessage()
        for record in caplog.records
        if not record.name.startswith(("httpx", "httpcore", "asyncio"))
    )
    assert "LEAKCHECK" not in app_log_text
    assert key not in app_log_text and new_key not in app_log_text
    assert key_hash not in app_log_text


# --------------------------------------------------- live role/audience/readiness


def test_consumer_role_permission_live_and_generic_403(
    client, anon_client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = _InvokableRuntime()
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    _use_runtime(anon_client, runtime)

    user_id, key_info, role = _create_role_user(client, factory, "consumer-role-user", ["mcp:use"])
    key = key_info["plaintext"]
    assert _get_services(anon_client, key).json()["total"] == 1
    listed = _rpc(anon_client, service_id, key, method="tools/list", rpc_id=1)
    assert listed.status_code == 200
    assert [t["name"] for t in listed.json()["result"]["tools"]] == [
        "search_docs",
        "summarize_docs",
    ]
    first_call = _call(anon_client, service_id, key, arguments={"query": "hi"})
    assert first_call.status_code == 200, first_call.text
    assert len(runtime.calls) == 1

    # Remove mcp:use live: next request is denied uniformly, no stale allow.
    role = _patch_role(client, role, ["reports:read"])
    assert _get_services(anon_client, key).status_code == 403
    responses = []
    for method in ("initialize", "ping", "tools/list", "tools/call"):
        params = {"name": "search_docs", "arguments": {}} if method == "tools/call" else {}
        response = _rpc(anon_client, service_id, key, method=method, params=params, rpc_id=7)
        assert response.status_code == 403, (method, response.text)
        assert response.headers.get("www-authenticate") is None
        responses.append(response.json())
    # Existing service and nonexistent service look identical (no existence leak).
    for method in ("tools/list", "tools/call"):
        params = {"name": "search_docs", "arguments": {}} if method == "tools/call" else {}
        ghost = _rpc(
            anon_client, "mcp_missing_service_xyz", key, method=method, params=params, rpc_id=7
        )
        assert ghost.status_code == 403
        existing = _rpc(anon_client, service_id, key, method=method, params=params, rpc_id=7)
        assert existing.status_code == 403 and ghost.text == existing.text
    assert len(runtime.calls) == 1

    # Restore mcp:use: immediate recovery on the very next request.
    role = _patch_role(client, role, ["mcp:use"])
    assert _get_services(anon_client, key).status_code == 200
    assert _rpc(anon_client, service_id, key, method="ping").status_code == 200
    recovered = _call(anon_client, service_id, key, arguments={"query": "again"})
    assert recovered.status_code == 200, recovered.text
    assert len(runtime.calls) == 2

    # Balance line (<= 10_000 micro) is checked live on every request: generic 403.
    before_balance = _balance_of(factory, user_id)
    _set_balance(factory, user_id, 10_000)
    for response in (
        _get_services(anon_client, key),
        _rpc(anon_client, service_id, key, method="ping"),
        _rpc(anon_client, service_id, key, method="tools/list"),
        _call(anon_client, service_id, key, arguments={"query": "should-not-run"}),
    ):
        assert response.status_code == 403
        assert response.headers.get("www-authenticate") is None
        assert "forbidden" in response.text.lower()
    assert len(runtime.calls) == 2  # no invocation while under-entitled
    _set_balance(factory, user_id, 10_001)
    after = _call(anon_client, service_id, key, arguments={"query": "funded-above-line"})
    assert after.status_code == 200, after.text
    assert len(runtime.calls) == 3
    assert before_balance > 10_001  # sanity: fixture was funded above the line


def test_consumer_audience_disable_and_tool_removal_are_live_and_non_enumerable(
    client, anon_client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = _InvokableRuntime()
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    version = int(enabled["version"])
    _use_runtime(anon_client, runtime)

    customer_id, customer_key = _customer(factory, "consumer-aud-customer")
    reseller_id, reseller_key = _customer(factory, "consumer-aud-reseller", role="reseller")
    customer_plain = customer_key["plaintext"]
    reseller_plain = reseller_key["plaintext"]

    # Restrict to reseller: customer loses listing and both tools calls next request.
    restricted = client.put(
        f"/api/v1/mcp/admin/services/{service_id}/audience",
        json={"version": version, "mode": "restricted", "role_keys": ["reseller"]},
    )
    assert restricted.status_code == 200, restricted.text
    version = int(restricted.json()["version"])
    assert _get_services(anon_client, customer_plain).json() == {"items": [], "total": 0}
    customer_list = _rpc(anon_client, service_id, customer_plain, method="tools/list", rpc_id=11)
    assert customer_list.status_code == 403
    # Out-of-audience, unknown tool and unknown service are indistinguishable 403s.
    customer_call = _call(
        anon_client, service_id, customer_plain, "search_docs", {"query": "x"}, rpc_id=11
    )
    assert customer_call.status_code == 403
    ghost_service = _call(
        anon_client, "mcp_missing_service_xyz", customer_plain, "search_docs", {}, rpc_id=11
    )
    ghost_tool = _call(anon_client, service_id, customer_plain, "no_such_tool_xyz", {}, rpc_id=11)
    assert ghost_service.status_code == 403 and ghost_tool.status_code == 403
    assert customer_call.text == ghost_service.text == ghost_tool.text
    assert not runtime.calls
    # Admin cookie + forged identity headers cannot elevate the customer key.
    with_cookie = _call(
        client,
        service_id,
        customer_plain,
        "search_docs",
        {"query": "cookie-should-not-help"},
        rpc_id=11,
    )
    assert with_cookie.status_code == 403
    with_headers = _call(
        anon_client,
        service_id,
        customer_plain,
        "search_docs",
        {"query": "headers-should-not-help"},
        rpc_id=11,
        headers={"X-User-Id": reseller_id, "X-Admin-Role": "admin", "X-Forwarded-User": "admin"},
    )
    assert with_headers.status_code == 403
    assert not runtime.calls

    # Reseller remains allowed and can list then invoke.
    assert _get_services(anon_client, reseller_plain).json()["total"] == 1
    reseller_list = _rpc(anon_client, service_id, reseller_plain, method="tools/list", rpc_id=12)
    assert reseller_list.status_code == 200
    tool_entries = reseller_list.json()["result"]["tools"]
    assert [t["name"] for t in tool_entries] == ["search_docs", "summarize_docs"]
    for tool, observed in zip(tool_entries, default_fake_tools(), strict=True):
        assert set(tool) == {"name", "description", "inputSchema"}
        assert tool["name"] == observed.name
        assert tool["inputSchema"] == json.loads(observed.input_schema)
    reseller_call = _call(
        anon_client, service_id, reseller_plain, "search_docs", {"query": "ok"}, rpc_id=12
    )
    assert reseller_call.status_code == 200, reseller_call.text
    assert len(runtime.calls) == 1

    # Tool removal is live: tools/list shows only current tools; removed call denied.
    runtime.set_tools(
        [
            McpObservedTool(
                name="other_tool",
                description="另一个工具",
                input_schema='{"type":"object","properties":{"x":{"type":"integer"}}}',
            )
        ],
        service_id=service_id,
    )
    refreshed = _rpc(anon_client, service_id, reseller_plain, method="tools/list", rpc_id=13)
    assert refreshed.status_code == 200
    refreshed_tools = refreshed.json()["result"]["tools"]
    assert [t["name"] for t in refreshed_tools] == ["other_tool"]
    assert refreshed_tools[0]["inputSchema"] == {
        "type": "object",
        "properties": {"x": {"type": "integer"}},
    }
    removed_call = _call(
        anon_client, service_id, reseller_key["plaintext"], "search_docs", {}, rpc_id=13
    )
    assert removed_call.status_code == 403
    assert len(runtime.calls) == 1
    other_call = _call(
        anon_client, service_id, reseller_key["plaintext"], "other_tool", {"x": 5}, rpc_id=14
    )
    assert other_call.status_code == 200, other_call.text
    assert len(runtime.calls) == 2
    assert runtime.calls[-1].tool_name == "other_tool"
    assert runtime.calls[-1].expected_definition_fingerprint == compute_definition_fingerprint(
        [
            McpObservedTool(
                name="other_tool",
                description="另一个工具",
                input_schema='{"type":"object","properties":{"x":{"type":"integer"}}}',
            )
        ]
    )
    runtime.set_tools(default_fake_tools(), service_id=service_id)

    # Switch audience to empty restricted: reseller's very next call is denied.
    emptied = client.put(
        f"/api/v1/mcp/admin/services/{service_id}/audience",
        json={"version": version, "mode": "restricted", "role_keys": [], "user_ids": []},
    )
    assert emptied.status_code == 200, emptied.text
    version = int(emptied.json()["version"])
    assert _rpc(anon_client, service_id, reseller_plain, method="tools/list").status_code == 403
    assert _call(anon_client, service_id, reseller_plain, "other_tool", {"x": 1}).status_code == 403
    assert len(runtime.calls) == 2

    # Restore open audience, then disable service: next request denied and no call.
    opened = client.put(
        f"/api/v1/mcp/admin/services/{service_id}/audience",
        json={"version": version, "mode": "all_active_users"},
    )
    assert opened.status_code == 200, opened.text
    version = int(opened.json()["version"])
    assert (
        _call(anon_client, service_id, customer_plain, "search_docs", {"query": "back"}).status_code
        == 200
    )
    assert len(runtime.calls) == 3
    disabled = client.post(
        f"/api/v1/mcp/admin/services/{service_id}/disable", json={"version": version}
    )
    assert disabled.status_code == 200, disabled.text
    assert _get_services(anon_client, customer_plain).json() == {"items": [], "total": 0}
    for response in (
        _rpc(anon_client, service_id, customer_plain, method="tools/list"),
        _call(anon_client, service_id, customer_plain, "search_docs", {"query": "disabled"}),
        _call(anon_client, service_id, reseller_plain, "search_docs", {"query": "disabled"}),
    ):
        assert response.status_code == 403
        assert response.headers.get("www-authenticate") is None
        assert "forbidden" in response.text.lower()
    assert len(runtime.calls) == 3


# ------------------------------------------- runtime gates and failure concealment


def test_consumer_unconfigured_simulated_and_non_port_never_execute(
    client, anon_client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    invokable = _InvokableRuntime()
    real_service = _enable_service(client, invokable, name="可调用服务")["id"]
    _use_runtime(anon_client, invokable)
    user_id, key_info = _customer(factory, "consumer-runtime-gate")
    key = key_info["plaintext"]
    _use_runtime(anon_client, invokable)
    balance_before = _balance_of(factory, user_id)

    # Unconfigured runtime: tools/call and tools/list generic 503, no execution;
    # GET /services reuses list_available_services and stays an empty 200 catalog.
    _use_runtime(anon_client, UnconfiguredMcpRuntime())
    assert _get_services(anon_client, key).status_code == 200
    assert _get_services(anon_client, key).json() == {"items": [], "total": 0}
    for response in (
        _rpc(anon_client, real_service, key, method="tools/list"),
        _call(anon_client, real_service, key, "search_docs", {"query": "no"}),
    ):
        assert response.status_code == 503, response.text
        assert "service unavailable" in response.text.lower()
        assert "unconfigured" not in response.text.lower()
        assert "secret" not in response.text.lower()
    assert not invokable.calls

    # Simulated runtime that even exposes invoke_tool: complete authorization
    # succeeds against the fake catalog, then the consumer gate rejects 503.
    simulated = _InvokableRuntime()
    simulated.simulated = True
    sim_service = _enable_service(client, simulated, name="模拟服务")["id"]
    _use_runtime(anon_client, simulated)
    sim_call = _call(anon_client, sim_service, key, "search_docs", {"query": "no-fake"})
    assert sim_call.status_code == 503
    assert "simulated" not in sim_call.text.lower()
    assert not simulated.calls
    # tools/list may advertise the simulated service's observed tools; only
    # tools/call is blocked from executing against a simulated runtime.
    sim_list = _rpc(anon_client, sim_service, key, method="tools/list")
    assert sim_list.status_code == 200

    # Non-simulated runtime implementing only McpRuntimePort (no invoke_tool):
    # 503 and nothing executable happens.
    observe_only = _NonInvokableRuntime()
    assert not isinstance(observe_only, McpToolInvocationPort)
    nonport_service = _enable_service(client, observe_only, name="仅观察服务")["id"]
    _use_runtime(anon_client, observe_only)
    nonport_call = _call(anon_client, nonport_service, key, "search_docs", {"query": "no-port"})
    assert nonport_call.status_code == 503
    assert "service unavailable" in nonport_call.text.lower()

    # Nothing above deducted balance; restoring the invokable runtime works.
    assert _balance_of(factory, user_id) == balance_before
    _use_runtime(anon_client, invokable)
    good = _call(anon_client, real_service, key, "search_docs", {"query": "after-gates"})
    assert good.status_code == 200, good.text
    assert len(invokable.calls) == 1
    assert _balance_of(factory, user_id) == balance_before


def test_consumer_tools_call_success_fence_audit_and_free_unmetered(
    client, anon_client, engine_and_sessionmaker, caplog
):
    _, factory = engine_and_sessionmaker
    runtime = _InvokableRuntime()
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    _use_runtime(anon_client, runtime)
    caplog.set_level(logging.DEBUG)
    user_id, funded = _customer(factory, "consumer-success-user")
    key_id = funded["key_id"]
    key = funded["plaintext"]
    key_hash = funded["key_hash"]

    row = _service_row(factory, service_id)
    balance_before = _balance_of(factory, user_id)
    with factory() as session:
        usage_before = int(
            session.scalar(select(func.count()).select_from(GatewayUsageEventORM)) or 0
        )

    catalog_before = runtime.catalog_calls
    observe_before = runtime.observe_calls
    args = {"query": ARG_SECRET, "limit": 3, "nested": {"list": [1, True, None, "x"]}}
    response = _call(anon_client, service_id, key, "search_docs", args, rpc_id=7)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body == {
        "jsonrpc": "2.0",
        "id": 7,
        "result": {
            "content": [{"type": "text", "text": RESULT_TEXT}],
            "structuredContent": {"answer": STRUCTURED_MARKER},
            "isError": False,
        },
    }
    # Exactly one evaluation/observation per call, then one invoke with the fence.
    assert runtime.catalog_calls - catalog_before == 1
    assert runtime.observe_calls - observe_before == 1
    assert len(runtime.calls) == 1
    sent: McpToolInvocationRequest = runtime.calls[0]
    assert isinstance(sent, McpToolInvocationRequest)
    assert sent.service_id == service_id
    assert sent.tool_name == "search_docs"
    assert sent.arguments == args
    assert sent.arguments is not args
    assert sent.timeout_seconds == 30.0
    parsed_uuid = uuid.UUID(sent.correlation_id)
    assert parsed_uuid.version == 4
    observation = enabled["observation"]
    assert observation["instance_id"] == row.runtime_instance_ref
    assert sent.expected_instance_id == observation["instance_id"]
    assert sent.expected_config_revision == int(row.runtime_config_revision)
    assert sent.expected_config_revision == observation["config_revision"]
    assert sent.expected_config_revision == enabled["runtime_config_revision"]
    assert row.runtime_generation
    assert sent.expected_generation == row.runtime_generation
    assert sent.expected_definition_fingerprint == observation["definition_fingerprint"]
    assert sent.expected_definition_fingerprint == compute_definition_fingerprint(
        default_fake_tools()
    )

    # Second call gets a fresh unpredictable correlation id and fresh observation.
    args2 = {"query": "second"}
    second = _call(anon_client, service_id, key, "summarize_docs", args2, rpc_id="call-2")
    assert second.status_code == 200, second.text
    assert second.json()["id"] == "call-2"
    assert len(runtime.calls) == 2
    sent2 = runtime.calls[1]
    assert sent2.correlation_id != sent.correlation_id
    assert uuid.UUID(sent2.correlation_id).version == 4
    assert sent2.arguments == args2
    assert runtime.catalog_calls - catalog_before == 2
    assert runtime.observe_calls - observe_before == 2

    # Omitted arguments default to an empty JSON object.
    third = _call(anon_client, service_id, key, "summarize_docs", None, rpc_id=8)
    assert third.status_code == 200
    assert runtime.calls[2].arguments == {}
    assert runtime.calls[2].correlation_id not in {
        sent.correlation_id,
        sent2.correlation_id,
    }

    # Normal upstream tool errors stay HTTP 200 JSON-RPC results (isError kept).
    runtime.result = McpToolInvocationResult(
        is_error=True,
        content=({"type": "text", "text": "invalid query result"},),
        structured_content={"hint": "retry with longer query"},
    )
    tool_error = _call(anon_client, service_id, key, "search_docs", {"query": "bad"}, rpc_id=9)
    assert tool_error.status_code == 200, tool_error.text
    err_body = tool_error.json()
    assert err_body["id"] == 9
    assert err_body["result"] == {
        "content": [{"type": "text", "text": "invalid query result"}],
        "structuredContent": {"hint": "retry with longer query"},
        "isError": True,
    }

    # Free/unmetered: neither success nor tool error deducts balance or records
    # synthetic model usage.
    assert _balance_of(factory, user_id) == balance_before
    with factory() as session:
        usage_after = int(
            session.scalar(select(func.count()).select_from(GatewayUsageEventORM)) or 0
        )
    assert usage_after == usage_before

    # Audit: existing authorize_use decisions plus safe invocation metadata only.
    decisions = [
        r for r in _audit_rows(factory, action="authorize_use") if r.entity_id == service_id
    ]
    assert len(decisions) == 4
    decision_correlations = [json.loads(r.detail_json)["correlation_id"] for r in decisions]
    assert sent.correlation_id in decision_correlations
    assert sent2.correlation_id in decision_correlations
    invocations = _audit_rows(factory, action="invoke_tool")
    assert [r.entity_id for r in invocations] == [service_id] * 4
    parsed = [json.loads(r.detail_json) for r in invocations]
    by_correlation = {d["correlation_id"]: d for d in parsed}
    assert len(by_correlation) == 4
    assert [by_correlation[c.correlation_id]["outcome"] for c in runtime.calls] == [
        "success",
        "success",
        "success",
        "tool_error",
    ]
    for row_audit, detail in zip(invocations, parsed, strict=True):
        assert row_audit.entity_type == "mcp_tool_invocation"
        assert row_audit.actor == "consumer-success-user"
        assert set(detail) == {
            "api_key_id",
            "correlation_id",
            "duration_ms",
            "outcome",
            "service_id",
            "tool_name",
        }
        assert detail["service_id"] == service_id
        assert detail["api_key_id"] == key_id
        assert detail["api_key_id"] != key and detail["api_key_id"] != key_hash
        assert isinstance(detail["duration_ms"], int) and detail["duration_ms"] >= 0
    all_audit_text = "\n".join(r.detail_json for r in _audit_rows(factory))
    for forbidden in (
        key,
        key_hash,
        ARG_SECRET,
        RESULT_TEXT,
        STRUCTURED_MARKER,
        "invalid query result",
        "retry with longer query",
        SECRET_VALUE,
    ):
        assert forbidden not in all_audit_text, forbidden

    # Audit list endpoint exposes the Chinese label and no argument/result values.
    listed = client.get("/api/v1/audit-logs", params={"action": "invoke_tool"})
    assert listed.status_code == 200, listed.text
    assert listed.json()["total"] >= 4
    assert any(item["action_label"] == "调用受管服务工具" for item in listed.json()["items"])
    assert ARG_SECRET not in listed.text and RESULT_TEXT not in listed.text
    for marker in (key, key_hash, ARG_SECRET, RESULT_TEXT, STRUCTURED_MARKER, SECRET_VALUE):
        assert marker not in caplog.text


def test_consumer_runtime_timeout_exception_malformed_and_fence_rejection_are_generic(
    client, anon_client, engine_and_sessionmaker, caplog
):
    _, factory = engine_and_sessionmaker
    runtime = _InvokableRuntime()
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    _use_runtime(anon_client, runtime)
    user_id, funded = _customer(factory, "consumer-failure-user")
    key = funded["plaintext"]
    balance_before = _balance_of(factory, user_id)
    target_marker = "http://internal-target-SENTINEL.invalid:9999/private"
    secret_marker = "SECRET-UPSTREAM-TOKEN-SENTINEL-42f7"

    caplog.set_level(logging.DEBUG)
    scenarios = [
        (
            TimeoutError(f"timed out calling {target_marker} with {secret_marker}"),
            504,
            "timeout",
            "gateway timeout",
        ),
        (
            RuntimeError(f"fence rejected go-target-secret={secret_marker} at {target_marker}"),
            503,
            "runtime_error",
            "service unavailable",
        ),
        (
            ValueError(f"malformed upstream reply body={secret_marker} url={target_marker}"),
            503,
            "runtime_error",
            "service unavailable",
        ),
        (AssertionError("RAW-INTERNAL-STACK-MARKER"), 503, "runtime_error", "service unavailable"),
    ]
    for index, (error, expected_status, _expected_outcome, expected_message) in enumerate(
        scenarios, start=10
    ):
        runtime.error = error
        response = _call(
            anon_client,
            service_id,
            key,
            "search_docs",
            {"query": ARG_SECRET, "secret": secret_marker},
            rpc_id=index,
        )
        assert response.status_code == expected_status, (error, response.text)
        parsed = response.json()
        assert parsed["id"] == index
        assert parsed["error"]["message"].lower() == expected_message
        for leaked in (
            secret_marker,
            target_marker,
            "SECRET-UPSTREAM",
            "RAW-INTERNAL-STACK-MARKER",
            "TimeoutError",
            "RuntimeError",
            "ValueError",
            "AssertionError",
            "Traceback",
            ARG_SECRET,
            service_id,
            RESULT_TEXT,
        ):
            assert leaked not in response.text, (error, leaked, response.text)

    # Malformed runtime returns (wrong type / invalid content) map to generic 503.
    runtime.error = None
    malformed_results = [
        {"not": "a result", "secret": secret_marker},
        None,
        "raw-string",
        McpToolInvocationResult(content=("not-an-object",)),
        McpToolInvocationResult(content=({"type": "text", "bad": object()},)),
        McpToolInvocationResult(is_error="yes"),  # type: ignore[arg-type]
    ]
    for index, malformed in enumerate(malformed_results, start=20):
        runtime.result = malformed
        response = _call(
            anon_client, service_id, key, "search_docs", {"query": ARG_SECRET}, rpc_id=index
        )
        assert response.status_code == 503, (malformed, response.text)
        parsed = response.json()
        assert parsed["id"] == index
        assert parsed["error"]["message"].lower() == "service unavailable"
        for leaked in (secret_marker, ARG_SECRET, "not a result", "not-an-object", "raw-string"):
            assert leaked not in response.text

    # Invocation audit metadata exists for every attempted runtime call, has only
    # safe keys/outcomes and never stores arguments, results, exceptions or secrets.
    invocations = _audit_rows(factory, action="invoke_tool")
    assert len(invocations) == len(scenarios) + len(malformed_results)
    outcomes_by_correlation = {
        json.loads(r.detail_json)["correlation_id"]: json.loads(r.detail_json)["outcome"]
        for r in invocations
    }
    assert len(outcomes_by_correlation) == len(invocations)
    assert [outcomes_by_correlation[call.correlation_id] for call in runtime.calls] == [
        "timeout",
        "runtime_error",
        "runtime_error",
        "runtime_error",
    ] + ["invalid_result"] * len(malformed_results)
    assert len(runtime.calls) == len(invocations)
    assert len({call.correlation_id for call in runtime.calls}) == len(runtime.calls)
    for row_audit in invocations:
        detail = json.loads(row_audit.detail_json)
        assert set(detail) == {
            "api_key_id",
            "correlation_id",
            "duration_ms",
            "outcome",
            "service_id",
            "tool_name",
        }
        assert detail["api_key_id"] == funded["key_id"]
        for leaked in (
            secret_marker,
            target_marker,
            ARG_SECRET,
            RESULT_TEXT,
            "RAW-INTERNAL-STACK-MARKER",
            "TimeoutError",
            "RuntimeError",
        ):
            assert leaked not in row_audit.detail_json

    assert _balance_of(factory, user_id) == balance_before
    for marker in (
        secret_marker,
        target_marker,
        ARG_SECRET,
        RESULT_TEXT,
        "RAW-INTERNAL-STACK-MARKER",
        key,
        funded["key_hash"],
    ):
        assert marker not in caplog.text, marker

    # Recovery: a later normal result succeeds (no poisoned state or stale deny).
    runtime.result = McpToolInvocationResult(
        is_error=False,
        content=({"type": "text", "text": "recovered"},),
        structured_content={"ok": True},
    )
    recovered = _call(anon_client, service_id, key, "search_docs", {"query": "ok"}, rpc_id=99)
    assert recovered.status_code == 200, recovered.text
    assert recovered.json()["result"]["structuredContent"] == {"ok": True}
    assert _balance_of(factory, user_id) == balance_before


def test_consumer_invocation_audit_failure_never_reports_success(
    client, anon_client, engine_and_sessionmaker, monkeypatch
):
    _, factory = engine_and_sessionmaker
    runtime = _InvokableRuntime()
    service_id = _enable_service(client, runtime)["id"]
    _use_runtime(anon_client, runtime)
    user_id, funded = _customer(factory, "consumer-audit-fail")
    key = funded["plaintext"]
    balance_before = _balance_of(factory, user_id)

    from l05_service import mcp_consumer, mcp_use

    marker = "AUDIT-FAILURE-SECRET-MARKER"

    def _boom(*args, **kwargs):
        raise RuntimeError(marker)

    # Existing authorize_use audit failure still fails closed BEFORE invocation.
    monkeypatch.setattr(mcp_use, "write_audit", _boom)
    blocked = _call(anon_client, service_id, key, "search_docs", {"query": "blocked"}, rpc_id=31)
    assert blocked.status_code == 503
    assert marker not in blocked.text
    assert not runtime.calls
    monkeypatch.undo()

    # Invocation-result audit failure must not report the upstream result as success.
    monkeypatch.setattr(mcp_consumer, "write_audit", _boom)
    failed = _call(anon_client, service_id, key, "search_docs", {"query": "audit-fail"}, rpc_id=32)
    assert failed.status_code == 503
    assert marker not in failed.text
    assert "result" not in failed.json()
    assert len(runtime.calls) == 1
    assert _balance_of(factory, user_id) == balance_before
    assert _audit_rows(factory, action="invoke_tool") == []
    # Authorization decision audit was still recorded for the attempted call.
    decisions = _audit_rows(factory, action="authorize_use")
    assert any(
        json.loads(r.detail_json)["correlation_id"] == runtime.calls[0].correlation_id
        for r in decisions
    )


# ------------------------------------------------------------- JSON-RPC protocol


def test_consumer_jsonrpc_protocol_methods_and_errors(client, anon_client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    runtime = _InvokableRuntime()
    enabled = _enable_service(client, runtime)
    service_id = enabled["id"]
    _use_runtime(anon_client, runtime)
    _, funded = _customer(factory, "consumer-rpc-user")
    key = funded["plaintext"]

    # initialize negotiates supported versions and otherwise answers the fixed one.
    for client_version, expected in (
        ("2025-03-26", "2025-03-26"),
        ("2024-11-05", "2024-11-05"),
        ("1999-01-01", "2025-03-26"),
    ):
        init = _rpc(
            anon_client,
            service_id,
            key,
            method="initialize",
            params={"protocolVersion": client_version, "clientInfo": {"name": "t", "version": "1"}},
            rpc_id=1,
        )
        assert init.status_code == 200, init.text
        result = init.json()["result"]
        assert result["protocolVersion"] == expected
        assert isinstance(result["capabilities"], dict) and "tools" in result["capabilities"]
        assert result["serverInfo"]["name"] and result["serverInfo"]["version"]
    no_params_init = anon_client.post(
        f"/mcp/v1/services/{service_id}",
        json={"jsonrpc": "2.0", "id": 2, "method": "initialize"},
        headers=_headers(key),
    )
    assert no_params_init.status_code == 200
    assert no_params_init.json()["result"]["protocolVersion"] == "2025-03-26"

    ping = _rpc(anon_client, service_id, key, method="ping", rpc_id=3)
    assert ping.status_code == 200 and ping.json() == {"jsonrpc": "2.0", "id": 3, "result": {}}
    notification = anon_client.post(
        f"/mcp/v1/services/{service_id}",
        json={"jsonrpc": "2.0", "method": "notifications/initialized"},
        headers=_headers(key),
    )
    assert notification.status_code == 202 and notification.content == b""

    # tools/list uses the actual observed tool name/schema (not input_schema wire key).
    custom_tool = McpObservedTool(
        name="custom_lookup",
        description="custom description",
        input_schema='{"type":"object","properties":{"q":{"type":"string"}},"required":["q"]}',
    )
    runtime.set_tools([custom_tool], service_id=service_id)
    listed = _rpc(anon_client, service_id, key, method="tools/list", rpc_id=4)
    assert listed.status_code == 200, listed.text
    assert listed.json()["result"]["tools"] == [
        {
            "name": "custom_lookup",
            "description": "custom description",
            "inputSchema": {
                "type": "object",
                "properties": {"q": {"type": "string"}},
                "required": ["q"],
            },
        }
    ]
    runtime.set_tools(default_fake_tools(), service_id=service_id)

    # Malformed JSON / duplicate keys / non-finite constants / bad UTF-8 -> -32700.
    for raw in (
        b"",
        b"{",
        b'{"jsonrpc":"2.0","id":1,"method":"ping",}',
        b'{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":NaN}}',
        b'{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":Infinity}}',
        b'{"jsonrpc":"2.0","id":1,"id":2,"method":"ping"}',
        b"\xff\xfe",
        b"[" * 2000,
    ):
        response = _rpc(anon_client, service_id, key, raw=raw)
        assert response.status_code == 200, raw[:40]
        parsed = response.json()
        assert parsed["jsonrpc"] == "2.0"
        assert parsed["id"] is None
        assert parsed["error"] == {"code": -32700, "message": "Parse error"}, raw[:40]

    # Invalid envelopes -> -32600 (batch arrays are not supported).
    invalid_envelopes = [
        [],
        "just-a-string",
        12,
        {},
        {"jsonrpc": "1.0", "id": 1, "method": "ping"},
        {"jsonrpc": "2.0", "id": 1},
        {"jsonrpc": "2.0", "id": 1, "method": 5},
        {"jsonrpc": "2.0", "id": 1, "method": ""},
        {"jsonrpc": "2.0", "id": True, "method": "ping"},
        {"jsonrpc": "2.0", "id": {"x": 1}, "method": "ping"},
        {"jsonrpc": "2.0", "id": [1], "method": "ping"},
    ]
    for payload in invalid_envelopes:
        response = _rpc(anon_client, service_id, key, payload=payload)
        assert response.status_code == 200, payload
        parsed = response.json()
        assert parsed["error"]["code"] == -32600, (payload, parsed)
        if (
            isinstance(payload, dict)
            and "id" in payload
            and isinstance(payload["id"], (str, int, float))
            and not isinstance(payload["id"], bool)
        ):
            assert parsed["id"] == payload["id"]
        else:
            assert parsed["id"] is None

    # Unknown method -> -32601; notification without id gets no body (ignored).
    unknown = _rpc(anon_client, service_id, key, method="does/not/exist", rpc_id=5)
    assert unknown.status_code == 200
    assert unknown.json()["error"]["code"] == -32601
    ignored = anon_client.post(
        f"/mcp/v1/services/{service_id}",
        json={"jsonrpc": "2.0", "method": "does/not/exist"},
        headers=_headers(key),
    )
    assert ignored.status_code == 202 and ignored.content == b""

    # Invalid params -> -32602 (non-object params, bad method params/arguments).
    invalid_param_cases = [
        {"jsonrpc": "2.0", "id": 6, "method": "ping", "params": []},
        {"jsonrpc": "2.0", "id": 6, "method": "ping", "params": "x"},
        {"jsonrpc": "2.0", "id": 6, "method": "initialize", "params": {"protocolVersion": 123}},
        {"jsonrpc": "2.0", "id": 6, "method": "tools/list", "params": {"cursor": 123}},
        {"jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": {}},
        {"jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": {"name": 5}},
        {"jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": {"name": ""}},
        {"jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": {"name": "x" * 129}},
        {
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {"name": "search_docs", "arguments": []},
        },
        {
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {"name": "search_docs", "arguments": "x"},
        },
        {
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {"name": "search_docs", "arguments": 3},
        },
        {
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {"name": "search_docs", "arguments": None},
        },
    ]
    deepest: list = []
    cursor = deepest
    for _ in range(140):
        child: list = []
        cursor.append(child)
        cursor = child
    invalid_param_cases.append(
        {
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {"name": "search_docs", "arguments": {"deep": deepest}},
        }
    )
    for payload in invalid_param_cases:
        response = _rpc(anon_client, service_id, key, payload=payload)
        assert response.status_code == 200, payload
        parsed = response.json()
        assert parsed["error"]["code"] == -32602, (payload, parsed)
        assert parsed["id"] == 6
    assert not runtime.calls  # protocol/param failures never reached invocation

    # Global 2 MiB request-body cap rejects oversized payloads before routing.
    oversized = (
        b'{"jsonrpc":"2.0","id":1,"method":"ping","params":{"pad":"'
        + b"x" * (2 * 1024 * 1024)
        + b'"}}'
    )
    too_big = _rpc(anon_client, service_id, key, raw=oversized)
    assert too_big.status_code == 413, too_big.text
    assert too_big.json()["code"] == "PAYLOAD_TOO_LARGE"

    # Protocol errors are recoverable: a normal ping still works afterwards.
    assert _rpc(anon_client, service_id, key, method="ping", rpc_id=100).status_code == 200
