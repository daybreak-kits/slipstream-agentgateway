"""Wire models for the unified list envelopes and their rows (W10 ticket 50).

Routers declare response_model=ListEnvelope[SomeOut] so the generated contract
(web/src/generated/contract.ts) carries the concrete item type instead of
Record<string, unknown>. Fields mirror the existing row projections exactly;
the money-field middleware still removes cost keys for callers without
billing:cost after serialization.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field

from l05_service.auto_public import PublicState
from l06_api.schemas import ConfigRevisionOut, MyModelOut

__all__ = [
    "ApiKeyOut",
    "AuditLogOut",
    "AuthFailureOut",
    "AvailabilityOut",
    "AvailabilityRuleOut",
    "ConfigRevisionOut",
    "LedgerEntryOut",
    "LogItemOut",
    "ModelTargetOut",
    "MyModelOut",
    "ProbeSummaryOut",
    "PublicModelOut",
    "PublicModelPriceOut",
    "UpstreamModelOut",
    "UpstreamOut",
    "UserOut",
]


class AvailabilityOut(BaseModel):
    """Evaluated row state shared by upstream/public model lists."""

    state: str
    cooldown_until_ms: int
    window_skip_until_ms: int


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
    #: Optimistic-concurrency token: PATCH must echo the version it opened (甲-3).
    version: int
    updated_at_ms: int


class UpstreamModelOut(BaseModel):
    """One upstream model row (price strings stay strings; money filter hides them)."""

    id: str
    upstream_id: str
    upstream_name: str
    name: str
    model_type: str
    model_type_source: str
    parameters: dict[str, Any]
    params_source: str
    #: W11 手动绑定：操作员显式指定的 models.dev 条目；空串 = 按模型名匹配。
    modelsdev_provider: str
    modelsdev_model: str
    enabled: bool
    #: 直连别名（自动注册的公开模型）的 id；没有可切换的直连别名时为 null（票 83）。
    direct_public_model_id: str | None
    #: 派生状态：public=直连别名启用、internal=直连别名关闭、custom=没有可切换的
    #: 直连别名（被删或被改成多成员组合）。判定只在 l05_service.auto_public。
    public_state: PublicState
    cooldown_until_ms: int
    availability: AvailabilityOut
    target_count: int
    created_at_ms: int
    cost_input_per_1m: str | None = Field(json_schema_extra={"x-money-permission": "billing:cost"})
    cost_output_per_1m: str | None = Field(json_schema_extra={"x-money-permission": "billing:cost"})
    cache_read_per_1m: str | None = Field(json_schema_extra={"x-money-permission": "billing:cost"})
    cache_write_per_1m: str | None = Field(json_schema_extra={"x-money-permission": "billing:cost"})
    markup: str = Field(json_schema_extra={"x-money-permission": "billing:cost"})
    #: Optimistic-concurrency token for PATCH /api/v1/upstream-models/{id}.
    version: int
    updated_at_ms: int


class ModelTargetOut(BaseModel):
    """One routing member of a public model."""

    id: str
    public_model_id: str
    upstream_model_id: str
    upstream_model_name: str
    upstream_name: str
    priority: int
    weight: int
    when: str
    enabled: bool
    #: 成员的上游模型是否还启用；关闭的成员不进下发配置（控制台据此标注）。
    upstream_model_enabled: bool = True
    #: Members ride their public model's version (甲-3); PATCHes read that one.
    version: int


class PublicModelOut(BaseModel):
    """One public model row with its routing members."""

    id: str
    name: str
    routing_mode: str
    note: str
    enabled: bool
    auto_generated: bool
    #: 这次关闭是上游模型关闭连带写下的（重新启用上游模型会恢复）。
    disabled_by_upstream: bool = False
    cooldown_until_ms: int
    availability: AvailabilityOut
    target_count: int
    targets: list[ModelTargetOut]
    created_at_ms: int
    #: The row's own version; members ride it (甲-3: 成员跟公开模型走).
    version: int
    updated_at_ms: int


class AvailabilityRuleOut(BaseModel):
    """One availability rule; schedule_json is the stored JSON text or null."""

    id: str
    kind: str
    scope: str
    scope_id: str
    recurrence: str | None
    expires_at_ms: int | None
    schedule_json: str | None
    note: str
    created_at_ms: int
    #: Optimistic-concurrency token for PATCH /api/v1/availability-rules/{id}.
    version: int
    updated_at_ms: int


class UserOut(BaseModel):
    """One user row with hierarchy metrics (ticket 04)."""

    id: str
    name: str
    username: str
    balance_micro: int
    role: str
    parent_user_id: str | None
    status: str
    depth: int
    direct_children: int
    subtree_size: int
    #: Connection keys owned by this user (disabled ones included); the user list
    #: no longer aggregates them client-side.
    key_count: int
    created_at_ms: int
    updated_at_ms: int
    #: Optimistic-concurrency token for PATCH /api/v1/users/{id}.
    version: int


class ApiKeyOut(BaseModel):
    """One client key (masked; plaintext only through the audited reveal route)."""

    id: str
    user_id: str
    name: str
    mask: str
    key_suffix: str
    status: str
    last_used_at_ms: int
    created_at_ms: int
    #: Optimistic-concurrency token for rename/status writes.
    version: int
    updated_at_ms: int


class PublicModelPriceOut(BaseModel):
    """One derived public-model price (GET /api/v1/prices/public-models item)."""

    public_model_id: str
    name: str
    routing_mode: str
    currency: str
    price_input_per_1m: str | None
    price_output_per_1m: str | None
    priced_members: int
    total_members: int
    weight_basis: str
    available: bool
    reason: str
    read_only: bool


class LedgerEntryOut(BaseModel):
    """One balance movement; the merged /api/v1/ledger row.

    Amounts are shown in the report currency (W10 票 68); source_currency keeps
    the currency the book recorded, and fx_missing marks a row whose rate is
    unknown (the native amount is then shown unchanged).
    """

    id: str
    user_id: str
    kind: str
    delta_micro: int
    balance_after_micro: int
    currency: str
    source_currency: str = ""
    fx_missing: bool = False
    ref_type: str
    ref_id: str | None
    note: str
    created_by: str
    created_at_ms: int


class AuditLogOut(BaseModel):
    """One audit-trail row, newest first."""

    id: str
    actor: str
    action: str
    # 显示名（票 160）：动作、对象、操作者的中文说法；查不到名称时回退原始值。
    action_label: str
    target_name: str
    actor_name: str
    # 分类（channel/model/key/user/availability/config/other）：由 entity_type 聚合而来，
    # 筛选词表见 l05_service/audit.py 的 CATEGORIES。
    category: str
    target: str
    detail: str
    created_at: str


class AuthFailureOut(BaseModel):
    """One gateway client-key authentication failure (dedicated audit stream).

    Deliberately not a usage row: no user/model/token/billing fields are
    exposed. source_addr/http_path/user_agent_name come from AG attributes and
    may be blank on historical rows that predate migration 0006.
    """

    event_id: str
    started_at_ms: int
    completed_at_ms: int
    duration_ms: int
    http_status: int
    source_addr: str
    http_method: str
    http_path: str
    user_agent_name: str
    error: str
    trace_id: str


class LogItemOut(BaseModel):
    """One usage-log row (the console's merged log table columns)."""

    event_id: str
    correlation_key: str
    started_at_ms: int
    completed_at_ms: int
    duration_ms: int
    time_to_first_token_ms: int
    http_status: int
    public_model: str
    requested_model: str
    #: The upstream model the adapter saw on the request side of this call; the
    #: console compares it with upstream_model to flag a routing mismatch.
    request_upstream_model: str
    upstream_model: str
    upstream_model_id: str
    target_priority: int | None
    provider: str
    user_id: str
    user_name: str
    api_key_id: str
    api_key_label: str
    input_tokens: int
    output_tokens: int
    total_tokens: int
    cache_read_tokens: int
    cache_write_tokens: int
    cache_ratio: float | None
    throughput_tps: float | None
    is_stream: bool
    #: 失败请求标记：与列表的 has_error 筛选同一谓词（响应状态不在 200 至 299；
    #: 票 191 统一），304 等 3xx 算失败，206 属 2xx 算成功；200 但流式中断保留
    #: 错误文案、不算失败。
    has_error: bool
    has_payload: bool
    error: str
    #: 票 175：上游错误响应内容（脱敏、截断到 8 KB 的明文），取自诊断附件；
    #: 空串表示这次请求没取到，由界面写成「上游未返回响应内容」。
    upstream_error_body: str
    #: 结果分类（ADR-053）：timeout / client_abort / upstream_error，空串是不归类。
    result_kind: str
    attempts_count: int
    has_attempts: bool
    last_failure_status: int | None
    last_failure_error_type: str
    last_failure_error_message: str
    cost_micro: int | None
    margin_micro: int | None
    charge_micro: int | None
    currency: str
    estimate: bool
