"""Audit wave 2 A02/N01: cache buckets are netted once and NULL cache prices are pending."""

from __future__ import annotations

import pytest
from sqlalchemy import select
from tests.conftest import seed_channel

from l01_core.timeutil import now_ms
from l02_domain.models import UsageEvent
from l03_adapters.mock import MockAdapter
from l04_repo.orm import GatewayUsageEventORM, LedgerEntryORM, UpstreamModelORM, UserORM
from l05_service import notification_cache, report_cache, usage_ingest
from l06_api.deps import get_adapter

PATCH_URL = "/api/v1/upstream-models/umdl_test"
EMPTY_REPRICE = {"events": 0, "charge_micro": 0, "free_events": 0, "suspended_user_ids": []}


def _set_prices(
    factory,
    *,
    input_micro: int | None,
    output_micro: int | None,
    read_micro: int | None,
    write_micro: int | None,
    markup_bp: int = 12_000,
) -> None:
    with factory() as session:
        model = session.get(UpstreamModelORM, "umdl_test")
        assert model is not None
        model.cost_input_per_1m_micro = input_micro
        model.cost_output_per_1m_micro = output_micro
        model.cache_read_per_1m_micro = read_micro
        model.cache_write_per_1m_micro = write_micro
        model.markup_bp = markup_bp
        session.commit()


def _event(
    seed: dict,
    event_id: str,
    *,
    input_tokens: int,
    output_tokens: int = 0,
    cache_read_tokens: int = 0,
    cache_write_tokens: int = 0,
) -> UsageEvent:
    return UsageEvent(
        event_id=event_id,
        started_at_ms=now_ms(),
        http_status=200,
        requested_model="flagship",
        public_model="flagship",
        request_upstream_model="glm-5.3",
        upstream_model="glm-5.3",
        provider=seed["upstream_id"],
        api_key_id=seed["key_id"],
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        total_tokens=input_tokens + output_tokens,
        cache_read_tokens=cache_read_tokens,
        cache_write_tokens=cache_write_tokens,
    )


def _bill(factory, *events: UsageEvent):
    with factory() as session:
        assert usage_ingest.ingest_usage_events(session, events) == len(events)
        result = usage_ingest.bill_events(session)
        session.commit()
        return result


def _ledger_rows(factory, event_id: str) -> list[LedgerEntryORM]:
    with factory() as session:
        rows = list(
            session.scalars(select(LedgerEntryORM).where(LedgerEntryORM.ref_id == event_id)).all()
        )
        for row in rows:
            session.expunge(row)
        return rows


def _row(factory, event_id: str) -> GatewayUsageEventORM:
    with factory() as session:
        row = session.get(GatewayUsageEventORM, event_id)
        assert row is not None
        session.expunge(row)
        return row


def _use_mock_adapter(client) -> None:
    client.app.dependency_overrides[get_adapter] = lambda: MockAdapter()


def test_bill_events_audit_folded_80_example(engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(
        factory,
        input_micro=1_000_000,
        output_micro=2_000_000,
        read_micro=100_000,
        write_micro=1_500_000,
    )
    with factory() as session:
        user = session.get(UserORM, seed["user_id"])
        assert user is not None
        user.balance_micro = 10_000_000
        session.commit()

    event = _event(
        seed,
        "evt_audit_cache",
        input_tokens=1_000_000,
        cache_read_tokens=600_000,
        cache_write_tokens=200_000,
    )
    result = _bill(factory, event)
    assert (result.cost_billed, result.charge_billed) == (1, 1)

    row = _row(factory, "evt_audit_cache")
    assert row.cost_status == "ok"
    assert row.cost_amount_micro == 560_000
    assert row.cost_currency == "USD"
    assert row.charge_status == "ok"
    assert row.charge_amount_micro == 672_000
    assert row.charge_currency == "USD"

    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 9_328_000
    entries = _ledger_rows(factory, "evt_audit_cache")
    assert len(entries) == 1
    assert entries[0].ref_type == "usage_event"
    assert entries[0].kind == "charge"
    assert entries[0].delta_micro == -672_000
    assert entries[0].balance_after_micro == 9_328_000

    # A second pass bills nothing new and never deducts again.
    with factory() as session:
        second = usage_ingest.bill_events(session)
        session.commit()
        assert second.counts() == {"cost_billed": 0, "charge_billed": 0, "recomputed": 0}
        assert session.get(UserORM, seed["user_id"]).balance_micro == 9_328_000
    assert len(_ledger_rows(factory, "evt_audit_cache")) == 1


@pytest.mark.parametrize(
    ("event_id", "input_tokens", "output_tokens", "read", "write", "cost", "charge"),
    [
        ("evt_no_cache", 1000, 500, 0, 0, 7_500, 9_000),
        ("evt_read_only", 1000, 0, 400, 0, 1_900, 2_280),
        ("evt_write_only", 1000, 0, 0, 250, 2_375, 2_850),
        ("evt_folded_full", 1000, 0, 700, 300, 1_300, 1_560),
        ("evt_parallel", 100, 0, 150, 100, 600, 720),
        ("evt_parallel_zero_input", 0, 0, 200, 50, 300, 360),
    ],
)
def test_bill_events_cache_matrix(
    engine_and_sessionmaker, event_id, input_tokens, output_tokens, read, write, cost, charge
):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(
        factory,
        input_micro=2_500_000,
        output_micro=10_000_000,
        read_micro=1_000_000,
        write_micro=2_000_000,
    )
    event = _event(
        seed,
        event_id,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        cache_read_tokens=read,
        cache_write_tokens=write,
    )
    _bill(factory, event)
    row = _row(factory, event_id)
    assert row.cost_status == "ok"
    assert row.cost_amount_micro == cost
    assert row.charge_status == "ok"
    assert row.charge_amount_micro == charge
    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000 - charge
    entries = _ledger_rows(factory, event_id)
    assert len(entries) == 1
    assert entries[0].ref_type == "usage_event"
    assert entries[0].delta_micro == -charge


@pytest.mark.parametrize("missing", ["read", "write"])
def test_missing_cache_price_is_pending_and_never_charges(engine_and_sessionmaker, missing):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(
        factory,
        input_micro=2_500_000,
        output_micro=10_000_000,
        read_micro=None if missing == "read" else 1_000_000,
        write_micro=None if missing == "write" else 2_000_000,
    )
    event = _event(
        seed,
        "evt_missing_" + missing,
        input_tokens=1000,
        output_tokens=100,
        cache_read_tokens=400,
        cache_write_tokens=200,
    )
    _bill(factory, event)
    row = _row(factory, "evt_missing_" + missing)
    assert row.cost_status == "unpriced"
    assert row.cost_amount_micro is None
    assert row.cost_currency == ""
    assert row.charge_status == "unpriced"
    assert row.charge_amount_micro is None
    assert row.charge_currency == ""
    assert row.billed_at_ms is not None
    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000
    assert _ledger_rows(factory, "evt_missing_" + missing) == []


def test_zero_cache_tokens_do_not_need_cache_prices(engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(
        factory,
        input_micro=2_500_000,
        output_micro=10_000_000,
        read_micro=None,
        write_micro=None,
    )
    _bill(factory, _event(seed, "evt_zero_cache", input_tokens=1000, output_tokens=500))
    row = _row(factory, "evt_zero_cache")
    assert row.cost_status == "ok"
    assert row.cost_amount_micro == 7_500
    assert row.charge_status == "ok"
    assert row.charge_amount_micro == 9_000
    assert len(_ledger_rows(factory, "evt_zero_cache")) == 1


def test_explicit_zero_cache_prices_are_priced_not_missing(engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(
        factory,
        input_micro=2_500_000,
        output_micro=10_000_000,
        read_micro=0,
        write_micro=0,
    )
    _bill(
        factory,
        _event(
            seed,
            "evt_zero_cache_price",
            input_tokens=1000,
            cache_read_tokens=600,
            cache_write_tokens=200,
        ),
    )
    row = _row(factory, "evt_zero_cache_price")
    assert row.cost_status == "ok"
    assert row.cost_amount_micro == 500
    assert row.charge_status == "ok"
    assert row.charge_amount_micro == 600
    entries = _ledger_rows(factory, "evt_zero_cache_price")
    assert len(entries) == 1
    assert entries[0].delta_micro == -600


def test_all_explicit_zero_prices_bill_free_without_ledger(engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(factory, input_micro=0, output_micro=0, read_micro=0, write_micro=0)
    _bill(
        factory,
        _event(
            seed,
            "evt_free_cache",
            input_tokens=1000,
            cache_read_tokens=600,
            cache_write_tokens=200,
        ),
    )
    row = _row(factory, "evt_free_cache")
    assert row.cost_status == "ok"
    assert row.cost_amount_micro == 0
    assert row.charge_status == "free"
    assert row.charge_amount_micro == 0
    assert _ledger_rows(factory, "evt_free_cache") == []
    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000


@pytest.mark.parametrize(
    ("event_id", "input_micro", "output_micro", "input_tokens", "output_tokens"),
    [
        ("evt_missing_input", None, 10_000_000, 1000, 0),
        ("evt_missing_output", 2_500_000, None, 0, 500),
    ],
)
def test_missing_input_or_output_price_keeps_pending_behavior(
    engine_and_sessionmaker, event_id, input_micro, output_micro, input_tokens, output_tokens
):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(
        factory,
        input_micro=input_micro,
        output_micro=output_micro,
        read_micro=1_000_000,
        write_micro=2_000_000,
    )
    _bill(
        factory,
        _event(
            seed,
            event_id,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            cache_read_tokens=400,
            cache_write_tokens=100,
        ),
    )
    row = _row(factory, event_id)
    assert row.cost_status == "unpriced"
    assert row.cost_amount_micro is None
    assert row.charge_status == "unpriced"
    assert row.charge_amount_micro is None
    assert _ledger_rows(factory, event_id) == []


def test_patch_filling_cache_prices_reprices_pending_event_once(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(
        factory,
        input_micro=2_500_000,
        output_micro=10_000_000,
        read_micro=None,
        write_micro=None,
    )
    event = _event(
        seed,
        "evt_cache_pending",
        input_tokens=1000,
        output_tokens=2000,
        cache_read_tokens=5000,
        cache_write_tokens=1000,
    )
    _bill(factory, event)
    row = _row(factory, "evt_cache_pending")
    assert row.cost_status == "unpriced"
    assert row.cost_amount_micro is None
    assert row.charge_status == "unpriced"
    assert row.charge_amount_micro is None
    assert row.billed_at_ms is not None
    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000
    assert _ledger_rows(factory, "evt_cache_pending") == []

    count_before = client.get("/api/v1/notifications/count").json()["unread_count"]
    assert count_before >= 1
    assert notification_cache.size() == 1
    overview = client.get("/api/v1/reports/overview")
    assert overview.status_code == 200, overview.text
    assert report_cache.size() > 0

    _use_mock_adapter(client)
    # Filling only one cache price leaves the other used bucket missing: still pending.
    partial = client.patch(PATCH_URL, json={"cache_read_per_1m": "1.0"})
    assert partial.status_code == 200, partial.text
    assert partial.json()["reprice"] == EMPTY_REPRICE
    row = _row(factory, "evt_cache_pending")
    assert row.cost_status == "unpriced"
    assert row.charge_status == "unpriced"
    assert _ledger_rows(factory, "evt_cache_pending") == []

    filled = client.patch(PATCH_URL, json={"cache_write_per_1m": "0.5"})
    assert filled.status_code == 200, filled.text
    assert filled.json()["reprice"] == {
        "events": 1,
        "charge_micro": 33_600,
        "free_events": 0,
        "suspended_user_ids": [],
    }
    # N01 audit numbers: 1_000/2_000 input/output + 5_000/1_000 cache at
    # 2.5/10/1.0/0.5 USD per 1M => cost 28_000 micro, charge 33_600 micro.
    row = _row(factory, "evt_cache_pending")
    assert row.cost_status == "ok"
    assert row.cost_amount_micro == 28_000
    assert row.cost_currency == "USD"
    assert row.charge_status == "ok"
    assert row.charge_amount_micro == 33_600
    assert row.charge_currency == "USD"
    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000 - 33_600
    entries = _ledger_rows(factory, "evt_cache_pending")
    assert len(entries) == 1
    assert entries[0].ref_type == "usage_event"
    assert entries[0].kind == "charge"
    assert entries[0].delta_micro == -33_600
    assert entries[0].balance_after_micro == 50_000_000 - 33_600
    assert entries[0].currency == "USD"
    assert report_cache.size() == 0
    assert notification_cache.size() == 0
    assert client.get("/api/v1/notifications/count").json()["unread_count"] == count_before - 1

    # Re-running either billing or the pending reprice writes nothing more.
    with factory() as session:
        model = session.get(UpstreamModelORM, "umdl_test")
        assert model is not None
        assert usage_ingest.reprice_unpriced_events(session, [model]).as_dict() == EMPTY_REPRICE
        usage_ingest.bill_events(session)
        session.commit()
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000 - 33_600
    assert len(_ledger_rows(factory, "evt_cache_pending")) == 1

    # Changing an already-priced event's cache price does not rewrite history.
    changed = client.patch(PATCH_URL, json={"cache_read_per_1m": "2.0"})
    assert changed.status_code == 200, changed.text
    assert changed.json()["reprice"] == EMPTY_REPRICE
    row = _row(factory, "evt_cache_pending")
    assert row.cost_amount_micro == 28_000
    assert row.charge_amount_micro == 33_600
    with factory() as session:
        assert session.get(UpstreamModelORM, "umdl_test").cache_read_per_1m_micro == 2_000_000
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000 - 33_600
    assert len(_ledger_rows(factory, "evt_cache_pending")) == 1


def test_reprice_existing_charge_appends_only_difference(engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(
        factory,
        input_micro=2_500_000,
        output_micro=10_000_000,
        read_micro=1_000_000,
        write_micro=2_000_000,
    )
    _bill(
        factory,
        _event(
            seed,
            "evt_old_charge",
            input_tokens=1000,
            cache_read_tokens=400,
        ),
    )
    first = _row(factory, "evt_old_charge")
    assert (first.cost_amount_micro, first.charge_amount_micro) == (1_900, 2_280)

    # Simulate an older pending row that already owns its original charge.
    with factory() as session:
        row = session.get(GatewayUsageEventORM, "evt_old_charge")
        assert row is not None
        row.cost_status = "unpriced"
        row.cost_amount_micro = None
        row.cost_currency = ""
        row.charge_status = "unpriced"
        row.charge_amount_micro = None
        row.charge_currency = ""
        row.charge_user_id = seed["user_id"]
        model = session.get(UpstreamModelORM, "umdl_test")
        assert model is not None
        model.cache_read_per_1m_micro = 3_000_000
        session.commit()

    with factory() as session:
        model = session.get(UpstreamModelORM, "umdl_test")
        assert model is not None
        result = usage_ingest.reprice_unpriced_events(session, [model])
        session.commit()
    assert result.as_dict() == {
        "events": 1,
        "charge_micro": 960,
        "free_events": 0,
        "suspended_user_ids": [],
    }
    row = _row(factory, "evt_old_charge")
    assert row.cost_status == "ok"
    assert row.cost_amount_micro == 2_700
    assert row.charge_status == "ok"
    assert row.charge_amount_micro == 3_240
    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000 - 3_240
    entries = _ledger_rows(factory, "evt_old_charge")
    assert sorted((entry.ref_type, entry.delta_micro) for entry in entries) == [
        ("usage_event", -2_280),
        ("usage_event_adjust", -960),
    ]
    assert len([entry for entry in entries if entry.ref_type == "usage_event"]) == 1
    adjustment = next(entry for entry in entries if entry.ref_type == "usage_event_adjust")
    assert adjustment.balance_after_micro == 50_000_000 - 3_240

    # A later pass does not charge the same event again.
    with factory() as session:
        model = session.get(UpstreamModelORM, "umdl_test")
        assert model is not None
        assert usage_ingest.reprice_unpriced_events(session, [model]).as_dict() == EMPTY_REPRICE
        session.commit()
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000 - 3_240
    assert len(_ledger_rows(factory, "evt_old_charge")) == 2


def test_recompute_event_ids_uses_same_cache_helper_and_adjusts_delta(
    engine_and_sessionmaker,
):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(
        factory,
        input_micro=2_500_000,
        output_micro=10_000_000,
        read_micro=1_000_000,
        write_micro=2_000_000,
    )
    _bill(
        factory,
        _event(
            seed,
            "evt_recompute_cache",
            input_tokens=1000,
            cache_read_tokens=400,
        ),
    )
    with factory() as session:
        model = session.get(UpstreamModelORM, "umdl_test")
        assert model is not None
        model.cache_read_per_1m_micro = 3_000_000
        session.commit()

    with factory() as session:
        result = usage_ingest.bill_events(session, recompute_event_ids=["evt_recompute_cache"])
        session.commit()
        assert result.recomputed == 1
    row = _row(factory, "evt_recompute_cache")
    assert (row.cost_amount_micro, row.charge_amount_micro) == (2_700, 3_240)
    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000 - 3_240
    entries = _ledger_rows(factory, "evt_recompute_cache")
    assert sorted((entry.ref_type, entry.delta_micro) for entry in entries) == [
        ("usage_event", -2_280),
        ("usage_event_adjust", -960),
    ]


def test_markup_only_patch_reprices_charge_unpriced_event(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(
        factory,
        input_micro=2_500_000,
        output_micro=10_000_000,
        read_micro=None,
        write_micro=None,
        markup_bp=12_000,
    )
    # A legacy charge-unpriced row: cost is already known, only the charge is pending.
    with factory() as session:
        usage_ingest.ingest_usage_events(
            session,
            [_event(seed, "evt_markup_pending", input_tokens=1000, output_tokens=500)],
        )
        row = session.get(GatewayUsageEventORM, "evt_markup_pending")
        assert row is not None
        row.upstream_model_id = "umdl_test"
        row.public_model_id = "pmdl_test"
        row.billed_at_ms = now_ms()
        row.cost_status = "ok"
        row.cost_amount_micro = 7_500
        row.cost_currency = "USD"
        row.charge_status = "unpriced"
        row.charge_amount_micro = None
        row.charge_currency = ""
        session.commit()

    _use_mock_adapter(client)
    response = client.patch(PATCH_URL, json={"markup": "1.5"})
    assert response.status_code == 200, response.text
    assert response.json()["reprice"] == {
        "events": 1,
        "charge_micro": 11_250,
        "free_events": 0,
        "suspended_user_ids": [],
    }
    row = _row(factory, "evt_markup_pending")
    assert row.cost_status == "ok"
    assert row.cost_amount_micro == 7_500
    assert row.charge_status == "ok"
    assert row.charge_amount_micro == 11_250
    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000 - 11_250
    entries = _ledger_rows(factory, "evt_markup_pending")
    assert len(entries) == 1
    assert entries[0].delta_micro == -11_250
