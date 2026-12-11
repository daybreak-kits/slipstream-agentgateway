"""DataPlaneAdapter SPI (docs/SYSTEM-BOUNDARY.md, docs/contracts/adapter-spi.md).

Upper layers (l05_service/l06_api/l07_jobs) program against this Protocol only;
concrete drivers (mock, fake, agentgateway) register themselves in
l03_adapters.registry. The standard ports added in W6 ticket 01 keep every
data-plane-specific fact behind the adapter boundary: log payload reads, log
retention, transform compile previews, transform sample replay, credential
materialization, the client contract and capability copy. AttemptSink and the
telemetry lifecycle are part of this same contract (ADR-028/ADR-029). W10 ticket
55 adds the optional runtime probe as its own protocol: a driver may answer
"无法确认" by simply not defining the method.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any, Protocol, runtime_checkable

from l02_domain.ir import IR_VERSION, GatewayIR, TransformsSpec
from l02_domain.models import AttemptSink, RequestAttempt, RuntimeInfo
from l02_domain.validation import ValidationResult

# Re-exported: the result type is gateway-agnostic, so it lives in l02 (l02 may
# not import l03). Drivers and tests keep importing it from here.
__all__ = [
    "AdapterInfo",
    "ApplyResult",
    "Artifact",
    "AttemptSink",
    "Capability",
    "ClientContract",
    "ClientEndpoint",
    "ConfigTextAccess",
    "CredentialFile",
    "DataPlaneAdapter",
    "DataPlaneStatus",
    "HealthSnapshot",
    "LogPayload",
    "MaterializationResult",
    "RequestAttempt",
    "RuntimeInfo",
    "RuntimeProbe",
    "TelemetryHandle",
    "TransformPreview",
    "TransformSampleResult",
    "UsageCursor",
    "UsagePage",
    "ValidationResult",
    "AddressProbeResult",
    "AddressProbe",
    "address_probe",
    "current_config_text",
    "make_artifact",
    "normalize_config",
    "probe_runtime",
]


@dataclass(frozen=True, slots=True)
class Capability:
    """Declarative capability entry; unverified capabilities must render as greyed out."""

    key: str
    supported: bool
    since_version: str
    note: str = ""
    verified: bool = False


@dataclass(frozen=True, slots=True)
class AdapterInfo:
    adapter_id: str
    version: str
    ir_versions: tuple[str, ...] = (IR_VERSION,)
    capabilities: tuple[Capability, ...] = ()


@dataclass(frozen=True, slots=True)
class Artifact:
    """Rendered configuration payload plus its content hash (sha256 hex of `content`)."""

    content: str
    hash: str
    media_type: str = "application/yaml"
    encoding: str = "utf-8"
    revision: str = ""


@dataclass(frozen=True, slots=True)
class ApplyResult:
    ok: bool
    applied_hash: str | None = None
    message: str = ""
    rolled_back: bool = False
    revision_id: str | None = None
    # Ticket 08: displayable binary/validation errors (APPLY_FAILED details), the
    # real on-disk sha256 recorded after apply, and the recorded gate note (a
    # skipped --validate-only is never silent).
    errors: tuple[str, ...] = ()
    file_hash: str | None = None
    validation_note: str = ""
    #: 二进制门在写盘前拒绝了候选：什么都没写，旧配置继续服务。这类失败按
    #: 「保存被拒」处理（不记失败版本、不把配置状态打成异常），区别于写盘失败。
    rejected: bool = False


@dataclass(frozen=True, slots=True)
class DataPlaneStatus:
    config_hash: str | None
    process_version: str = "unknown"
    listening: bool = False
    detail: str = ""
    #: W10 ticket 56: the artifact hash the adapter recorded for the serving
    #: configuration (its durable apply marker). Empty when the adapter keeps no
    #: such record; the startup consistency check only compares it when set.
    applied_hash: str = ""
    #: Whether the configuration file is present on disk. The startup
    #: consistency check repairs a missing file even when a marker survives.
    config_present: bool = True


@dataclass(frozen=True, slots=True)
class UsageCursor:
    """Opaque position inside the data plane's append-only usage log."""

    value: str


@dataclass(frozen=True, slots=True)
class UsagePage:
    events: tuple[Any, ...] = ()
    next_cursor: UsageCursor | None = None


@dataclass(frozen=True, slots=True)
class HealthSnapshot:
    healthy: bool
    detail: str = ""
    checked_at_ms: int = 0


@dataclass(frozen=True, slots=True)
class AddressProbeResult:
    """One read-only address probe verdict (W10 ticket 65).

    The adapter owns the concrete endpoint it appends; the system layer only
    renders these neutral facts. A non-2xx answer with a JSON body is still a
    reachable endpoint (the gateway answered), so ok means "the endpoint spoke
    JSON", never "the model call would succeed".
    """

    probe_url: str
    http_status: int | None
    content_type: str
    is_json: bool
    ok: bool
    message: str
    elapsed_ms: int

    @classmethod
    def unavailable(cls, message: str) -> AddressProbeResult:
        """A probe that could not run at all (no driver support, empty base)."""
        return cls(
            probe_url="",
            http_status=None,
            content_type="",
            is_json=False,
            ok=False,
            message=message,
            elapsed_ms=0,
        )


# ---------------------------------------------------------------------------
# W6 ticket 01: the six standard ports. The shapes below are deliberately
# data-plane neutral; concrete wire formats never appear in a system contract.


@dataclass(frozen=True, slots=True)
class LogPayload:
    """Stored request/response bodies for one usage-event id (adapter-owned store)."""

    event_id: str
    request_prompt_json: str = ""
    response_completion_json: str = ""

    def as_dict(self) -> dict[str, str]:
        """The wire shape the existing logs-payload API exposes."""
        return {
            "event_id": self.event_id,
            "request_prompt_json": self.request_prompt_json,
            "response_completion_json": self.response_completion_json,
        }


@dataclass(frozen=True, slots=True)
class TransformPreview:
    """A compiled transform preview; `after` stays adapter-shaped but JSON-safe."""

    after: dict[str, Any] = field(default_factory=dict)
    skipped: tuple[str, ...] = ()
    notes: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class TransformSampleResult:
    """A read-only sample replay; the neutral before/after snapshots plus field diffs."""

    before: dict[str, Any] = field(default_factory=dict)
    after: dict[str, Any] = field(default_factory=dict)
    diff: tuple[dict[str, Any], ...] = ()


@dataclass(frozen=True, slots=True)
class CredentialFile:
    """One credential the adapter may materialize into its own managed location.

    `ref` is the neutral domain reference (e.g. provider/key sequence); `path`
    is an adapter-owned destination hint and empty means "adapter chooses".
    Plaintext is handed to the adapter only at this boundary and is never
    persisted by the system layer.
    """

    ref: str
    plaintext: str = ""
    path: str = ""


@dataclass(frozen=True, slots=True)
class MaterializationResult:
    """Audit of one credential materialize/prune pass (dry-run friendly)."""

    dry_run: bool = False
    written: tuple[str, ...] = ()
    stale: tuple[str, ...] = ()
    deleted: tuple[str, ...] = ()
    failed: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class ClientEndpoint:
    """One endpoint a system client may call; purpose is a neutral capability key."""

    path: str
    methods: tuple[str, ...] = ("POST",)
    purpose: str = ""


@dataclass(frozen=True, slots=True)
class ClientContract:
    """The adapter-owned client-side facts for connection/health/playground."""

    default_port: int = 0
    scheme: str = "http"
    base_url_hint: str = ""
    endpoints: tuple[ClientEndpoint, ...] = ()
    health_path: str = ""

    def endpoint_paths(self) -> tuple[str, ...]:
        return tuple(endpoint.path for endpoint in self.endpoints)

    def endpoint_for(self, purpose: str) -> ClientEndpoint | None:
        """First endpoint declared for one neutral purpose key (None when absent)."""
        for endpoint in self.endpoints:
            if endpoint.purpose == purpose:
                return endpoint
        return None

    def base_url(self) -> str:
        """The client-callable data-plane root.

        Adapters that do not share the control-plane host set ``base_url_hint``;
        the co-location default keeps system code from building addresses.
        """
        if self.base_url_hint:
            return self.base_url_hint.rstrip("/")
        return f"{self.scheme}://127.0.0.1:{self.default_port}"

    def health_fields(self) -> dict[str, int]:
        """Legacy /api/v1/health wire fields sourced from this contract.

        The ``data_plane_port`` key predates ADR-029 and the console renders it,
        so the wire shape stays byte-stable while the value moves to the adapter;
        the key is owned here at the adapter boundary, not in a system router.
        """
        return {"data_plane_port": self.default_port}


@runtime_checkable
class TelemetryHandle(Protocol):
    """Lifecycle handle returned by an adapter telemetry attachment."""

    def stop(self) -> None: ...


@runtime_checkable
class DataPlaneAdapter(Protocol):
    """The eight business methods plus the standard ports and telemetry lifecycle."""

    def describe(self) -> AdapterInfo: ...

    def validate(self, ir: GatewayIR) -> ValidationResult: ...

    def render(self, ir: GatewayIR) -> Artifact: ...

    def apply(self, artifact: Artifact) -> ApplyResult: ...

    def status(self) -> DataPlaneStatus: ...

    def usage(self, cursor: UsageCursor | None) -> UsagePage: ...

    def health(self) -> HealthSnapshot: ...

    def rollback(self, revision_id: str) -> ApplyResult: ...

    # --- W6 ticket 01 ports -------------------------------------------------

    def read_log_payload(self, event_id: str) -> LogPayload | None:
        """Read one stored request payload; None when the adapter has none."""
        ...

    def prune_logs(self, retention_days: int) -> dict[str, int]:
        """Apply the adapter-owned log retention pass; returns per-table counts."""
        ...

    def preview_transforms(self, spec: TransformsSpec) -> TransformPreview:
        """Compile a transform spec inside the adapter; no data plane write."""
        ...

    def replay_transform_sample(
        self,
        spec: TransformsSpec,
        *,
        request: dict[str, Any] | None = None,
        response: dict[str, Any] | None = None,
    ) -> TransformSampleResult:
        """Replay a transform spec against pasted samples; read-only, no upstream call.

        The replay semantics are adapter-owned (they mirror the compiled behavior
        documented in docs/contracts/transforms-compiler.md); the system layer sees
        only the neutral before/after snapshots and field diffs.
        """
        ...

    def materialize_credentials(
        self,
        files: Sequence[CredentialFile],
        *,
        dry_run: bool = False,
        prune: bool = True,
        prune_only: bool = False,
    ) -> MaterializationResult:
        """Write/prune adapter-managed credential files; system keeps metadata only.

        Three pass shapes: the default writes the whitelist and prunes managed
        files outside it; ``prune=False`` writes only, so a rollout can
        materialize the credentials the candidate config references before its
        apply gate runs; ``prune_only=True`` runs the whitelist cleanup WITHOUT
        writing any file -- the bytes are already on disk from the write phase,
        so the post-apply cleanup must not rewrite them (W6 review P2-1).
        prune_only implies pruning.
        """
        ...

    def client_contract(self) -> ClientContract:
        """Endpoint/port facts connection, health and playground must not hardcode."""
        ...

    def capability_note(self, key: str) -> str:
        """Adapter-provided copy for one neutral capability key ('' when unknown)."""
        ...

    def start_telemetry(self, app: Any, sink: AttemptSink) -> TelemetryHandle | None:
        """Attach the adapter-owned telemetry intake; returns a stoppable handle."""
        ...

    def stop_telemetry(self, handle: TelemetryHandle | None) -> None:
        """Release one telemetry handle (idempotent; None is a no-op)."""
        ...


@runtime_checkable
class RuntimeProbe(Protocol):
    """Optional read-only probe of the data plane's own runtime state (票 55).

    Deliberately a separate protocol: a driver without a management interface
    (fake/mock drivers, hosts that keep the admin API off) simply does not define
    the method, so it stays a DataPlaneAdapter and ``probe_runtime`` answers
    无法确认. Adding a required method to DataPlaneAdapter would have forced every
    test double to grow one (ADR-038: the confirmation is best-effort).
    """

    def probe_runtime(self, admin_base_url: str) -> RuntimeInfo: ...


@runtime_checkable
class AddressProbe(Protocol):
    """Optional read-only connectivity probe for one operator-declared address.

    W10 ticket 65: the driver maps a neutral purpose (models.list /
    admin.runtime) to the endpoint it declares, dials it once and reports
    whether the answer was JSON. A driver without this port simply gets the
    unavailable result, mirroring RuntimeProbe.
    """

    def probe_address(self, purpose: str, base_url: str) -> AddressProbeResult: ...


@runtime_checkable
class ConfigTextAccess(Protocol):
    """Optional driver-owned access to the config text (票 57).

    Same pattern as RuntimeProbe: the content comparison and the text-diff
    endpoint need the driver's own idea of what a config file is -- which
    bytes are the gateway's own state rather than operator content, and where
    the serving file lives. A driver without a text file (fake/mock, an
    embedded adapter) simply does not define the methods, and the system layer
    falls back to raw text / "无法取到当前运行版本".
    """

    def normalize_config(self, content: str) -> str:
        """The comparable content of one config text (driver state stripped)."""
        ...

    def current_config_text(self) -> str | None:
        """Normalized text of the configuration the data plane serves now."""
        ...


@runtime_checkable
class PrivateStateAccess(Protocol):
    """Optional driver-owned tightening of private state (W7 票 74).

    Same pattern as RuntimeProbe/ConfigTextAccess: a driver that materializes no
    private files (fake/mock) simply does not define the method, and the startup
    report omits that item. POSIX tightens to owner-only modes; Windows has no
    chmod semantics -- the equivalent there is a directory ACL, which the driver
    does not emulate (see docs/contracts/adapter-spi.md).
    """

    def ensure_private_state(self) -> tuple[str, ...]:
        """Tighten once; returns warning lines for paths that could not be tightened."""
        ...


def normalize_config(adapter: Any, content: str) -> str:
    """Default-normalize one config text for any adapter (票 57).

    Content equality decides whether a save archives a new revision; a driver
    that rewrites its own state into the file overrides this so that state
    never counts as an operator change.
    """
    normalize = getattr(adapter, "normalize_config", None)
    if not callable(normalize):
        return content
    normalized: str = normalize(content)
    return normalized


def current_config_text(adapter: Any) -> str | None:
    """Normalized text of the serving config, or None when the driver has none."""
    read = getattr(adapter, "current_config_text", None)
    if not callable(read):
        return None
    text: str | None = read()
    return text


def probe_runtime(adapter: Any, admin_base_url: str) -> RuntimeInfo:
    """Default implementation of the runtime probe for any adapter (票 55).

    This is the "无法确认" default the ticket asks for: drivers with a real
    management interface override it (AgentgatewayAdapter does), everything else
    keeps answering 无法确认 without changing its class. The caller supplies the
    resolved management base URL (W10 ticket 01); an empty base means disabled.
    """
    probe = getattr(adapter, "probe_runtime", None)
    if not callable(probe):
        return RuntimeInfo.unavailable()
    info: RuntimeInfo = probe(admin_base_url)
    return info


def address_probe(adapter: Any, purpose: str, base_url: str) -> AddressProbeResult:
    """Default implementation of the address probe for any adapter (W10 票 65).

    The caller has already validated the base; the driver only appends the
    endpoint it owns. Drivers without the optional port answer unavailable
    instead of forcing every test double to grow one.
    """
    probe = getattr(adapter, "probe_address", None)
    if not callable(probe):
        return AddressProbeResult.unavailable("当前适配器不支持地址探测")
    result: AddressProbeResult = probe(purpose, base_url)
    return result


def make_artifact(
    content: str, *, media_type: str = "application/yaml", revision: str = ""
) -> Artifact:
    """Build an Artifact, computing the sha256 hash drivers must report back on status."""
    import hashlib

    digest = hashlib.sha256(content.encode("utf-8")).hexdigest()
    return Artifact(content=content, hash=digest, media_type=media_type, revision=revision)
