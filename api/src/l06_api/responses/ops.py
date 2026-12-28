"""Response models for the ops domain: logs, policies, billing and pricing I/O.

Every router in this domain used to return a bare dict, so /openapi.json carried
no response schema and the console's typed client had to describe these shapes
by hand. These models are that missing contract: they mirror the dicts the
services already build, and declaring them on the route decorators is what makes
api/scripts/gen_ts.py render concrete TypeScript types.

Money fields (cost_micro / margin_micro / charge_micro / markup ...) are declared
with a default when the money-visibility middleware can delete them for callers
lacking billing:cost / billing:spend (field_filter.py), so presence is
permission-dependent and the generated TypeScript must mark them optional. They
are absent, never null, when hidden (docs/api-contract.md §0.5). A key the
route's own permission already guarantees (e.g. cost_micro on /reports/margin,
which requires billing:cost) stays required instead; charge fields there remain
optional because billing:spend is not required to reach the route.

Config documents (policies / guardrails / MCP) reuse the request models from
l06_api.schemas: the stored document is exactly that model's dump, so the wire
shape must not drift from the write shape.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from l06_api.report_schemas import ReportBucket, ReportRange
from l06_api.schemas import (
    ApiKeyConfig,
    CorsConfig,
    GuardIn,
    GuardrailConfig,
    GuardrailItemOut,
    LocalRateLimitConfig,
    McpConfig,
    McpServerIn,
    PolicyConfig,
    PolicyCountsOut,
    PromptInjectionConfig,
    RegexRuleIn,
    RetryConfig,
    TimeoutConfig,
    TransformationsConfig,
)

# ---------------------------------------------------------------- logs

# GET /api/v1/logs/{event_id} returns exactly the list row; routers_ops imports
# LogItemOut from list_models directly so list and detail publish one component.


# ---------------------------------------------------------------- usage pull


class UsagePullResultOut(BaseModel):
    """POST /api/v1/usage/pull: one manual incremental pull result."""

    added: int
    skipped: bool
    #: Non-empty only when the pull was skipped because the data plane is offline.
    reason: str
    pulled_at_ms: int
    pulled_at: str
    #: 0 / "" when no pull has ever succeeded.
    last_success_at_ms: int
    last_success_at: str


# ---------------------------------------------------------------- policies


class CapabilityOut(BaseModel):
    """One adapter capability entry (policy / guardrail / MCP matrices)."""

    supported: bool
    verified: bool
    since_version: str
    note: str


class PolicyEffectiveCorsOut(BaseModel):
    enabled: bool
    allow_origins: list[str]
    allow_credentials: bool


class PolicyEffectiveKeyAuthOut(BaseModel):
    enabled: bool
    mode: str
    scheme: str
    storage: str
    failure: str


class PolicyEffectiveRateLimitOut(BaseModel):
    key: str
    type: str
    requests_per_minute: int | None
    tokens_per_minute: int | None
    semantics: str


class PolicyEffectiveTransformsOut(BaseModel):
    response_header_deletes: list[str]
    protected_request_headers: list[str]
    body_editable_paths: str


class PolicyEffectiveRoutingOut(BaseModel):
    modes: list[str]
    note: str


class PolicyEffectiveTimeoutOut(BaseModel):
    request_timeout: str
    backend_request_timeout: str
    response_idle_timeout: str


class PolicyEffectiveGuardrailsOut(BaseModel):
    streaming: str
    request: int
    response: int


class PolicyEffectiveRetryOut(BaseModel):
    attempts: int
    codes: list[str]
    backoff: str


class PolicyEffectiveHealthOut(BaseModel):
    unhealthy_expression: str
    consecutive_failures: int
    duration: str
    restore_health: int


class PolicyEffectivePromptInjectionGearOut(BaseModel):
    """票 215：一档的预设文本、自定义覆盖与自定义标记（同块一次取全）。"""

    gear: Literal["lite", "full", "ultra"]
    preset: str
    override: str
    customized: bool
    effective_text: str


class PolicyEffectivePromptInjectionOut(BaseModel):
    """票 215：提示词注入有效态——生效档、固定标记、三段预设与全部自定义覆盖。"""

    gear: Literal["off", "lite", "full", "ultra"]
    marker: str
    gears: list[PolicyEffectivePromptInjectionGearOut]
    customized: list[str]
    active_text: str | None


class PolicyEffectiveOut(BaseModel):
    """Human-readable preview of what the data plane will receive."""

    cors: PolicyEffectiveCorsOut
    key_auth: PolicyEffectiveKeyAuthOut
    local_rate_limit: PolicyEffectiveRateLimitOut
    transforms_defaults: PolicyEffectiveTransformsOut
    routing: PolicyEffectiveRoutingOut
    timeout: PolicyEffectiveTimeoutOut | None
    guardrails: PolicyEffectiveGuardrailsOut
    retry: PolicyEffectiveRetryOut | None
    health: PolicyEffectiveHealthOut | None
    prompt_injection: PolicyEffectivePromptInjectionOut


class PolicyCapabilitiesOut(BaseModel):
    """Adapter capability matrix for the policy document (fixed key set)."""

    cors: CapabilityOut
    api_key: CapabilityOut
    local_rate_limit: CapabilityOut
    timeout: CapabilityOut
    transformations: CapabilityOut
    retry: CapabilityOut
    health: CapabilityOut
    request_attempts: CapabilityOut
    guardrails_regex: CapabilityOut
    guardrails_webhook: CapabilityOut


# The store keeps whatever a past release wrote. Every response copy below drops
# unknown keys instead of raising, so a retired key (top level or nested) can
# never turn a GET into a 500. Request models keep extra="forbid": there an
# unknown key is a real client mistake.


class StoredCorsConfig(CorsConfig):
    model_config = ConfigDict(extra="ignore")


class StoredApiKeyConfig(ApiKeyConfig):
    model_config = ConfigDict(extra="ignore")


class StoredLocalRateLimitConfig(LocalRateLimitConfig):
    model_config = ConfigDict(extra="ignore")


class StoredTimeoutConfig(TimeoutConfig):
    model_config = ConfigDict(extra="ignore")


class StoredTransformationsConfig(TransformationsConfig):
    model_config = ConfigDict(extra="ignore")


class StoredRetryConfig(RetryConfig):
    model_config = ConfigDict(extra="ignore")


class PolicyConfigOut(PolicyConfig):
    """Response copy of the policy document; see the note above."""

    model_config = ConfigDict(extra="ignore")

    cors: StoredCorsConfig = Field(default_factory=StoredCorsConfig)
    api_key: StoredApiKeyConfig = Field(default_factory=StoredApiKeyConfig)
    local_rate_limit: StoredLocalRateLimitConfig = Field(default_factory=StoredLocalRateLimitConfig)
    timeout: StoredTimeoutConfig = Field(default_factory=StoredTimeoutConfig)
    transformations: StoredTransformationsConfig = Field(
        default_factory=StoredTransformationsConfig
    )
    retry: StoredRetryConfig | None = None
    # 存储形状省略默认 off（exclude_if 在写入模型上），响应仍必须给出完整默认形状，
    # 所以这里重新声明去掉 exclude_if（票 214 / 215）。
    prompt_injection: PromptInjectionConfig = Field(default_factory=PromptInjectionConfig)


class StoredRegexRule(RegexRuleIn):
    model_config = ConfigDict(extra="ignore")


class StoredGuardIn(GuardIn):
    model_config = ConfigDict(extra="ignore")

    rules: list[StoredRegexRule] = Field(default_factory=list)  # type: ignore[assignment]


class GuardrailConfigOut(GuardrailConfig):
    """Response copy, see the note above: the stored document may predate a key."""

    model_config = ConfigDict(extra="ignore")

    # list 是不变的，mypy 不接受子类化后的覆写；运行时正是靠这个覆写放宽校验。
    request: list[StoredGuardIn] = Field(default_factory=list)  # type: ignore[assignment]
    response: list[StoredGuardIn] = Field(default_factory=list)  # type: ignore[assignment]


class McpServerOut(McpServerIn):
    """Response copy of one stored MCP server row."""

    model_config = ConfigDict(extra="ignore")


class McpConfigOut(McpConfig):
    """Response copy, see the note above: the stored document may predate a key."""

    model_config = ConfigDict(extra="ignore")

    servers: list[McpServerOut] = Field(default_factory=list)  # type: ignore[assignment]


class PoliciesOut(BaseModel):
    """GET/PUT/DELETE /api/v1/policies: document, defaults, preview, metadata."""

    config: PolicyConfigOut
    defaults: PolicyConfigOut
    effective: PolicyEffectiveOut
    counts: PolicyCountsOut
    capabilities: PolicyCapabilitiesOut
    notes: dict[str, str]
    updated_at_ms: int
    version: int


class GuardrailCapabilitiesOut(BaseModel):
    regex: CapabilityOut
    webhook: CapabilityOut


class GuardrailsOut(BaseModel):
    """GET/PUT/DELETE /api/v1/guardrails: document plus the capability matrix."""

    config: GuardrailConfigOut
    defaults: GuardrailConfigOut
    adapter: str
    items: list[GuardrailItemOut]
    capabilities: GuardrailCapabilitiesOut
    note: str
    updated_at_ms: int
    version: int


class McpServersOut(BaseModel):
    """GET/PUT /api/v1/mcp-servers: whole-document read and replace result."""

    servers: list[McpServerOut]
    port: int | None
    defaults: McpConfigOut
    supported: bool
    transports: dict[str, CapabilityOut]
    note: str
    updated_at_ms: int
    version: int


class PolicyBundleAppliedOut(BaseModel):
    """How the one rollout ended; only confirmed means the gateway confirmed sync."""

    revision_id: str | None
    changed: bool
    confirmed: bool
    unavailable: bool
    detail: str


class PolicyBundleOut(BaseModel):
    """PUT /api/v1/policy-bundle: all three authoritative documents after one commit + one apply."""

    policies: PoliciesOut
    guardrails: GuardrailsOut
    mcp: McpServersOut
    applied: PolicyBundleAppliedOut


class ValidationResultOut(BaseModel):
    """Shared dry-run result: policies/validate, guardrails/validate, mcp/validate."""

    ok: bool
    errors: list[str]
    warnings: list[str]


# ---------------------------------------------------------------- billing


class MarginCurrencyRowOut(BaseModel):
    """One currency's native totals in the margin report."""

    #: Hidden without billing:spend; absence, not null.
    charge_micro: int = 0
    #: Always present: the route itself requires billing:cost.
    cost_micro: int
    margin_micro: int
    #: null when the stored fx snapshot has no quote for this currency.
    fx_rate_micro_to_report: int | None


class MarginReportOut(BaseModel):
    """GET /api/v1/reports/margin: charge - cost by currency + report-currency total."""

    from_ms: int
    to_ms: int
    report_currency: str
    by_currency: dict[str, MarginCurrencyRowOut]
    #: null when fx_missing is non-empty (a converted total would be a guess);
    #: cost/margin are always present because the route requires billing:cost.
    report_currency_margin_micro: int | None
    #: Hidden without billing:spend; absence, not null.
    report_currency_charge_micro: int | None = None
    report_currency_cost_micro: int | None
    fx_missing: list[str]
    estimate_note: str


class SpendCurrencyOut(BaseModel):
    """Native charge/cost pair for one currency inside a spend group."""

    charge_micro: int
    #: Hidden without billing:cost; absence, not null.
    cost_micro: int = 0


class SpendMoneyOut(BaseModel):
    """Converted money block shared by every /bills/my-spend group."""

    currency: str
    #: null when a native currency has no fx quote; billing:spend is required to read.
    charge_micro: int | None
    #: Hidden without billing:cost; absence, not null.
    cost_micro: int | None = None
    margin_micro: int | None = None
    by_currency: dict[str, SpendCurrencyOut]
    fx_missing: list[str]


class SpendCountersOut(BaseModel):
    requests: int
    input_tokens: int
    output_tokens: int
    unpriced: int


class SpendSummaryOut(SpendCountersOut, SpendMoneyOut):
    """Summary block shared by the top-level summary and every series/dimension row."""


class SpendPointOut(SpendSummaryOut):
    """One time bucket; label is generated in the report timezone."""

    start_ms: int
    label: str


class SpendDimensionOut(SpendSummaryOut):
    """One by_user / by_model row; name falls back to the id when unresolved."""

    id: str
    name: str


class SpendUserOut(BaseModel):
    """The node a self-scoped spend window belongs to."""

    id: str
    name: str
    #: The seeded root user has no role row, so this is null there, not "".
    role: str | None = None


class MySpendOut(BaseModel):
    """GET /api/v1/bills/my-spend: range echo, summary, series and dimensions."""

    range: ReportRange
    bucket: ReportBucket
    timezone: str
    from_ms: int
    to_ms: int
    scope: Literal["self", "subtree"]
    #: True when scope=subtree and the caller is not subtree-restricted (user=null).
    all_users: bool
    user: SpendUserOut | None
    summary: SpendSummaryOut
    series: list[SpendPointOut]
    by_user: list[SpendDimensionOut]
    by_model: list[SpendDimensionOut]


# ---------------------------------------------------------------- pricing I/O


class PriceExportRowOut(BaseModel):
    """One upstream model row in GET /api/v1/prices/export."""

    id: str
    name: str
    model_type: str
    #: Every cost-book field (input/output and cache purchase prices) is hidden
    #: without billing:cost; absence, not null. Public sale prices are elsewhere.
    cost_input_per_1m: str | None = Field(
        default=None, json_schema_extra={"x-money-permission": "billing:cost"}
    )
    cost_output_per_1m: str | None = Field(
        default=None, json_schema_extra={"x-money-permission": "billing:cost"}
    )
    cache_read_per_1m: str | None = Field(json_schema_extra={"x-money-permission": "billing:cost"})
    cache_write_per_1m: str | None = Field(json_schema_extra={"x-money-permission": "billing:cost"})
    markup: str = Field(default="", json_schema_extra={"x-money-permission": "billing:cost"})


class PriceExportOut(BaseModel):
    """GET /api/v1/prices/export: the editable price document (schema v1)."""

    schema_version: int
    exported_at_ms: int
    meta: dict[str, str]
    upstream_models: list[PriceExportRowOut]
