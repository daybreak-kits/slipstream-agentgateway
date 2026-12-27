"""审计 A01 / ADR-070：所有会改余额的入口只认显式授信权限 billing:credit。"""

from __future__ import annotations

from uuid import uuid4

from sqlalchemy import select
from tests.conftest import DEMO_PASSWORD, _app_client, make_admin, new_session_token

from l04_repo.orm import UserORM
from l06_api.deps import SESSION_COOKIE

HEADER = "Idempotency-Key"
BATCH = "/api/v1/users/batch"


def _client_with_permissions(factory, *, username: str, permissions: list[str]):
    """建一个只带给定权限的自定义角色，并返回登录该角色的客户端与用户 id。"""
    admin_id = make_admin(factory, username="billing-admin-" + uuid4().hex[:6])
    admin = _app_client(factory)
    admin.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
    created = admin.post(
        "/api/v1/roles", json={"name": "授信测试角色 " + username, "permissions": permissions}
    )
    assert created.status_code in (200, 201), created.text
    role_key = created.json()["key"]
    user_id = make_admin(factory, username=username, role=role_key, password=DEMO_PASSWORD)
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return client, user_id


def test_reseller_default_cannot_issue_credit_through_any_entry(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    reseller_id = make_admin(
        factory,
        username="a01-reseller-" + uuid4().hex[:6],
        role="reseller",
        password=DEMO_PASSWORD,
    )
    reseller = _app_client(factory)
    reseller.cookies.set(SESSION_COOKIE, new_session_token(factory, reseller_id))
    child = reseller.post("/api/v1/users", json={"name": "分销商下级"})
    assert child.status_code == 201, child.text
    child_id = child.json()["id"]

    attempts = [
        ("/api/v1/users/" + reseller_id + "/balance", {"amount_micro": 1000}),
        ("/api/v1/users/" + reseller_id + "/balance/adjust", {"delta_micro": 1000}),
        ("/api/v1/users/" + reseller_id + "/balance/refund", {"amount_micro": 1000}),
        ("/api/v1/users/" + child_id + "/balance", {"amount_micro": 1000}),
    ]
    for index, (url, body) in enumerate(attempts):
        refused = reseller.post(url, json=body, headers={HEADER: f"a01-reseller-{index}"})
        assert refused.status_code == 403, (url, refused.text)
        assert refused.json()["code"] == "FORBIDDEN"

    batch_refused = reseller.patch(
        BATCH,
        json={"ids": [child_id], "action": "topup", "amount_micro": 1000},
        headers={HEADER: "a01-reseller-batch"},
    )
    assert batch_refused.status_code == 403, batch_refused.text
    create_refused = reseller.post(
        "/api/v1/users", json={"name": "带余额下级", "balance_micro": 1000}
    )
    assert create_refused.status_code == 403, create_refused.text
    with factory() as session:
        assert session.scalars(select(UserORM).where(UserORM.name == "带余额下级")).first() is None
        assert session.get(UserORM, child_id).balance_micro == 0

    # 分销商原有的用户启停与零余额建号不受影响；只是不能再发钱。
    disabled = reseller.patch(BATCH, json={"ids": [child_id], "action": "disable"})
    assert disabled.status_code == 200, disabled.text
    assert reseller.patch(BATCH, json={"ids": [child_id], "action": "enable"}).status_code == 200


def test_users_update_without_billing_credit_cannot_topup(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    client, user_id = _client_with_permissions(
        factory,
        username="a01-users-update-" + uuid4().hex[:6],
        permissions=["users:read", "users:update"],
    )
    refused = client.post(
        "/api/v1/users/" + user_id + "/balance",
        json={"amount_micro": 1000},
        headers={HEADER: "a01-update-only"},
    )
    assert refused.status_code == 403, refused.text
    assert refused.json()["code"] == "FORBIDDEN"


def test_custom_role_with_billing_credit_can_use_all_credit_entries(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    client, user_id = _client_with_permissions(
        factory,
        username="a01-credit-" + uuid4().hex[:6],
        permissions=["billing:credit", "billing:subtree", "users:read", "users:create"],
    )

    topup = client.post(
        "/api/v1/users/" + user_id + "/balance",
        json={"amount_micro": 1000},
        headers={HEADER: "a01-credit-topup"},
    )
    assert topup.status_code == 200, topup.text
    with factory() as session:
        assert session.get(UserORM, user_id).balance_micro == 1000
    adjust = client.post(
        "/api/v1/users/" + user_id + "/balance/adjust",
        json={"delta_micro": -200},
        headers={HEADER: "a01-credit-adjust"},
    )
    assert adjust.status_code == 200, adjust.text
    with factory() as session:
        assert session.get(UserORM, user_id).balance_micro == 800

    created = client.post(
        "/api/v1/users",
        json={"name": "授信自建下级", "balance_micro": 500},
        headers={HEADER: "a01-credit-create"},
    )
    assert created.status_code == 201, created.text
    child_id = created.json()["id"]
    with factory() as session:
        assert session.get(UserORM, child_id).balance_micro == 500
    batch = client.patch(
        BATCH,
        json={"ids": [child_id], "action": "topup", "amount_micro": 200},
        headers={HEADER: "a01-credit-batch"},
    )
    assert batch.status_code == 200, batch.text
    with factory() as session:
        assert session.get(UserORM, child_id).balance_micro == 700
