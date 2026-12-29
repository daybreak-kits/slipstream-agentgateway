"""Response models for the meta domain: settings, addresses, fx, system state.

Shapes here mirror what routers_meta / routers_health / routers_log_payload
actually return; the services build the dicts, these models only put the fields
into the OpenAPI contract the console is generated from. Validation is a wire
concern only: no behaviour lives here.

Two shapes stay open on purpose: the editable settings are described by
GET /api/v1/settings/schema at runtime rather than by this module, and the
per-check detail of the daily self-check is not part of the stable wire (see
SystemCheckOut).
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from l05_service.gateway_addresses import AddressSource
from l06_api.schemas import BootstrapGatewayOut

# ---------------------------------------------------------------------------
# GET/PUT /api/v1/settings


class SettingItemOut(BaseModel):
    """One editable setting as GET /api/v1/settings renders it.

    The key list is the fixed table in l05_service.settings_schema, but the wire
    row is always these four fields; the schema endpoint describes ranges/options.
    """

    key: str
    value: str
    label: str
    #: ISO timestamp, or "" when the key still holds its schema default.
    updated_at: str


class SettingsVersionsOut(BaseModel):
    """One optimistic-lock version per live settings section (甲-3; MCP retired ticket 02)."""

    ops: int
    policy: int
    guardrail: int


class OpsVersionOut(BaseModel):
    """The ops segment alone: the only lock the address and fx pages submit."""

    ops: int


class SettingsOut(BaseModel):
    """GET /api/v1/settings: every editable key plus the section versions."""

    items: list[SettingItemOut]
    versions: SettingsVersionsOut
    updated_at_ms: int


class SettingsSavedOut(SettingsOut):
    """PUT /api/v1/settings: the GET shape plus the values this call accepted."""

    values: dict[str, str]


# ---------------------------------------------------------------------------
# GET /api/v1/settings/addresses


class AddressItemOut(BaseModel):
    """One gateway address in the operator snapshot (value/effective/source)."""

    key: str
    label: str
    value: str
    effective: str
    source: AddressSource


class SettingsAddressesOut(BaseModel):
    """Read-only snapshot of the three address bases.

    The management bind address is a deployment fact and never appears here; an
    unset public address keeps `effective` empty with source "browser".
    """

    items: list[AddressItemOut]
    versions: OpsVersionOut
    updated_at_ms: int


# ---------------------------------------------------------------------------
# GET/PUT /api/v1/settings/fx and POST /api/v1/settings/fx/sync


class FxRateOut(BaseModel):
    """One stored fx quote: micro-USD for one unit of the currency."""

    currency: str
    rate_micro: int
    as_of_ms: int
    source: str


class FxSyncResultOut(BaseModel):
    """One fx pass (l05_service.fx_sync.sync_rates), as last_sync and as result.

    A pass that never ran is null on the payload; a failed pass keeps the same
    facts plus `error` and no `detail`, hence the two defaults.
    """

    mode: str
    ok: bool
    skipped: bool
    updated: list[str] = Field(default_factory=list)
    missing: list[str] = Field(default_factory=list)
    failed: list[str] = Field(default_factory=list)
    detail: str = ""
    error: str = ""
    checked_at_ms: int


class JobRunOut(BaseModel):
    """One pass of a background job (the runner's ring and 立即同步 share it).

    The runner writes no `error` on success and never writes `manual`; an
    operator-triggered sync writes both, so the two fields default instead of
    being required.
    """

    started_at_ms: int
    finished_at_ms: int
    duration_ms: int
    ok: bool
    skipped: bool
    summary: str
    error: str = ""
    manual: bool = False


class JobOut(BaseModel):
    """Scheduling facts for one background job; a job that never ran is zeros."""

    job: str
    label: str
    last_run_at_ms: int
    last_run_at: str
    last_status: str
    consecutive_failures: int
    next_run_at_ms: int
    next_run_at: str
    recent_runs: list[JobRunOut] = Field(default_factory=list)


class FxSettingsOut(BaseModel):
    """GET /api/v1/settings/fx: rate table, its four source settings, last pass."""

    report_currency: str
    base_currency: str
    rates: list[FxRateOut] = Field(default_factory=list)
    values: dict[str, str] = Field(default_factory=dict)
    versions: OpsVersionOut
    updated_at_ms: int
    last_sync: FxSyncResultOut | None = None
    job: JobOut


class FxSettingsSavedOut(FxSettingsOut):
    """PUT /api/v1/settings/fx: the section shape plus what this save applied."""

    values_saved: dict[str, str]
    rates_saved: list[str]
    operator: str


class FxSyncOut(FxSettingsOut):
    """POST /api/v1/settings/fx/sync: a failure is reported, not raised.

    `ok` is always present; `result` only on success and `error` only on failure,
    so the unused one is null/empty rather than absent.
    """

    ok: bool
    error: str = ""
    result: FxSyncResultOut | None = None
    run: JobRunOut
    operator: str


# ---------------------------------------------------------------------------
# GET /api/v1/system-status and GET /api/v1/gateway/runtime


class SystemCheckOut(BaseModel):
    """One daily self-check result (config hash, versions, attribution, prices).

    `status` is ok|unknown|mismatch. The two mismatch checks also attach
    `groups`/`models` detail lists, which are kept as unknown keys instead of
    being promoted into the contract: only the detail line is rendered.
    """

    model_config = ConfigDict(extra="allow")

    status: str
    expected: str | int | None = None
    actual: str | int | None = None
    detail: str = ""


class SystemNoticeOut(BaseModel):
    """A problem the notification center shows (one per active mismatch)."""

    check: str
    title: str
    detail: str
    notified_at_ms: int
    notified_at: str


class StartupCheckOut(BaseModel):
    """One startup check fact (W4 contract: necessary refuses, degraded warns)."""

    key: str
    label: str
    ok: bool
    detail: str = ""


class StartupOut(BaseModel):
    """The composition root's startup report; null when the app was built bare.

    `necessary_ok` condenses "every necessary item passed" for the console badge.
    """

    refused: bool
    necessary: list[StartupCheckOut] = Field(default_factory=list)
    degraded: list[StartupCheckOut] = Field(default_factory=list)
    necessary_ok: bool


class UsagePullOut(BaseModel):
    """The usage-log pull watermark and interval the logs page renders."""

    last_success_at_ms: int
    last_success_at: str
    last_status: str
    last_run_at_ms: int
    last_run_at: str
    interval_seconds: float
    next_run_at_ms: int
    next_run_at: str


class SystemStatusOut(BaseModel):
    """GET /api/v1/system-status: the notification center's single poll target.

    W6 ticket 08 started with checked_at/backend_version/checks/notices; W10
    tickets 55/58 added runtime/startup/jobs/usage_pull additively. The embedded
    runtime block is the same wire shape as the gateway runtime endpoint, so it
    reuses that model instead of restating its fields.
    """

    checked_at: str
    backend_version: str
    checks: dict[str, SystemCheckOut] = Field(default_factory=dict)
    notices: list[SystemNoticeOut] = Field(default_factory=list)
    runtime: BootstrapGatewayOut
    startup: StartupOut | None = None
    jobs: list[JobOut] = Field(default_factory=list)
    usage_pull: UsagePullOut


class GatewayRuntimeOut(BootstrapGatewayOut):
    """GET /api/v1/gateway/runtime: the shared probe block plus deployment facts.

    `adapter` and `ir_version` moved here from the anonymous /api/v1/health
    response (W7 乙-1, field names unchanged). `data_plane_port` is still owned by
    the adapter client contract (ADR-029); it appears in the wire shape because
    the console renders it, not because the system layer decides its value.
    """

    adapter: str
    ir_version: str
    data_plane_port: int


# ---------------------------------------------------------------------------
# GET /api/v1/connection, GET /api/v1/health, GET /api/v1/logs/{id}/payload


class ConnectionOut(BaseModel):
    """GET /api/v1/connection: the base URL users dial plus adapter endpoints.

    `base_url` "" means unconfigured (the browser falls back to its own host and
    the adapter's default port); endpoints and the default port are contract
    facts owned by the adapter.
    """

    base_url: str
    configured: bool
    default_port: int
    endpoints: list[str] = Field(default_factory=list)
    updated_at: str
    editable: bool


class HealthOut(BaseModel):
    """GET /api/v1/health: the only unauthenticated route, one status word."""

    status: Literal["ok"]


class LogPayloadOut(BaseModel):
    """GET /api/v1/logs/{event_id}/payload: the stored bodies as JSON text.

    The bodies themselves are arbitrary JSON, but the wire always carries them as
    two strings (adapter SPI LogPayload); a dict[str, Any] here would hide the
    field names the console reads in the event detail panel.
    """

    event_id: str
    request_prompt_json: str
    response_completion_json: str
