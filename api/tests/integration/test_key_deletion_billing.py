"""Audit wave 2 A05: deleting a client key must keep ownership for late usage."""

from __future__ import annotations

import pytest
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
    UpstreamModelORM,
    UserORM,
)
from l05_service import prices, usage_ingest
from l05_service.client_keys import MAX_KEYS_PER_USER, issue_client_key
from l05_service.rendering import build_render_plan
from l05_service.usage_pull import pull_once
from l06_api.deps import get_adapter
from l06_api.list_support import FILTER_COUNT_ALL_KEY

PATCH_URL = "/api/v1/upstream-models/umdl_test"


def _set_prices(
    factory,
    *,
    input_micro: int | None = 10_000_000,
    output_micro: int | None = 0,
    markup_bp: int = 12_000,
) -> None:
    with factory() as session:
        model = session.get(UpstreamModelORM, "umdl_test")
        assert model is not None
        model.cost_input_per_1m_micro = input_micro
        model.cost_output_per_1m_micro = output_micro
        model.markup_bp = markup_bp
        session.commit()


def _event(
    seed: dict,
    event_id: str,
    key_id: str | None,
    *,
    input_tokens: int = 1000,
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
        api_key_id=key_id,
        input_tokens=input_tokens,
        total_tokens=input_tokens,
    )


def _bill(factory, *events: UsageEvent):
    with factory() as session:
        assert usage_ingest.ingest_usage_events(session, events) == len(events)
        result = usage_ingest.bill_events(session)
        session.commit()
        return result


def _row(factory, event_id: str) -> GatewayUsageEventORM:
    with factory() as session:
        row = session.get(GatewayUsageEventORM, event_id)
        assert row is not None
        session.expunge(row)
        return row


def _ledger_rows(factory, event_id: str) -> list[LedgerEntryORM]:
    with factory() as session:
        rows = list(
            session.scalars(
                select(LedgerEntryORM)
                .where(LedgerEntryORM.ref_id == event_id)
                .order_by(LedgerEntryORM.created_at_ms, LedgerEntryORM.id)
            ).all()
        )
        for row in rows:
            session.expunge(row)
        return rows


def _use_mock_adapter(client) -> MockAdapter:
    adapter = MockAdapter()
    client.app.dependency_overrides[get_adapter] = lambda: adapter
    return adapter


def _rendered_key_ids(session) -> set[str]:
    ir, _credentials = build_render_plan(session, revision="rev_keys", adapter=MockAdapter())
    return {spec.id for spec in ir.api_keys}


def _key_status_counts(client, user_id: str) -> dict[str, int]:
    response = client.get("/api/v1/api-keys/filter-counts", params={"user_id": user_id})
    assert response.status_code == 200, response.text
    groups = {group["key"]: group["counts"] for group in response.json()["groups"]}
    return groups["status"]


def test_delete_before_pull_still_charges_original_owner(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(factory, input_micro=1_000_000, output_micro=0)
    with factory() as session:
        user = session.get(UserORM, seed["user_id"])
        assert user is not None
        user.balance_micro = 10_000_000
        session.commit()
    key_id = seed["key_id"]
    _use_mock_adapter(client)

    deleted = client.delete(f"/api/v1/api-keys/{key_id}")
    assert deleted.status_code == 204, deleted.text
    with factory() as session:
        key = session.get(ApiKeyORM, key_id)
        assert key is not None, "deleting a key must keep a tombstone row"
        assert key.status == "deleted"
        assert key.user_id == seed["user_id"]
        assert key.name == "密钥 1"
        assert key_id not in _rendered_key_ids(session)

    result = _bill(
        factory,
        _event(seed, "evt_deleted_before_pull", key_id, input_tokens=1_000_000),
    )
    assert (result.cost_billed, result.charge_billed) == (1, 1)
    row = _row(factory, "evt_deleted_before_pull")
    assert row.api_key_id == key_id
    assert row.api_key_name == "密钥 1"
    assert row.cost_status == "ok"
    assert row.cost_amount_micro == 1_000_000
    assert row.charge_status == "ok"
    assert row.charge_user_id == seed["user_id"]
    assert row.charge_amount_micro == 1_200_000
    assert row.charge_currency == "USD"
    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 8_800_000
    ledger = _ledger_rows(factory, "evt_deleted_before_pull")
    assert len(ledger) == 1
    assert ledger[0].ref_type == "usage_event"
    assert ledger[0].kind == "charge"
    assert ledger[0].delta_micro == -1_200_000
    assert ledger[0].balance_after_micro == 8_800_000


def test_deleted_key_is_hidden_404_and_frees_name_and_counters(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    user_id = seed["user_id"]
    key_id = seed["key_id"]
    _use_mock_adapter(client)

    deleted = client.delete(f"/api/v1/api-keys/{key_id}")
    assert deleted.status_code == 204, deleted.text
    with factory() as session:
        tombstone = session.get(ApiKeyORM, key_id)
        assert tombstone is not None
        assert (tombstone.status, tombstone.user_id, tombstone.name) == (
            "deleted",
            user_id,
            "密钥 1",
        )
        assert key_id not in _rendered_key_ids(session)

    assert [
        row for row in client.get("/api/v1/api-keys").json()["items"] if row["user_id"] == user_id
    ] == []
    assert (
        client.get("/api/v1/api-keys", params={"status": "deleted", "user_id": user_id}).json()[
            "items"
        ]
        == []
    )
    assert client.get(f"/api/v1/api-keys/{key_id}").status_code == 404
    assert client.patch(f"/api/v1/api-keys/{key_id}", json={"name": "复活"}).status_code == 404
    assert (
        client.patch(f"/api/v1/api-keys/{key_id}/status", json={"status": "active"}).status_code
        == 404
    )
    assert client.post(f"/api/v1/api-keys/{key_id}/rotate").status_code == 404
    assert client.post(f"/api/v1/api-keys/{key_id}/reveal").status_code == 404
    assert client.delete(f"/api/v1/api-keys/{key_id}").status_code == 404

    counts = _key_status_counts(client, user_id)
    assert counts[FILTER_COUNT_ALL_KEY] == 0
    assert counts["active"] == 0 and counts["disabled"] == 0
    assert "deleted" not in counts
    assert client.get(f"/api/v1/users/{user_id}").json()["key_count"] == 0

    issued = client.post(f"/api/v1/users/{user_id}/api-keys", json={})
    assert issued.status_code == 201, issued.text
    new_key = issued.json()
    assert new_key["id"] != key_id
    assert new_key["name"] == "密钥 1", "a deleted tombstone must not block reusing its name"
    remaining = client.get("/api/v1/api-keys").json()["items"]
    mine = [row for row in remaining if row["user_id"] == user_id]
    assert [(row["id"], row["name"], row["status"]) for row in mine] == [
        (new_key["id"], "密钥 1", "active")
    ]
    counts = _key_status_counts(client, user_id)
    assert counts == {FILTER_COUNT_ALL_KEY: 1, "active": 1, "disabled": 0}
    assert client.get(f"/api/v1/users/{user_id}").json()["key_count"] == 1
    with factory() as session:
        rendered = _rendered_key_ids(session)
        assert key_id not in rendered and new_key["id"] in rendered
        old = session.get(ApiKeyORM, key_id)
        assert old is not None
        assert (old.status, old.user_id, old.name) == ("deleted", user_id, "密钥 1")


def test_deleted_tombstone_does_not_count_toward_fifty_key_quota(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    user_id = seed["user_id"]
    _use_mock_adapter(client)
    with factory() as session:
        box = AesGcmBox("test-secret")
        for _ in range(MAX_KEYS_PER_USER - 1):
            issue_client_key(session, user_id=user_id, box=box)
        session.commit()

    deleted = client.delete(f"/api/v1/api-keys/{seed['key_id']}")
    assert deleted.status_code == 204, deleted.text
    issued = client.post(f"/api/v1/users/{user_id}/api-keys", json={})
    assert issued.status_code == 201, issued.text
    # Live keys still hold 密钥 2..50, so the next default skips the collision.
    assert issued.json()["name"] == "密钥 51"

    denied = client.post(f"/api/v1/users/{user_id}/api-keys", json={})
    assert denied.status_code == 409
    assert "50" in denied.json()["message"]
    with factory() as session:
        keys = session.scalars(select(ApiKeyORM).where(ApiKeyORM.user_id == user_id)).all()
        assert len(keys) == MAX_KEYS_PER_USER + 1
        assert sum(1 for key in keys if key.status == "deleted") == 1
        assert sum(1 for key in keys if key.status != "deleted") == MAX_KEYS_PER_USER


def test_reissued_key_call_deducts_and_crossing_suspends(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(factory, input_micro=10_000_000, output_micro=0)
    with factory() as session:
        user = session.get(UserORM, seed["user_id"])
        assert user is not None
        user.balance_micro = 15_000
        session.commit()
    _use_mock_adapter(client)

    assert client.delete(f"/api/v1/api-keys/{seed['key_id']}").status_code == 204
    issued = client.post(f"/api/v1/users/{seed['user_id']}/api-keys", json={})
    assert issued.status_code == 201, issued.text
    new_key_id = issued.json()["id"]
    with factory() as session:
        rendered = _rendered_key_ids(session)
        assert seed["key_id"] not in rendered
        assert new_key_id in rendered

    pull_adapter = MockAdapter(usage_events=(_event(seed, "evt_reissued_call", new_key_id),))
    with factory() as session:
        assert pull_once(session, pull_adapter) == 1
        session.commit()
        assert session.get(UserORM, seed["user_id"]).balance_micro == 3_000
        revisions = list(session.scalars(select(ConfigRevisionORM)).all())
        suspended = [revision for revision in revisions if revision.reason == "balance-suspend"]
        assert len(suspended) == 1
        assert new_key_id not in suspended[0].artifact
        assert seed["key_id"] not in suspended[0].artifact
        row = session.get(GatewayUsageEventORM, "evt_reissued_call")
        assert row is not None
        assert row.charge_status == "ok"
        assert row.charge_user_id == seed["user_id"]
        assert row.charge_amount_micro == 12_000
        assert row.api_key_id == new_key_id
    ledger = _ledger_rows(factory, "evt_reissued_call")
    assert [(entry.ref_type, entry.delta_micro) for entry in ledger] == [("usage_event", -12_000)]


def test_paid_history_survives_later_key_delete(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(factory, input_micro=1_000_000, output_micro=0)
    key_id = seed["key_id"]
    _bill(factory, _event(seed, "evt_paid_before_delete", key_id))
    before = _row(factory, "evt_paid_before_delete")
    assert before.charge_status == "ok"
    assert before.charge_user_id == seed["user_id"]
    assert before.charge_amount_micro == 1_200
    before_ledger = _ledger_rows(factory, "evt_paid_before_delete")
    assert len(before_ledger) == 1

    _use_mock_adapter(client)
    assert client.delete(f"/api/v1/api-keys/{key_id}").status_code == 204
    after = _row(factory, "evt_paid_before_delete")
    assert after.api_key_id == key_id
    assert after.api_key_name == before.api_key_name
    assert after.cost_status == before.cost_status
    assert after.cost_amount_micro == before.cost_amount_micro
    assert after.charge_status == "ok"
    assert after.charge_user_id == seed["user_id"]
    assert after.charge_amount_micro == before.charge_amount_micro
    assert after.billed_at_ms == before.billed_at_ms
    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000 - 1_200
        key = session.get(ApiKeyORM, key_id)
        assert key is not None and key.status == "deleted"
    after_ledger = _ledger_rows(factory, "evt_paid_before_delete")
    assert [(entry.ref_type, entry.delta_micro) for entry in after_ledger] == [
        ("usage_event", -1_200)
    ]


@pytest.mark.parametrize("key_id", [None, "key_never_existed"])
def test_ownerless_positive_charge_stays_pending_and_is_not_revenue(
    client, engine_and_sessionmaker, key_id
):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(factory, input_micro=10_000_000, output_micro=0)
    event_id = "evt_no_owner_" + (key_id or "none")
    _bill(factory, _event(seed, event_id, key_id))

    row = _row(factory, event_id)
    assert row.api_key_id is None
    assert row.cost_status == "ok"
    assert row.cost_amount_micro == 10_000
    assert row.cost_currency == "USD"
    assert row.charge_user_id is None
    assert row.charge_status == "unpriced"
    assert row.charge_amount_micro is None
    assert row.charge_currency == ""
    assert row.billed_at_ms is not None
    assert _ledger_rows(factory, event_id) == []
    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000
        report = prices.margin_report(session)
    usd = report["by_currency"]["USD"]
    assert usd["cost_micro"] == 10_000
    assert usd["charge_micro"] == 0

    listed = client.get("/api/v1/logs", params={"query": "billing:unpriced"})
    assert listed.status_code == 200, listed.text
    assert event_id in {item["event_id"] for item in listed.json()["items"]}

    # A later reprice pass must keep the same non-ok charge state and keep the cost fact.
    _use_mock_adapter(client)
    changed = client.patch(PATCH_URL, json={"markup": "1.5"})
    assert changed.status_code == 200, changed.text
    assert changed.json()["reprice"]["events"] == 0
    still = _row(factory, event_id)
    assert still.cost_status == "ok"
    assert still.cost_amount_micro == 10_000
    assert still.charge_status == "unpriced"
    assert still.charge_amount_micro is None
    assert still.charge_user_id is None
    assert _ledger_rows(factory, event_id) == []


def test_ownerless_unpriced_reprice_keeps_cost_fact_and_pending_charge(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(factory, input_micro=None, output_micro=None)
    event_id = "evt_ownerless_unpriced"
    _bill(factory, _event(seed, event_id, None))
    before = _row(factory, event_id)
    assert (before.cost_status, before.cost_amount_micro) == ("unpriced", None)
    assert before.charge_status == "unpriced"

    _use_mock_adapter(client)
    changed = client.patch(
        PATCH_URL,
        json={"cost_input_per_1m": "10", "cost_output_per_1m": "0"},
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["reprice"] == {
        "events": 0,
        "charge_micro": 0,
        "free_events": 0,
        "suspended_user_ids": [],
    }
    after = _row(factory, event_id)
    assert after.cost_status == "ok"
    assert after.cost_amount_micro == 10_000
    assert after.cost_currency == "USD"
    assert after.charge_user_id is None
    assert after.charge_status == "unpriced"
    assert after.charge_amount_micro is None
    assert after.charge_currency == ""
    assert after.billed_at_ms is not None
    assert _ledger_rows(factory, event_id) == []
    with factory() as session:
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000
        report = prices.margin_report(session)
    assert report["by_currency"]["USD"]["cost_micro"] == 10_000
    assert report["by_currency"]["USD"]["charge_micro"] == 0


def test_ownerless_recompute_does_not_finalize_ok(engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(factory, input_micro=10_000_000, output_micro=0)
    event_id = "evt_ownerless_recompute"
    _bill(factory, _event(seed, event_id, None))
    with factory() as session:
        result = usage_ingest.bill_events(session, recompute_event_ids=[event_id])
        session.commit()
        assert result.recomputed == 1
    row = _row(factory, event_id)
    assert row.cost_status == "ok"
    assert row.cost_amount_micro == 10_000
    assert row.charge_status == "unpriced"
    assert row.charge_amount_micro is None
    assert row.charge_user_id is None
    assert _ledger_rows(factory, event_id) == []


@pytest.mark.parametrize("delete_before_bill", [False, True])
def test_unpriced_event_reprices_to_deleted_key_owner(
    client, engine_and_sessionmaker, delete_before_bill
):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_prices(factory, input_micro=None, output_micro=None)
    key_id = seed["key_id"]
    event_id = "evt_unpriced_deleted_" + ("before" if delete_before_bill else "after")
    event = _event(seed, event_id, key_id)
    _use_mock_adapter(client)

    if delete_before_bill:
        assert client.delete(f"/api/v1/api-keys/{key_id}").status_code == 204
        _bill(factory, event)
    else:
        _bill(factory, event)
        assert client.delete(f"/api/v1/api-keys/{key_id}").status_code == 204
    pending = _row(factory, event_id)
    assert pending.api_key_id == key_id
    assert pending.cost_status == "unpriced"
    assert pending.charge_status == "unpriced"
    assert pending.charge_amount_micro is None
    # Ownership is already known from the tombstone; only the price is missing.
    assert pending.charge_user_id == seed["user_id"]
    assert _ledger_rows(factory, event_id) == []

    response = client.patch(
        PATCH_URL,
        json={"cost_input_per_1m": "10", "cost_output_per_1m": "0"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["reprice"] == {
        "events": 1,
        "charge_micro": 12_000,
        "free_events": 0,
        "suspended_user_ids": [],
    }
    priced = _row(factory, event_id)
    assert priced.cost_status == "ok"
    assert priced.cost_amount_micro == 10_000
    assert priced.charge_status == "ok"
    assert priced.charge_user_id == seed["user_id"]
    assert priced.charge_amount_micro == 12_000
    assert priced.api_key_id == key_id
    with factory() as session:
        key = session.get(ApiKeyORM, key_id)
        assert key is not None and key.status == "deleted"
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000 - 12_000
    ledger = _ledger_rows(factory, event_id)
    assert [(entry.ref_type, entry.delta_micro) for entry in ledger] == [("usage_event", -12_000)]
