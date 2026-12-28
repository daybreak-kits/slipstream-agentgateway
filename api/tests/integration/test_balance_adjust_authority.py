"""A01 后续裁定：移除专用退款，只保留通用正负调账与 billing:credit 授权。

回归口径：
- 专用 POST /balance/refund、record_refund、RefundCreate 与 refund 创建词表彻底移除；
  HTTP 未知路由 404，历史 refund 流水/幂等记录仍可只读，不迁移、不改写。
- 两个不同管理员都凭 billing:credit 走通用 adjust：正负 delta、账本 kind=adjust、
  余额链、note/created_by 与幂等/下发/失败回滚全部保持通用逻辑。
- 无 billing:credit（即使有其他用户/计费管理权）所有余额写入口 403 且零写入；
  有 billing:credit 但目标不在可见域仍 403/404。
"""

from __future__ import annotations

import json
from uuid import uuid4

import pytest
from fastapi.routing import APIRoute
from sqlalchemy import func, select
from tests.conftest import DEMO_PASSWORD, _app_client, make_admin, new_session_token, seed_channel

from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import now_ms
from l03_adapters.fake import FakeAdapter
from l03_adapters.spi import ApplyResult
from l04_repo.orm import (
    AuditLogORM,
    ConfigRevisionORM,
    IdempotencyKeyORM,
    LedgerEntryORM,
    UserORM,
)
from l05_service import balances, idempotency
from l06_api import routers_apikeys, schemas
from l06_api.deps import SESSION_COOKIE, get_adapter

HEADER = "Idempotency-Key"
BATCH = "/api/v1/users/batch"
REFUND_PATH = "/api/v1/users/{user_id}/balance/refund"
ADJUST_PATH = "/api/v1/users/{user_id}/balance/adjust"


class ScriptedAdapter(FakeAdapter):
    """内存替身：可注入一次 apply 失败，验证调账事务整体回滚。"""

    def __init__(self) -> None:
        super().__init__()
        self.apply_calls = 0
        self.fail_next_apply = False

    def apply(self, artifact):
        self.apply_calls += 1
        if self.fail_next_apply:
            self.fail_next_apply = False
            return ApplyResult(ok=False, message="injected adjust apply failure", rolled_back=True)
        return super().apply(artifact)


def _install_adapter(client) -> ScriptedAdapter:
    adapter = ScriptedAdapter()
    client.app.dependency_overrides[get_adapter] = lambda: adapter
    return adapter


def _admin_client(factory, slug: str) -> tuple[object, str]:
    username = f"{slug}-{uuid4().hex[:6]}"
    user_id = make_admin(factory, username=username, role="admin", password=DEMO_PASSWORD)
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return client, username


def _role_client(admin, factory, *, username: str, permissions: list[str]) -> tuple[object, str]:
    created = admin.post(
        "/api/v1/roles",
        json={"name": "调账回归角色 " + username, "permissions": permissions},
    )
    assert created.status_code in (200, 201), created.text
    user_id = make_admin(
        factory, username=username, role=created.json()["key"], password=DEMO_PASSWORD
    )
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return client, user_id


def _bootstrap_admin(factory):
    return _admin_client(factory, "adjust-bootstrap")[0]


def _business_state(factory, user_id: str) -> dict:
    """Balance + ledger + audit + idempotency; config failed-revision archives excluded."""
    with factory() as session:
        user = session.get(UserORM, user_id)
        ledger = session.scalars(select(LedgerEntryORM).order_by(LedgerEntryORM.id)).all()
        audit = session.scalars(select(AuditLogORM).order_by(AuditLogORM.id)).all()
        stubs = session.scalars(select(IdempotencyKeyORM).order_by(IdempotencyKeyORM.id)).all()
        return {
            "user_count": int(session.scalar(select(func.count()).select_from(UserORM)) or 0),
            "balance": int(user.balance_micro or 0) if user is not None else None,
            "status": user.status if user is not None else None,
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
            "idempotency": [
                (
                    row.id,
                    row.actor_id,
                    row.key,
                    row.operation,
                    row.fingerprint,
                    row.response_json,
                    row.created_at_ms,
                    row.expires_at_ms,
                )
                for row in stubs
            ],
        }


def _state_with_revisions(factory, user_id: str) -> dict:
    state = _business_state(factory, user_id)
    with factory() as session:
        revisions = session.scalars(select(ConfigRevisionORM).order_by(ConfigRevisionORM.id)).all()
        state["revisions"] = [
            (row.id, row.reason, row.status, row.artifact_hash) for row in revisions
        ]
    return state


def _ledger_rows(factory, user_id: str) -> list[LedgerEntryORM]:
    with factory() as session:
        return list(
            session.scalars(
                select(LedgerEntryORM)
                .where(LedgerEntryORM.user_id == user_id)
                .order_by(LedgerEntryORM.balance_after_micro)
            ).all()
        )


def test_dedicated_refund_http_route_and_openapi_type_are_gone(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    before = _state_with_revisions(factory, user_id)
    assert before["balance"] == 50_000_000

    response = client.post(
        f"/api/v1/users/{user_id}/balance/refund",
        json={"user_id": user_id, "amount_micro": 1000, "note": "must be gone"},
        headers={HEADER: "removed-refund-route"},
    )
    assert response.status_code == 404, response.text
    assert _state_with_revisions(factory, user_id) == before

    matching_routes = [
        route
        for route in client.app.routes
        if isinstance(route, APIRoute) and route.path == REFUND_PATH and "POST" in route.methods
    ]
    assert matching_routes == []
    assert not hasattr(routers_apikeys, "refund_balance")
    assert not any(getattr(route, "path", "") == REFUND_PATH for route in client.app.routes)

    openapi = client.app.openapi()
    assert REFUND_PATH not in openapi["paths"]
    assert "RefundCreate" not in openapi.get("components", {}).get("schemas", {})


def test_dedicated_refund_service_schema_and_creation_kind_are_removed(engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    assert not hasattr(balances, "record_refund")
    assert not hasattr(schemas, "RefundCreate")
    assert balances.LEDGER_KINDS == ("charge", "topup", "adjust")
    assert "refund" not in balances.LEDGER_KINDS
    assert balances.LEGACY_LEDGER_KINDS == ("refund",)

    before = _business_state(factory, user_id)
    with factory() as session:
        user = session.get(UserORM, user_id)
        assert user is not None
        with pytest.raises(AppError) as refused:
            balances._apply_delta(
                session,
                user,
                kind="refund",
                delta_micro=500,
                currency="USD",
                ref_type="usage_event",
                ref_id="led_legacy_charge",
                note="must be rejected",
                created_by="pytest",
            )
        assert refused.value.code == ErrorCode.VALIDATION_ERROR
        assert refused.value.status_code == 422
        assert "refund" not in refused.value.details["known"]
        session.rollback()
    assert _business_state(factory, user_id) == before


def test_two_billing_credit_admins_adjust_positive_and_negative_through_generic_ledger(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    alice, alice_name = _admin_client(factory, "adjust-alice")
    bob, bob_name = _admin_client(factory, "adjust-bob")
    try:
        steps = [
            (alice, alice_name, 1_000, "Alice 正调账", "adjust-chain-a-plus"),
            (bob, bob_name, -400, "Bob 负调账", "adjust-chain-b-minus"),
            (alice, alice_name, -250, "Alice 负调账", "adjust-chain-a-minus"),
            (bob, bob_name, 150, "Bob 正调账", "adjust-chain-b-plus"),
        ]
        running = 50_000_000
        expected: dict[str, tuple[str, int, int, str]] = {}
        for actor_client, actor_name, delta, note, key in steps:
            response = actor_client.post(
                f"/api/v1/users/{user_id}/balance/adjust",
                json={"delta_micro": delta, "currency": "USD", "note": note},
                headers={HEADER: key},
            )
            assert response.status_code == 200, response.text
            running += delta
            payload = response.json()
            assert payload["balance_after_micro"] == running
            expected[payload["ledger_id"]] = (actor_name, delta, running, note)

        rows = _ledger_rows(factory, user_id)
        assert len(rows) == 4
        assert {row.id for row in rows} == set(expected)
        assert [row.delta_micro for row in rows] == [-250, 150, -400, 1_000]
        assert [row.balance_after_micro for row in rows] == [
            50_000_350,
            50_000_500,
            50_000_600,
            50_001_000,
        ]
        for row in rows:
            actor_name, delta, balance_after, note = expected[row.id]
            assert row.kind == "adjust"
            assert row.ref_type == "manual_adjust"
            assert row.ref_id is None
            assert row.currency == "USD"
            assert row.delta_micro == delta
            assert row.balance_after_micro == balance_after
            assert row.note == note
            assert row.created_by == actor_name
        with factory() as session:
            user = session.get(UserORM, user_id)
            assert user is not None and user.balance_micro == running
            assert all(row.kind != "refund" for row in rows)

        listed = client.get(
            "/api/v1/ledger", params={"user_id": user_id, "kind": "adjust", "page_size": 100}
        )
        assert listed.status_code == 200, listed.text
        listed_rows = {item["id"]: item for item in listed.json()["items"]}
        assert set(listed_rows) == set(expected)
        for ledger_id, (actor_name, delta, balance_after, note) in expected.items():
            item = listed_rows[ledger_id]
            assert item["kind"] == "adjust"
            assert item["delta_micro"] == delta
            assert item["balance_after_micro"] == balance_after
            assert item["note"] == note
            assert item["created_by"] == actor_name
        no_refunds = client.get(
            "/api/v1/ledger", params={"user_id": user_id, "kind": "refund", "page_size": 100}
        )
        assert no_refunds.status_code == 200
        assert no_refunds.json()["items"] == []
    finally:
        alice.close()
        bob.close()


def test_without_billing_credit_all_credit_entries_403_and_write_nothing(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    bootstrap = _bootstrap_admin(factory)
    restricted, _restricted_id = _role_client(
        bootstrap,
        factory,
        username="adjust-no-credit-" + uuid4().hex[:6],
        permissions=[
            "users:read",
            "users:update",
            "users:create",
            "users:delete",
            "billing:subtree",
            "billing:spend",
            "ledger:read",
        ],
    )
    try:
        before = _state_with_revisions(factory, user_id)
        funded_name = "无授信不得带余额建号 " + uuid4().hex[:6]
        attempts = [
            (
                "post",
                f"/api/v1/users/{user_id}/balance",
                {"amount_micro": 1_000, "currency": "USD", "note": "no credit topup"},
                "no-credit-topup",
            ),
            (
                "post",
                f"/api/v1/users/{user_id}/balance/adjust",
                {"delta_micro": 1_000, "currency": "USD", "note": "no credit plus"},
                "no-credit-adjust-plus",
            ),
            (
                "post",
                f"/api/v1/users/{user_id}/balance/adjust",
                {"delta_micro": -1_000, "currency": "USD", "note": "no credit minus"},
                "no-credit-adjust-minus",
            ),
            (
                "patch",
                BATCH,
                {
                    "ids": [user_id],
                    "action": "topup",
                    "amount_micro": 1_000,
                    "currency": "USD",
                    "note": "no credit batch",
                },
                "no-credit-batch",
            ),
            (
                "post",
                "/api/v1/users",
                {"name": funded_name, "balance_micro": 1_000, "currency": "USD"},
                "no-credit-create",
            ),
        ]
        for method, url, body, key in attempts:
            response = getattr(restricted, method)(url, json=body, headers={HEADER: key})
            assert response.status_code == 403, (url, response.text)
            assert response.json()["code"] == "FORBIDDEN"
            assert _state_with_revisions(factory, user_id) == before
        with factory() as session:
            assert (
                session.scalars(select(UserORM).where(UserORM.name == funded_name)).first() is None
            )
    finally:
        restricted.close()
        bootstrap.close()


def test_credit_role_respects_user_visibility_and_unknown_is_404(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    outsider_id = ids["user_id"]
    bootstrap = _bootstrap_admin(factory)
    scoped_username = "adjust-scoped-" + uuid4().hex[:6]
    scoped, scoped_id = _role_client(
        bootstrap,
        factory,
        username=scoped_username,
        permissions=["billing:credit", "users:read", "billing:spend", "ledger:read"],
    )
    try:
        before_user = _state_with_revisions(factory, outsider_id)
        before_scoped = _state_with_revisions(factory, scoped_id)

        forbidden = scoped.post(
            f"/api/v1/users/{outsider_id}/balance/adjust",
            json={"delta_micro": 500, "note": "outside branch"},
            headers={HEADER: "adjust-outside-branch"},
        )
        assert forbidden.status_code == 403, forbidden.text
        assert forbidden.json()["code"] == "FORBIDDEN"
        assert _state_with_revisions(factory, outsider_id) == before_user
        assert _state_with_revisions(factory, scoped_id) == before_scoped

        unknown = scoped.post(
            "/api/v1/users/usr_missing_adjust/balance/adjust",
            json={"delta_micro": 500, "note": "unknown target"},
            headers={HEADER: "adjust-unknown-target"},
        )
        assert unknown.status_code == 404, unknown.text
        assert unknown.json()["code"] == "NOT_FOUND"
        assert _state_with_revisions(factory, outsider_id) == before_user
        assert _state_with_revisions(factory, scoped_id) == before_scoped

        # 可见域内的本人仍可正常调账，说明拒绝来自可见域而不是角色被写死禁用。
        allowed = scoped.post(
            f"/api/v1/users/{scoped_id}/balance/adjust",
            json={"delta_micro": 250, "note": "self adjustment"},
            headers={HEADER: "adjust-visible-self"},
        )
        assert allowed.status_code == 200, allowed.text
        assert allowed.json()["balance_after_micro"] == 250
        with factory() as session:
            outsider = session.get(UserORM, outsider_id)
            assert outsider is not None and outsider.balance_micro == 50_000_000
            assert (
                session.scalars(
                    select(LedgerEntryORM).where(LedgerEntryORM.user_id == outsider_id)
                ).all()
                == []
            )
        rows = _ledger_rows(factory, scoped_id)
        assert len(rows) == 1
        assert rows[0].kind == "adjust"
        assert rows[0].delta_micro == 250
        assert rows[0].created_by == scoped_username
        assert rows[0].note == "self adjustment"
    finally:
        scoped.close()
        bootstrap.close()


def test_adjust_idempotency_replay_conflict_and_apply_failure_rollback(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    adapter = _install_adapter(client)
    url = f"/api/v1/users/{user_id}/balance/adjust"

    missing = client.post(url, json={"delta_micro": -1_000})
    assert missing.status_code == 422, missing.text
    assert "幂等键" in missing.json()["message"]
    assert _business_state(factory, user_id)["balance"] == 50_000_000
    assert _ledger_rows(factory, user_id) == []

    body = {"delta_micro": -1_000, "currency": "USD", "note": "通用调账幂等"}
    first = client.post(url, json=body, headers={HEADER: "adjust-idem-first"})
    assert first.status_code == 200, first.text
    assert first.json()["balance_after_micro"] == 49_999_000
    stub_id = first.json()["ledger_id"]
    assert stub_id

    replay = client.post(url, json=body, headers={HEADER: "adjust-idem-first"})
    assert replay.status_code == 200, replay.text
    assert replay.json() == first.json()
    rows = _ledger_rows(factory, user_id)
    assert len(rows) == 1
    assert rows[0].kind == "adjust"
    assert rows[0].delta_micro == -1_000
    assert rows[0].note == "通用调账幂等"
    with factory() as session:
        stubs = session.scalars(
            select(IdempotencyKeyORM).where(IdempotencyKeyORM.key == "adjust-idem-first")
        ).all()
        assert len(stubs) == 1 and stubs[0].operation == "balance.adjust"

    changed = {"delta_micro": -500, "currency": "USD", "note": "参数变更"}
    conflict = client.post(url, json=changed, headers={HEADER: "adjust-idem-first"})
    assert conflict.status_code == 409, conflict.text
    assert conflict.json()["code"] == "CONFLICT"
    assert _business_state(factory, user_id)["balance"] == 49_999_000
    assert len(_ledger_rows(factory, user_id)) == 1
    with factory() as session:
        assert (
            len(
                session.scalars(
                    select(IdempotencyKeyORM).where(IdempotencyKeyORM.key == "adjust-idem-first")
                ).all()
            )
            == 1
        )

    # 跨越停用线的通用调账：apply 失败必须回滚余额、流水与幂等存根，重试干净。
    fail_body = {"delta_micro": -49_995_000, "currency": "USD", "note": "失败回滚"}
    business_before = _business_state(factory, user_id)
    adapter.fail_next_apply = True
    failed = client.post(url, json=fail_body, headers={HEADER: "adjust-idem-fail"})
    assert failed.status_code == 502, failed.text
    assert failed.json()["code"] == "APPLY_FAILED"
    assert _business_state(factory, user_id) == business_before
    assert len(_ledger_rows(factory, user_id)) == 1
    with factory() as session:
        assert (
            session.scalars(
                select(IdempotencyKeyORM).where(IdempotencyKeyORM.key == "adjust-idem-fail")
            ).first()
            is None
        )
        failed_revs = session.scalars(
            select(ConfigRevisionORM).where(ConfigRevisionORM.status == "failed")
        ).all()
        assert failed_revs
        assert failed_revs[-1].reason == "balance-adjust"

    retried = client.post(url, json=fail_body, headers={HEADER: "adjust-idem-fail"})
    assert retried.status_code == 200, retried.text
    assert retried.json()["balance_after_micro"] == 4_000
    rows = _ledger_rows(factory, user_id)
    assert len(rows) == 2
    assert [row.kind for row in rows] == ["adjust", "adjust"]
    retried_row = next(row for row in rows if row.delta_micro == -49_995_000)
    assert retried_row.balance_after_micro == 4_000
    assert retried_row.created_by == rows[0].created_by
    with factory() as session:
        stub = session.scalars(
            select(IdempotencyKeyORM).where(IdempotencyKeyORM.key == "adjust-idem-fail")
        ).one()
        assert stub.operation == "balance.adjust"
        assert stub.response_json


def test_historical_refund_ledger_and_idempotency_rows_are_read_only(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    now = now_ms()
    legacy_ledger_id = "led_legacy_refund_round8"
    legacy_key = "legacy-refund-idem-key"
    legacy_fp = "legacy-refund-fingerprint"
    stored = {"ledger_id": legacy_ledger_id, "balance_after_micro": 50_001_234}
    with factory() as session:
        session.add(
            LedgerEntryORM(
                id=legacy_ledger_id,
                user_id=user_id,
                kind="refund",
                delta_micro=1_234,
                balance_after_micro=50_001_234,
                currency="USD",
                ref_type="usage_event",
                ref_id="led_charge_legacy",
                note="历史退款只读",
                created_by="legacy-admin",
                created_at_ms=now - 10_000,
            )
        )
        session.add(
            IdempotencyKeyORM(
                id="idem_legacy_refund_round8",
                actor_id=user_id,
                key=legacy_key,
                operation="balance.refund",
                fingerprint=legacy_fp,
                response_json=json.dumps(stored),
                created_at_ms=now - 10_000,
                expires_at_ms=now + 3_600_000,
            )
        )
        session.commit()
    before = _business_state(factory, user_id)

    by_kind = client.get(
        "/api/v1/ledger", params={"user_id": user_id, "kind": "refund", "page_size": 100}
    )
    assert by_kind.status_code == 200, by_kind.text
    items = by_kind.json()["items"]
    assert len(items) == 1
    assert items[0]["id"] == legacy_ledger_id
    assert items[0]["kind"] == "refund"
    assert items[0]["note"] == "历史退款只读"
    assert items[0]["created_by"] == "legacy-admin"
    assert items[0]["source_currency"] == "USD"
    assert _business_state(factory, user_id) == before

    all_rows = client.get("/api/v1/ledger", params={"user_id": user_id, "page_size": 100})
    assert all_rows.status_code == 200, all_rows.text
    assert {item["id"] for item in all_rows.json()["items"]} == {legacy_ledger_id}
    assert _business_state(factory, user_id) == before

    # 历史幂等存根仍能按原操作/指纹重放读取；不会因移除创建入口而报错或改写。
    with factory() as session:
        row, replayed = idempotency.begin(
            session,
            raw_key=legacy_key,
            actor_id=user_id,
            operation="balance.refund",
            fingerprint=legacy_fp,
        )
        assert row.id == "idem_legacy_refund_round8"
        assert replayed == stored
        session.rollback()
    assert _business_state(factory, user_id) == before

    # 新的正负调账照常追加 adjust 行，不改写历史 refund 行。
    adjusted = client.post(
        f"/api/v1/users/{user_id}/balance/adjust",
        json={"delta_micro": 500, "note": "新通用调账"},
        headers={HEADER: "adjust-after-legacy-refund"},
    )
    assert adjusted.status_code == 200, adjusted.text
    assert adjusted.json()["balance_after_micro"] == 50_000_500
    with factory() as session:
        legacy = session.get(LedgerEntryORM, legacy_ledger_id)
        assert legacy is not None
        assert (legacy.kind, legacy.delta_micro, legacy.balance_after_micro) == (
            "refund",
            1_234,
            50_001_234,
        )
        assert (legacy.note, legacy.created_by, legacy.currency) == (
            "历史退款只读",
            "legacy-admin",
            "USD",
        )
    after_filter = client.get(
        "/api/v1/ledger", params={"user_id": user_id, "kind": "refund", "page_size": 100}
    )
    assert after_filter.status_code == 200
    assert [item["id"] for item in after_filter.json()["items"]] == [legacy_ledger_id]
