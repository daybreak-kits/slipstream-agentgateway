"""Authoritative runtime-config revision fallback for managed MCP rows."""

from __future__ import annotations

from typing import Any


def runtime_config_revision_for(row: Any) -> int:
    """Return the runtime configuration revision a live report must match.

    Management version (optimistic lock, snapshots, audience edits) is separate
    from the runtime-visible configuration revision. Only a genuine runtime
    configuration change advances the stored revision; legacy rows without a
    materialized positive value follow the management version, preserving the
    pre-audience single-version semantics.
    """
    stored = int(getattr(row, "runtime_config_revision", 0) or 0)
    return stored if stored > 0 else int(row.version or 1)
