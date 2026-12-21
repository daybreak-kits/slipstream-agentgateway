"""Response models for /api/v1/upstreams: rows, keys, probes and transforms.

The shapes mirror what the routers actually return (services build the dicts);
declaring them here is what puts the fields into the OpenAPI contract the console
is generated from. Validation is a wire concern only: no behaviour lives here.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field

from l02_domain.ir import ConditionMode, TransformOp, TransformSegment
from l06_api.responses.common import BatchFailureOut


class ProbeStepOut(BaseModel):
    """One protocol-detection step (ADR-023 auto detection)."""

    order: int
    protocol: str
    method: str
    url: str
    http_status: int
    latency_ms: int
    ok: bool
    detail: str = ""


class ProbeResultOut(BaseModel):
    """The stored probe row plus the protocol fields the console renders."""

    id: str
    kind: str
    status: str
    http_status: int
    latency_ms: int
    message: str
    model_count: int
    models: list[str] = Field(default_factory=list)
    tested_at_ms: int
    protocol: str | None = None
    protocol_source: str = ""
    probe_steps: list[ProbeStepOut] = Field(default_factory=list)


class DiscoverModelsOut(ProbeResultOut):
    """POST /upstreams/{id}/discover-models: the probe result for that upstream."""

    upstream_id: str


class ImportModelsErrorOut(BaseModel):
    name: str
    message: str


class ImportModelsResultOut(BaseModel):
    upstream_id: str
    created: list[str] = Field(default_factory=list)
    skipped: list[str] = Field(default_factory=list)
    errors: list[ImportModelsErrorOut] = Field(default_factory=list)


class UpstreamBatchResultOut(BaseModel):
    changed: list[str] = Field(default_factory=list)
    missing: list[str] = Field(default_factory=list)
    failed: list[BatchFailureOut] = Field(default_factory=list)
    action: str


class KeyTestItemOut(BaseModel):
    """One key's probe outcome (network failures are outcomes, not raises)."""

    key_id: str
    ok: bool
    status_code: int
    latency_ms: int
    error: str = ""


class KeyTestResultOut(BaseModel):
    upstream_id: str
    api_style: str
    items: list[KeyTestItemOut] = Field(default_factory=list)


class KeyDeleteItemOut(BaseModel):
    key_id: str
    ok: bool


class KeyBatchDeleteResultOut(BaseModel):
    upstream_id: str
    items: list[KeyDeleteItemOut] = Field(default_factory=list)
    deleted: int


class UpstreamKeyOut(BaseModel):
    """Masked key row: the plaintext is only ever returned by the issue endpoints."""

    id: str
    label: str
    masked: str
    key_suffix: str
    created_at_ms: int
    last_test: KeyTestItemOut | None = None
    last_test_at_ms: int | None = None


class UpstreamKeyListOut(BaseModel):
    items: list[UpstreamKeyOut] = Field(default_factory=list)
    limit: int


class ModelProbeItemOut(BaseModel):
    """One model test through the data plane (W9, ADR-036).

    public_model is the auto-generated <upstream>/<model> name the call uses;
    usage is the upstream response's usage block (empty when the call failed).
    """

    model_id: str
    model: str
    public_model: str
    ok: bool
    status: int
    latency_ms: int
    error_type: str
    message: str
    usage: dict[str, Any] = Field(default_factory=dict)


class ModelProbeResultOut(BaseModel):
    upstream_id: str
    key_id: str
    pulled_events: int = 0
    items: list[ModelProbeItemOut] = Field(default_factory=list)


class ModelTestResultItemOut(BaseModel):
    """Latest log-backed test result per upstream model (ADR-036)."""

    model_id: str
    model: str
    public_model: str
    ok: bool
    status: int
    latency_ms: int
    started_at_ms: int
    input_tokens: int
    output_tokens: int
    error: str


class ModelTestResultsOut(BaseModel):
    upstream_id: str
    items: list[ModelTestResultItemOut] = Field(default_factory=list)


class RewriteConditionOut(BaseModel):
    field: str
    mode: ConditionMode
    value: str


class TransformRuleOut(BaseModel):
    """One §5 storage rule; every op names only the fields it uses."""

    op: TransformOp
    name: str | None = None
    path: str | None = None
    value: str | None = None
    regex: str | None = None
    replacement: str | None = None
    source_name: str | None = None
    target_name: str | None = None
    source_path: str | None = None
    target_path: str | None = None
    conditions: list[RewriteConditionOut] = Field(default_factory=list)


class ParamExpressionOut(BaseModel):
    """One llm.models[].transformation entry: top-level request field + CEL."""

    field: str
    expression: str


class UpstreamTransformsOut(BaseModel):
    request_headers: list[TransformRuleOut] = Field(default_factory=list)
    request_body: list[TransformRuleOut] = Field(default_factory=list)
    response_headers: list[TransformRuleOut] = Field(default_factory=list)
    response_body: list[TransformRuleOut] = Field(default_factory=list)
    #: Per-model CEL overrides; absent from older documents, hence the default.
    request_params: list[ParamExpressionOut] = Field(default_factory=list)
    #: Segment-level raw passthrough (票 211, ADR-067); empty in older documents
    #: (the key is omitted), hence the default. Without these fields the GET
    #: would silently swallow the key after a save ("保存成功但读回没有").
    request_body_raw: str = ""
    response_body_raw: str = ""


class UpstreamTransformsResponseOut(BaseModel):
    """GET /upstreams/{id}/transforms: null means the upstream has no rules."""

    upstream_id: str
    transforms: UpstreamTransformsOut | None = None


class UpstreamTransformsSavedOut(BaseModel):
    """PUT /upstreams/{id}/transforms: canonical storage plus the parsed rules."""

    upstream_id: str
    stored: str
    parsed: str


class TransformPreviewOut(BaseModel):
    """POST /transforms/preview: compiled before/after plus skip reasons and notes."""

    upstream_id: str
    before: Any = None
    after: Any = None
    skipped: list[str] = Field(default_factory=list)
    notes: list[str] = Field(default_factory=list)


class TransformSamplePhaseOut(BaseModel):
    headers: dict[str, str] = Field(default_factory=dict)
    body: Any = None


class TransformSampleSnapshotOut(BaseModel):
    request: TransformSamplePhaseOut
    response: TransformSamplePhaseOut


class TransformFieldDiffOut(BaseModel):
    """One field-level before/after difference inside a replayed sample."""

    segment: TransformSegment
    kind: str
    path: str
    op: TransformOp
    before: Any = None
    after: Any = None


class TransformSampleResultOut(BaseModel):
    upstream_id: str
    before: TransformSampleSnapshotOut
    after: TransformSampleSnapshotOut
    diff: list[TransformFieldDiffOut] = Field(default_factory=list)
