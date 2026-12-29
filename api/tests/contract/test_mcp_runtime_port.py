"""Ticket 03 controlled-runtime port contract: catalog-only, fake is explicit, never executes."""

from __future__ import annotations

import subprocess

from l03_adapters.fake_mcp_runtime import FakeMcpRuntime
from l03_adapters.mcp_runtime import McpRuntimePort, UnconfiguredMcpRuntime


def test_unconfigured_runtime_reports_capability_disabled_without_sources(monkeypatch):
    def _boom(*args, **kwargs):
        raise AssertionError("the unconfigured runtime must not spawn processes")

    monkeypatch.setattr(subprocess, "Popen", _boom)
    runtime = UnconfiguredMcpRuntime()
    assert isinstance(runtime, McpRuntimePort)
    catalog = runtime.source_catalog()
    assert catalog.state.capability_enabled is False
    assert catalog.state.available is False
    assert catalog.state.simulated is False
    assert catalog.state.runtime_id == "unconfigured"
    assert catalog.state.reason != ""
    assert catalog.sources == ()
    again = runtime.source_catalog()
    assert again.state.capability_enabled is False
    assert again.sources == ()


def test_fake_runtime_is_pure_in_memory_catalog_fixture(monkeypatch):
    def _boom(*args, **kwargs):
        raise AssertionError("fake MCP runtime is a catalog fixture, not a process launcher")

    monkeypatch.setattr(subprocess, "Popen", _boom)
    runtime = FakeMcpRuntime()
    assert isinstance(runtime, McpRuntimePort)
    catalog = runtime.source_catalog()
    assert catalog.state.capability_enabled is True
    assert catalog.state.available is True
    assert catalog.state.simulated is True
    assert catalog.state.runtime_id == "fake-mcp-runtime"
    assert "假运行时" in catalog.state.reason
    assert catalog.state.observed_at_ms > 0
    assert len(catalog.sources) >= 2
    kinds = {source.kind.value for source in catalog.sources}
    assert {"managed_package", "managed_https"} <= kinds
    for source in catalog.sources:
        assert source.publisher != ""
        assert source.version != ""
        assert source.digest.startswith("sha256:")
        assert source.protection_level != ""
        assert source.param_schema
        assert source.secret_slots
        assert all(slot.min_length is not None for slot in source.secret_slots)
    assert any(source.availability.value == "unavailable" for source in catalog.sources)
    second = runtime.source_catalog()
    assert [source.source_id for source in second.sources] == [
        source.source_id for source in catalog.sources
    ]
