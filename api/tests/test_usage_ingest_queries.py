"""P2-8 / W10: the ingest/billing pipeline resolves references once per batch.

Regression test for the N+1 shape: a 500-row batch used to issue one dedupe
SELECT per ingested event plus several lookups per billed event. The pipeline
preloads reference rows (upstream models by name, upstreams by id, public models
by name, api keys/users, and the already-billed event ids) once outside the loop
and resolves every event from those maps, so the count stays constant in the
batch size.

W10 moved cost/charge from entry tables onto gateway_usage_events; the digest
now pins the event-row money groups, ledger rows and balances. Amounts/statuses
must remain stable across the refactor (single rounding at the micro boundary).
"""

from __future__ import annotations

import hashlib
import json

from sqlalchemy import event, func, select, text
from tests.conftest import seed_channel

from l02_domain.models import UsageEvent
from l04_repo.orm import (
    GatewayUsageEventORM,
    LedgerEntryORM,
    UpstreamModelORM,
    UserORM,
)
from l05_service import usage_ingest

BATCH = 500
# Measured SELECT counts for this 500-row mixed batch (post-W10 shape):
#   ingest 2 / billing 13 / recompute 17 (pre-refactor: 501 / 4507 / 603).
MAX_INGEST_SELECTS = 5
MAX_BILLING_SELECTS = 25
MAX_RECOMPUTE_SELECTS = 25
# W10 ticket 40 re-pinned the digest: attribution now resolves by (request
# upstream model, upstream access point) only, so the 50 "unknown provider" rows
# are unpriced instead of borrowing the first same-named row's price.
# Wave 2 A02 re-pinned it again: the 50 folded cache rows now bill net input +
# each cache bucket instead of charging the cached tokens at the input price
# and then adding the cache buckets a second time.
EXPECTED_DIGEST = "31495706d7b19f07bcc95f54529a6cfa17bd56402dc9d3ae343d93db0400f808"


class _SelectCounter:
    """Count SELECT statements executed on one engine (all other statements: total)."""

    def __init__(self) -> None:
        self.selects = 0
        self.total = 0

    def reset(self) -> None:
        self.selects = 0
        self.total = 0

    def __call__(self, conn, cursor, statement, parameters, context, executemany) -> None:
        self.total += 1
        if statement.lstrip()[:6].upper() == "SELECT":
            self.selects += 1


def _event(
    event_id: str,
    started_at_ms: int,
    seed: dict,
    *,
    http_status: int = 200,
    public_model: str = "flagship",
    upstream_model: str = "glm-5.3",
    provider: str | None = None,
    cache_read_tokens: int = 0,
    cache_write_tokens: int = 0,
) -> UsageEvent:
    return UsageEvent(
        event_id=event_id,
        started_at_ms=started_at_ms,
        http_status=http_status,
        # W10 ticket 40 wire facts: the public name is the client name and the
        # pricing dimension is the request upstream name (the answer name is a
        # separate fact). Old rows without these columns degrade to the recorded
        # names; the golden digest below pins the post-W2 attribution shape.
        requested_model=public_model,
        public_model=public_model,
        request_upstream_model=upstream_model,
        upstream_model=upstream_model,
        provider=seed["upstream_id"] if provider is None else provider,
        api_key_id=seed["key_id"],
        input_tokens=1000,
        output_tokens=500,
        total_tokens=1500,
        cache_read_tokens=cache_read_tokens,
        cache_write_tokens=cache_write_tokens,
    )


def _billed_channel(engine_and_sessionmaker) -> tuple:
    """Seeded channel + model-row prices + one NULL-cost model row."""
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    now = 1_800_000_000_000
    # The issued api key id is random; pin it so the digest is comparable across
    # runs (and between the old and refactored pipelines).
    with factory() as session:
        session.execute(
            text("UPDATE api_keys SET id = 'key_test' WHERE id = :old"),
            {"old": seed["key_id"]},
        )
        session.commit()
    seed["key_id"] = "key_test"
    with factory() as session:
        model = session.get(UpstreamModelORM, seed["upstream_model_id"])
        model.cost_input_per_1m_micro = 2_500_000
        model.cost_output_per_1m_micro = 10_000_000
        model.cache_read_per_1m_micro = 2_000_000
        model.cache_write_per_1m_micro = 1_000_000
        model.markup_bp = 12_000
        session.add_all(
            [
                UpstreamModelORM(
                    id="umdl_null",
                    upstream_id=seed["upstream_id"],
                    name="glm-null",
                    model_type="chat",
                    created_at_ms=now,
                ),
                # Failed rows keep currency "" on their 0-amount cost group while
                # priced rows carry "USD"; their own model row keeps the digest
                # readable.
                UpstreamModelORM(
                    id="umdl_fail",
                    upstream_id=seed["upstream_id"],
                    name="glm-fail",
                    model_type="chat",
                    created_at_ms=now,
                ),
            ]
        )
        session.commit()
    return engine, factory, seed, now


def _mixed_events(seed: dict, now: int) -> list[UsageEvent]:
    """500 rows covering every branch: priced, failed, unknown, cache, unpriced, ghost alias."""
    events: list[UsageEvent] = []
    idx = 0

    def add(count: int, **kwargs) -> None:
        nonlocal idx
        for _ in range(count):
            event_id = f"evt_{idx:04d}"
            events.append(_event(event_id, now + idx * 1000, seed, **kwargs))
            idx += 1

    add(250)  # priced rows: model-row cost + markup charge
    add(50, http_status=500, upstream_model="glm-fail")  # failed rows: cost 0, no charge
    add(50, upstream_model="ghost-model")  # no model row at all -> unpriced cost
    add(50, cache_read_tokens=500, cache_write_tokens=100)  # cache columns
    add(50, upstream_model="glm-null")  # model row with NULL costs -> unpriced
    add(50, public_model="ghost-public", provider="ups_unknown")  # unknown public/provider
    assert len(events) == BATCH
    return events


def _digest(factory) -> dict:
    """Deterministic digest of every billing fact (ids/timestamps are random: excluded)."""
    with factory() as session:
        rows = [
            (
                row.event_id,
                row.public_model_id,
                row.upstream_model_id,
                row.cost_status,
                row.cost_amount_micro,
                row.cost_currency,
                row.charge_status,
                row.charge_amount_micro,
                row.charge_currency,
                row.charge_user_id,
                row.billed_at_ms is not None,
            )
            for row in session.scalars(
                select(GatewayUsageEventORM).order_by(GatewayUsageEventORM.event_id)
            ).all()
        ]
        ledger = [
            (
                row.kind,
                row.user_id,
                row.delta_micro,
                row.balance_after_micro,
                row.currency,
                row.ref_type,
                row.ref_id,
            )
            for row in session.scalars(select(LedgerEntryORM)).all()
        ]
        balances = sorted(
            (row.id, row.balance_micro) for row in session.scalars(select(UserORM)).all()
        )
    body = {"events": rows, "ledger": sorted(ledger), "balances": balances}
    return {
        "digest": hashlib.sha256(
            json.dumps(body, sort_keys=True, default=str).encode()
        ).hexdigest(),
        "event_rows": len(rows),
        "charge_rows": sum(1 for row in rows if row[6] in ("ok", "free")),
        "ledger_rows": len(ledger),
        "balances": balances,
    }


def test_500_row_batch_resolves_in_a_constant_number_of_selects(
    engine_and_sessionmaker,
) -> None:
    engine, factory, seed, now = _billed_channel(engine_and_sessionmaker)
    events = _mixed_events(seed, now)
    counter = _SelectCounter()
    event.listen(engine, "before_cursor_execute", counter)
    recompute_ids = [f"evt_{idx:04d}" for idx in range(0, BATCH, 10)]
    try:
        counter.reset()
        with factory() as session:
            assert usage_ingest.ingest_usage_events(session, events) == BATCH
            session.commit()
        ingest_selects = counter.selects

        counter.reset()
        with factory() as session:
            first = usage_ingest.process_billing(session)
            session.commit()
        billing_selects = counter.selects

        counter.reset()
        with factory() as session:
            second = usage_ingest.process_billing(session, recompute_event_ids=recompute_ids)
            session.commit()
        recompute_selects = counter.selects
    finally:
        event.remove(engine, "before_cursor_execute", counter)

    digest = _digest(factory)
    detail = (
        f"ingest SELECTs={ingest_selects} (max {MAX_INGEST_SELECTS}); "
        f"billing SELECTs={billing_selects} (max {MAX_BILLING_SELECTS}); "
        f"recompute SELECTs={recompute_selects} (max {MAX_RECOMPUTE_SELECTS}); "
        f"digest={digest}"
    )
    assert ingest_selects <= MAX_INGEST_SELECTS, detail
    assert billing_selects <= MAX_BILLING_SELECTS, detail
    assert recompute_selects <= MAX_RECOMPUTE_SELECTS, detail

    # Event counts per pass are part of the contract (recompute rewrites, never stacks).
    assert first == {"cost_billed": BATCH, "charge_billed": 450, "recomputed": 0}
    assert second == {"cost_billed": 50, "charge_billed": 45, "recomputed": 50}
    assert digest["event_rows"] == BATCH
    # 300 of the 500 events are actually charged; the other 200 fail or stay
    # unpriced (unknown model, NULL price row, unknown access point) and keep an
    # empty charge amount.
    assert digest["charge_rows"] == 300
    assert digest["digest"] == EXPECTED_DIGEST, detail


def test_ingest_deduplicates_ids_within_one_batch(engine_and_sessionmaker) -> None:
    """A page holding the same event_id twice adds it once instead of failing the flush."""
    _, factory = engine_and_sessionmaker
    seed = seed_channel(engine_and_sessionmaker[0], factory)
    started = 1_800_000_000_000
    events = [_event("evt_dup", started, seed) for _ in range(3)]
    events.append(_event("evt_uniq", started + 1, seed))
    with factory() as session:
        assert usage_ingest.ingest_usage_events(session, events) == 2
        session.commit()
        count = session.scalar(select(func.count()).select_from(GatewayUsageEventORM))
        assert count == 2
        # Replays still add nothing (idempotent ingest).
        assert usage_ingest.ingest_usage_events(session, events) == 0
        session.commit()
