"""Usage ingestion and the billing pipeline (W2 event-row schema).

Flow: data-plane request logs -> gateway_usage_events (immutable facts,
idempotent by event_id) + usage_event_payloads (raw attachment) -> the cost and
charge column groups on the same event row -> ledger charge deduction -> user
balance. Pricing goes through l05_service.pricing.event_cost_micro so first
billing and pending re-price share one cache-bucket formula: cache read/write
are billed separately at their own prices, and folded input is netted only when
input_tokens >= cache_read_tokens + cache_write_tokens; a missing price on a
used cache bucket keeps the event unpriced. Responses other than 200 get a cost
group of 0 with tokens preserved and no charge group: only http_status 200 bills
the user (the board's failed-request count is a different, wider definition —
log_query.failed_request_clause). Unpriced groups keep a NULL amount (never a
silent 0) and surface through the log list's billing:unpriced filter (GET
/api/v1/unpriced was retired with the automatic re-price path).
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from l01_core.timeutil import now_ms
from l02_domain.models import UsageEvent
from l02_domain.validation import provider_base_id
from l04_repo.orm import (
    ApiKeyORM,
    GatewayUsageEventORM,
    LedgerEntryORM,
    PublicModelORM,
    RequestAttemptORM,
    UpstreamModelORM,
    UpstreamORM,
    UsageEventPayloadORM,
    UserORM,
)
from l05_service import notification_cache, pricing, report_cache
from l05_service.attempts import enrich_usage_attempts
from l05_service.balances import _apply_delta as _apply_ledger_delta
from l05_service.balances import deduct_for_charge
from l05_service.log_result import AttemptFacts, classify_log_result
from l05_service.suspension import BalanceCrossings, crossings_from_balances

_MISSING = object()
#: Upper bound on an IN (...) id list; one ingestion page / billing batch resolves
#: in a single query per reference table instead of one query per event.
_IN_CHUNK = 500


@dataclass(frozen=True, slots=True)
class BillingResult:
    """One billing pass: the public counts plus the balance-line crossings.

    Crossings are compared inside the pass (the user rows are the pass's own
    preloaded objects), so a quiet pass returns an empty set and the caller does
    not re-apply the data-plane configuration.
    """

    cost_billed: int = 0
    charge_billed: int = 0
    recomputed: int = 0
    crossings: BalanceCrossings = field(default_factory=BalanceCrossings)

    def counts(self) -> dict[str, int]:
        return {
            "cost_billed": self.cost_billed,
            "charge_billed": self.charge_billed,
            "recomputed": self.recomputed,
        }


@dataclass(frozen=True, slots=True)
class RepriceResult:
    """Pending events re-priced after one price save, with the deduction total."""

    events: int = 0
    charge_micro: int = 0
    free_events: int = 0
    crossings: BalanceCrossings = field(default_factory=BalanceCrossings)

    def as_dict(self) -> dict[str, object]:
        return {
            "events": self.events,
            "charge_micro": self.charge_micro,
            "free_events": self.free_events,
            "suspended_user_ids": list(self.crossings.suspended),
        }


def _batched_ids(ids: Iterable[str]) -> Iterable[list[str]]:
    """Split an id stream into chunks small enough for one IN (...) statement."""
    batch: list[str] = []
    for item in ids:
        batch.append(item)
        if len(batch) >= _IN_CHUNK:
            yield batch
            batch = []
    if batch:
        yield batch


def _users_by_id(session: Session, user_ids: Iterable[str]) -> dict[str, UserORM]:
    """Preload the user rows referenced by ledger rows (one IN query per chunk)."""
    users: dict[str, UserORM] = {}
    for chunk in _batched_ids(sorted({user_id for user_id in user_ids if user_id})):
        rows = session.scalars(select(UserORM).where(UserORM.id.in_(chunk))).all()
        for user in rows:
            users[user.id] = user
    return users


class _BillingCache:
    """Reference rows for one billing pass; the event loop runs no SQL."""

    def __init__(self, session: Session, events: Sequence[GatewayUsageEventORM]) -> None:
        self.models_by_id: dict[str, UpstreamModelORM] = {}
        # W10 ticket 40: attribution is keyed by (upstream, request model name);
        # the (upstream_id, name) pair is unique, so one event maps to one row.
        self.models_by_access_point: dict[tuple[str, str], UpstreamModelORM] = {}
        for model in session.scalars(select(UpstreamModelORM)).all():
            self.models_by_id[model.id] = model
            self.models_by_access_point[(model.upstream_id, model.name)] = model
        # Public model names are unique; a name snapshot without a row stays blank.
        self.publics_by_name: dict[str, PublicModelORM] = {
            public.name: public for public in session.scalars(select(PublicModelORM)).all()
        }
        key_ids = sorted({row.api_key_id for row in events if row.api_key_id})
        self.keys: dict[str, ApiKeyORM] = {}
        for chunk in _batched_ids(key_ids):
            rows = session.scalars(select(ApiKeyORM).where(ApiKeyORM.id.in_(chunk))).all()
            for key in rows:
                self.keys[key.id] = key
        user_ids = sorted({key.user_id for key in self.keys.values()})
        self.users: dict[str, UserORM] = {}
        for chunk in _batched_ids(user_ids):
            user_rows = session.scalars(select(UserORM).where(UserORM.id.in_(chunk))).all()
            for user in user_rows:
                self.users[user.id] = user

    def public_model(self, name: str) -> PublicModelORM | None:
        return self.publics_by_name.get(name) if name else None

    def api_key(self, key_id: str | None) -> ApiKeyORM | None:
        return self.keys.get(key_id or "")

    def user(self, user_id: str) -> UserORM | None:
        return self.users.get(user_id)


def ingest_usage_events(session: Session, events: Iterable[UsageEvent]) -> int:
    """Insert unseen event_ids (plus raw payload rows); returns rows added."""
    added = 0
    added_keys: dict[str, int] = {}
    seen: set[str] = set()
    batch: list[UsageEvent] = []
    for event in events:
        batch.append(event)
        if len(batch) >= _IN_CHUNK:
            added += _ingest_batch(session, batch, seen, added_keys)
            batch = []
    if batch:
        added += _ingest_batch(session, batch, seen, added_keys)
    session.flush()
    _touch_api_keys_last_used(session, added_keys)
    return added


def _payload_value(raw_json: str) -> object:
    """Parse the collected wire row; a malformed attachment keeps its raw text."""
    try:
        return json.loads(raw_json)
    except (TypeError, ValueError):
        return {"raw": raw_json}


def _attempt_access_points(session: Session, events: Sequence[UsageEvent]) -> dict[str, str]:
    """The rendered access point ("<upstream_id>#<seq>") behind each real event.

    AG 1.7 writes the protocol implementation name (openai/anthropic/gemini) into
    request_logs.gen_ai_provider_name, so the wire row alone cannot name the
    upstream. The rendered provider id exists only on the OTLP attempt span,
    which reaches us through request_attempts keyed by trace_id ->
    correlation_key. The last attempt carrying the event's request model is the
    one that served the request (a failover chain's earlier attempts did not);
    it supplies the access point that prices the event.

    Rows without a correlation key (legacy/demo rows) keep their wire provider.
    """
    by_key: dict[str, list[UsageEvent]] = {}
    for event in events:
        if event.correlation_key:
            by_key.setdefault(event.correlation_key, []).append(event)
    if not by_key:
        return {}
    chains: dict[str, list[tuple[int, str, str]]] = {}
    rows = session.execute(
        select(
            RequestAttemptORM.correlation_key,
            RequestAttemptORM.attempt_no,
            RequestAttemptORM.upstream_ref,
            RequestAttemptORM.model,
        )
        .where(RequestAttemptORM.correlation_key.in_(list(by_key)))
        .order_by(RequestAttemptORM.correlation_key, RequestAttemptORM.attempt_no)
    ).all()
    for key, attempt_no, upstream_ref, model in rows:
        chains.setdefault(key, []).append((int(attempt_no), upstream_ref or "", model or ""))
    resolved: dict[str, str] = {}
    for key, pending in by_key.items():
        chain = chains.get(key, [])
        if not chain:
            continue
        for event in pending:
            request_model = event.request_upstream_model or event.upstream_model
            matching = [item for item in chain if item[2] == request_model] or chain
            upstream_ref = max(matching, key=lambda item: item[0])[1]
            if upstream_ref:
                resolved[event.event_id] = upstream_ref
    return resolved


def _known_upstream_ids(session: Session, provider_names: Iterable[str]) -> set[str]:
    """Which provider names are already logical upstream ids (legacy bare rows)."""
    bases = sorted({provider_base_id(name) for name in provider_names if name})
    known: set[str] = set()
    for chunk in _batched_ids(bases):
        known.update(session.scalars(select(UpstreamORM.id).where(UpstreamORM.id.in_(chunk))).all())
    return known


def _stored_upstream_name(
    event: UsageEvent, access_point: str | None, known_upstream_ids: set[str]
) -> str:
    """Persist only an access-point name; a protocol/display name is not one.

    The attempt chain wins. Without it, a key-expanded provider ("id#seq") or a
    bare known upstream id is the historical access point and is kept as-is. A
    row that does carry a correlation key but has no chain gives no access-point
    fact: storing the wire protocol name there would masquerade as one, so it is
    left blank (the event then stays unpriced, never guessed).
    """
    if access_point:
        return access_point
    provider = event.provider
    if not provider:
        return ""
    base = provider_base_id(provider)
    if base != provider or base in known_upstream_ids:
        return provider
    if event.correlation_key:
        return ""
    return provider


def attempt_facts_by_key(session: Session, keys: Iterable[str]) -> dict[str, list[AttemptFacts]]:
    """The attempt chain of each correlation key, for the result classification.

    One place reads the chain, so a row classified on the way in (see
    l05_service.log_result) and a row classified later by
    api/scripts/backfill_log_result_kind.py cannot disagree about the facts.
    """
    facts: dict[str, list[AttemptFacts]] = {}
    wanted = sorted({key for key in keys if key})
    for chunk in _batched_ids(wanted):
        rows = session.execute(
            select(
                RequestAttemptORM.correlation_key,
                RequestAttemptORM.status_code,
                RequestAttemptORM.error_type,
                RequestAttemptORM.error_message,
                RequestAttemptORM.outcome,
            )
            .where(RequestAttemptORM.correlation_key.in_(chunk))
            .order_by(RequestAttemptORM.correlation_key, RequestAttemptORM.attempt_no)
        ).all()
        for key, status_code, error_type, error_message, outcome in rows:
            facts.setdefault(key, []).append(
                AttemptFacts(
                    status_code=status_code,
                    error_type=error_type or "",
                    error_message=error_message or "",
                    outcome=outcome or "",
                )
            )
    return facts


def _ingest_batch(
    session: Session,
    batch: list[UsageEvent],
    seen: set[str],
    added_keys: dict[str, int],
) -> int:
    """Add the unseen events of one IN-sized chunk; returns how many were added."""
    existing = session.scalars(
        select(GatewayUsageEventORM.event_id).where(
            GatewayUsageEventORM.event_id.in_([event.event_id for event in batch])
        )
    ).all()
    seen.update(existing)
    # AG 1.8 access-log facts fill the chain before attribution; OTLP may have
    # created the same rows already (merge keeps both sources' non-empty facts).
    enrich_usage_attempts(session, batch)
    # W13 ticket 101 / ADR-053: why the request failed is decided once, here,
    # from the request's own status and error plus the attempt chain. The class
    # is stored, never recomputed at query time (attempt rows have a retention
    # period and the filter runs before the paging).
    facts_by_key = attempt_facts_by_key(session, (event.correlation_key for event in batch))
    # Real AG rows carry the protocol name, not the rendered access point; the
    # attempt chain joined by correlation key supplies the latter (see helper).
    access_points = _attempt_access_points(session, batch)
    known_upstream_ids = _known_upstream_ids(
        session,
        {
            event.provider
            for event in batch
            if event.provider and event.event_id not in access_points
        }
        | set(access_points.values()),
    )
    # An attempt ref that does not resolve to a configured upstream is a raw
    # transport path (telemetry could not map it) - never an access point.
    access_points = {
        event_id: ref
        for event_id, ref in access_points.items()
        if provider_base_id(ref) in known_upstream_ids
    }
    key_ids = sorted({event.api_key_id for event in batch if event.api_key_id})
    key_names: dict[str, str] = {}
    for chunk in _batched_ids(key_ids):
        for key in session.scalars(select(ApiKeyORM).where(ApiKeyORM.id.in_(chunk))).all():
            key_names[key.id] = key.name
    added = 0
    for event in batch:
        if event.event_id in seen:
            continue
        seen.add(event.event_id)
        stamp = now_ms()
        # Gateway logs can name a key created outside this database or physically
        # removed before this fix. Keep the usage fact, but drop the dangling
        # reference. Soft-deleted keys keep a tombstone row and stay resolvable.
        resolved_key_id = event.api_key_id if event.api_key_id in key_names else None
        session.add(
            GatewayUsageEventORM(
                event_id=event.event_id,
                started_at_ms=event.started_at_ms,
                completed_at_ms=event.completed_at_ms,
                duration_ms=event.duration_ms,
                time_to_first_token_ms=event.time_to_first_token_ms,
                http_status=event.http_status,
                requested_model=event.requested_model,
                public_model=event.public_model,
                upstream_model=event.upstream_model,
                request_upstream_model=event.request_upstream_model,
                upstream_name=_stored_upstream_name(
                    event, access_points.get(event.event_id), known_upstream_ids
                ),
                api_key_id=resolved_key_id,
                api_key_name=key_names.get(resolved_key_id or "", ""),
                input_tokens=event.input_tokens,
                output_tokens=event.output_tokens,
                total_tokens=event.total_tokens,
                cache_read_tokens=event.cache_read_tokens,
                cache_write_tokens=event.cache_write_tokens,
                error=event.error,
                result_kind=classify_log_result(
                    http_status=event.http_status,
                    error=event.error,
                    attempts=facts_by_key.get(event.correlation_key, ()),
                ).kind,
                is_auth_failure=event.is_auth_failure,
                source_addr=event.source_addr,
                http_path=event.http_path,
                http_method=event.http_method,
                user_agent_name=event.user_agent_name,
                has_payload=bool(event.has_payload),
                is_stream=event.is_stream,
                correlation_key=event.correlation_key,
                ingested_at_ms=stamp,
            )
        )
        # Ticket 175: the gate is "a captured body *or* a captured error body".
        # Touching only the has_payload flag would leave every failure invisible
        # under the default configuration (metadata mode), which is exactly the
        # case the ticket is about.
        if (event.has_payload or event.upstream_error_body) and event.raw_json:
            payload = _payload_value(event.raw_json)
            session.add(
                UsageEventPayloadORM(
                    event_id=event.event_id,
                    payload=payload,
                    bytes=len(event.raw_json.encode("utf-8")),
                    created_at_ms=event.started_at_ms or stamp,
                )
            )
        added += 1
        if event.api_key_id:
            added_keys[event.api_key_id] = max(
                added_keys.get(event.api_key_id, 0), event.started_at_ms
            )
    return added


def _touch_api_keys_last_used(session: Session, stamps: dict[str, int]) -> None:
    """Batch-update the api_keys last-used stamp to the latest event instant per key."""
    for key_id, stamp in stamps.items():
        key = session.get(ApiKeyORM, key_id)
        if key is not None and (key.last_used_at_ms or 0) < stamp:
            key.last_used_at_ms = stamp


def _resolve_cost_target(cache: _BillingCache, row: GatewayUsageEventORM) -> str | None:
    """The upstream model row that prices one event, or None when unresolved.

    W10 ticket 40: the row is located by request upstream model + upstream access
    point (the AG provider "{upstream_id}#{key_seq}", base id stripped) and must be
    unique. The response-reported model name is a fact only: it never prices or
    attributes an event. An unresolved pair stays blank - there is deliberately no
    first-same-named-row fallback.

    Rows written before the request-name column carry only the recorded upstream
    name; that is then the only available request fact and is used as-is.
    """
    if row.upstream_model_id:
        model = cache.models_by_id.get(row.upstream_model_id)
        if model is not None:
            return model.id
    name = row.request_upstream_model or row.upstream_model
    upstream_id = provider_base_id(row.upstream_name)
    if not name or not upstream_id:
        return None
    model = cache.models_by_access_point.get((upstream_id, name))
    return model.id if model is not None else None


def _ledger_for_event(session: Session, event_id: str) -> LedgerEntryORM | None:
    return session.scalars(
        select(LedgerEntryORM).where(
            LedgerEntryORM.ref_type == "usage_event",
            LedgerEntryORM.ref_id == event_id,
        )
    ).first()


def _reprice_ledger(
    session: Session,
    row: GatewayUsageEventORM,
    user: UserORM | None,
    new_amount: int | None,
    *,
    existing: LedgerEntryORM | None = None,
    has_adjustment: bool = False,
) -> None:
    """Keep the append-only ledger consistent when an event is re-priced.

    The baseline admin recompute endpoint is gone; this path only runs when
    process_billing(recompute_event_ids=...) is called (seed/tests). The first
    charge keeps the normal "usage_event" ref; a later change books one signed
    adjustment, never a delete (the database refuses UPDATE/DELETE).
    """
    if user is None:
        return
    if existing is None:
        existing = _ledger_for_event(session, row.event_id)
    if existing is None:
        return
    old_amount = -existing.delta_micro
    target = new_amount or 0
    delta = old_amount - target
    if delta == 0:
        return
    if has_adjustment:
        # One adjustment slot per event; a second change waits for the W3 re-price
        # ticket that designs history for repeated corrections.
        return
    _apply_balance_delta(
        session,
        user,
        delta=delta,
        currency="USD",
        ref_type="usage_event_adjust",
        ref_id=row.event_id,
    )


def _apply_balance_delta(
    session: Session,
    user: UserORM,
    *,
    delta: int,
    currency: str,
    ref_type: str,
    ref_id: str,
) -> None:
    """Re-price adjustment through the one atomic balance path in balances."""
    _apply_ledger_delta(
        session,
        user,
        kind="adjust",
        delta_micro=delta,
        currency=currency,
        ref_type=ref_type,
        ref_id=ref_id,
        note="re-price adjustment",
        created_by="billing",
    )


def _billable_events(session: Session, recompute: set[str]) -> list[GatewayUsageEventORM]:
    """Rows this pass may act on: billed_at_ms is NULL, plus explicit re-prices.

    Billing used to read the whole usage event table on every pass. The
    watermark is billed_at_ms: once a row's cost/charge groups and stamp are
    written it is never selected again, so a repeated pass charges nothing.
    """
    events = list(
        session.scalars(
            select(GatewayUsageEventORM).where(GatewayUsageEventORM.billed_at_ms.is_(None))
        ).all()
    )
    if not recompute:
        return events
    known = {row.event_id for row in events}
    for chunk in _batched_ids(event_id for event_id in recompute if event_id not in known):
        events.extend(
            session.scalars(
                select(GatewayUsageEventORM).where(GatewayUsageEventORM.event_id.in_(chunk))
            ).all()
        )
    return events


def bill_events(session: Session, *, recompute_event_ids: list[str] | None = None) -> BillingResult:
    """Bill unbilled events and report which users crossed the suspension line.

    Only rows with billed_at_ms NULL are selected (plus the named re-price
    events); a second pass charges nothing. ``recompute_event_ids`` re-prices
    those events (the legacy recompute path). Usage events are never
    duplicated, and the ledger stays append-only.

    Balances are snapshotted just before the first movement of each touched
    user, then compared once at the end of the pass: a user who merely stays
    above (or below) the line is not reported, so callers only roll out on a
    real crossing.
    """
    recompute = set(recompute_event_ids or [])
    events = _billable_events(session, recompute)
    if not events:
        return BillingResult()
    cache = _BillingCache(session, events)
    # One preload for the whole recompute pass: per-event lookups would put an
    # N+1 back into the legacy re-price path.
    ledger_by_event: dict[str, LedgerEntryORM] = {}
    adjusted_events: set[str] = set()
    if recompute:
        for entry in session.scalars(
            select(LedgerEntryORM).where(LedgerEntryORM.ref_id.in_(recompute))
        ).all():
            if entry.ref_id is None:
                continue
            if entry.ref_type == "usage_event":
                ledger_by_event.setdefault(entry.ref_id, entry)
            elif entry.ref_type == "usage_event_adjust":
                adjusted_events.add(entry.ref_id)
    billed_cost = 0
    billed_charge = 0
    recomputed = 0
    # user id -> balance before this pass touched them (first movement only).
    touched_before: dict[str, int] = {}
    for row in events:
        if row.billed_at_ms is not None and row.event_id not in recompute:
            continue
        is_recompute = row.billed_at_ms is not None and row.event_id in recompute
        if is_recompute:
            recomputed += 1
        # W10 ticket 40: the public model is the client's name (requested_model),
        # never the model sent upstream and never a name-snapshot match alone.
        public = cache.public_model(row.requested_model)
        if public is not None and not row.public_model_id:
            row.public_model_id = public.id
        model_id = _resolve_cost_target(cache, row)
        if model_id and not row.upstream_model_id:
            row.upstream_model_id = model_id
        model = cache.models_by_id.get(model_id) if model_id else None
        key = cache.api_key(row.api_key_id)
        user = cache.user(key.user_id) if key is not None else None
        stamp = row.started_at_ms or now_ms()

        # ---- cost group
        cost_amount: int | None
        if row.http_status != 200:
            row.cost_status = "ok"
            row.cost_amount_micro = 0
            row.cost_currency = ""
            cost_amount = 0
        elif model is None:
            row.cost_status = "unpriced"
            row.cost_amount_micro = None
            row.cost_currency = ""
            cost_amount = None
        else:
            cost_amount = pricing.event_cost_micro(row, model)
            if cost_amount is None:
                row.cost_status = "unpriced"
                row.cost_amount_micro = None
                row.cost_currency = ""
            else:
                row.cost_status = "ok"
                row.cost_amount_micro = cost_amount
                row.cost_currency = "USD"
        billed_cost += 1

        # ---- charge group (successful requests only)
        if row.http_status != 200:
            row.charge_status = ""
            row.charge_amount_micro = None
            row.charge_currency = ""
            row.charge_user_id = None
        else:
            row.charge_user_id = user.id if user is not None else None
            amount = (
                pricing.spend_micro(cost_amount, model.markup_bp)
                if cost_amount is not None and model is not None
                else None
            )
            if amount is None or (amount > 0 and user is None):
                row.charge_status = "unpriced"
                row.charge_amount_micro = None
                row.charge_currency = ""
                bookable_amount = None
            else:
                row.charge_status = "free" if amount == 0 else "ok"
                row.charge_amount_micro = amount
                row.charge_currency = "USD"
                bookable_amount = amount
            if is_recompute:
                if user is not None:
                    touched_before.setdefault(user.id, int(user.balance_micro or 0))
                if bookable_amount is not None:
                    _reprice_ledger(
                        session,
                        row,
                        user,
                        bookable_amount,
                        existing=ledger_by_event.get(row.event_id),
                        has_adjustment=row.event_id in adjusted_events,
                    )
            elif bookable_amount is not None and row.charge_status == "ok" and user is not None:
                touched_before.setdefault(user.id, int(user.balance_micro or 0))
                deduct_for_charge(
                    session,
                    user=user,
                    amount_micro=bookable_amount,
                    currency="USD",
                    event_id=row.event_id,
                )
            billed_charge += 1
        row.billed_at_ms = stamp
    session.flush()
    after = {
        user_id: int(cache.users[user_id].balance_micro or 0)
        for user_id in touched_before
        if user_id in cache.users
    }
    return BillingResult(
        cost_billed=billed_cost,
        charge_billed=billed_charge,
        recomputed=recomputed,
        crossings=crossings_from_balances(touched_before, after),
    )


def process_billing(session: Session, *, recompute_event_ids: list[str] | None = None) -> dict:
    """Backward-compatible counts shape; new code that needs crossings uses bill_events."""
    return bill_events(session, recompute_event_ids=recompute_event_ids).counts()


def reprice_unpriced_events(session: Session, models: Sequence[UpstreamModelORM]) -> RepriceResult:
    """Re-price the pending (cost- or charge-group unpriced) events of just-saved models.

    Only events that were already billed as pending are selected: the
    billed_at_ms watermark is deliberately left alone, and everything still
    waiting for its first billing pass is priced normally by that pass. A first
    charge appends the normal usage_event ledger row; an event that somehow
    already owns one is corrected through the append-only adjustment path. An
    explicit zero price writes the free state without touching the ledger.
    """
    model_rows = {model.id: model for model in models}
    if not model_rows:
        return RepriceResult()

    events: list[GatewayUsageEventORM] = []
    for chunk in _batched_ids(sorted(model_rows)):
        events.extend(
            session.scalars(
                select(GatewayUsageEventORM).where(
                    GatewayUsageEventORM.upstream_model_id.in_(chunk),
                    or_(
                        GatewayUsageEventORM.cost_status == "unpriced",
                        GatewayUsageEventORM.charge_status == "unpriced",
                    ),
                    GatewayUsageEventORM.billed_at_ms.is_not(None),
                )
            ).all()
        )
    if not events:
        return RepriceResult()

    # Preload owners and ledger rows: the re-price loop runs no SQL per event.
    user_ids = {row.charge_user_id for row in events if row.charge_user_id}
    key_ids = {row.api_key_id for row in events if row.api_key_id and not row.charge_user_id}
    keys: dict[str, ApiKeyORM] = {}
    for chunk in _batched_ids(sorted(key_ids)):
        for key in session.scalars(select(ApiKeyORM).where(ApiKeyORM.id.in_(chunk))).all():
            keys[key.id] = key
    user_ids.update(key.user_id for key in keys.values())
    users = _users_by_id(session, user_ids)
    ledger_by_event: dict[str, LedgerEntryORM] = {}
    adjusted_events: set[str] = set()
    for chunk in _batched_ids(row.event_id for row in events):
        for entry in session.scalars(
            select(LedgerEntryORM).where(LedgerEntryORM.ref_id.in_(chunk))
        ).all():
            if entry.ref_id is None:
                continue
            if entry.ref_type == "usage_event":
                ledger_by_event.setdefault(entry.ref_id, entry)
            elif entry.ref_type == "usage_event_adjust":
                adjusted_events.add(entry.ref_id)

    reprice_count = 0
    charged_micro = 0
    free_events = 0
    pending_changed = False
    touched_before: dict[str, int] = {}
    for row in events:
        if row.event_id in adjusted_events:
            # One adjustment slot per event: leave it pending instead of
            # writing a priced row whose ledger movement cannot be booked.
            continue
        model = model_rows.get(row.upstream_model_id or "")
        if model is None:
            continue
        cost_amount = pricing.event_cost_micro(row, model)
        if cost_amount is None:
            continue  # one bucket still has no price: keep it pending
        amount = pricing.spend_micro(cost_amount, model.markup_bp)
        if amount is None:
            continue

        user = users.get(row.charge_user_id or "")
        if user is None and row.api_key_id:
            key_row = keys.get(row.api_key_id)
            if key_row is not None:
                user = users.get(key_row.user_id)
        if amount > 0 and user is None:
            # No owner to charge: never finalize as ok. Keep the computed cost
            # fact while the charge stays pending for a later attribution pass.
            if (
                row.cost_status != "ok"
                or row.cost_amount_micro != cost_amount
                or row.cost_currency != "USD"
                or row.charge_user_id is not None
                or row.charge_status != "unpriced"
                or row.charge_amount_micro is not None
                or row.charge_currency != ""
            ):
                row.cost_status = "ok"
                row.cost_amount_micro = cost_amount
                row.cost_currency = "USD"
                row.charge_user_id = None
                row.charge_status = "unpriced"
                row.charge_amount_micro = None
                row.charge_currency = ""
                pending_changed = True
            continue
        if user is not None:
            touched_before.setdefault(user.id, int(user.balance_micro or 0))

        existing = ledger_by_event.get(row.event_id)
        deducted = 0
        if existing is not None:
            old_amount = max(-existing.delta_micro, 0)
            _reprice_ledger(session, row, user, amount, existing=existing)
            # charge_micro reports money actually taken now: an increased price
            # books the difference, a decreased one credits back the difference and counts zero.
            deducted = max(amount - old_amount, 0)
        elif amount > 0:
            assert user is not None
            deduct_for_charge(
                session,
                user=user,
                amount_micro=amount,
                currency="USD",
                event_id=row.event_id,
            )
            deducted = amount

        if user is not None:
            row.charge_user_id = user.id
        row.cost_status = "ok"
        row.cost_amount_micro = cost_amount
        row.cost_currency = "USD"
        if amount == 0:
            row.charge_status = "free"
            free_events += 1
        else:
            row.charge_status = "ok"
        row.charge_amount_micro = amount
        row.charge_currency = "USD"
        reprice_count += 1
        charged_micro += deducted
    session.flush()
    after = {
        user_id: int(users[user_id].balance_micro or 0)
        for user_id in touched_before
        if user_id in users
    }
    result = RepriceResult(
        events=reprice_count,
        charge_micro=charged_micro,
        free_events=free_events,
        crossings=crossings_from_balances(touched_before, after),
    )
    if reprice_count or pending_changed:
        # W6 ticket 71: a 待补价 reprice rewrites cost/charge on historical
        # events, so a cached report no longer matches the books.
        report_cache.clear_report_cache()
        # W16 ticket 146: a finished reprice removes the 待补价 notification, so
        # the cached list is dropped instead of waiting for its TTL.
        notification_cache.clear_notification_cache()
    return result
