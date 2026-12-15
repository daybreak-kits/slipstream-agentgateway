"""W10 ticket 42: adding a price re-prices that model's pending (unpriced) events.

The save feedback reports how many events were re-priced and how much was
deducted; an explicit zero price records "free" without touching the balance.
Re-pricing only touches events whose cost group is still unpriced, never the
priced history, and a deduction that drops a user below the line suspends keys.
"""

from __future__ import annotations

from sqlalchemy import select
from tests.conftest import seed_channel

from l01_core.crypto import AesGcmBox
from l01_core.timeutil import now_ms
from l02_domain.models import UsageEvent
from l03_adapters.mock import MockAdapter
from l04_repo.orm import (
    ApiKeyORM,
    ConfigRevisionORM,
    GatewayUsageEventORM,
    LedgerEntryORM,
    UserORM,
)
from l05_service import notification_cache, usage_ingest
from l05_service.client_keys import issue_client_key
from l05_service.rendering import build_render_plan
from l06_api.deps import get_adapter

PATCH_URL = "/api/v1/upstream-models/umdl_test"
IMPORT_URL = "/api/v1/prices/import"
COUNT_URL = "/api/v1/notifications/count"


def _add_user_key(factory, user_id: str, balance_micro: int) -> str:
    with factory() as session:
        session.add(
            UserORM(
                id=user_id,
                name=user_id,
                balance_micro=balance_micro,
                created_at_ms=now_ms(),
            )
        )
        session.flush()
        issued = issue_client_key(
            session, user_id=user_id, box=AesGcmBox("test-secret"), name=user_id
        )
        session.commit()
        return issued.key_id


def _unpriced_event(factory, seed, event_id: str, *, key_id: str, tokens: int = 1000) -> None:
    with factory() as session:
        event = UsageEvent(
            event_id=event_id,
            started_at_ms=now_ms(),
            http_status=200,
            requested_model="flagship",
            public_model="flagship",
            upstream_model="glm-5.3",
            provider=seed["upstream_id"],
            api_key_id=key_id,
            input_tokens=tokens,
            total_tokens=tokens,
        )
        assert usage_ingest.ingest_usage_events(session, [event]) == 1
        usage_ingest.process_billing(session)
        session.commit()


def _event_row(factory, event_id: str) -> GatewayUsageEventORM:
    with factory() as session:
        row = session.get(GatewayUsageEventORM, event_id)
        assert row is not None
        return row


def _ledger_rows(factory, event_id: str) -> list[LedgerEntryORM]:
    with factory() as session:
        return list(
            session.scalars(
                select(LedgerEntryORM).where(
                    LedgerEntryORM.ref_type == "usage_event",
                    LedgerEntryORM.ref_id == event_id,
                )
            ).all()
        )


def _use_mock_adapter(client) -> MockAdapter:
    adapter = MockAdapter()
    client.app.dependency_overrides[get_adapter] = lambda: adapter
    return adapter


def test_patch_price_reprices_pending_events_once(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _unpriced_event(factory, seed, "evt_pending", key_id=seed["key_id"])
    before = _event_row(factory, "evt_pending")
    assert before.cost_status == "unpriced"
    assert before.charge_status == "unpriced"
    assert before.billed_at_ms is not None
    billed_at = before.billed_at_ms
    _use_mock_adapter(client)

    response = client.patch(
        PATCH_URL,
        json={"cost_input_per_1m": "10", "cost_output_per_1m": "0"},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["reprice"] == {
        "events": 1,
        "charge_micro": 12_000,
        "free_events": 0,
        "suspended_user_ids": [],
    }

    row = _event_row(factory, "evt_pending")
    # 1000 input tokens x 10 USD/1M = 10_000 cost; x 1.2 markup = 12_000 charge.
    assert row.cost_status == "ok"
    assert row.cost_amount_micro == 10_000
    assert row.cost_currency == "USD"
    assert row.charge_status == "ok"
    assert row.charge_amount_micro == 12_000
    assert row.charge_currency == "USD"
    assert row.billed_at_ms == billed_at, "re-pricing must not move the billing watermark"
    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000 - 12_000
    ledger = _ledger_rows(factory, "evt_pending")
    assert len(ledger) == 1
    assert ledger[0].delta_micro == -12_000
    assert ledger[0].kind == "charge"

    # A later price edit leaves already-priced history frozen.
    again = client.patch(PATCH_URL, json={"cost_input_per_1m": "20"})
    assert again.status_code == 200, again.text
    assert again.json()["reprice"] == {
        "events": 0,
        "charge_micro": 0,
        "free_events": 0,
        "suspended_user_ids": [],
    }
    frozen = _event_row(factory, "evt_pending")
    assert frozen.cost_amount_micro == 10_000
    assert frozen.charge_amount_micro == 12_000
    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000 - 12_000


def test_zero_price_marks_pending_events_free_without_deduction(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _unpriced_event(factory, seed, "evt_free", key_id=seed["key_id"])
    _use_mock_adapter(client)

    response = client.patch(
        PATCH_URL,
        json={"cost_input_per_1m": "0", "cost_output_per_1m": "0"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["reprice"] == {
        "events": 1,
        "charge_micro": 0,
        "free_events": 1,
        "suspended_user_ids": [],
    }

    row = _event_row(factory, "evt_free")
    assert row.cost_status == "ok"
    assert row.cost_amount_micro == 0
    assert row.charge_status == "free"
    assert row.charge_amount_micro == 0
    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000
    assert _ledger_rows(factory, "evt_free") == []


def test_bulk_price_import_reprices_pending_events(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _unpriced_event(factory, seed, "evt_import", key_id=seed["key_id"])
    _use_mock_adapter(client)

    response = client.post(
        IMPORT_URL,
        json={
            "schema_version": 1,
            "upstream_models": [
                {
                    "id": "umdl_test",
                    "cost_input_per_1m": "10",
                    "cost_output_per_1m": "0",
                }
            ],
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["changed"] == 1
    assert body["missing"] == []
    assert body["skipped"] == 0
    assert body["reprice"] == {
        "events": 1,
        "charge_micro": 12_000,
        "free_events": 0,
        "suspended_user_ids": [],
    }

    row = _event_row(factory, "evt_import")
    assert row.cost_status == "ok"
    assert row.charge_amount_micro == 12_000
    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000 - 12_000


def test_reprice_deduction_below_the_line_suspends_the_key(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    key_id = _add_user_key(factory, "usr_low", 20_000)
    _unpriced_event(factory, seed, "evt_low", key_id=key_id)
    _use_mock_adapter(client)

    response = client.patch(
        PATCH_URL,
        json={"cost_input_per_1m": "10", "cost_output_per_1m": "0"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["reprice"]["events"] == 1
    assert response.json()["reprice"]["suspended_user_ids"] == ["usr_low"]

    with factory() as session:
        assert session.get(UserORM, "usr_low").balance_micro == 8_000
        assert session.get(ApiKeyORM, key_id).status == "active"
        revisions = session.scalars(select(ConfigRevisionORM)).all()
        assert len(revisions) == 1
        assert revisions[0].reason == "balance-suspend"
        assert key_id not in revisions[0].artifact
        ir, _credentials = build_render_plan(
            session, revision="rev_after_reprice", adapter=MockAdapter()
        )
        assert key_id not in {spec.id for spec in ir.api_keys}


def test_unpriced_worklist_moves_to_the_log_filter(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _unpriced_event(factory, seed, "evt_worklist", key_id=seed["key_id"])
    _use_mock_adapter(client)

    assert client.get("/api/v1/unpriced").status_code == 404
    # The SPA GET fallback makes an unknown POST a 405 rather than a 404; either
    # way there is no re-compute handler behind this path any more.
    assert client.post(
        "/api/v1/unpriced/recompute", json={"event_ids": ["evt_worklist"]}
    ).status_code in (404, 405)

    listed = client.get("/api/v1/logs", params={"query": "billing:unpriced"})
    assert listed.status_code == 200, listed.text
    body = listed.json()
    assert [item["event_id"] for item in body["items"]] == ["evt_worklist"]

    syntax = client.get("/api/v1/logs/query-syntax").json()
    assert any(token["token"] == "billing:unpriced" for token in syntax["tokens"])

    # Once priced, the same filter no longer lists the event.
    with factory() as session:
        row = session.get(GatewayUsageEventORM, "evt_worklist")
        assert row is not None
        row.cost_status = "ok"
        row.charge_status = "ok"
        session.commit()
    assert client.get("/api/v1/logs", params={"query": "billing:unpriced"}).json()["items"] == []


def test_a_finished_reprice_drops_the_cached_notification_list(client, engine_and_sessionmaker):
    """W16 ticket 146: 补价完成 is one of the five events that invalidate now."""
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _unpriced_event(factory, seed, "evt_cache_unpriced", key_id=seed["key_id"])
    _use_mock_adapter(client)

    before = client.get(COUNT_URL).json()["unread_count"]
    assert before >= 1, "待补价的事件应当在通知里"
    assert notification_cache.size() == 1

    response = client.patch(
        PATCH_URL,
        json={"cost_input_per_1m": "10", "cost_output_per_1m": "0"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["reprice"]["events"] == 1

    assert notification_cache.size() == 0, "补价完成后必须清掉通知缓存"
    assert client.get(COUNT_URL).json()["unread_count"] == before - 1
