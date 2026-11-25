"""票 41 甲-2：计费只处理新事件，重复跑不重复扣钱。

The billing pass selects only rows whose billed_at_ms is still NULL. A second
run therefore bills nothing and adds no ledger row; ingesting one more event
bills exactly that one. The legacy recompute_event_ids path keeps its old
semantics (re-price the named events, never re-read the whole table).
"""

from __future__ import annotations

from sqlalchemy import select
from tests.conftest import seed_channel

from l02_domain.models import UsageEvent
from l04_repo.orm import GatewayUsageEventORM, LedgerEntryORM, UpstreamModelORM
from l05_service import usage_ingest

T0 = 1_800_000_000_000


def _event(
    event_id: str,
    seed: dict,
    *,
    started_at_ms: int = T0,
    upstream_model: str = "glm-5.3",
    http_status: int = 200,
    input_tokens: int = 1000,
    output_tokens: int = 500,
) -> UsageEvent:
    return UsageEvent(
        event_id=event_id,
        started_at_ms=started_at_ms,
        http_status=http_status,
        requested_model="flagship",
        public_model="flagship",
        request_upstream_model=upstream_model,
        upstream_model=upstream_model,
        provider=seed["upstream_id"],
        api_key_id=seed["key_id"],
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        total_tokens=input_tokens + output_tokens,
    )


def _seed(engine_and_sessionmaker) -> dict:
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    with factory() as session:
        model = session.get(UpstreamModelORM, seed["upstream_model_id"])
        model.cost_input_per_1m_micro = 2_500_000
        model.cost_output_per_1m_micro = 10_000_000
        model.markup_bp = 12_000
        session.add_all(
            [
                UpstreamModelORM(
                    id="umdl_null",
                    upstream_id=seed["upstream_id"],
                    name="glm-null",
                    created_at_ms=T0,
                ),
                UpstreamModelORM(
                    id="umdl_fail",
                    upstream_id=seed["upstream_id"],
                    name="glm-fail",
                    created_at_ms=T0,
                ),
            ]
        )
        session.commit()
    return seed


def _ledger_rows(session) -> list[LedgerEntryORM]:
    return list(
        session.scalars(
            select(LedgerEntryORM)
            .where(LedgerEntryORM.ref_type == "usage_event")
            .order_by(LedgerEntryORM.balance_after_micro)
        ).all()
    )


def test_only_unbilled_events_are_billed(engine_and_sessionmaker) -> None:
    seed = _seed(engine_and_sessionmaker)
    _, factory = engine_and_sessionmaker
    with factory() as session:
        usage_ingest.ingest_usage_events(
            session,
            [
                _event("evt_1", seed),
                _event("evt_2", seed, started_at_ms=T0 + 1000),
            ],
        )
        first = usage_ingest.process_billing(session)
        session.commit()
        assert first == {"cost_billed": 2, "charge_billed": 2, "recomputed": 0}
        rows = session.scalars(select(GatewayUsageEventORM)).all()
        assert all(row.billed_at_ms is not None for row in rows)
        assert len(_ledger_rows(session)) == 2

    # Second run: nothing unbilled, nothing charged, no new ledger entry.
    with factory() as session:
        second = usage_ingest.process_billing(session)
        session.commit()
        assert second == {"cost_billed": 0, "charge_billed": 0, "recomputed": 0}
        assert len(_ledger_rows(session)) == 2
        assert session.query(GatewayUsageEventORM).count() == 2

    # One new event -> exactly one new charge.
    with factory() as session:
        usage_ingest.ingest_usage_events(session, [_event("evt_3", seed, started_at_ms=T0 + 2000)])
        third = usage_ingest.process_billing(session)
        session.commit()
        assert third == {"cost_billed": 1, "charge_billed": 1, "recomputed": 0}
        assert len(_ledger_rows(session)) == 3
        assert session.get(GatewayUsageEventORM, "evt_3").billed_at_ms is not None


def test_unpriced_and_failed_events_bill_without_charging(engine_and_sessionmaker) -> None:
    seed = _seed(engine_and_sessionmaker)
    _, factory = engine_and_sessionmaker
    with factory() as session:
        usage_ingest.ingest_usage_events(
            session,
            [
                _event("evt_null", seed, upstream_model="glm-null"),
                _event("evt_fail", seed, upstream_model="glm-fail", http_status=500),
            ],
        )
        result = usage_ingest.process_billing(session)
        session.commit()
        assert result == {"cost_billed": 2, "charge_billed": 1, "recomputed": 0}

        null_row = session.get(GatewayUsageEventORM, "evt_null")
        assert null_row.cost_status == "unpriced"
        assert null_row.cost_amount_micro is None
        assert null_row.charge_status == "unpriced"
        assert null_row.charge_amount_micro is None

        fail_row = session.get(GatewayUsageEventORM, "evt_fail")
        assert fail_row.cost_status == "ok"
        assert fail_row.cost_amount_micro == 0
        assert fail_row.charge_status == ""
        assert fail_row.charge_amount_micro is None
        assert _ledger_rows(session) == []


def test_recompute_event_ids_still_reprices_a_billed_event(engine_and_sessionmaker) -> None:
    seed = _seed(engine_and_sessionmaker)
    _, factory = engine_and_sessionmaker
    with factory() as session:
        usage_ingest.ingest_usage_events(session, [_event("evt_reprice", seed)])
        usage_ingest.process_billing(session)
        session.commit()
        original = session.get(GatewayUsageEventORM, "evt_reprice")
        assert original.charge_amount_micro == 9000

    with factory() as session:
        model = session.get(UpstreamModelORM, seed["upstream_model_id"])
        model.cost_input_per_1m_micro = 5_000_000
        session.commit()

    with factory() as session:
        result = usage_ingest.process_billing(session, recompute_event_ids=["evt_reprice"])
        session.commit()
        assert result == {"cost_billed": 1, "charge_billed": 1, "recomputed": 1}
        row = session.get(GatewayUsageEventORM, "evt_reprice")
        assert row.cost_amount_micro == 10_000
        assert row.charge_amount_micro == 12_000
        adjustments = session.scalars(
            select(LedgerEntryORM).where(LedgerEntryORM.ref_type == "usage_event_adjust")
        ).all()
        assert len(adjustments) == 1
        assert adjustments[0].delta_micro == -3000
        assert adjustments[0].balance_after_micro == 50_000_000 - 12_000

    # A stable second re-price writes no second adjustment (one slot per event).
    with factory() as session:
        usage_ingest.process_billing(session, recompute_event_ids=["evt_reprice"])
        session.commit()
        adjustments = session.scalars(
            select(LedgerEntryORM).where(LedgerEntryORM.ref_type == "usage_event_adjust")
        ).all()
        assert len(adjustments) == 1
