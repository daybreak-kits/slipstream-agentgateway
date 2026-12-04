"""Frozen domain models (docs/archive/PLAN.md §8, terms per docs/GLOSSARY.md).

Storage shape lives in l04_repo; these dataclasses are the in-memory domain view.
No gateway-specific nouns (ADR-006): CEL compilation happens in l03_adapters.

Lead decisions round 2 + ADR-007/008/009/010/011: upstreams carry one encrypted
key each; client keys are hash+AES-GCM (no quota fields - balances are prepaid
micro-currency on the user); usage events mirror the AG request_logs columns (E6);
billing amounts are integer micro units with explicit currency and price version.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from enum import StrEnum


class ApiStyle(StrEnum):
    """Known upstream interface styles (docs/GLOSSARY.md §4); open set, new ones may appear.

    AUTO is input-only (ADR-023 #6): accepted on create/update requests and
    resolved to a concrete style by probing before anything is stored; the
    database never holds "auto" and renderers keep mapping concrete styles only.
    """

    OPENAI_CHAT = "openai_chat"
    OPENAI_RESPONSES = "openai_responses"
    ANTHROPIC_MESSAGES = "anthropic_messages"
    GEMINI = "gemini"
    AUTO = "auto"


class ModelType(StrEnum):
    """Model type is our classification, not upstream metadata (docs/GLOSSARY.md §4)."""

    CHAT = "chat"
    EMBEDDING = "embedding"
    RERANK = "rerank"
    IMAGE_GENERATION = "image_generation"
    AUDIO_TTS = "audio_tts"
    AUDIO_TRANSCRIPTION = "audio_transcription"
    VIDEO = "video"
    SYSTEMONE = "systemone"  # AG built-in protocol interface (ADR-023 #9, E14b)
    CUSTOM = "custom"  # operator-supplied path passthrough


@dataclass(frozen=True, slots=True)
class Upstream:
    id: str
    name: str
    base_url: str
    api_style: str
    alias: str = ""
    api_key_ciphertext: str = ""
    transforms_json: str = ""
    max_buffer_bytes: int = 2097152
    enabled: bool = True
    created_at_ms: int = 0


@dataclass(frozen=True, slots=True)
class UpstreamModel:
    """Prices live on the upstream model row (input/output/cache + markup), not here."""

    id: str
    upstream_id: str
    name: str
    model_type: str
    enabled: bool = True
    created_at_ms: int = 0


@dataclass(frozen=True, slots=True)
class PublicModel:
    """Alias layer only: never auto-exposed from upstream model names."""

    id: str
    name: str
    enabled: bool = True
    note: str = ""
    created_at_ms: int = 0


@dataclass(frozen=True, slots=True)
class ModelTarget:
    id: str
    public_model_id: str
    upstream_model_id: str
    priority: int
    enabled: bool = True
    created_at_ms: int = 0


@dataclass(frozen=True, slots=True)
class User:
    id: str
    name: str
    balance_micro: int = 0
    created_at_ms: int = 0


@dataclass(frozen=True, slots=True)
class ClientApiKey:
    """Hash-only for the data plane (ADR-008); status is active|disabled."""

    id: str
    user_id: str
    prefix: str
    key_hash: str
    key_enc: str = ""
    key_suffix: str = ""
    status: str = "active"
    created_at_ms: int = 0


@dataclass(frozen=True, slots=True)
class AvailabilityRule:
    """One unavailability measure over a scope (ADR-004: single table, two kinds)."""

    id: str
    kind: str
    scope: str
    scope_id: str
    recurrence: str | None = None
    expires_at_ms: int | None = None
    schedule_json: str | None = None
    note: str = ""
    created_at_ms: int = 0


@dataclass(frozen=True, slots=True)
class UsageAttemptFact:
    """One upstream try recovered from the AG 1.8 access log (upstreamCalls).

    OTLP client spans carry no model name (AG 1.7/1.8), so the access-log
    expression arrays are the authoritative source for which model each
    failover attempt sent. The fact is transport-neutral; adapters map their
    own arrays into it and ingestion fills request_attempts without inventing
    ordering or timing it does not have.
    """

    model: str = ""
    status_code: int | None = None
    target: str = ""
    error: str = ""


@dataclass(frozen=True, slots=True)
class UsageEvent:
    """One normalized request fact (ADR-029); append-only, idempotent by id.

    started_at + id form the incremental cursor; requested_model is the model
    the client asked for, public_model/upstream_model are the ledger's recorded
    routing facts. Everything wire-specific (attributes, column names, stream
    flags) is decoded by the adapter before it hands this object over; the
    system layer never re-parses data-plane attributes. raw_json rides along as
    an already-collected diagnostic attachment only.
    """

    event_id: str
    started_at_ms: int
    completed_at_ms: int = 0
    duration_ms: int = 0
    time_to_first_token_ms: int = 0
    http_status: int = 0
    requested_model: str = ""
    public_model: str = ""
    upstream_model: str = ""
    #: The model the request asked the upstream for (attribution ticket fills it).
    request_upstream_model: str = ""
    #: Upstream access-point name; the W2 event column is upstream_name.
    provider: str = ""
    api_key_id: str | None = None
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    error: str = ""
    #: AG rejected the request at client-key authentication, before routing.
    #: It is an auth fact for the dedicated audit view, never a billable usage row.
    is_auth_failure: bool = False
    source_addr: str = ""
    http_path: str = ""
    http_method: str = ""
    user_agent_name: str = ""
    has_payload: bool = False
    raw_json: str = ""
    # Adapter-verdicted streaming: True/False when a wire flag decided, None when
    # no explicit signal exists (the system then falls back to its TTFT rule).
    is_stream: bool | None = None
    # Cross-log/attempt-chain join key, normalized by the adapter (ADR-028).
    correlation_key: str = ""
    #: Per-attempt facts carried by the same row (AG 1.8 access log); empty on
    #: 1.7 rows and on rows produced without the access log.
    attempt_facts: tuple[UsageAttemptFact, ...] = ()


@dataclass(frozen=True, slots=True)
class RequestAttempt:
    """One upstream attempt of a client request, normalized by an adapter (ADR-028).

    This is the product fact the console needs for a routing chain: which upstream
    was tried, with which model, what came back, how long it took, and whether the
    attempt failed. It deliberately contains no transport/observability concepts
    (no trace/span/parent/attributes): OTLP is an agentgateway implementation
    detail, not part of the system contract.

    correlation_key joins to the request log (AG fills request_logs.trace_id);
    attempt_no is 1-based in execution order; upstream_ref is an adapter-stable
    reference the control plane resolves to a display name when possible.
    """

    correlation_key: str
    attempt_no: int
    upstream_ref: str = ""
    model: str = ""
    status_code: int | None = None
    error_type: str = ""
    error_message: str = ""
    started_at_ms: int = 0
    duration_ms: int = 0
    outcome: str = ""
    adapter_id: str = ""


#: Adapter -> control-plane hand-off for normalized attempts. Returns rows stored.
AttemptSink = Callable[[Sequence[RequestAttempt]], int]


@dataclass(frozen=True, slots=True)
class RuntimeInfo:
    """One read-only snapshot of the data plane's own runtime state (W10 票 55).

    The system layer only reads these facts; nothing here is a wire format.
    ``available`` is False when the gateway's management interface is switched
    off (or the driver offers no probe at all), and the console must render that
    as 无法确认 rather than 离线. ``online`` False with ``available`` True means the
    interface is configured but the last probe did not answer.
    """

    available: bool = False
    online: bool = False
    version: str = ""
    synchronized: bool = False
    last_error: str = ""
    checked_at_ms: int = 0

    @classmethod
    def unavailable(cls) -> RuntimeInfo:
        """The SPI default: 无法确认（管理接口关掉，或驱动不提供探测）。"""
        return cls()


@dataclass(frozen=True, slots=True)
class LedgerEntry:
    """One balance delta (charge|topup|refund|adjust) with the post-entry balance."""

    id: str
    user_id: str
    kind: str
    delta_micro: int
    balance_after_micro: int
    currency: str = "USD"
    ref_type: str = ""
    ref_id: str | None = None
    note: str = ""
    created_by: str = ""
    created_at_ms: int = 0
