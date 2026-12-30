"""Retired config scrub is a neutral adapter port, not a system-layer YAML import."""

from __future__ import annotations

import pytest

from l03_adapters.agentgateway.adapter import AgentgatewayAdapter
from l03_adapters.spi import sanitize_archived_artifact


class _StubAdapter:
    def sanitize_archived_artifact(self, content: str) -> str:
        return content.replace("retired:", "stub-sanitized:")


class _InvalidAdapter:
    def sanitize_archived_artifact(self, content: str):
        return None


def test_registry_style_optional_port_uses_stub_without_changing_system_layers() -> None:
    assert sanitize_archived_artifact(_StubAdapter(), "retired: secret\n") == (
        "stub-sanitized: secret\n"
    )
    assert sanitize_archived_artifact(object(), "keep: config\n") == "keep: config\n"
    with pytest.raises(ValueError):
        sanitize_archived_artifact(_InvalidAdapter(), "x")


def test_agentgateway_adapter_scrubs_retired_mcp_archive_sections(tmp_path) -> None:
    adapter = AgentgatewayAdapter(config_dir=str(tmp_path), ag_binary="")
    archived = (
        "config:\n"
        "  port: 15000\n"
        "mcp:\n"
        "  cmd: legacy-command\n"
        "  env:\n"
        "    TOKEN: legacy-secret\n"
        "binds:\n"
        "  - port: 3600\n"
    )
    sanitized = adapter.sanitize_archived_artifact(archived)
    assert sanitized == "config:\n  port: 15000\nbinds:\n  - port: 3600\n"
    assert "legacy-secret" not in sanitized
    assert adapter.sanitize_archived_artifact(sanitized) == sanitized
