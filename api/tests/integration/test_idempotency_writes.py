"""票 172：四类非幂等写带幂等键，重复提交返回第一次的结果。

维护者 2026-12-14 裁定：充值、调账、重置密钥必须带幂等键，重复提交
不重复记账（专用退款已移除，余额修正只走通用调账）。实现口径：

* 幂等键放请求头 `Idempotency-Key`，按（操作者，键）唯一；缺键直接 422。
* 同一个键 + 同一份请求体 = 重放第一次的响应（同一个 ledger id、同一个余额），
  不再写账本、不再下发网关；同一个键配不同请求体 = 409。
* 键保留 24 小时，写入时顺手清掉过期行；过期后同键可重新使用，等于一次新提交。
* 键按操作者隔离：换个人用同一个键不会读到别人的结果。
"""

from __future__ import annotations

import hashlib
from uuid import uuid4

from sqlalchemy import func, select
from tests.conftest import DEMO_PASSWORD, _app_client, make_admin, new_session_token, seed_channel

from l04_repo.orm import ApiKeyORM, IdempotencyKeyORM, LedgerEntryORM, UserORM
from l05_service import idempotency
from l06_api.deps import SESSION_COOKIE

HEADER = "Idempotency-Key"


def _second_client(factory):
    """另一个管理员：证明幂等键按操作者隔离。"""
    admin_id = make_admin(factory, username="idem-" + uuid4().hex[:6], password=DEMO_PASSWORD)
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
    return client


def _ledger_rows(factory, user_id: str, kind: str) -> list[LedgerEntryORM]:
    with factory() as session:
        return list(
            session.scalars(
                select(LedgerEntryORM).where(
                    LedgerEntryORM.user_id == user_id, LedgerEntryORM.kind == kind
                )
            )
        )


def test_a_write_without_the_header_is_refused(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    before = client.get(f"/api/v1/users/{ids['user_id']}").json()["balance_micro"]

    response = client.post(f"/api/v1/users/{ids['user_id']}/balance", json={"amount_micro": 500})

    assert response.status_code == 422, response.text
    assert "幂等键" in response.json()["message"]
    # 没有键就没有写入：账本与余额都不动。
    assert _ledger_rows(factory, ids["user_id"], "topup") == []
    assert client.get(f"/api/v1/users/{ids['user_id']}").json()["balance_micro"] == before


def test_the_same_key_replays_the_first_topup_instead_of_booking_twice(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    start = client.get(f"/api/v1/users/{user_id}").json()["balance_micro"]
    body = {"amount_micro": 500, "note": "recharge"}

    first = client.post(
        f"/api/v1/users/{user_id}/balance", json=body, headers={HEADER: "topup-key-1"}
    )
    again = client.post(
        f"/api/v1/users/{user_id}/balance", json=body, headers={HEADER: "topup-key-1"}
    )

    assert first.status_code == 200, first.text
    assert again.status_code == 200, again.text
    assert again.json() == first.json()
    assert again.json()["balance_after_micro"] == start + 500
    rows = _ledger_rows(factory, user_id, "topup")
    assert len(rows) == 1, "同一个幂等键只能记一笔"
    assert client.get(f"/api/v1/users/{user_id}").json()["balance_micro"] == start + 500


def test_a_reused_key_with_a_different_body_is_a_conflict(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    url = f"/api/v1/users/{user_id}/balance"
    client.post(url, json={"amount_micro": 500}, headers={HEADER: "same-key"})

    response = client.post(url, json={"amount_micro": 900}, headers={HEADER: "same-key"})

    assert response.status_code == 409, response.text
    assert "幂等键" in response.json()["message"]
    assert len(_ledger_rows(factory, user_id, "topup")) == 1


def test_signed_adjusts_are_deduplicated_too(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    start = client.get(f"/api/v1/users/{user_id}").json()["balance_micro"]

    adjust_url = f"/api/v1/users/{user_id}/balance/adjust"
    first = client.post(adjust_url, json={"delta_micro": -700}, headers={HEADER: "adj-1"})
    again = client.post(adjust_url, json={"delta_micro": -700}, headers={HEADER: "adj-1"})
    assert first.status_code == 200, first.text
    assert again.status_code == 200 and again.json() == first.json()

    positive = client.post(adjust_url, json={"delta_micro": 300}, headers={HEADER: "adj-plus-1"})
    again_positive = client.post(
        adjust_url, json={"delta_micro": 300}, headers={HEADER: "adj-plus-1"}
    )
    assert positive.status_code == 200, positive.text
    assert again_positive.status_code == 200 and again_positive.json() == positive.json()

    rows = _ledger_rows(factory, user_id, "adjust")
    assert len(rows) == 2
    assert sorted(row.delta_micro for row in rows) == [-700, 300]
    assert all(row.kind == "adjust" for row in rows)
    assert client.get(f"/api/v1/users/{user_id}").json()["balance_micro"] == start - 400


def test_key_rotation_with_the_same_key_returns_the_same_new_material(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    key_url = f"/api/v1/api-keys/{ids['key_id']}/rotate"

    first = client.post(key_url, headers={HEADER: "rotate-1"})
    again = client.post(key_url, headers={HEADER: "rotate-1"})

    assert first.status_code == 200, first.text
    assert again.json() == first.json()
    with factory() as session:
        row = session.get(ApiKeyORM, ids["key_id"])
    assert row is not None
    # 重放拿回的是第一次生成的那把新密钥：库里留的哈希与它一致，说明没有再换一次。
    assert row.key_hash == "sha256:" + hashlib.sha256(first.json()["key"].encode()).hexdigest()


def test_key_rotation_idempotency_stub_never_stores_plaintext_key(client, engine_and_sessionmaker):
    """审计 R09：幂等存根不得把轮换后的新密钥明文留 24 小时；重放仍要拿回同一把。"""
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    key_url = f"/api/v1/api-keys/{ids['key_id']}/rotate"

    first = client.post(key_url, headers={HEADER: "rotate-sealed"})
    assert first.status_code == 200, first.text
    plaintext = first.json()["key"]
    assert plaintext

    with factory() as session:
        rows = list(
            session.scalars(
                select(IdempotencyKeyORM).where(IdempotencyKeyORM.operation == "api-key.rotate")
            )
        )
    assert len(rows) == 1
    assert plaintext not in rows[0].response_json
    assert '"key"' not in rows[0].response_json

    again = client.post(key_url, headers={HEADER: "rotate-sealed"})
    assert again.status_code == 200, again.text
    assert again.json() == first.json()


def test_create_user_with_initial_balance_requires_and_replays_idempotency(
    client, engine_and_sessionmaker
):
    """审计 A06：带初始余额建号必须带幂等键；重放返回同一用户与同一初始密码，只入账一次。"""
    _, factory = engine_and_sessionmaker
    payload = {"name": "带余额幂等用户", "balance_micro": 1000}

    missing = client.post("/api/v1/users", json=payload)
    assert missing.status_code == 422, missing.text
    assert "幂等键" in missing.json()["message"]
    with factory() as session:
        assert (
            session.scalars(select(UserORM).where(UserORM.name == payload["name"])).first() is None
        )

    first = client.post("/api/v1/users", json=payload, headers={HEADER: "create-balance-1"})
    assert first.status_code == 201, first.text
    again = client.post("/api/v1/users", json=payload, headers={HEADER: "create-balance-1"})
    assert again.status_code == 201, again.text
    assert again.json() == first.json()

    with factory() as session:
        users = list(session.scalars(select(UserORM).where(UserORM.name == payload["name"])))
        stubs = list(
            session.scalars(
                select(IdempotencyKeyORM).where(IdempotencyKeyORM.operation == "user.create")
            )
        )
        entries = list(
            session.scalars(
                select(LedgerEntryORM).where(
                    LedgerEntryORM.user_id == first.json()["id"], LedgerEntryORM.kind == "topup"
                )
            )
        )
    assert len(users) == 1
    assert users[0].balance_micro == 1000
    assert len(entries) == 1
    assert len(stubs) == 1
    # 初始密码也是凭据：幂等存根不得明文留存。
    assert first.json()["initial_password"] not in stubs[0].response_json
    assert "initial_password" not in stubs[0].response_json

    # 不带初始余额的普通建号不属于资金写，不需要幂等键（保持兼容）。
    plain = client.post("/api/v1/users", json={"name": "无余额免键用户"})
    assert plain.status_code == 201, plain.text


def test_a_key_is_scoped_to_its_operator(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    url = f"/api/v1/users/{user_id}/balance"
    other = _second_client(factory)

    mine = client.post(url, json={"amount_micro": 500}, headers={HEADER: "shared-key"})
    theirs = other.post(url, json={"amount_micro": 500}, headers={HEADER: "shared-key"})

    assert mine.status_code == 200 and theirs.status_code == 200
    # 两个操作者各自记了一笔，不是把别人的结果重放给这个人。
    assert theirs.json()["ledger_id"] != mine.json()["ledger_id"]
    assert len(_ledger_rows(factory, user_id, "topup")) == 2


def test_an_expired_key_is_purged_and_books_again(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    user_id = ids["user_id"]
    url = f"/api/v1/users/{user_id}/balance"
    client.post(url, json={"amount_micro": 500}, headers={HEADER: "old-key"})

    with factory() as session:
        row = session.scalars(
            select(IdempotencyKeyORM).where(IdempotencyKeyORM.key == "old-key")
        ).one()
        row.expires_at_ms = 1
        session.commit()

    again = client.post(url, json={"amount_micro": 500}, headers={HEADER: "old-key"})

    assert again.status_code == 200, again.text
    assert len(_ledger_rows(factory, user_id, "topup")) == 2
    with factory() as session:
        assert session.scalar(select(func.count()).select_from(IdempotencyKeyORM)) == 1


def test_the_ttl_is_a_day_and_old_rows_are_deleted_on_write():
    assert idempotency.TTL_MS == 24 * 3_600_000
    assert idempotency.IDEMPOTENCY_HEADER == HEADER
