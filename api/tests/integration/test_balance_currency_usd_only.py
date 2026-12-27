"""Audit wave 3 A07: prepaid balance writes accept USD only; history stays readable."""

from __future__ import annotations

import pytest
from sqlalchemy import select
from tests.conftest import seed_channel

from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import now_ms
from l03_adapters.mock import MockAdapter
from l04_repo.orm import (
    AuditLogORM,
    ConfigRevisionORM,
    IdempotencyKeyORM,
    LedgerEntryORM,
    UserORM,
)
from l05_service import balances, crud
from l06_api.deps import get_adapter

HEADER = "Idempotency-Key"
BATCH = "/api/v1/users/batch"
BAD_CURRENCIES = ["CNY", "JPY"]
BAD_SPELLINGS = ["usd", "Usd", " USD ", "USD "]


def _use_mock_adapter(client) -> MockAdapter:
    adapter = MockAdapter()
    client.app.dependency_overrides[get_adapter] = lambda: adapter
    return adapter


def _write_state(factory, user_id: str | None = None) -> dict:
    """Everything a write could persist: balance, ledger, audit, config, idempotency."""
    with factory() as session:
        user = session.get(UserORM, user_id) if user_id is not None else None
        ledger = session.scalars(select(LedgerEntryORM).order_by(LedgerEntryORM.id)).all()
        audit = session.scalars(select(AuditLogORM).order_by(AuditLogORM.id)).all()
        revisions = session.scalars(select(ConfigRevisionORM).order_by(ConfigRevisionORM.id)).all()
        stubs = session.scalars(select(IdempotencyKeyORM).order_by(IdempotencyKeyORM.id)).all()
        return {
            "balance": int(user.balance_micro or 0) if user is not None else None,
            "ledger": [
                (
                    row.id,
                    row.user_id,
                    row.kind,
                    row.delta_micro,
                    row.balance_after_micro,
                    row.currency,
                    row.ref_type,
                    row.ref_id,
                    row.note,
                    row.created_by,
                    row.created_at_ms,
                )
                for row in ledger
            ],
            "audit": [(row.id, row.action, row.entity_type, row.entity_id) for row in audit],
            "revisions": [(row.id, row.reason, row.artifact_hash) for row in revisions],
            "idempotency": [
                (row.id, row.actor_id, row.key, row.operation, row.fingerprint, row.response_json)
                for row in stubs
            ],
        }


def _assert_unchanged(factory, before: dict, user_id: str | None = None) -> None:
    after = _write_state(factory, user_id)
    assert after == before


@pytest.mark.parametrize("currency", BAD_CURRENCIES)
def test_http_topup_adjust_refund_reject_non_usd_without_any_write(
    client, engine_and_sessionmaker, currency
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    _use_mock_adapter(client)
    before = _write_state(factory, user_id)
    assert before["balance"] == 50_000_000
    assert before["ledger"] == []

    attempts = [
        (
            f"/api/v1/users/{user_id}/balance",
            {"amount_micro": 100_000_000, "currency": currency, "note": "A07 bad topup"},
            "a07-bad-topup",
        ),
        (
            f"/api/v1/users/{user_id}/balance/adjust",
            {"delta_micro": 100_000_000, "currency": currency, "note": "A07 bad adjust"},
            "a07-bad-adjust",
        ),
        (
            f"/api/v1/users/{user_id}/balance/adjust",
            {"delta_micro": -100_000_000, "currency": currency, "note": "A07 bad neg adjust"},
            "a07-bad-adjust-neg",
        ),
        (
            f"/api/v1/users/{user_id}/balance/refund",
            {
                "user_id": user_id,
                "amount_micro": 100_000_000,
                "currency": currency,
                "charge_entry_id": "led_a07_missing",
                "note": "A07 bad refund",
            },
            "a07-bad-refund",
        ),
    ]
    for url, body, key in attempts:
        response = client.post(url, json=body, headers={HEADER: key + "-" + currency})
        assert response.status_code == 422, response.text
        payload = response.json()
        assert payload["code"] == "VALIDATION_ERROR"
        assert "USD" in response.text
        _assert_unchanged(factory, before, user_id)
        assert all(row.key != key + "-" + currency for row in _stub_rows(factory))


@pytest.mark.parametrize("currency", BAD_SPELLINGS)
def test_currency_spelling_is_not_silently_rewritten(client, engine_and_sessionmaker, currency):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    _use_mock_adapter(client)
    before = _write_state(factory, user_id)
    variants = [
        (f"/api/v1/users/{user_id}/balance", {"amount_micro": 5000}),
        (f"/api/v1/users/{user_id}/balance/adjust", {"delta_micro": 5000}),
        (f"/api/v1/users/{user_id}/balance/refund", {"user_id": user_id, "amount_micro": 5000}),
    ]
    for index, (url, fields) in enumerate(variants):
        response = client.post(
            url,
            json={**fields, "currency": currency},
            headers={HEADER: f"a07-spelling-{index}"},
        )
        assert response.status_code == 422, response.text
        assert response.json()["code"] == "VALIDATION_ERROR"
        assert "USD" in response.text
        _assert_unchanged(factory, before, user_id)


@pytest.mark.parametrize("currency", BAD_CURRENCIES + BAD_SPELLINGS)
def test_create_user_with_non_usd_initial_balance_books_nothing(
    client, engine_and_sessionmaker, currency
):
    _, factory = engine_and_sessionmaker
    _use_mock_adapter(client)
    before = _write_state(factory)
    name = "A07 非USD建号"
    response = client.post(
        "/api/v1/users",
        json={"name": name, "balance_micro": 100_000_000, "currency": currency},
        headers={HEADER: "a07-bad-create-" + currency.strip()},
    )
    assert response.status_code == 422, response.text
    assert response.json()["code"] == "VALIDATION_ERROR"
    assert "USD" in response.text
    with factory() as session:
        assert session.scalars(select(UserORM).where(UserORM.name == name)).first() is None
    _assert_unchanged(factory, before)


def test_zero_initial_balance_still_rejects_non_usd_currency(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _use_mock_adapter(client)
    before = _write_state(factory)
    response = client.post(
        "/api/v1/users",
        json={"name": "A07 零余额非USD", "balance_micro": 0, "currency": "CNY"},
    )
    assert response.status_code == 422, response.text
    assert response.json()["code"] == "VALIDATION_ERROR"
    with factory() as session:
        assert (
            session.scalars(select(UserORM).where(UserORM.name == "A07 零余额非USD")).first()
            is None
        )
    _assert_unchanged(factory, before)


@pytest.mark.parametrize("currency", BAD_CURRENCIES + BAD_SPELLINGS)
def test_batch_topup_rejects_non_usd_without_any_write(client, engine_and_sessionmaker, currency):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    _use_mock_adapter(client)
    before = _write_state(factory, user_id)
    response = client.patch(
        BATCH,
        json={
            "ids": [user_id],
            "action": "topup",
            "amount_micro": 500_000,
            "currency": currency,
            "note": "A07 bad batch",
        },
        headers={HEADER: "a07-bad-batch-" + currency.strip()},
    )
    assert response.status_code == 422, response.text
    assert response.json()["code"] == "VALIDATION_ERROR"
    assert "USD" in response.text
    _assert_unchanged(factory, before, user_id)


def _stub_rows(factory) -> list[IdempotencyKeyORM]:
    with factory() as session:
        return list(session.scalars(select(IdempotencyKeyORM)).all())


@pytest.mark.parametrize("currency", BAD_CURRENCIES + ["usd", " USD "])
def test_balance_service_entries_reject_non_usd_without_any_write(
    engine_and_sessionmaker, currency
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    before = _write_state(factory, user_id)
    with factory() as session:
        user = session.get(UserORM, user_id)
        assert user is not None
        calls = [
            lambda: balances.record_topup(
                session,
                user_id=user_id,
                amount_micro=100_000_000,
                currency=currency,
                created_by="a07",
            ),
            lambda: balances.record_adjust(
                session,
                user_id=user_id,
                delta_micro=100_000_000,
                currency=currency,
                created_by="a07",
            ),
            lambda: balances.record_refund(
                session,
                user_id=user_id,
                amount_micro=100_000_000,
                currency=currency,
                ref_type="usage_event",
                ref_id="led_a07_missing",
                created_by="a07",
            ),
            lambda: balances.deduct_for_charge(
                session, user=user, amount_micro=100_000, currency=currency, event_id="evt_a07_bad"
            ),
            lambda: balances._apply_delta(
                session, user, kind="topup", delta_micro=100_000, currency=currency
            ),
        ]
        for call in calls:
            with pytest.raises(AppError) as refused:
                call()
            assert refused.value.code == ErrorCode.VALIDATION_ERROR
            assert refused.value.status_code == 422
            assert "USD" in refused.value.message
        session.rollback()
    _assert_unchanged(factory, before, user_id)


def test_crud_create_user_entry_rejects_non_usd(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    before = _write_state(factory)
    for suffix, currency in enumerate(["CNY", "JPY", "usd", " USD "]):
        with factory() as session:
            with pytest.raises(AppError) as refused:
                crud.create_user(
                    session,
                    name=f"A07 CRUD {suffix}",
                    username=f"a07-crud-{suffix}",
                    password_hash="hash",
                    balance_micro=100_000,
                    currency=currency,
                    actor="pytest",
                )
            assert refused.value.code == ErrorCode.VALIDATION_ERROR
            assert refused.value.status_code == 422
            assert "USD" in refused.value.message
            session.rollback()
    _assert_unchanged(factory, before)


def test_usd_all_http_entries_succeed_with_explicit_usd_and_defaults(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    _use_mock_adapter(client)

    topup_body = {"amount_micro": 1_000, "currency": "USD", "note": "A07 USD topup"}
    topup = client.post(
        f"/api/v1/users/{user_id}/balance", json=topup_body, headers={HEADER: "a07-usd-topup"}
    )
    assert topup.status_code == 200, topup.text
    assert topup.json()["balance_after_micro"] == 50_001_000
    # Same idempotency key replays, never books twice.
    replay = client.post(
        f"/api/v1/users/{user_id}/balance", json=topup_body, headers={HEADER: "a07-usd-topup"}
    )
    assert replay.status_code == 200 and replay.json() == topup.json()

    adjust = client.post(
        f"/api/v1/users/{user_id}/balance/adjust",
        json={"delta_micro": -500, "currency": "USD", "note": "A07 USD adjust"},
        headers={HEADER: "a07-usd-adjust"},
    )
    assert adjust.status_code == 200, adjust.text
    assert adjust.json()["balance_after_micro"] == 50_000_500

    refund = client.post(
        f"/api/v1/users/{user_id}/balance/refund",
        json={
            "user_id": user_id,
            "amount_micro": 300,
            "currency": "USD",
            "charge_entry_id": "led_a07_missing",
            "note": "A07 USD refund",
        },
        headers={HEADER: "a07-usd-refund"},
    )
    assert refund.status_code == 200, refund.text
    assert refund.json()["balance_after_micro"] == 50_000_800

    created = client.post(
        "/api/v1/users",
        json={"name": "A07 USD 建号", "balance_micro": 5_000, "currency": "USD"},
        headers={HEADER: "a07-usd-create"},
    )
    assert created.status_code == 201, created.text
    new_user_id = created.json()["id"]
    assert created.json()["balance_micro"] == 5_000

    batch_body = {
        "ids": [new_user_id],
        "action": "topup",
        "amount_micro": 2_000,
        "currency": "USD",
        "note": "A07 USD batch",
    }
    batch = client.patch(BATCH, json=batch_body, headers={HEADER: "a07-usd-batch"})
    assert batch.status_code == 200, batch.text
    assert batch.json()["changed"] == [new_user_id]
    assert client.get(f"/api/v1/users/{new_user_id}").json()["balance_micro"] == 7_000
    batch_replay = client.patch(BATCH, json=batch_body, headers={HEADER: "a07-usd-batch"})
    assert batch_replay.status_code == 200 and batch_replay.json() == batch.json()

    with factory() as session:
        user_rows = session.scalars(
            select(LedgerEntryORM).where(LedgerEntryORM.user_id == user_id)
        ).all()
        assert {
            (row.kind, row.delta_micro, row.balance_after_micro, row.currency) for row in user_rows
        } == {
            ("topup", 1_000, 50_001_000, "USD"),
            ("adjust", -500, 50_000_500, "USD"),
            ("refund", 300, 50_000_800, "USD"),
        }
        new_rows = session.scalars(
            select(LedgerEntryORM)
            .where(LedgerEntryORM.user_id == new_user_id)
            .order_by(LedgerEntryORM.delta_micro)
        ).all()
        assert [
            (row.kind, row.delta_micro, row.balance_after_micro, row.currency) for row in new_rows
        ] == [
            ("topup", 2_000, 7_000, "USD"),
            ("topup", 5_000, 5_000, "USD"),
        ]
        operations = {row.operation for row in session.scalars(select(IdempotencyKeyORM)).all()}
        assert operations == {
            "balance.topup",
            "balance.adjust",
            "balance.refund",
            "user.create",
            "users.batch.topup",
        }


def test_legacy_foreign_ledger_rows_stay_readable_and_untouched(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _use_mock_adapter(client)
    now = now_ms()
    with factory() as session:
        session.add(
            UserORM(
                id="usr_legacy_fx", name="A07 历史用户", balance_micro=1_500_000, created_at_ms=now
            )
        )
        session.add_all(
            [
                LedgerEntryORM(
                    id="led_legacy_cny",
                    user_id="usr_legacy_fx",
                    kind="topup",
                    delta_micro=1_000_000,
                    balance_after_micro=1_000_000,
                    currency="CNY",
                    ref_type="manual_topup",
                    ref_id=None,
                    note="历史 CNY 入账",
                    created_by="legacy",
                    created_at_ms=now - 2000,
                ),
                LedgerEntryORM(
                    id="led_legacy_usd",
                    user_id="usr_legacy_fx",
                    kind="topup",
                    delta_micro=500_000,
                    balance_after_micro=1_500_000,
                    currency="USD",
                    ref_type="manual_topup",
                    ref_id=None,
                    note="历史 USD 入账",
                    created_by="legacy",
                    created_at_ms=now - 1000,
                ),
            ]
        )
        session.commit()

    before = _write_state(factory, "usr_legacy_fx")
    assert client.get("/api/v1/users/usr_legacy_fx").json()["balance_micro"] == 1_500_000
    ledger = client.get("/api/v1/ledger", params={"user_id": "usr_legacy_fx"})
    assert ledger.status_code == 200, ledger.text
    rows = {row["id"]: row for row in ledger.json()["items"]}
    assert set(rows) == {"led_legacy_cny", "led_legacy_usd"}
    assert rows["led_legacy_cny"]["source_currency"] == "CNY"
    assert rows["led_legacy_cny"]["delta_micro"] == 1_000_000
    assert rows["led_legacy_cny"]["currency"] == "CNY"
    assert rows["led_legacy_cny"]["fx_missing"] is True
    assert rows["led_legacy_usd"]["source_currency"] == "USD"
    assert rows["led_legacy_usd"]["delta_micro"] == 500_000
    assert rows["led_legacy_usd"]["fx_missing"] is False

    refused = client.post(
        "/api/v1/users/usr_legacy_fx/balance",
        json={"amount_micro": 100, "currency": "JPY"},
        headers={HEADER: "a07-legacy-bad"},
    )
    assert refused.status_code == 422, refused.text
    _assert_unchanged(factory, before, "usr_legacy_fx")
    with factory() as session:
        with pytest.raises(AppError) as legacy_refused:
            balances.record_topup(
                session, user_id="usr_legacy_fx", amount_micro=100, currency="CNY"
            )
        assert legacy_refused.value.code == ErrorCode.VALIDATION_ERROR
        session.rollback()
    _assert_unchanged(factory, before, "usr_legacy_fx")

    # A valid new USD write books alongside the untouched legacy rows.
    allowed = client.post(
        "/api/v1/users/usr_legacy_fx/balance",
        json={"amount_micro": 100, "currency": "USD"},
        headers={HEADER: "a07-legacy-usd"},
    )
    assert allowed.status_code == 200, allowed.text
    assert allowed.json()["balance_after_micro"] == 1_500_100
    with factory() as session:
        old_rows = session.scalars(
            select(LedgerEntryORM)
            .where(LedgerEntryORM.id.in_(["led_legacy_cny", "led_legacy_usd"]))
            .order_by(LedgerEntryORM.id)
        ).all()
        assert [
            (row.id, row.currency, row.delta_micro, row.balance_after_micro) for row in old_rows
        ] == [
            ("led_legacy_cny", "CNY", 1_000_000, 1_000_000),
            ("led_legacy_usd", "USD", 500_000, 1_500_000),
        ]


def test_existing_usd_amount_constraints_still_reject_without_writes(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    _use_mock_adapter(client)
    before = _write_state(factory, user_id)
    attempts = [
        (
            f"/api/v1/users/{user_id}/balance",
            {"amount_micro": 0, "currency": "USD"},
            "a07-zero-topup",
        ),
        (
            f"/api/v1/users/{user_id}/balance",
            {"amount_micro": -1, "currency": "USD"},
            "a07-neg-topup",
        ),
        (
            f"/api/v1/users/{user_id}/balance/refund",
            {"user_id": user_id, "amount_micro": 0, "currency": "USD"},
            "a07-zero-refund",
        ),
        (
            f"/api/v1/users/{user_id}/balance/refund",
            {"user_id": user_id, "amount_micro": -10, "currency": "USD"},
            "a07-neg-refund",
        ),
        (
            f"/api/v1/users/{user_id}/balance/adjust",
            {"delta_micro": 0, "currency": "USD"},
            "a07-zero-adjust",
        ),
    ]
    for url, body, key in attempts:
        response = client.post(url, json=body, headers={HEADER: key})
        assert response.status_code == 422, (key, response.text)
        assert response.json()["code"] == "VALIDATION_ERROR"
        _assert_unchanged(factory, before, user_id)
