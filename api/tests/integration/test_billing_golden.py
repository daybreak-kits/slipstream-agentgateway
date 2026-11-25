"""Golden rule: event -> cost/charge groups on the event row use one number.

W10 moved the money groups onto gateway_usage_events; the ledger still records
one debit per charged event (ref_type="usage_event"). ADR-020 pricing keeps cost
+ markup on the model row; cache columns are on that row too.
"""

from __future__ import annotations

from tests.conftest import seed_channel

from l02_domain.models import UsageEvent
from l04_repo.orm import GatewayUsageEventORM, LedgerEntryORM, UpstreamModelORM, UserORM
from l05_service import usage_ingest


def _seed_prices(factory, seed: dict) -> None:
    with factory() as session:
        model = session.get(UpstreamModelORM, seed["upstream_model_id"])
        model.cost_input_per_1m_micro = 2_500_000
        model.cost_output_per_1m_micro = 10_000_000
        model.markup_bp = 12_000
        session.commit()


def test_one_event_prices_cost_once_and_writes_consistent_rows(
    engine_and_sessionmaker,
) -> None:
    _, factory = engine_and_sessionmaker
    seed = seed_channel(engine_and_sessionmaker[0], factory)
    now = 1_800_000_000_000
    _seed_prices(factory, seed)

    event = UsageEvent(
        event_id="evt_golden",
        started_at_ms=now,
        http_status=200,
        public_model="flagship",
        upstream_model="glm-5.3",
        provider=seed["upstream_id"],
        api_key_id=seed["key_id"],
        input_tokens=1000,
        output_tokens=2000,
        total_tokens=3000,
    )
    with factory() as session:
        assert usage_ingest.ingest_usage_events(session, [event]) == 1
        result = usage_ingest.process_billing(session)
        session.commit()

        row = session.get(GatewayUsageEventORM, "evt_golden")
        # 1000 x 2.5 + 2000 x 10 = 22_500 micro cost; x 1.2 markup = 27_000 charge.
        assert row.cost_amount_micro == 22_500
        assert row.cost_status == "ok"
        assert row.charge_amount_micro == 27_000
        assert row.charge_status == "ok"
        assert row.charge_user_id == seed["user_id"]
        assert result["cost_billed"] == 1
        assert result["charge_billed"] == 1

        user = session.get(UserORM, seed["user_id"])
        assert user.balance_micro == 50_000_000 - 27_000
        ledger = session.query(LedgerEntryORM).filter_by(ref_id="evt_golden").one()
        assert ledger.ref_type == "usage_event"
        assert ledger.delta_micro == -27_000
        assert ledger.balance_after_micro == user.balance_micro

        # Re-pricing is idempotent: same numbers, no extra ledger debit.
        ledger_before = session.query(LedgerEntryORM).count()
        balance_before = session.get(UserORM, seed["user_id"]).balance_micro
        usage_ingest.process_billing(session, recompute_event_ids=["evt_golden"])
        session.commit()
        assert session.query(GatewayUsageEventORM).count() == 1
        again = session.get(GatewayUsageEventORM, "evt_golden")
        assert (again.cost_amount_micro, again.charge_amount_micro) == (22_500, 27_000)
        assert session.query(LedgerEntryORM).count() == ledger_before
        assert session.get(UserORM, seed["user_id"]).balance_micro == balance_before
