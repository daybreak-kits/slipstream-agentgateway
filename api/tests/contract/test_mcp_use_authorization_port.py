"""Ticket 06 runtime use-authorization contract: fail closed, live observations, no allow cache."""

from __future__ import annotations

from l01_core.timeutil import now_ms
from l02_domain.mcp import (
    McpInstanceSpec,
    McpObservedTool,
    McpRuntimePhase,
    McpRuntimeState,
)
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime, default_fake_sources
from l03_adapters.mcp_runtime import UnconfiguredMcpRuntime
from l04_repo.orm import McpServiceORM, UserORM


class _CountingRuntime:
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


def _seed(factory, runtime: FakeMcpRuntime, *, user_status: str = "active"):
    from l05_service import roles

    token = "a" * 64
    receipt = runtime.ensure_instance(
        McpInstanceSpec(
            service_id="mcp_contract",
            config_revision=2,
            source_id="official-docs",
            source_version="1.2.0",
            params={"collection": "handbook"},
            secret_values={"access_token": "tok_CONTRACT_SECRET_0123456789abcdef"},
            ownership_token=token,
        )
    )
    assert receipt.accepted is True
    with factory() as session:
        roles.ensure_builtin_roles(session)
        session.add(
            UserORM(
                id="user_contract",
                name="合同用户",
                username="contract-user",
                role="customer",
                status=user_status,
                created_at_ms=now_ms(),
                updated_at_ms=now_ms(),
            )
        )
        session.add(
            McpServiceORM(
                id="mcp_contract",
                name="合同服务",
                description="合同测试服务",
                source_id="official-docs",
                source_version="1.2.0",
                params_json='{"collection": "handbook"}',
                desired_state="enabled",
                cleanup_state="none",
                runtime_instance_ref=receipt.instance_id,
                runtime_generation=token,
                version=2,
                created_by="admin",
                updated_by="admin",
                created_at_ms=now_ms(),
                updated_at_ms=now_ms(),
            )
        )
        session.commit()
    return token


def _query(client, runtime, **overrides):
    from l05_service import mcp_use

    params = {
        "final_user_id": "user_contract",
        "service_id": "mcp_contract",
        "tool_name": "search_docs",
        "correlation_id": "corr-contract-001",
    }
    params.update(overrides)
    with client() as session:
        return mcp_use.authorize_use(session, runtime, **params)


def test_contract_fake_runtime_fault_injection_is_explicit_and_recoverable():
    runtime = FakeMcpRuntime()
    marker = "FAKE-OBSERVE-FAILURE-CONTRACT"
    runtime.set_observe_error(marker)
    runtime.set_observe_behavior("timeout")
    try:
        runtime.observe_service("anything")
    except TimeoutError:
        pass
    else:
        raise AssertionError("timeout fault injection must raise TimeoutError")
    runtime.set_observe_behavior("raise")
    try:
        runtime.observe_service("anything")
    except RuntimeError as exc:
        assert marker in str(exc)
    else:
        raise AssertionError("raise fault injection must raise RuntimeError")
    runtime.set_observe_behavior("normal")
    observation = runtime.observe_service("anything")
    assert observation.ready is False
    assert observation.phase == McpRuntimePhase.NOT_PROVISIONED
    runtime.set_catalog_error(marker)
    runtime.set_catalog_behavior("raise")
    try:
        runtime.source_catalog()
    except RuntimeError as exc:
        assert marker in str(exc)
    else:
        raise AssertionError("catalog raise fault injection must raise RuntimeError")
    runtime.set_catalog_behavior("normal")
    assert runtime.source_catalog().state.available is True


def test_contract_authorization_is_live_fail_closed_and_does_not_cache_allow(
    engine_and_sessionmaker,
):
    _, factory = engine_and_sessionmaker
    inner = FakeMcpRuntime()
    runtime = _CountingRuntime(inner)
    _seed(factory, inner)
    first = _query(factory, runtime)
    second = _query(factory, runtime)
    assert first["allowed"] is True and second["allowed"] is True
    assert first["reason_code"] == second["reason_code"] == "allowed"
    assert runtime.catalog_calls == 2 and runtime.observe_calls == 2
    assert runtime.ensure_calls == 0 and runtime.recycle_calls == 0
    assert inner.active_instance_count("mcp_contract") == 1

    marker = "CONTRACT-RUNTIME-FAILURE-MARKER"
    for behavior in ("timeout", "raise"):
        inner.set_observe_error(marker)
        inner.set_observe_behavior(behavior)
        denied = _query(factory, runtime)
        assert denied["allowed"] is False
        assert denied["reason_code"] == "runtime_unavailable"
        assert marker not in str(denied)
    inner.set_observe_behavior("normal")
    assert _query(factory, runtime)["allowed"] is True

    # Expired observation => not ready, never allow.
    inner.set_observed_at_ms("mcp_contract", now_ms() - 31_000)
    stale = _query(factory, runtime)
    assert stale["allowed"] is False
    assert stale["reason_code"] == "service_not_ready"
    inner.refresh_observation("mcp_contract")
    assert _query(factory, runtime)["allowed"] is True

    # Tampered current tool report => invalid, never allow.
    inner.set_fingerprint_override("mcp_contract", "sha256:" + "1" * 64)
    invalid = _query(factory, runtime)
    assert invalid["allowed"] is False
    inner.set_tools(
        [McpObservedTool(name="search_docs", description="ok", input_schema="{}")],
        service_id="mcp_contract",
    )
    assert _query(factory, runtime)["allowed"] is True

    # Account inactive/absent and role grant changes read the current authority.
    with factory() as session:
        row = session.get(UserORM, "user_contract")
        row.status = "disabled"
        session.commit()
    disabled = _query(factory, runtime)
    assert disabled["allowed"] is False and disabled["reason_code"] == "account_inactive"
    with factory() as session:
        row = session.get(UserORM, "user_contract")
        row.status = "active"
        session.commit()
    assert _query(factory, runtime)["allowed"] is True
    # Unknown tool is denied.
    assert _query(factory, runtime, tool_name="missing_tool")["reason_code"] == "tool_not_found"

    # Default adapter is unconfigured: capability closed => deny, never allow.
    closed = _query(factory, UnconfiguredMcpRuntime())
    assert closed["allowed"] is False and closed["reason_code"] == "runtime_unavailable"
    # Runtime state unavailable / source revoked also fail closed.
    inner.set_state(
        McpRuntimeState(
            capability_enabled=True,
            available=False,
            runtime_id="fake-mcp-runtime",
            simulated=True,
            reason="offline",
        )
    )
    unavailable = _query(factory, runtime)
    assert unavailable["allowed"] is False and unavailable["reason_code"] == "runtime_unavailable"
    inner.set_state(
        McpRuntimeState(
            capability_enabled=True,
            available=True,
            runtime_id="fake-mcp-runtime",
            simulated=True,
            reason="",
        )
    )
    inner.set_sources(tuple(s for s in default_fake_sources() if s.source_id != "official-docs"))
    revoked = _query(factory, runtime)
    assert revoked["allowed"] is False and revoked["reason_code"] == "source_unavailable"


def test_contract_denial_category_vocabulary_is_finite_and_reserves_audience_category():
    from typing import get_args

    from l05_service.mcp_use import McpUseReasonCode
    from l06_api.responses.mcp import UseReasonCode

    expected = {
        "allowed",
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
    }
    assert {item.value for item in McpUseReasonCode} == expected
    assert set(get_args(UseReasonCode)) == expected


def test_contract_restricted_audience_mode_fails_closed_and_hides_service(
    engine_and_sessionmaker, monkeypatch
):
    from l02_domain.mcp import McpAudienceMode
    from l05_service import mcp_use

    _, factory = engine_and_sessionmaker
    inner = FakeMcpRuntime()
    runtime = _CountingRuntime(inner)
    _seed(factory, inner)
    # Ticket 07 replaces the persisted mode lookup and allowlist; ticket 06
    # already fails closed with the reserved category for any non-default mode.
    monkeypatch.setattr(mcp_use, "audience_mode_for", lambda row: McpAudienceMode.RESTRICTED)
    denied = _query(factory, runtime)
    assert denied["allowed"] is False
    assert denied["reason_code"] == "not_in_audience"
    with factory() as session:
        listing = mcp_use.list_available_services(session, runtime, user_id="user_contract")
        assert listing == {"items": [], "total": 0}
