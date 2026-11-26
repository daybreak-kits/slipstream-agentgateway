"""首装清单状态接口（W10 票 64 乙-1）。

GET /api/v1/onboarding 只回答「当前登录人的每一步做完了没有」：布尔与计数，
不带金额、不带密钥材料。管理用户多一个「还在用默认口令」；上游计数只给
有上游读权限的人，其余角色拿 0（客户按自己的状态算）。
"""

from __future__ import annotations

from uuid import uuid4

from tests.conftest import (
    DEMO_PASSWORD,
    SESSION_COOKIE,
    _app_client,
    make_admin,
    new_session_token,
)

from l01_core.settings import DEV_ADMIN_PASSWORD
from l04_repo.orm import GatewayUsageEventORM, UpstreamModelORM, UpstreamORM
from l05_service import balances

URL = "/api/v1/onboarding"


def _client_for(factory, *, role: str = "admin", password: str = DEMO_PASSWORD):
    """A logged-in console client for one freshly created account."""
    user_id = make_admin(
        factory,
        username="onb-" + role + "-" + uuid4().hex[:6],
        password=password,
        role=role,
    )
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return client, user_id


def _seed_upstream(factory, *, enabled: bool = True, models: int = 1) -> None:
    """One upstream row plus N imported upstream models."""
    with factory() as session:
        upstream = UpstreamORM(
            id="ups-onb-" + uuid4().hex[:6],
            name="onb-upstream-" + uuid4().hex[:6],
            base_url="https://upstream.example/v1",
            api_style="openai_chat",
            enabled=enabled,
            created_at_ms=1,
        )
        session.add(upstream)
        for index in range(models):
            session.add(
                UpstreamModelORM(
                    id="umdl-onb-" + uuid4().hex[:6],
                    upstream_id=upstream.id,
                    name="model-" + str(index),
                    model_type="chat",
                    created_at_ms=1,
                )
            )
        session.commit()


def test_fresh_admin_sees_every_step_unfinished(engine_and_sessionmaker):
    """全新安装：四步都没做，口令不是默认值（测试账号用的是随机口令）。"""
    _, factory = engine_and_sessionmaker
    client, _ = _client_for(factory)

    response = client.get(URL)

    assert response.status_code == 200
    assert response.json() == {
        "is_admin": True,
        "default_password": False,
        "upstreams_total": 0,
        "upstreams_enabled": 0,
        "imported_models_total": 0,
        "balance_ok": False,
        "active_keys": 0,
        "has_requests": False,
    }


def test_default_password_flag_clears_after_the_account_changes_it(engine_and_sessionmaker):
    """还在用默认口令：管理用户为 true；改完口令就 false（不强制、自愈）。"""
    _, factory = engine_and_sessionmaker
    client, _ = _client_for(factory, password=DEV_ADMIN_PASSWORD)
    assert client.get(URL).json()["default_password"] is True

    changed = client.post(
        "/api/v1/auth/change-password",
        json={"old_password": DEV_ADMIN_PASSWORD, "new_password": "brand-new-pw-1"},
    )
    assert changed.status_code == 200
    assert client.get(URL).json()["default_password"] is False


def test_customer_sees_their_own_two_steps_and_no_deployment_totals(engine_and_sessionmaker):
    """客户按自己的状态算：看得到自己的口令/密钥/请求，看不到上游配置。"""
    _, factory = engine_and_sessionmaker
    _seed_upstream(factory, enabled=True, models=2)
    client, user_id = _client_for(factory, role="customer")
    with factory() as session:
        balances.record_topup(
            session,
            user_id=user_id,
            amount_micro=50_000_000,
            currency="USD",
            created_by="pytest",
            note="onboarding fixture",
        )
        session.commit()

    body = client.get(URL).json()

    assert body == {
        "is_admin": False,
        "default_password": None,
        "upstreams_total": 0,
        "upstreams_enabled": 0,
        "imported_models_total": 0,
        "balance_ok": True,
        "active_keys": 0,
        "has_requests": False,
    }


def test_admin_totals_count_enabled_upstreams_and_every_imported_model(engine_and_sessionmaker):
    """「接入一个上游」按真实状态算：近用上线的上游 + 导入的模型都要计数。"""
    _, factory = engine_and_sessionmaker
    _seed_upstream(factory, enabled=True, models=2)
    _seed_upstream(factory, enabled=False, models=1)
    client, _ = _client_for(factory)

    body = client.get(URL).json()

    assert body["upstreams_total"] == 2
    assert body["upstreams_enabled"] == 1
    assert body["imported_models_total"] == 3


def test_keys_and_requests_are_scoped_to_the_caller(engine_and_sessionmaker):
    """密钥与请求只算当前登录人的：别人的密钥/别人的用量都不算。"""
    _, factory = engine_and_sessionmaker
    client, user_id = _client_for(factory)
    other_client, other_id = _client_for(factory, role="customer")

    # The customer's key and usage must not move the administrator's steps.
    other_client.post(
        "/api/v1/users/" + other_id + "/balance",
        json={"amount_micro": 50_000_000},
    )
    issued = other_client.post("/api/v1/users/" + other_id + "/api-keys", json={})
    assert issued.status_code in (200, 201), issued.text
    with factory() as session:
        session.add(
            GatewayUsageEventORM(
                event_id="evt-onb-" + uuid4().hex[:6],
                started_at_ms=1,
                charge_user_id=other_id,
            )
        )
        session.commit()

    assert other_client.get(URL).json()["has_requests"] is True
    admin_body = client.get(URL).json()
    assert admin_body["active_keys"] == 0
    assert admin_body["has_requests"] is False

    # The administrator's own key and request complete the two steps.
    mine = client.post("/api/v1/users/" + user_id + "/api-keys", json={})
    assert mine.status_code in (200, 201), mine.text
    with factory() as session:
        session.add(
            GatewayUsageEventORM(
                event_id="evt-onb-" + uuid4().hex[:6],
                started_at_ms=1,
                charge_user_id=user_id,
            )
        )
        session.commit()

    body = client.get(URL).json()
    assert body["active_keys"] == 1
    assert body["has_requests"] is True
