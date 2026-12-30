"""Pydantic request/response models for the admin API (v2 contract).

Schemas mirror the domain, not the ORM: api keys carry no quota fields
(ADR-007/011 - balances are prepaid micro-currency on the user), upstream
models carry no price columns (versioned price books hold them), and money is
always integer micro units plus an explicit currency. Transforms arrive as the
§5 storage JSON dict and are parsed by the codec at the router boundary, so
invalid rules never reach storage.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from l02_domain.ir import ROUTING_MODES
from l02_domain.mcp import McpAudienceMode, McpSecretBindingAction
from l02_domain.prompt_injection import (
    normalize_reminder_text,
    reminder_text_problem,
)
from l05_service import availability
from l05_service.rollout import RevisionStatus, TriggerKind
from l05_service.settings_schema import Theme, WidgetKind


def _pattern(values: tuple[str, ...]) -> str:
    """Anchored alternation matching exactly one listed vocabulary value."""
    return "^(" + "|".join(values) + ")$"


def _usd_currency(value: object) -> str:
    """A07: the prepaid-balance boundary accepts only the exact literal USD."""
    if value != "USD":
        raise ValueError("只支持 USD 记账币种")
    return "USD"


_ROUTING_PATTERN = _pattern(ROUTING_MODES)
_RULE_KIND_PATTERN = _pattern(availability.RULE_KINDS)
_RULE_SCOPE_PATTERN = _pattern(availability.EVALUATOR_SCOPES)
_RULE_RECURRENCE_PATTERN = _pattern(availability.RULE_RECURRENCES)


class UpstreamCreate(BaseModel):
    # Honoured when present; otherwise generated server-side from the
    # connection address (ADR-023 #6 / ADR-030). alias is display-only.
    name: str | None = Field(default=None, max_length=255)
    alias: str = Field(default="", max_length=255)
    base_url: str = Field(min_length=1, max_length=512)
    api_style: str = Field(min_length=1, max_length=64)
    api_key: str = Field(min_length=1)
    transforms: dict | None = None
    max_buffer_bytes: int = Field(default=2_097_152, ge=1)


class TargetDraft(BaseModel):
    """One member of a public model, as the console edits it (ticket 10)."""

    model_config = ConfigDict(extra="forbid")

    upstream_model_id: str = Field(min_length=1)
    # AG 1.7 failover: numeric SMALL first; weighted: relative weight.
    priority: int = Field(default=1, ge=0, le=100)
    weight: int = Field(default=0, ge=0, le=1000000)
    when: str = ""


class UpstreamModelCreate(BaseModel):
    upstream_id: str
    name: str = Field(min_length=1, max_length=255)
    model_type: str = "chat"
    # Ticket 10: old-console metadata (default/upstream/manual + capability block).
    model_type_source: str = Field(default="default", pattern=r"^(default|upstream|manual)$")
    parameters: dict | None = None
    enabled: bool = True
    # Ticket 05: optional cost book + markup at creation time.
    cost_input_per_1m: Decimal | None = None
    cost_output_per_1m: Decimal | None = None
    cache_read_per_1m: Decimal | None = None
    cache_write_per_1m: Decimal | None = None
    markup: Decimal | None = None


class UpstreamModelPatch(BaseModel):
    """Partial update; omitted fields stay untouched, explicit null clears where allowed."""

    model_config = ConfigDict(extra="forbid")

    #: The version the page was opened with (甲-3); a mismatch answers 409.
    version: int | None = Field(default=None, ge=1)
    name: str | None = Field(default=None, min_length=1, max_length=255)
    model_type: str | None = None
    model_type_source: str | None = None
    parameters: dict | None = None
    params_source: str | None = Field(default=None, pattern=r"^(manual|models\.dev)$")
    modelsdev_provider: str | None = Field(default=None, max_length=64)
    modelsdev_model: str | None = Field(default=None, max_length=255)
    enabled: bool | None = None
    # 0 = no cooldown (解除); a future deadline = 冷却.
    cooldown_until_ms: int | None = Field(default=None, ge=0)
    cost_input_per_1m: Decimal | None = None
    cost_output_per_1m: Decimal | None = None
    cache_read_per_1m: Decimal | None = None
    cache_write_per_1m: Decimal | None = None
    markup: Decimal | None = None


class PublicModelCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    routing_mode: str = Field(default=ROUTING_MODES[0], pattern=_ROUTING_PATTERN)
    note: str = ""
    enabled: bool = True
    # Ticket 10: the console creates a public model and its members in one call.
    targets: list[TargetDraft] = Field(default_factory=list)


class PublicModelPatch(BaseModel):
    """One save for the alias row and (optionally) its whole member list (ticket 12).

    targets rides the same PATCH so basic fields, routing_mode, enabled and the
    member re-declaration commit in ONE transaction and validate against the
    final state; omitting it leaves the members untouched.
    """

    model_config = ConfigDict(extra="forbid")

    #: Members ride this version: a stale page cannot overwrite the whole plan.
    version: int | None = Field(default=None, ge=1)
    name: str | None = Field(default=None, min_length=1, max_length=255)
    routing_mode: str | None = Field(default=None, pattern=_ROUTING_PATTERN)
    note: str | None = None
    enabled: bool | None = None
    cooldown_until_ms: int | None = Field(default=None, ge=0)
    targets: list[TargetDraft] | None = None


class ModelBulk(BaseModel):
    """Batch availability/delete.

    The model page has no schedule editor, so a `schedule` action is not accepted;
    periodic rules are created through /api/v1/availability-rules (ADR-004).
    """

    model_config = ConfigDict(extra="forbid")

    ids: list[str] = Field(min_length=1, max_length=200)
    action: str = Field(pattern=r"^(enable|disable|delete|cooldown|release)$")
    cooldown_until_ms: int | None = Field(default=None, ge=0)


class UserCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    # ADR-019: the immutable login name; derived from name when omitted.
    username: str | None = Field(default=None, min_length=1, max_length=128)
    # ADR-019: password is mandatory - provided here or generated server-side
    # (12 chars, upper/lower/digit/symbol), returned once as initial_password.
    password: str | None = Field(default=None, min_length=8, max_length=256)
    balance_micro: int = Field(default=0, ge=0)
    #: A07: prepaid balance is USD-only; non-USD is a 422 validation error.
    currency: Literal["USD"] = "USD"
    # Ticket 04 hierarchy: omit parent_user_id to hang the user under the
    # caller's node (分销商) or under root D (管理用户).
    parent_user_id: str | None = None
    role: str = Field(default="customer", min_length=1, max_length=32)
    status: str = Field(default="active", pattern=r"^(active|disabled)$")

    @field_validator("currency", mode="before")
    @classmethod
    def _currency_must_be_usd(cls, value: object) -> str:
        return _usd_currency(value)


class UserUpdate(BaseModel):
    """PATCH /api/v1/users/{id}: partial edit; parent_user_id comes from the body set.

    username is immutable (ADR-019): the router rejects it with 422.
    """

    #: Optimistic-concurrency token (甲-3) for users.version.
    version: int | None = Field(default=None, ge=1)
    name: str | None = Field(default=None, min_length=1, max_length=255)
    username: str | None = Field(default=None, min_length=1, max_length=128)
    parent_user_id: str | None = None
    role: str | None = Field(default=None, min_length=1, max_length=32)
    status: str | None = Field(default=None, pattern=r"^(active|disabled)$")


class UserBulk(BaseModel):
    """PATCH /api/v1/users/batch: 批量启用/关闭/充值（票 154）。

    一次请求一批：`ids` 与模型批量同口径（1..200，保序去重后处理）；`action`
    是白名单，金额只对 topup 有意义（每位选中用户各加同一金额）。删除不在
    这里：它要 users:delete，走 POST /api/v1/users/batch-delete。
    """

    model_config = ConfigDict(extra="forbid")

    ids: list[str] = Field(min_length=1, max_length=200)
    action: str = Field(pattern=r"^(enable|disable|topup)$")
    #: topup 必填（>0）；其它动作忽略。
    amount_micro: int | None = Field(default=None, gt=0)
    #: A07: topup currency is USD-only; omitted defaults to USD.
    currency: Literal["USD"] = "USD"
    note: str | None = None

    @field_validator("currency", mode="before")
    @classmethod
    def _currency_must_be_usd(cls, value: object) -> str:
        return _usd_currency(value)


class UserBulkDelete(BaseModel):
    """POST /api/v1/users/batch-delete: 批量软删除（票 154）。

    整批预检：一行不可删或一个 id 已不存在就整批都不删（409），所以这里只
    要一组 id，没有动作字段。
    """

    model_config = ConfigDict(extra="forbid")

    ids: list[str] = Field(min_length=1, max_length=200)


class UserPasswordSet(BaseModel):
    """Set a strict descendant's new password (permission users:update); never self."""

    password: str = Field(min_length=8, max_length=256)


class SelfPasswordChange(BaseModel):
    """POST /api/v1/auth/change-password: verify the old password, then set a new one."""

    old_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=8, max_length=256)


class ApiKeyIssue(BaseModel):
    """Issuance body (甲-3): the owner comes from the path only — a body
    user_id used to be accepted and silently ignored, which suggested a
    capability the endpoint never had."""

    length: int = Field(default=64, ge=1, le=128)
    prefix: str = "sk-"
    # ADR-023 display name; defaults to 密钥 N by per-user ordinal.
    name: str | None = Field(default=None, min_length=1, max_length=255)


class ApiKeyRename(BaseModel):
    #: Optimistic-concurrency token (甲-3) for api_keys.version.
    version: int | None = Field(default=None, ge=1)
    name: str = Field(min_length=1, max_length=255)


class ApiKeyStatusPatch(BaseModel):
    version: int | None = Field(default=None, ge=1)
    status: str = Field(pattern=r"^(active|disabled)$")


class BalanceTopup(BaseModel):
    amount_micro: int = Field(gt=0)
    currency: Literal["USD"] = "USD"
    note: str = ""

    @field_validator("currency", mode="before")
    @classmethod
    def _currency_must_be_usd(cls, value: object) -> str:
        return _usd_currency(value)


class BalanceAdjust(BaseModel):
    delta_micro: int
    currency: Literal["USD"] = "USD"
    note: str = ""

    @field_validator("currency", mode="before")
    @classmethod
    def _currency_must_be_usd(cls, value: object) -> str:
        return _usd_currency(value)


class PriceImportRow(BaseModel):
    """One row of the ADR-020 price JSON import (same shape as an export row).

    id/name locate the existing upstream model (id wins; name only without id).
    Blank price fields (missing / null / "") mean "leave that field untouched"
    - the console batch editor sends blanks for columns it does not edit.
    model_type is accepted so a raw export round-trips, but import never writes
    it (price-only import; enabled/cooldown are rejected outright).
    """

    model_config = ConfigDict(extra="forbid")

    id: str | None = None
    name: str | None = None
    model_type: str | None = None
    # Optional optimistic precondition: the console batch editor sends the
    # version it read for each id, and a row that moved on rejects the whole
    # batch with one 409. A JSON file export carries no version.
    version: int | None = Field(default=None, ge=1)
    cost_input_per_1m: Decimal | None = None
    cost_output_per_1m: Decimal | None = None
    cache_read_per_1m: Decimal | None = None
    cache_write_per_1m: Decimal | None = None
    markup: Decimal | None = None

    @field_validator(
        "id",
        "name",
        "cost_input_per_1m",
        "cost_output_per_1m",
        "cache_read_per_1m",
        "cache_write_per_1m",
        "markup",
        mode="before",
    )
    @classmethod
    def _blank_is_untouched(cls, value: object) -> object:
        """The console's 留空 (empty input) travels as ""; treat it like an omitted field."""
        if value is None or (isinstance(value, str) and not value.strip()):
            return None
        return value


class PriceImportIn(BaseModel):
    """POST /api/v1/prices/import body: isomorphic to the GET /api/v1/prices/export file.

    The router validates through PriceImportIn.model_validate instead of a
    signature annotation on purpose: a request model referenced by FastAPI
    would enter components.schemas and make the committed
    web/src/generated/contract.ts stale. Switching to a typed body parameter is
    a one-line follow-up once web/ can be regenerated in the same change.
    """

    model_config = ConfigDict(extra="forbid")

    schema_version: int = 1
    exported_at_ms: int | None = None
    meta: dict | None = None
    upstream_models: list[PriceImportRow] = Field(min_length=1)

    @field_validator("schema_version")
    @classmethod
    def _only_v1(cls, value: int) -> int:
        if value != 1:
            raise ValueError("不支持的 schema_version，当前仅支持 1")
        return value


class RepriceSummary(BaseModel):
    """Save feedback after a price edit re-priced the model's pending events.

    charge_micro is the amount actually deducted (positive), not the event
    total; an explicit zero price records free events and deducts nothing.
    Money stays optional because the central visibility filter removes it for
    callers without billing:spend (absence, not null).
    """

    events: int = 0
    charge_micro: int | None = None
    free_events: int = 0
    suspended_user_ids: list[str] = Field(default_factory=list)


class PriceImportResult(BaseModel):
    """POST /api/v1/prices/import success shape, including the automatic re-price."""

    changed: int
    missing: list[str] = Field(default_factory=list)
    skipped: int = 0
    reprice: RepriceSummary


class ApplyIn(BaseModel):
    reason: str = ""


class ConfigRevisionOut(BaseModel):
    """One archived rollout; status/trigger are the shared vocabularies.

    票57: `trigger` is who asked for the apply (manual / auto / rollback, the
    「自动调整」 group in the console is `auto`); `has_full_content` is false once
    the retention cap cleared the archived configuration, which also means the
    row can be neither rolled back to nor diffed.
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    artifact_hash: str
    adapter_id: str
    operator: str
    reason: str
    trigger: TriggerKind
    status: RevisionStatus
    has_full_content: bool
    previous_revision_id: str | None
    error_detail: str
    validation_note: str
    created_at_ms: int


class ConfigDiffLineOut(BaseModel):
    """One line of a textual config diff (票57): no explanation, just the op."""

    op: Literal["same", "added", "removed"]
    text: str
    left_line: int | None
    right_line: int | None


class ConfigDiffSummaryOut(BaseModel):
    same: int
    added: int
    removed: int


class ConfigDiffSideOut(BaseModel):
    """One compared side: an archived revision, or the running config (current).

    The current side has no revision id and is read from the data plane's config
    file (normalized by the driver), never from the database.
    """

    revision_id: str | None
    current: bool
    artifact_hash: str
    operator: str
    created_at_ms: int


class ConfigRevisionDiffOut(BaseModel):
    left: ConfigDiffSideOut
    right: ConfigDiffSideOut
    lines: list[ConfigDiffLineOut]
    summary: ConfigDiffSummaryOut


class ConfigStatusOut(BaseModel):
    """Data-plane truth plus the active archived revision (ticket 08 / S5)."""

    config_hash: str | None
    process_version: str
    listening: bool
    detail: str
    active_revision: ConfigRevisionOut | None


class SettingOptionOut(BaseModel):
    value: str
    label: str


class SettingFieldOut(BaseModel):
    key: str
    label: str
    description: str
    kind: WidgetKind
    default: str
    unit: str
    min: int | None
    max: int | None
    options: list[SettingOptionOut]


class SettingGroupOut(BaseModel):
    key: str
    title: str
    description: str
    fields: list[SettingFieldOut]


class SettingsSchemaOut(BaseModel):
    """Machine-readable settings schema; the UI renders itself from this."""

    groups: list[SettingGroupOut]


class RuleCreate(BaseModel):
    """Availability rule payload (ADR-004); validation lives in l05_service."""

    kind: str = Field(pattern=_RULE_KIND_PATTERN)
    scope: str = Field(pattern=_RULE_SCOPE_PATTERN)
    scope_id: str
    recurrence: str | None = Field(default=None, pattern=_RULE_RECURRENCE_PATTERN)
    expires_at_ms: int | None = None
    schedule_json: str | None = None
    note: str = ""


class RulePatch(BaseModel):
    """Partial rule update (ticket 10 added PATCH/DELETE to the rule API)."""

    model_config = ConfigDict(extra="forbid")

    #: Optimistic-concurrency token (甲-3) for availability_rules.version.
    version: int | None = Field(default=None, ge=1)
    kind: str | None = Field(default=None, pattern=_RULE_KIND_PATTERN)
    scope: str | None = Field(default=None, pattern=_RULE_SCOPE_PATTERN)
    scope_id: str | None = None
    recurrence: str | None = Field(default=None, pattern=_RULE_RECURRENCE_PATTERN)
    expires_at_ms: int | None = None
    schedule_json: str | None = None
    note: str | None = None


class UpstreamPatch(BaseModel):
    """Partial upstream update. name (ADR-023 #6 改名路径): a non-blank value
    renames with uniqueness enforced; blank/absent leaves the name untouched.
    alias is display-only and free-form."""

    #: Optimistic-concurrency token (甲-3): the version the page was opened with.
    version: int | None = Field(default=None, ge=1)
    name: str | None = Field(default=None, max_length=255)
    alias: str | None = Field(default=None, max_length=255)
    base_url: str | None = Field(default=None, min_length=1, max_length=512)
    api_style: str | None = Field(default=None, min_length=1, max_length=64)
    transforms: dict | None = None
    max_buffer_bytes: int | None = Field(default=None, ge=1)
    enabled: bool | None = None


class UpstreamKeyCreate(BaseModel):
    """ADR-026: keys are equal peers - no primary flag to set."""

    model_config = ConfigDict(extra="forbid")

    label: str = Field(default="", max_length=64)
    api_key: str = Field(min_length=1)


class UpstreamKeyReplace(BaseModel):
    """Replace one key's value atomically; add-new-then-delete-old."""

    model_config = ConfigDict(extra="forbid")

    label: str = Field(default="", max_length=64)
    api_key: str = Field(min_length=1)


class UpstreamKeyPatch(BaseModel):
    """ADR-026 ②: label only; is_primary is retired and rejected (extra=forbid)."""

    model_config = ConfigDict(extra="forbid")

    label: str | None = Field(default=None, max_length=64)


class UpstreamKeyBatchDelete(BaseModel):
    """POST /{id}/keys/batch-delete body: all-or-nothing (ADR-027 修订注记).

    A missing id or a set that would delete the last key answers 409 CONFLICT and
    nothing is deleted; the success response still reports one item per key.
    """

    model_config = ConfigDict(extra="forbid")

    ids: list[str] = Field(min_length=1, max_length=20)


class UpstreamKeyTestIn(BaseModel):
    """POST /{id}/keys/test body (W8 ticket 04): every key, one key, or a set.

    Exactly one of three scopes applies: no scope field = every row (the detail
    page's test-all button, kept from ADR-026 ③); key_id = that row (the key
    table's row test); keys = the explicit multi-select batch. key_id and keys
    are mutually exclusive - the console always sends one shape, and silently
    preferring one would hide a client bug. extra=forbid keeps a typo from
    degrading a batch into "test every key".
    """

    model_config = ConfigDict(extra="forbid")

    api_style: str | None = Field(default=None, min_length=1, max_length=64)
    key_id: Annotated[str, StringConstraints(min_length=1, max_length=64)] | None = None
    # Same cap as UpstreamKeyBatchDelete (MAX_UPSTREAM_KEYS): a batch can never
    # name more rows than one upstream can hold.
    keys: list[Annotated[str, StringConstraints(min_length=1, max_length=64)]] | None = Field(
        default=None, min_length=1, max_length=20
    )


class UpstreamBatch(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=200)
    action: str = Field(pattern=r"^(enable|disable|delete)$")


class UpstreamProbeIn(BaseModel):
    key_id: str | None = None
    # This probe only: "auto" re-runs ADR-023 detection; a concrete style
    # overrides the stored one without persisting. Absent means use the stored style.
    api_style: str | None = Field(default=None, min_length=1, max_length=64)


class UpstreamModelProbeIn(BaseModel):
    """POST /api/v1/upstreams/{id}/models/probe body (W9).

    model_ids (stored model row ids) or the single model_id spelling. W9 tests
    through the data plane with the operator's own first active connection key,
    so the request cannot choose an upstream key. extra="forbid" is the security boundary made
    explicit: the request can never supply base_url, api_style or an arbitrary
    credential - those come from stored rows only.
    """

    model_config = ConfigDict(extra="forbid")

    model_id: str | None = Field(default=None, min_length=1, max_length=64)
    model_ids: list[str] = Field(default_factory=list, max_length=200)


class TransformSamplePhaseIn(BaseModel):
    """One pasted request/response sample: headers plus a JSON body (null = no body)."""

    model_config = ConfigDict(extra="forbid")

    headers: dict[str, str] = Field(default_factory=dict)
    body: Any = None


class TransformSampleIn(BaseModel):
    """POST /api/v1/upstreams/{id}/transforms/sample body (ticket 05).

    The rule document is the same §5 storage JSON the PUT/preview endpoints take;
    request/response are pasted samples only. This schema never names a URL, an
    api style or a credential, so the preview cannot reach the real upstream.
    """

    model_config = ConfigDict(extra="forbid")

    transforms: dict
    request: TransformSamplePhaseIn = Field(default_factory=TransformSamplePhaseIn)
    response: TransformSamplePhaseIn = Field(default_factory=TransformSamplePhaseIn)


class UpstreamImportModels(BaseModel):
    names: list[str] = Field(min_length=1, max_length=500)
    model_type: str = "chat"


class PolicyCountsOut(BaseModel):
    upstreams: int
    public_models: int
    api_keys_active: int
    users: int


class LogQueryTokenOut(BaseModel):
    """One documented log query token (help catalog)."""

    token: str
    meaning: str
    example: str


class LogQuerySyntaxOut(BaseModel):
    """Canonical log query token catalog; the console never hardcodes a copy."""

    tokens: list[LogQueryTokenOut]


class LogAttemptOut(BaseModel):
    """One normalized upstream attempt for a request log (ADR-028)."""

    attempt: int
    upstream_id: str
    upstream_name: str = ""
    upstream_key_seq: int | None = None
    model: str = ""
    status_code: int | None = None
    error_type: str = ""
    error_message: str = ""
    duration_ms: int = 0
    outcome: str = ""
    started_at_ms: int = 0


class LogAttemptsOut(BaseModel):
    """The routing chain of one request log; empty when the adapter had no telemetry."""

    event_id: str
    correlation_key: str = ""
    attempts: list[LogAttemptOut] = Field(default_factory=list)


class CorsConfig(BaseModel):
    """Data-plane browser CORS; rendering is opt-in via enabled."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    allow_origins: list[str] = Field(default_factory=list)
    allow_credentials: bool = False
    expose_headers: list[str] = Field(default_factory=lambda: ["x-request-id"])
    allow_methods: list[str] = Field(default_factory=list)
    allow_headers: list[str] = Field(default_factory=list)
    max_age: int | None = None


class ApiKeyConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = True
    mode: Literal["strict"] = "strict"


class LocalRateLimitConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    requests_per_minute: int | None = Field(default=None, ge=1)
    tokens_per_minute: int | None = Field(default=None, ge=1)


class TimeoutConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_timeout: str = ""
    backend_request_timeout: str = ""
    response_idle_timeout: str = ""


class RewriteConditionConfig(BaseModel):
    """One rewrite condition; same shape as the upstream drawer rows."""

    model_config = ConfigDict(extra="forbid")

    field: str = ""
    mode: str = ""
    value: str = ""


class TransformRuleConfig(BaseModel):
    """One structured rewrite row (ADR-009 verb set), shared by both editors."""

    model_config = ConfigDict(extra="forbid")

    op: str = ""
    name: str | None = None
    path: str = ""
    value: str = ""
    regex: str = ""
    replacement: str = ""
    source_name: str = ""
    target_name: str = ""
    source_path: str = ""
    target_path: str = ""
    conditions: list[RewriteConditionConfig] = Field(default_factory=list)


class GlobalRulesConfig(BaseModel):
    """llm.policies.transformations rows (ticket 124); semantic checks live in the codec.

    票 211 / 217 (ADR-067): the segment-level raw passthrough rides two top-level
    keys. They must exist on this strict model (extra="forbid") or a global save
    with a passthrough expression is rejected as an unknown field before the
    codec ever sees it; the response copy inherits them via
    StoredTransformationsConfig. Response-body raw passthrough is global-only.
    """

    model_config = ConfigDict(extra="forbid")

    request_headers: list[TransformRuleConfig] = Field(default_factory=list)
    request_body: list[TransformRuleConfig] = Field(default_factory=list)
    response_headers: list[TransformRuleConfig] = Field(default_factory=list)
    response_body: list[TransformRuleConfig] = Field(default_factory=list)
    #: Whole-segment transformation expressions; empty means not configured and
    #: the storage key is omitted (same convention as the param expressions and
    #: the upstream storage codec: old documents stay byte-identical after a
    #: read/write roundtrip — tickets 211 / 217 / 218).
    request_body_raw: str = Field(default="", exclude_if=lambda value: not value)
    response_body_raw: str = Field(default="", exclude_if=lambda value: not value)


class TransformationsConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    default_response_header_deletes: list[str] = Field(
        default_factory=lambda: ["server", "x-powered-by"]
    )
    protected_request_headers: list[str] = Field(default_factory=list)
    #: Global rewrite rows; None means "not configured" and renders nothing.
    global_rules: GlobalRulesConfig | None = None


#: agentgateway humantime subset shared with policies.timeout/health durations.
_DURATION_PATTERN = r"^[1-9][0-9]*(ms|s|m|h)$"


class RetryConfig(BaseModel):
    """ADR-024 route-level retry for the implicit LLM route (internal/llm:request).

    agentgateway 1.7 rejects retry inside llm.policies; the renderer emits it as
    a top-level policies[] entry. attempts counts retries after the first try
    (E16: attempts=2 => 3 total upstream attempts), and inter-group failover only
    materialises on the attempt AFTER the primary is marked unhealthy, so
    attempts >= 2 is required in practice.

    codes keeps admin tokens: single codes ("429") and inclusive ranges
    ("500-504"). The adapter expands them to AG's u16 list (E21); syntax and
    400-599 bounds are enforced by validate_gateway_ir so failures come back as
    line-level details.errors instead of a RequestValidationError.
    """

    model_config = ConfigDict(extra="forbid")

    attempts: int = Field(default=2, ge=1, le=10)
    codes: list[str] = Field(
        default_factory=lambda: ["502", "503", "504"], min_length=1, max_length=200
    )
    # 400-599 range is enforced by validate_gateway_ir (line-level details.errors);
    # a ValueError raised inside a pydantic validator is not JSON serialisable in
    # the RequestValidationError handler, so bounds stay in the domain layer.
    backoff: str = Field(default="200ms", pattern=_DURATION_PATTERN)
    precondition: str = ""
    condition: str = ""

    @field_validator("codes", mode="before")
    @classmethod
    def _normalize_retry_codes(cls, value: object) -> object:
        """Legacy int codes become tokens; trim/ignore empties without failing.

        Syntax errors stay in the domain layer so the admin gets line-level
        details.errors from the apply gate, not an opaque validation error.
        """
        if not isinstance(value, (list, tuple)):
            return value
        normalized: list[str] = []
        for item in value:
            token = str(item).strip()
            if token and token not in normalized:
                normalized.append(token)
        return normalized


class HealthConfig(BaseModel):
    """ADR-024 per-model health marks + eviction (llm.models[].health).

    E16/E17: the unhealthy expression alone leaves a 4xx primary in rotation;
    eviction.consecutive_failures is what lets the next priority layer take over.
    Validation pairs this block with 4xx retry codes.
    """

    model_config = ConfigDict(extra="forbid")

    unhealthy_expression: str = Field(min_length=1, max_length=512)
    consecutive_failures: int = Field(default=3, ge=1, le=100)
    duration: str = ""
    restore_health: int = Field(default=0, ge=0)


class PromptInjectionItemConfig(BaseModel):
    """One user-managed reminder: a free name, exactly one target role, and text."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^[0-9a-f]{4}$")
    name: str
    role: Literal["system", "developer", "user", "assistant"]
    text: str
    enabled: bool = True

    @field_validator("name")
    @classmethod
    def _clean_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("提示词名称不能为空（首尾空白会被清理）")
        if len(cleaned) > 120:
            raise ValueError("提示词名称不能超过 120 个字符")
        return cleaned

    @field_validator("text")
    @classmethod
    def _clean_text(cls, value: str) -> str:
        cleaned = normalize_reminder_text(value)
        if not cleaned:
            raise ValueError("提示词正文不能为空（首尾空白会被清理）")
        problem = reminder_text_problem(cleaned)
        if problem is not None:
            raise ValueError(problem)
        return cleaned


class PromptInjectionConfig(BaseModel):
    """User-named reminders appended to the first message of their chosen role.

    Empty lists are storage defaults and are omitted on write; reads expose
    {"items": []}. Order is the append order for reminders targeting one role.
    """

    model_config = ConfigDict(extra="forbid")

    items: list[PromptInjectionItemConfig] = Field(default_factory=list)

    @field_validator("items")
    @classmethod
    def _unique_ids(cls, value: list[PromptInjectionItemConfig]) -> list[PromptInjectionItemConfig]:
        seen: set[str] = set()
        for item in value:
            if item.id in seen:
                raise ValueError(
                    f"提示词注入 ID 重复：{item.id}（每条注入需有唯一 4 位小写十六进制 ID）"
                )
            seen.add(item.id)
        return value


class PolicyConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cors: CorsConfig = Field(default_factory=CorsConfig)
    api_key: ApiKeyConfig = Field(default_factory=ApiKeyConfig)
    local_rate_limit: LocalRateLimitConfig = Field(default_factory=LocalRateLimitConfig)
    timeout: TimeoutConfig = Field(default_factory=TimeoutConfig)
    transformations: TransformationsConfig = Field(default_factory=TransformationsConfig)
    retry: RetryConfig | None = None
    health: HealthConfig | None = None
    #: Empty item lists are omitted on disk; read responses still expose {"items": []}.
    prompt_injection: PromptInjectionConfig = Field(
        default_factory=PromptInjectionConfig,
        exclude_if=lambda value: not value.items,
    )


class PolicyConfigIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    config: PolicyConfig


class RegexRuleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pattern: str = ""
    builtin: str = ""


class GuardIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["regex", "webhook"] = "regex"
    action: str = "mask"
    rules: list[RegexRuleIn] = Field(default_factory=list)
    scope: list[str] = Field(default_factory=list)
    rejection_status: int = 0
    rejection_body: str = ""
    webhook_target: str = ""
    failure_mode: Literal["failClosed", "failOpen"] = "failClosed"


class GuardrailConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    streaming: Literal["Disabled", "Enabled"] = "Disabled"
    request: list[GuardIn] = Field(default_factory=list)
    response: list[GuardIn] = Field(default_factory=list)


class GuardrailConfigIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    config: GuardrailConfig


class GuardrailItemOut(BaseModel):
    key: str
    supported: bool
    since_version: str
    note: str
    verified: bool


class PolicyBundlePolicyIn(BaseModel):
    """One selected section of the atomic policy bundle: its document and expected version."""

    model_config = ConfigDict(extra="forbid")

    version: int = Field(ge=0)
    config: PolicyConfig


class PolicyBundleGuardrailIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: int = Field(ge=0)
    config: GuardrailConfig


class PolicyBundleIn(BaseModel):
    """PUT /api/v1/policy-bundle: dirty traffic-policy/guardrail sections only.

    Ticket 02: MCP is not a policy section. Any request that carries an `mcp`
    member (even null or an empty object) is rejected as a whole before the
    handler can check versions, validate or write any section.
    """

    model_config = ConfigDict(extra="forbid")

    policies: PolicyBundlePolicyIn | None = None
    guardrails: PolicyBundleGuardrailIn | None = None

    @model_validator(mode="before")
    @classmethod
    def _reject_retired_mcp(cls, data: object) -> object:
        if isinstance(data, dict) and "mcp" in data:
            raise ValueError(
                "策略批次已不再接受 MCP：旧 MCP 裸定义通道已退场，本请求整批拒绝，未保存任何分区"
            )
        return data


# ---------------------------------------------------------------- W4-H models.dev


class AdoptModelsDevResult(BaseModel):
    """One upstream model's 兑入 outcome.

    Per-key statuses: filled / skipped-manual / skipped-ambiguous / no-match.
    """

    id: str
    name: str
    matched: bool
    status: str
    provider: str = ""
    model: str = ""
    refreshed: bool = False
    results: dict[str, str] = Field(default_factory=dict)
    filled: list[str] = Field(default_factory=list)
    params_source: str = ""


class AdoptModelsDevBatchResult(BaseModel):
    """Batch (toolbar 同步) summary; `snapshot` carries refresh counts when the
    live fetch succeeded and {} when it degraded to the stored snapshot."""

    refreshed: bool
    snapshot: dict[str, int] = Field(default_factory=dict)
    total: int
    matched: int
    filled_models: int
    filled_keys: int
    no_match: int
    items: list[AdoptModelsDevResult]


class ModelsDevSnapshotStatus(BaseModel):
    """Stored models.dev snapshot summary (console「上次同步」)."""

    models: int
    providers: int
    fetched_at_ms: int


class ModelsDevCandidateOut(BaseModel):
    """One models.dev snapshot row as shown in the manual-binding picker."""

    provider: str
    model: str
    name: str = ""
    max_input_tokens: int = 0
    max_output_tokens: int = 0
    input_types: list[str] = Field(default_factory=list)
    output_types: list[str] = Field(default_factory=list)
    tool_call: bool = False
    reasoning: bool = False
    #: USD per 1M tokens as fixed-point DECIMAL text ("" = the row has no price).
    cost_input_usd: str = ""
    cost_output_usd: str = ""


class ModelsDevCandidatesOut(BaseModel):
    """Keyword search over the stored snapshot; empty query returns no rows."""

    items: list[ModelsDevCandidateOut] = Field(default_factory=list)
    total: int
    fetched_at_ms: int


class ModelsDevBindingIn(BaseModel):
    """Explicit (provider, model) binding chosen from ModelsDevCandidateOut."""

    model_config = ConfigDict(extra="forbid")

    provider: str = Field(min_length=1, max_length=64)
    model: str = Field(min_length=1, max_length=255)


class ModelsDevDraftIn(BaseModel):
    """Read-only drawer preview request: local draft binding state.

    Both empty = auto name matching (overrides the server row's binding); both
    non-empty = explicit stored-snapshot entry; one-sided answers 422.
    """

    model_config = ConfigDict(extra="forbid")

    provider: str = Field(default="", max_length=64)
    model: str = Field(default="", max_length=255)

    @model_validator(mode="after")
    def _paired_binding(self) -> ModelsDevDraftIn:
        if bool(self.provider) != bool(self.model):
            raise ValueError("provider 与 model 必须同时填写或同时留空")
        return self


class ModelsDevDraftOut(AdoptModelsDevResult):
    """Preview result: adopt outcome plus the draft row's parameters/costs/binding."""

    parameters: dict[str, Any]
    cost_input_per_1m: str | None = Field(json_schema_extra={"x-money-permission": "billing:cost"})
    cost_output_per_1m: str | None = Field(json_schema_extra={"x-money-permission": "billing:cost"})
    cache_read_per_1m: str | None = Field(json_schema_extra={"x-money-permission": "billing:cost"})
    cache_write_per_1m: str | None = Field(json_schema_extra={"x-money-permission": "billing:cost"})
    modelsdev_provider: str
    modelsdev_model: str


class MyModelParameters(BaseModel):
    """The canonical capability block (same shape as upstream models' parameters);
    no cost/markup key ever appears here (user-facing endpoint)."""

    max_input_tokens: int
    max_output_tokens: int
    reasoning_level: str
    # Ticket 18: declared reasoning levels + default level (空 = 未声明).
    reasoning_levels: list[str] = Field(default_factory=list)
    default_reasoning_level: str = ""
    input_types: list[str]
    output_types: list[str]
    tool_call: bool
    reasoning: bool
    attachment: bool
    structured_output: bool


class MyModelOut(BaseModel):
    """GET /api/v1/my/models item: one enabled public model's merged parameters."""

    name: str
    model_type: str
    parameters: MyModelParameters
    sources: list[str]


# ── 启动接口（W10 票 66 丙-3）─────────────────────────────────────────────
# 形状与四个既有读取一一对应，不引入新事实：user 与 GET /auth/me 同形、
# preferences 与 GET /auth/preferences 同形、gateway 与 GET /gateway/runtime
# 同形（配置判定在 gateway.config_state 里，跟右上角同一个字段来源）、
# backend.version 与系统状态页报的 CONTROL_PLANE_VERSION 同一个常量。


class BootstrapUserOut(BaseModel):
    """当前登录人与权限（登录即可读，权限由 RBAC 按角色展开）。"""

    id: str
    username: str
    name: str
    role: str
    status: str
    permissions: list[str]
    expires_at: str
    auth_disabled: bool


class BootstrapPreferencesOut(BaseModel):
    """个人偏好（票 63 起只剩主题）。"""

    theme: Theme


class BootstrapGatewayOut(BaseModel):
    """基座网关运行态与配置判定（票 55 / 票 60 的同一份 payload）。"""

    admin_enabled: bool
    online: bool
    version: str
    synchronized: bool
    last_error: str
    checked_at_ms: int
    checked_at: str
    config_state: Literal["ok", "abnormal", "unknown"]
    config_state_label: str
    last_apply_confirmed: bool | None
    last_attempt_push_at_ms: int
    last_attempt_push_at: str


class BootstrapConfigOut(BaseModel):
    """最新一条配置版本的编号与时间；没有 config:read 或还从未下发时是 null。"""

    latest_revision: ConfigRevisionOut | None


class BootstrapBackendOut(BaseModel):
    """用户平台自己的版本（系统状态页展示的同一个常量）。"""

    version: str


class BootstrapOut(BaseModel):
    """首屏一次性事实（W10 票 66）：壳层打开界面只发这一个请求。"""

    user: BootstrapUserOut
    preferences: BootstrapPreferencesOut
    gateway: BootstrapGatewayOut
    config: BootstrapConfigOut
    backend: BootstrapBackendOut
    #: 报表币种（W10 票 68）：全站金额符号只认这一个值，登录即可读。
    report_currency: str = "USD"


# ---------------------------------------------------------------- managed MCP (ticket 03)


class McpServiceDraftCreate(BaseModel):
    """Create a disabled draft from an approved source.

    Extra fields such as cmd/args/env/secrets are rejected (extra=forbid).
    """

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=128)
    description: str = Field(default="", max_length=1024)
    source_id: str = Field(min_length=1, max_length=128)
    source_version: str = Field(min_length=1, max_length=128)
    # Validated against the runtime source template in l05_service.mcp_services so
    # unknown/mistyped/missing parameter errors point at params.<key>.
    params: Any = Field(default_factory=dict)


class McpServiceDraftUpdate(BaseModel):
    """Version-protected partial edit of admin fields; desired_state is never accepted."""

    model_config = ConfigDict(extra="forbid")

    version: int = Field(ge=1)
    name: str | None = Field(default=None, min_length=1, max_length=128)
    description: str | None = Field(default=None, max_length=1024)
    source_id: str | None = Field(default=None, min_length=1, max_length=128)
    source_version: str | None = Field(default=None, min_length=1, max_length=128)
    params: Any = None


class McpSecretBindingChangeIn(BaseModel):
    """One explicit set/replace/revoke action for a template-declared secret slot.

    The value is intentionally unconstrained at the schema layer so validation
    errors are built by l05_service.mcp_services without ever echoing rejected
    input. Blank values are rejected there, never interpreted as a revoke.
    """

    model_config = ConfigDict(extra="forbid")

    slot_key: str = Field(min_length=1, max_length=128)
    action: McpSecretBindingAction
    value: Any = None
    expected_binding_version: int | None = Field(default=None, ge=1, strict=True)


class McpSecretBindingsUpdate(BaseModel):
    """Atomic batch of secret binding changes guarded by the draft version."""

    model_config = ConfigDict(extra="forbid")

    version: int = Field(ge=1, strict=True)
    changes: list[McpSecretBindingChangeIn] = Field(min_length=1, max_length=32)


class McpLifecycleActionIn(BaseModel):
    """Version-guarded enable/disable/cleanup/delete intent; never carries secrets."""

    model_config = ConfigDict(extra="forbid")

    version: int = Field(ge=1, strict=True)


class McpAudienceUpdateIn(BaseModel):
    """Version-guarded audience replacement for one service (ticket 07).

    ``restricted`` stores the union of ``role_keys`` and ``user_ids``; both empty
    grants nobody. ``all_active_users`` restores the default-open audience and
    clears the allowlists, so non-empty lists with that mode are rejected (422).
    Unknown/removed roles or users reject the whole request without partial writes.
    Duplicates are normalized by the domain service before storage. Never accepts
    desired_state, source, params, bindings or audience diagnostics here.
    """

    model_config = ConfigDict(extra="forbid")

    version: int = Field(ge=1, strict=True)
    mode: McpAudienceMode
    role_keys: list[str] = Field(default_factory=list, max_length=5000)
    user_ids: list[str] = Field(default_factory=list, max_length=5000)


class McpUseAuthorizationQueryIn(BaseModel):
    """Controlled-runtime live use-authorization query (ticket 06).

    The caller is authenticated only by the internal runtime service credential;
    the final user is always asserted explicitly here and is never inferred from
    a browser session or the service identity itself.
    """

    model_config = ConfigDict(extra="forbid")

    final_user_id: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.:-]+$")
    service_id: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.:-]+$")
    tool_name: str = Field(
        min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$"
    )
    correlation_id: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.:-]+$")
