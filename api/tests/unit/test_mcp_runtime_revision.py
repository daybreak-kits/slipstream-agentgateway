"""One authoritative management/runtime revision fallback for all MCP services."""

from __future__ import annotations

from types import SimpleNamespace

from l05_service.mcp_revisions import runtime_config_revision_for


def test_positive_runtime_revision_is_independent_of_management_version() -> None:
    row = SimpleNamespace(runtime_config_revision=4, version=9)
    assert runtime_config_revision_for(row) == 4


def test_legacy_or_unmaterialized_row_falls_back_to_management_version() -> None:
    assert runtime_config_revision_for(SimpleNamespace(runtime_config_revision=0, version=7)) == 7
    assert (
        runtime_config_revision_for(SimpleNamespace(runtime_config_revision=None, version=3)) == 3
    )
    assert runtime_config_revision_for(SimpleNamespace(version=0)) == 1
