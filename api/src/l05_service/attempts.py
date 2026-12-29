"""Request-attempt ingestion, query and retention (ADR-028, W5-W1.7).

The control plane stores normalized upstream attempts, not OTel spans. Adapters
collect their own telemetry (agentgateway uses OTLP internally) and hand the
layer-neutral RequestAttempt facts to this service through an AttemptSink. That
keeps the database and API independent of whatever transport a future adapter
(LiteLLM, in-house) uses.

Attempts are keyed by (correlation_key, attempt_no) so an exporter retry is
idempotent. correlation_key is the request-log join key (AG fills
request_logs.trace_id). Retention deletes only request_attempts rows; request
logs, usage events and the ledger are never touched here.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any, cast
from urllib.parse import urlsplit

from sqlalchemy import CursorResult, delete, or_, select
from sqlalchemy.orm import Session, sessionmaker

from l01_core.timeutil import now_ms
from l02_domain.models import AttemptSink, RequestAttempt, UsageAttemptFact, UsageEvent
from l04_repo.orm import GatewayUsageEventORM, RequestAttemptORM, UpstreamORM
from l05_service.log_result import attempt_failed

_DAY_MS = 86_400_000


def _row_values(attempt: RequestAttempt, recorded_at_ms: int) -> dict[str, Any]:
    return {
        "correlation_key": attempt.correlation_key,
        "attempt_no": int(attempt.attempt_no),
        "upstream_ref": attempt.upstream_ref,
        "model": attempt.model,
        "status_code": attempt.status_code,
        "error_type": attempt.error_type,
        "error_message": attempt.error_message,
        "started_at_ms": int(attempt.started_at_ms),
        "duration_ms": int(attempt.duration_ms),
        "outcome": attempt.outcome,
        "adapter_id": attempt.adapter_id,
        "recorded_at_ms": recorded_at_ms,
    }


def _insert_attempts_if_absent(session: Session, rows: list[dict[str, Any]]) -> bool:
    """原子 INSERT … ON CONFLICT DO NOTHING；返回当前方言是否支持。

    不能先 session.get 再 add：OTLP 导出与 access-log 补链并发时两边都可能先读到空，
    后提交的一方随后在 flush 撞唯一键，整批用量回放被迫回滚。让数据库裁决冲突，
    赢家提交后输家再读出该行按既有优先级合并事实。
    """
    dialect = session.get_bind().dialect.name
    columns = ["correlation_key", "attempt_no"]
    if dialect == "postgresql":
        from sqlalchemy.dialects.postgresql import insert as dialect_insert
    elif dialect == "sqlite":
        from sqlalchemy.dialects.sqlite import insert as dialect_insert
    else:
        return False
    statement = dialect_insert(RequestAttemptORM).values(rows)
    session.execute(statement.on_conflict_do_nothing(index_elements=columns))
    return True


def record_attempts(session: Session, attempts: Iterable[RequestAttempt]) -> int:
    """Upsert normalized attempts; returns how many rows were written.

    The adapter owns ordering and correlation. A repeated export updates the same
    (correlation_key, attempt_no) row rather than duplicating the chain; the
    caller commits once per export. Empty correlation keys and non-positive
    attempt numbers are skipped as malformed adapter output.
    """
    prepared: list[dict[str, Any]] = []
    for attempt in attempts:
        if not attempt.correlation_key or attempt.attempt_no < 1:
            continue
        prepared.append(_row_values(attempt, 0))
    if not prepared:
        return 0
    stamp = now_ms()
    for row in prepared:
        row["recorded_at_ms"] = stamp
    _insert_attempts_if_absent(session, prepared)
    for row in prepared:
        existing = session.get(
            RequestAttemptORM,
            (row["correlation_key"], row["attempt_no"]),
            populate_existing=True,
        )
        if existing is None:
            session.add(RequestAttemptORM(**row))
        else:
            for key, value in row.items():
                # OTLP and the access-log enrichment can arrive in either order.
                # A later export must not erase a model/status/error/upstream
                # fact the other source already established, and a raw OTLP
                # path must not replace a resolved access point.
                if key in _FACT_FIELDS and not value:
                    continue
                # OTLP cannot classify a transport failure (no status, no error
                # text on the client span) and emits "unknown". Do not let that
                # later export downgrade a terminal outcome the access log
                # already established.
                if (
                    key == "outcome"
                    and existing.outcome in ("success", "error")
                    and value == "unknown"
                ):
                    continue
                if (
                    key == "upstream_ref"
                    and existing.upstream_ref
                    and not existing.upstream_ref.startswith("/")
                    and str(value).startswith("/")
                ):
                    continue
                setattr(existing, key, value)
    session.flush()
    return len(prepared)


#: Fields where an empty later value is absence of a fact, never a correction.
_FACT_FIELDS = frozenset(
    {
        "model",
        "status_code",
        "error_type",
        "error_message",
        "upstream_ref",
        "outcome",
        "started_at_ms",
        "duration_ms",
    }
)


def _target_host(value: str) -> str:
    """Normalize an access-log target ("host:port" or a URL) to host:port."""
    text = (value or "").strip()
    if not text:
        return ""
    parsed = urlsplit(text if "://" in text else "//" + text)
    return (parsed.netloc or parsed.path).lower().rstrip("/")


def _target_upstreams(session: Session) -> dict[str, str]:
    """Map each configured upstream's base_url netloc to its logical id.

    AG's access-log target always carries an explicit port, while a base_url may
    omit the scheme default; both spellings resolve to the same upstream.
    """
    mapping: dict[str, str] = {}
    for upstream in session.scalars(select(UpstreamORM)).all():
        host = _target_host(upstream.base_url)
        if host:
            mapping[host] = upstream.id
        parsed = urlsplit(upstream.base_url)
        if parsed.hostname and parsed.port is None:
            default_port = 443 if parsed.scheme == "https" else 80
            mapping.setdefault(f"{parsed.hostname.lower()}:{default_port}", upstream.id)
    return mapping


def _apply_fact(
    row: RequestAttemptORM,
    fact: UsageAttemptFact,
    target_upstreams: dict[str, str],
    request_started_ms: int,
) -> None:
    """Merge one access-log fact into an attempt row without wiping OTLP timing."""
    if fact.model:
        row.model = fact.model
    if fact.status_code is not None:
        row.status_code = fact.status_code
        row.outcome = "success" if 200 <= fact.status_code < 400 else "error"
    if fact.error:
        row.error_message = fact.error
        # A transport failure (DNS, connection refused) has no HTTP status, so
        # the status branch above cannot classify it; the error array is the
        # only evidence. Never leave the attempt looking "unknown" when the
        # gateway explicitly recorded a failed upstream call.
        if fact.status_code is None:
            row.outcome = "error"
        if not row.error_type:
            row.error_type = "upstream"
    host = _target_host(fact.target)
    mapped = target_upstreams.get(host) if host else None
    if mapped:
        current = row.upstream_ref or ""
        current_base = current.split("#", 1)[0]
        if current_base != mapped:
            row.upstream_ref = mapped
    elif fact.target and (not row.upstream_ref or row.upstream_ref.startswith("/")):
        # No configured upstream matches this target: keep the wire target,
        # which is still more useful to an operator than the internal path.
        row.upstream_ref = fact.target
    if not row.started_at_ms:
        row.started_at_ms = request_started_ms


def enrich_usage_attempts(session: Session, events: Iterable[UsageEvent]) -> int:
    """Fill request_attempts from AG 1.8's per-attempt access-log facts.

    Runs before pricing/attribution so a newly ingested request already has its
    chain (the OTLP export may lag or, for a 1.8-only deployment, never carry a
    model). Existing OTLP rows keep their exact start/duration; this function
    only fills the facts OTLP cannot provide. Missing rows are created with the
    request start time so retention does not treat them as ancient.
    """
    pending = [event for event in events if event.correlation_key and event.attempt_facts]
    if not pending:
        return 0
    keys = list(dict.fromkeys(event.correlation_key for event in pending))
    stamp = now_ms()
    placeholders = [
        {
            "correlation_key": event.correlation_key,
            "attempt_no": attempt_no,
            "started_at_ms": event.started_at_ms,
            "adapter_id": "agentgateway",
            "recorded_at_ms": stamp,
        }
        for event in pending
        for attempt_no, _fact in enumerate(event.attempt_facts, start=1)
    ]
    _insert_attempts_if_absent(session, placeholders)
    rows = session.scalars(
        select(RequestAttemptORM)
        .where(RequestAttemptORM.correlation_key.in_(keys))
        .execution_options(populate_existing=True)
    ).all()
    by_key = {(row.correlation_key, row.attempt_no): row for row in rows}
    target_upstreams = _target_upstreams(session)
    written = 0
    for event in pending:
        for attempt_no, fact in enumerate(event.attempt_facts, start=1):
            row = by_key.get((event.correlation_key, attempt_no))
            if row is None:
                row = RequestAttemptORM(
                    correlation_key=event.correlation_key,
                    attempt_no=attempt_no,
                    started_at_ms=event.started_at_ms,
                    adapter_id="agentgateway",
                    recorded_at_ms=stamp,
                )
                session.add(row)
                by_key[(event.correlation_key, attempt_no)] = row
            _apply_fact(row, fact, target_upstreams, event.started_at_ms)
            written += 1
    # 插入已由原子语句落库；_apply_fact 对已存在/并发插入行的合并仍需显式 flush，
    # 因为本应用的 Session(autoflush=False) 不会在后续分类查询前自动刷写。
    session.flush()
    return written


def build_attempt_sink(session_factory: sessionmaker) -> AttemptSink:
    """Composition-root adapter hand-off: commit one OTLP export per call."""

    def sink(attempts: Sequence[RequestAttempt]) -> int:
        with session_factory() as session:
            stored = record_attempts(session, attempts)
            session.commit()
            return stored

    return sink


def get_attempts(session: Session, correlation_key: str) -> list[RequestAttemptORM]:
    """Ordered attempts for one correlation key; empty when the adapter had none."""
    if not correlation_key:
        return []
    return list(
        session.scalars(
            select(RequestAttemptORM)
            .where(RequestAttemptORM.correlation_key == correlation_key)
            .order_by(RequestAttemptORM.attempt_no)
        ).all()
    )


@dataclass(frozen=True, slots=True)
class AttemptFailure:
    """Facts of the last failed attempt, without any display text.

    The console owns the row-level wording (it also renders each attempt), so the
    service keeps only what happened: which attempt failed and with what status,
    error type and message. Adapters usually mirror the status into error.type.
    """

    attempt_no: int
    status_code: int | None
    error_type: str
    error_message: str


@dataclass(frozen=True, slots=True)
class AttemptChainSummary:
    """Per-request attempt aggregate for a whole log page (one grouped read)."""

    count: int = 0
    last_failure: AttemptFailure | None = None

    @property
    def failed(self) -> bool:
        return self.last_failure is not None


def attempt_summaries(
    session: Session, correlation_keys: Sequence[str]
) -> dict[str, AttemptChainSummary]:
    """Read request_attempts for one page in ONE query and aggregate per request.

    Returns count + the last failed attempt (highest attempt_no that
    log_result.attempt_failed() scores as an upstream rejection/error) keyed by
    correlation_key. Client-abort text is not an upstream failure, so it never
    becomes last_failure_* (ticket 192); the row's result_kind carries that fact
    separately. Callers expose count + those failure facts, so the log list never
    degrades into one attempts query per row (N+1) and the service layer never
    composes UI copy.
    """
    keys = list(dict.fromkeys(key for key in correlation_keys if key))
    if not keys:
        return {}
    rows = session.execute(
        select(
            RequestAttemptORM.correlation_key,
            RequestAttemptORM.attempt_no,
            RequestAttemptORM.status_code,
            RequestAttemptORM.error_type,
            RequestAttemptORM.error_message,
            RequestAttemptORM.outcome,
        )
        .where(RequestAttemptORM.correlation_key.in_(keys))
        .order_by(RequestAttemptORM.correlation_key, RequestAttemptORM.attempt_no)
    ).all()
    counts: dict[str, int] = {}
    failures: dict[str, AttemptFailure] = {}
    for key, attempt_no, status_code, error_type, error_message, outcome in rows:
        counts[key] = counts.get(key, 0) + 1
        failed = attempt_failed(
            outcome=outcome or "",
            status_code=status_code,
            error_message=error_message or "",
        )
        if not failed:
            continue
        previous = failures.get(key)
        if previous is None or attempt_no >= previous.attempt_no:
            failures[key] = AttemptFailure(
                attempt_no=attempt_no,
                status_code=status_code,
                error_type=error_type or "",
                error_message=error_message or "",
            )
    return {
        key: AttemptChainSummary(count=count, last_failure=failures.get(key))
        for key, count in counts.items()
    }


@dataclass(frozen=True, slots=True)
class AttemptUpstreamFacts:
    """Display facts for one attempt's upstream, normalized at the service seam.

    Adapters register a provider ref of the form upstream-id + '#' + key sequence;
    the UI must not know that convention. For historical or demo rows the ref may
    carry the upstream name instead of the id, so resolution tries both.
    """

    upstream_id: str
    upstream_name: str
    upstream_key_seq: int | None


def split_attempt_ref(ref: str) -> tuple[str, int | None]:
    """Split a provider ref into its base and optional positive key sequence."""
    base, separator, tail = (ref or "").rpartition("#")
    if separator and tail.isdigit() and int(tail) > 0:
        return base, int(tail)
    return ref or "", None


def resolve_attempt_upstream_facts(
    session: Session, refs: Sequence[str]
) -> dict[str, AttemptUpstreamFacts]:
    """Resolve provider refs to neutral ids/names/key sequences in one query.

    Unknown refs keep their base as both id and name, with no sequence; this is
    the historical-row fallback and never invents an upstream row.
    """
    parsed = {ref: split_attempt_ref(ref) for ref in refs}
    bases = list(dict.fromkeys(base for base, _ in parsed.values() if base))
    by_id: dict[str, UpstreamORM] = {}
    by_name: dict[str, UpstreamORM] = {}
    if bases:
        rows = session.scalars(
            select(UpstreamORM).where(or_(UpstreamORM.id.in_(bases), UpstreamORM.name.in_(bases)))
        ).all()
        by_id = {row.id: row for row in rows}
        by_name = {row.name: row for row in rows}
    resolved: dict[str, AttemptUpstreamFacts] = {}
    for ref, (base, key_seq) in parsed.items():
        upstream = by_id.get(base) or by_name.get(base)
        resolved[ref] = AttemptUpstreamFacts(
            upstream_id=upstream.id if upstream is not None else base,
            upstream_name=upstream.name if upstream is not None else base,
            upstream_key_seq=key_seq,
        )
    return resolved


def attempts_for_event(
    session: Session, event_id: str
) -> tuple[str, list[RequestAttemptORM]] | None:
    """Resolve a request-log event to its normalized attempts.

    Returns None when the log row does not exist. A row without a correlation key
    (old log or adapter without telemetry) yields an empty list, which the UI
    renders as "no routing chain" rather than an error.
    """
    row = session.get(GatewayUsageEventORM, event_id)
    if row is None:
        return None
    key = row.correlation_key or ""
    return key, get_attempts(session, key)


def _day_start_ms(instant_ms: int) -> int:
    return (instant_ms // _DAY_MS) * _DAY_MS


def cleanup_expired_attempts(
    session: Session, retention_days: int, *, now_ms_value: int | None = None
) -> int:
    """Delete attempts older than the daily retention cutoff; returns rows removed."""
    days = max(1, int(retention_days))
    anchor = now_ms() if now_ms_value is None else int(now_ms_value)
    cutoff_ms = _day_start_ms(anchor - days * _DAY_MS)
    result = cast(
        CursorResult[Any],
        session.execute(
            delete(RequestAttemptORM).where(RequestAttemptORM.started_at_ms < cutoff_ms)
        ),
    )
    deleted = max(result.rowcount or 0, 0)
    session.flush()
    return deleted


__all__ = [
    "AttemptChainSummary",
    "AttemptFailure",
    "attempt_summaries",
    "attempts_for_event",
    "build_attempt_sink",
    "cleanup_expired_attempts",
    "get_attempts",
    "record_attempts",
]
