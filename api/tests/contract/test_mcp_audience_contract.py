"""Ticket 07 runtime-port contract: audience allowlists reuse the fake runtime contract."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from l01_core.errors import AppError
from l01_core.timeutil import now_ms
from l02_domain.mcp import (
    McpAudienceMode,
    McpInstanceSpec,
    McpUseReasonCode,
)
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime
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


def _seed(factory, runtime: FakeMcpRuntime, *, version: int = 2):
    from l05_service import roles

    token = "a" * 64
    receipt = runtime.ensure_instance(
        McpInstanceSpec(
            service_id="mcp_contract",
            config_revision=version,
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
        for username, role_key in (
            ("contract-admin", "admin"),
            ("contract-customer", "customer"),
            ("contract-reseller", "reseller"),
            ("contract-manage", "custom_manage_only"),
        ):
            session.add(
                UserORM(
                    id="user_" + username,
                    name=username,
                    username=username,
                    role=role_key,
                    status="active",
                    created_at_ms=now_ms(),
                    updated_at_ms=now_ms(),
                )
            )
        roles.create_role(
            session,
            name="仅管理契约角色",
            key="custom_manage_only",
            permissions=["mcp:manage"],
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
                version=version,
                created_by="admin",
                updated_by="admin",
                created_at_ms=now_ms(),
                updated_at_ms=now_ms(),
            )
        )
        session.commit()
    return token


def _authorize(factory, runtime, user_id: str = "user_contract-customer") -> dict:
    from l05_service import mcp_use

    with factory() as session:
        return mcp_use.authorize_use(
            session,
            runtime,
            final_user_id=user_id,
            service_id="mcp_contract",
            tool_name="search_docs",
            correlation_id="corr-contract-t07",
        )


def _catalog(factory, runtime, user_id: str = "user_contract-customer") -> list[str]:
    from l05_service import mcp_use

    with factory() as session:
        listing = mcp_use.list_available_services(session, runtime, user_id=user_id)
    return [item["id"] for item in listing["items"]]


def _update_audience(
    factory,
    runtime,
    *,
    version: int,
    mode: str,
    role_keys: list[str] | None = None,
    user_ids: list[str] | None = None,
) -> dict:
    from l05_service import mcp_audience

    with factory() as session:
        return mcp_audience.update_audience(
            session,
            runtime,
            "mcp_contract",
            version=version,
            mode=mode,
            role_keys=role_keys or [],
            user_ids=user_ids or [],
            actor="contract-admin",
        )


def test_contract_audience_update_is_live_shared_and_never_restarts_runtime(
    engine_and_sessionmaker,
):
    _, factory = engine_and_sessionmaker
    inner = FakeMcpRuntime()
    runtime = _CountingRuntime(inner)
    _seed(factory, inner)

    # The ORM-seeded legacy row has no explicit runtime_config_revision; it follows
    # the management version until the first audience edit materializes it.
    assert _catalog(factory, runtime) == ["mcp_contract"]
    assert _authorize(factory, runtime)["allowed"] is True
    assert _catalog(factory, runtime, "user_contract-admin") == ["mcp_contract"]
    assert _authorize(factory, runtime, "user_contract-reseller")["allowed"] is True

    updated = _update_audience(
        factory, runtime, version=2, mode="restricted", role_keys=["reseller"]
    )
    assert updated["audience_mode"] == "restricted"
    assert updated["audience_roles"] == ["reseller"]
    assert updated["audience_users"] == []
    assert updated["version"] == 3
    assert updated["runtime_config_revision"] == 2
    assert updated["usable"] is True and updated["effective_state"] == "enabled_ready"
    assert runtime.ensure_calls == 0 and runtime.recycle_calls == 0
    assert inner.active_instance_count("mcp_contract") == 1
    assert dict(inner.delivered_secrets("mcp_contract")) == {
        "access_token": "tok_CONTRACT_SECRET_0123456789abcdef"
    }

    # Next live query reflects the restricted allowlist with no restart or cache.
    catalog_before = runtime.catalog_calls
    observe_before = runtime.observe_calls
    assert _catalog(factory, runtime, "user_contract-admin") == []
    assert _authorize(factory, runtime, "user_contract-admin")["reason_code"] == "not_in_audience"
    assert _catalog(factory, runtime) == []
    denied = _authorize(factory, runtime)
    assert denied["allowed"] is False and denied["reason_code"] == "not_in_audience"
    assert _catalog(factory, runtime, "user_contract-reseller") == ["mcp_contract"]
    assert _authorize(factory, runtime, "user_contract-reseller")["allowed"] is True
    # Every catalog/authorize call still consults the runtime; no allow cache.
    assert runtime.catalog_calls - catalog_before == 6
    # Denied-out subjects stop at the audience gate; the two allowed queries
    # still fetch a fresh runtime observation every time (no allow cache).
    assert runtime.observe_calls - observe_before == 2
    assert runtime.ensure_calls == 0 and runtime.recycle_calls == 0

    # Empty restricted is nobody, not everyone.
    emptied = _update_audience(factory, runtime, version=3, mode="restricted")
    assert emptied["audience_roles"] == [] and emptied["audience_users"] == []
    assert emptied["version"] == 4 and emptied["runtime_config_revision"] == 2
    for user_id in (
        "user_contract-admin",
        "user_contract-customer",
        "user_contract-reseller",
    ):
        assert _catalog(factory, runtime, user_id) == []
        assert _authorize(factory, runtime, user_id)["reason_code"] == "not_in_audience"
    # Only mcp:manage never satisfies use even when named in an allowlist.
    listed = _update_audience(
        factory, runtime, version=4, mode="restricted", user_ids=["user_contract-manage"]
    )
    assert listed["version"] == 5
    assert (
        _authorize(factory, runtime, "user_contract-manage")["reason_code"]
        == "use_permission_missing"
    )
    with pytest.raises(AppError):
        _catalog(factory, runtime, "user_contract-manage")

    # Restore default clears the list and the very next query allows everyone eligible.
    restored = _update_audience(factory, runtime, version=5, mode="all_active_users")
    assert restored["audience_mode"] == "all_active_users"
    assert restored["audience_roles"] == [] and restored["audience_users"] == []
    assert restored["version"] == 6 and restored["runtime_config_revision"] == 2
    for user_id in (
        "user_contract-admin",
        "user_contract-customer",
        "user_contract-reseller",
    ):
        assert _catalog(factory, runtime, user_id) == ["mcp_contract"]
        assert _authorize(factory, runtime, user_id)["allowed"] is True
        assert _authorize(factory, runtime, user_id)["reason_code"] == "allowed"
    assert runtime.ensure_calls == 0 and runtime.recycle_calls == 0
    with factory() as session:
        row = session.get(McpServiceORM, "mcp_contract")
        assert row is not None
        from l05_service import mcp_use

        assert mcp_use.audience_mode_for(row) is McpAudienceMode.ALL_ACTIVE_USERS


def test_contract_unknown_audience_mode_fails_closed_and_reports_reserved_category(
    engine_and_sessionmaker, monkeypatch
):
    _, factory = engine_and_sessionmaker
    inner = FakeMcpRuntime()
    runtime = _CountingRuntime(inner)
    _seed(factory, inner)
    from l05_service import mcp_use

    assert _catalog(factory, runtime) == ["mcp_contract"]
    with factory() as session:
        row = session.get(McpServiceORM, "mcp_contract")
        user = session.get(UserORM, "user_contract-customer")
        assert row is not None and user is not None
        for unknown_mode in ("unexpected_mode", "", "ALL_ACTIVE_USERS", None, 7):
            corrupt = SimpleNamespace(id=row.id, audience_mode=unknown_mode)
            assert mcp_use.audience_mode_for(corrupt) is None
            assert mcp_use.audience_allows(session, corrupt, user) is False
    # Both live consumers fail closed when the shared predicate reports unknown.
    with monkeypatch.context() as patch:
        patch.setattr(mcp_use, "audience_mode_for", lambda row: None)
        assert _catalog(factory, runtime) == []
        assert _catalog(factory, runtime, "user_contract-admin") == []
        denied = _authorize(factory, runtime)
        assert denied["allowed"] is False
        assert denied["reason_code"] == McpUseReasonCode.NOT_IN_AUDIENCE.value
        assert runtime.ensure_calls == 0 and runtime.recycle_calls == 0

    # A listed user still passes only when all other conditions hold; the mode guard
    # is not bypassed by an allowlist row.
    with factory() as session:
        row = session.get(McpServiceORM, "mcp_contract")
        assert row is not None
        row.audience_mode = "restricted"
        session.commit()
    assert _authorize(factory, runtime)["reason_code"] == "not_in_audience"
    updated = _update_audience(
        factory, runtime, version=2, mode="restricted", user_ids=["user_contract-customer"]
    )
    assert updated["version"] == 3
    assert _authorize(factory, runtime)["allowed"] is True
    # Repairing to the default mode is versioned and immediately effective.
    repaired = _update_audience(factory, runtime, version=3, mode="all_active_users")
    assert repaired["audience_mode"] == "all_active_users"
    assert _authorize(factory, runtime, "user_contract-admin")["allowed"] is True


def test_contract_real_runtime_revision_advance_still_invalidates_readiness(
    engine_and_sessionmaker,
):
    _, factory = engine_and_sessionmaker
    inner = FakeMcpRuntime()
    runtime = _CountingRuntime(inner)
    _seed(factory, inner, version=2)
    # Audience-only edits advance the management version but not the runtime revision.
    updated = _update_audience(
        factory, runtime, version=2, mode="restricted", role_keys=["customer"]
    )
    assert updated["version"] == 3 and updated["runtime_config_revision"] == 2
    assert _authorize(factory, runtime)["allowed"] is True
    # A genuine new runtime configuration revision (as an enable would persist)
    # still invalidates the old ready report: old revision 2 != new revision 4.
    with factory() as session:
        row = session.get(McpServiceORM, "mcp_contract")
        assert row is not None
        row.runtime_config_revision = 4
        session.commit()
    stale = _authorize(factory, runtime)
    assert stale["allowed"] is False and stale["reason_code"] == "service_not_ready"
    assert _catalog(factory, runtime) == []
    # A fresh report for the new runtime revision restores readiness without
    # changing the audience at all.
    with factory() as session:
        row = session.get(McpServiceORM, "mcp_contract")
        assert row is not None
        old_reference = row.runtime_instance_ref
        session.commit()
    # Retire the old runtime generation, then prepare the fresh instance at the
    # new runtime configuration revision exactly like a real re-enable would.
    retired = inner.recycle_instance(
        "mcp_contract", ownership_token="a" * 64, expected_instance_id=old_reference
    )
    assert retired.confirmed_no_active_instances is True
    token = _seed_new_instance(inner, revision=4)
    with factory() as session:
        row = session.get(McpServiceORM, "mcp_contract")
        assert row is not None
        row.runtime_instance_ref = token.instance_id
        row.runtime_generation = token.ownership_token
        session.commit()
    assert _authorize(factory, runtime, "user_contract-customer")["allowed"] is True


def _seed_new_instance(runtime: FakeMcpRuntime, *, revision: int):
    receipt = runtime.ensure_instance(
        McpInstanceSpec(
            service_id="mcp_contract",
            config_revision=revision,
            source_id="official-docs",
            source_version="1.2.0",
            params={"collection": "handbook"},
            secret_values={"access_token": "tok_CONTRACT_SECRET_0123456789abcdef"},
            ownership_token="b" * 64,
        )
    )
    assert receipt.accepted is True
    return receipt
