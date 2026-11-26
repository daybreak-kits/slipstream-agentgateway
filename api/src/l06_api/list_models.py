"""Wire models for the unified list envelopes and their rows (W10 ticket 50).

Routers declare response_model=ListEnvelope[SomeOut] so the generated contract
(web/src/generated/contract.ts) carries the concrete item type instead of
Record<string, unknown>. Fields mirror the existing row projections exactly;
the money-field middleware still removes cost keys for callers without
billing:cost after serialization.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel


class ProbeSummaryOut(BaseModel):
    """The last stored probe of one upstream (subset shown in the list)."""

    kind: str
    status: str
    http_status: int
    latency_ms: int
    model_count: int
    tested_at_ms: int


class UpstreamOut(BaseModel):
    """One upstream row as GET /api/v1/upstreams returns it."""

    id: str
    name: str
    alias: str
    base_url: str
    api_style: str
    api_style_source: str
    transforms: dict[str, Any] | None
    max_buffer_bytes: int
    has_api_key: bool
    enabled: bool
    created_at_ms: int
    key_count: int
    model_count: int
    last_probe: ProbeSummaryOut | None
