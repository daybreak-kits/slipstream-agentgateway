"""Usage ingestion and the billing pipeline (W2 event-row schema).

Flow: data-plane request logs -> gateway_usage_events (immutable facts,
idempotent by event_id) + usage_event_payloads (raw attachment) -> the cost and
charge column groups on the same event row -> ledger charge deduction -> user
balance. Cache tokens fold into input for both groups (the conservative rule);
every report carries the estimate note. Failed requests (http_status != 200) get
a cost group of 0 with tokens preserved and no charge group: only successful
requests bill the user. Unpriced groups keep a NULL amount (never a silent 0)
and surface in GET /admin/unpriced.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.timeutil import now_ms
from l02_domain.models import UsageEvent
from l02_domain.validation import provider_base_id
from l04_repo.orm import (
    ApiKeyORM,
    GatewayUsageEventORM,
    LedgerEntryORM,
    PublicModelORM,
    UpstreamModelORM,
    UsageEventPayloadORM,
    UserORM,
)
from l05_service import pricing
from l05_service.balances import _apply_delta as _apply_ledger_delta
from l05_service.balances import deduct_for_charge

_MISSING = object()
#: Upper bound on an IN (...) id list; one ingestion page / billing batch resolves
#: in a single query per reference table instead of one query per event.
_IN_CHUNK = 500
CHARGED_STATUSES = ("ok", "free")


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
            rows = session.scalars(select(UserORM).where(UserORM.id.in_(chunk))).all()
            for user in rows:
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
                upstream_name=event.provider,
                api_key_id=event.api_key_id,
                api_key_name=key_names.get(event.api_key_id or "", ""),
                input_tokens=event.input_tokens,
                output_tokens=event.output_tokens,
                total_tokens=event.total_tokens,
                cache_read_tokens=event.cache_read_tokens,
                cache_write_tokens=event.cache_write_tokens,
                error=event.error,
                has_payload=bool(event.has_payload),
                is_stream=event.is_stream,
                correlation_key=event.correlation_key,
                ingested_at_ms=stamp,
            )
        )
        if event.has_payload and event.raw_json:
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


def _cache_numerator(row: GatewayUsageEventORM, model: UpstreamModelORM) -> int:
    """Micro-per-1M x tokens for the two cache buckets (missing price = 0)."""
    numerator = 0
    for tokens, price in (
        (row.cache_read_tokens, model.cache_read_per_1m_micro),
        (row.cache_write_tokens, model.cache_write_per_1m_micro),
    ):
        if tokens and price is not None:
            numerator += int(tokens) * int(price)
    return numerator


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


def process_billing(session: Session, *, recompute_event_ids: list[str] | None = None) -> dict:
    """Fill the cost/charge groups for unbilled events; idempotent per event.

    Only rows with billed_at_ms NULL are selected (plus the named re-price
    events); a second pass charges nothing. ``recompute_event_ids`` re-prices
    those events (the legacy recompute path). Usage events are never
    duplicated, and the ledger stays append-only.
    """
    recompute = set(recompute_event_ids or [])
    events = _billable_events(session, recompute)
    if not events:
        return {"cost_billed": 0, "charge_billed": 0, "recomputed": 0}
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
            numerator = pricing.cost_numerator(
                row.input_tokens,
                row.output_tokens,
                model.cost_input_per_1m_micro,
                model.cost_output_per_1m_micro,
            )
            if numerator is None:
                row.cost_status = "unpriced"
                row.cost_amount_micro = None
                row.cost_currency = ""
                cost_amount = None
            else:
                # Cache is folded into the same numerator so the event is
                # rounded exactly once, at the micro boundary.
                numerator += _cache_numerator(row, model)
                cost_amount = pricing.round_half_up_micro(numerator)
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
            if amount is None:
                row.charge_status = "unpriced"
                row.charge_amount_micro = None
                row.charge_currency = ""
            else:
                row.charge_status = "free" if amount == 0 else "ok"
                row.charge_amount_micro = amount
                row.charge_currency = "USD"
            if is_recompute:
                _reprice_ledger(
                    session,
                    row,
                    user,
                    amount,
                    existing=ledger_by_event.get(row.event_id),
                    has_adjustment=row.event_id in adjusted_events,
                )
            elif amount is not None and row.charge_status == "ok" and user is not None:
                deduct_for_charge(
                    session,
                    user=user,
                    amount_micro=amount,
                    currency="USD",
                    event_id=row.event_id,
                )
            billed_charge += 1
        row.billed_at_ms = stamp
    session.flush()
    return {
        "cost_billed": billed_cost,
        "charge_billed": billed_charge,
        "recomputed": recomputed,
    }
