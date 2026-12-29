"""Ticket 05 runtime lifecycle port: idempotent, isolated, in-memory fake only."""

from __future__ import annotations

import subprocess

import pytest

from l02_domain.mcp import (
    McpApprovedSource,
    McpInstanceReceipt,
    McpInstanceSpec,
    McpObservedTool,
    McpRecycleReceipt,
    McpRuntimePhase,
    McpRuntimeState,
    McpServiceObservation,
)
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime, default_fake_sources
from l03_adapters.mcp_runtime import (
    McpRuntimePort,
    UnavailableMcpRuntime,
    UnconfiguredMcpRuntime,
)


def _spec(
    service_id: str = "mcp_alpha",
    *,
    revision: int = 2,
    params: dict | None = None,
    secrets: dict | None = None,
    source: McpApprovedSource | None = None,
) -> McpInstanceSpec:
    approved = source or default_fake_sources()[0]
    return McpInstanceSpec(
        service_id=service_id,
        config_revision=revision,
        source_id=approved.source_id,
        source_version=approved.version,
        params=dict(params or {"collection": "handbook"}),
        secret_values=dict(secrets or {"access_token": "tok_FAKE_PORT_ALPHA_123456"}),
    )


def test_unconfigured_runtime_lifecycle_is_disabled_and_never_executes(monkeypatch):
    def _boom(*args, **kwargs):
        raise AssertionError("the unconfigured runtime must never execute local programs")

    monkeypatch.setattr(subprocess, "Popen", _boom)
    runtime = UnconfiguredMcpRuntime()
    assert isinstance(runtime, McpRuntimePort)
    receipt = runtime.ensure_instance(_spec())
    assert isinstance(receipt, McpInstanceReceipt)
    assert receipt.accepted is False
    assert receipt.action == "rejected"
    assert receipt.service_id == "mcp_alpha"
    assert receipt.instance_id == ""
    assert "tok_FAKE_PORT" not in repr(receipt)
    observation = runtime.observe_service("mcp_alpha")
    assert isinstance(observation, McpServiceObservation)
    assert observation.ready is False
    assert observation.phase != McpRuntimePhase.READY
    assert observation.tools == ()
    assert observation.definition_fingerprint == ""
    assert "未配置" in observation.reason
    recycle = runtime.recycle_instance("mcp_alpha")
    assert isinstance(recycle, McpRecycleReceipt)
    assert recycle.confirmed_no_active_instances is False
    assert recycle.active_instances == 0
    assert recycle.reason != ""


def test_unavailable_runtime_lifecycle_reports_unavailable_without_claiming_cleanup():
    runtime = UnavailableMcpRuntime()
    assert isinstance(runtime, McpRuntimePort)
    receipt = runtime.ensure_instance(_spec())
    assert receipt.accepted is False
    assert receipt.action == "rejected"
    observation = runtime.observe_service("mcp_alpha")
    assert observation.ready is False
    assert observation.phase != McpRuntimePhase.READY
    assert observation.tools == ()
    recycle = runtime.recycle_instance("mcp_alpha")
    assert recycle.confirmed_no_active_instances is False


def test_fake_ensure_is_idempotent_ready_and_receipt_never_carries_secrets(monkeypatch):
    def _boom(*args, **kwargs):
        raise AssertionError("fake MCP runtime is an in-memory fixture, not a process launcher")

    monkeypatch.setattr(subprocess, "Popen", _boom)
    runtime = FakeMcpRuntime()
    assert isinstance(runtime, McpRuntimePort)
    secret = "tok_FAKE_PORT_IDEMPOTENT_9f8e7d6c"
    spec = _spec(secrets={"access_token": secret})
    assert secret not in repr(spec)
    assert secret not in str(spec)
    first = runtime.ensure_instance(spec)
    assert first.accepted is True
    assert first.action == "created"
    assert first.service_id == "mcp_alpha"
    assert first.instance_id != ""
    assert secret not in repr(first)
    second = runtime.ensure_instance(spec)
    assert second.accepted is True
    assert second.action == "unchanged"
    assert second.instance_id == first.instance_id
    observation = runtime.observe_service("mcp_alpha")
    assert observation.ready is True
    assert observation.phase == McpRuntimePhase.READY
    assert observation.service_id == "mcp_alpha"
    assert observation.instance_id == first.instance_id
    assert observation.config_revision == 2
    assert observation.observed_at_ms > 0
    assert len(observation.tools) >= 1
    assert observation.definition_fingerprint.startswith("sha256:")
    assert secret not in repr(observation)
    assert secret not in str(observation)
    assert runtime.delivered_secrets("mcp_alpha") == {"access_token": secret}


def test_fake_update_replaces_only_target_instance_and_recycles_idempotently():
    runtime = FakeMcpRuntime()
    alpha = "tok_FAKE_ALPHA_ONLY_111111111111"
    beta = "tok_FAKE_BETA_ONLY_2222222222222222"
    r1 = runtime.ensure_instance(_spec("mcp_alpha", revision=2, secrets={"access_token": alpha}))
    r2 = runtime.ensure_instance(_spec("mcp_beta", revision=2, secrets={"api_key": beta}))
    assert r1.instance_id != r2.instance_id
    assert runtime.delivered_secrets("mcp_alpha") == {"access_token": alpha}
    assert runtime.delivered_secrets("mcp_beta") == {"api_key": beta}
    # Updating alpha must not touch beta nor hand beta's secret to alpha.
    updated = runtime.ensure_instance(
        _spec(
            "mcp_alpha",
            revision=3,
            params={"collection": "other"},
            secrets={"access_token": alpha + "_ROTATED"},
        )
    )
    assert updated.accepted is True
    assert updated.action == "updated"
    assert updated.instance_id == r1.instance_id
    assert runtime.delivered_secrets("mcp_alpha") == {"access_token": alpha + "_ROTATED"}
    assert runtime.delivered_secrets("mcp_beta") == {"api_key": beta}
    obs_alpha = runtime.observe_service("mcp_alpha")
    assert obs_alpha.config_revision == 3
    assert runtime.observe_service("mcp_beta").config_revision == 2
    reclaimed = runtime.recycle_instance("mcp_alpha")
    assert reclaimed.confirmed_no_active_instances is True
    assert reclaimed.active_instances == 0
    assert reclaimed.reclaimed_instance_id == r1.instance_id
    assert runtime.delivered_secrets("mcp_alpha") == {}
    assert runtime.observe_service("mcp_alpha").phase == McpRuntimePhase.NOT_PROVISIONED
    assert runtime.observe_service("mcp_alpha").ready is False
    assert runtime.observe_service("mcp_beta").ready is True
    again = runtime.recycle_instance("mcp_alpha")
    assert again.confirmed_no_active_instances is True
    assert again.active_instances == 0


def test_fake_updating_failed_and_offline_observations_never_report_ready():
    runtime = FakeMcpRuntime()
    runtime.set_ensure_behavior("updating")
    receipt = runtime.ensure_instance(_spec("mcp_updating"))
    assert receipt.accepted is True
    obs = runtime.observe_service("mcp_updating")
    assert obs.phase == McpRuntimePhase.UPDATING
    assert obs.ready is False
    assert obs.tools == ()
    assert obs.reason != ""

    runtime2 = FakeMcpRuntime()
    runtime2.set_ensure_behavior("failed")
    assert runtime2.ensure_instance(_spec("mcp_failed")).accepted is True
    failed_obs = runtime2.observe_service("mcp_failed")
    assert failed_obs.phase == McpRuntimePhase.FAILED
    assert failed_obs.ready is False
    assert failed_obs.tools == ()

    runtime3 = FakeMcpRuntime()
    runtime3.ensure_instance(_spec("mcp_offline"))
    assert runtime3.observe_service("mcp_offline").ready is True
    runtime3.set_state(
        McpRuntimeState(
            capability_enabled=True,
            available=False,
            runtime_id="fake-mcp-runtime",
            simulated=True,
            reason="运行时离线（模拟）",
            observed_at_ms=0,
        )
    )
    offline = runtime3.observe_service("mcp_offline")
    assert offline.ready is False
    assert offline.tools == ()
    assert offline.definition_fingerprint == ""
    rejected = runtime3.ensure_instance(_spec("mcp_other"))
    assert rejected.accepted is False


def test_fake_recycle_pending_keeps_instance_active_until_retry_succeeds():
    runtime = FakeMcpRuntime()
    runtime.ensure_instance(
        _spec("mcp_pending", secrets={"access_token": "tok_FAKE_PENDING_333333333333"})
    )
    runtime.set_recycle_behavior("pending")
    pending = runtime.recycle_instance("mcp_pending")
    assert pending.confirmed_no_active_instances is False
    assert pending.active_instances == 1
    assert runtime.observe_service("mcp_pending").ready is True
    runtime.set_recycle_behavior("reclaimed")
    done = runtime.recycle_instance("mcp_pending")
    assert done.confirmed_no_active_instances is True
    assert done.active_instances == 0
    assert runtime.observe_service("mcp_pending").phase == McpRuntimePhase.NOT_PROVISIONED


def test_fake_can_simulate_tool_changes_fingerprint_and_explicit_errors():
    runtime = FakeMcpRuntime()
    runtime.ensure_instance(
        _spec("mcp_tools", secrets={"access_token": "tok_FAKE_TOOLS_444444444444"})
    )
    original = runtime.observe_service("mcp_tools")
    new_tools = (
        McpObservedTool(
            name="search_docs",
            description="更新后的工具说明：<script>alert(1)</script>",
            input_schema='{"type":"object"}',
        ),
    )
    runtime.set_tools(new_tools, service_id="mcp_tools")
    changed = runtime.observe_service("mcp_tools")
    assert [tool.name for tool in changed.tools] == ["search_docs"]
    assert changed.definition_fingerprint != original.definition_fingerprint
    runtime.set_observed_at_ms("mcp_tools", 12345)
    assert runtime.observe_service("mcp_tools").observed_at_ms == 12345
    runtime.refresh_observation("mcp_tools")
    assert runtime.observe_service("mcp_tools").observed_at_ms > 12345

    runtime.set_ensure_behavior("raise")
    runtime.set_ensure_error("FAKE-PREPARE-INTERNAL-ERROR")
    with pytest.raises(RuntimeError) as excinfo:
        runtime.ensure_instance(_spec("mcp_boom"))
    assert "FAKE-PREPARE-INTERNAL-ERROR" in str(excinfo.value)
    runtime.set_recycle_behavior("raise")
    runtime.set_recycle_error("FAKE-RECYCLE-INTERNAL-ERROR")
    with pytest.raises(RuntimeError) as recycle_exc:
        runtime.recycle_instance("mcp_tools")
    assert "FAKE-RECYCLE-INTERNAL-ERROR" in str(recycle_exc.value)
