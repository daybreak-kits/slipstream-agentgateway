"""Ticket 05 pricing API: editable model costs/markup + derived public prices + ledger."""

from __future__ import annotations

from tests.conftest import _app_client, make_admin, new_session_token, seed_channel

from l01_core.timeutil import now_ms
from l04_repo.orm import GatewayUsageEventORM
from l06_api.deps import SESSION_COOKIE


def test_upstream_model_prices_are_editable_and_validated(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    body = {
        "cost_input_per_1m": "2.5",
        "cost_output_per_1m": "10",
        "markup": "1.2",
    }
    patched = client.patch("/api/v1/upstream-models/umdl_test", json=body)
    assert patched.status_code == 200, patched.text
    row = patched.json()
    assert row["cost_input_per_1m"] == "2.500000"
    assert row["cost_output_per_1m"] == "10.000000"
    assert row["markup"] == "1.2000"

    # Explicit null clears a price back to unpriced.
    cleared = client.patch("/api/v1/upstream-models/umdl_test", json={"cost_input_per_1m": None})
    assert cleared.status_code == 200
    assert cleared.json()["cost_input_per_1m"] is None

    assert (
        client.patch("/api/v1/upstream-models/umdl_test", json={"markup": "0"}).status_code == 422
    )
    negative = client.patch("/api/v1/upstream-models/umdl_test", json={"markup": "-1"})
    assert negative.status_code == 422
    assert (
        client.patch(
            "/api/v1/upstream-models/umdl_test", json={"cost_output_per_1m": "-0.01"}
        ).status_code
        == 422
    )
    assert client.patch("/api/v1/upstream-models/nope", json={"markup": "1.2"}).status_code == 404


def test_upstream_model_cost_fields_are_hidden_without_billing_cost(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    client.patch(
        "/api/v1/upstream-models/umdl_test",
        json={"cost_input_per_1m": "2.5", "cost_output_per_1m": "10", "markup": "1.2"},
    )
    # W10 ticket 44：客户角色不再带 upstream_models:read，上游模型目录对客户关闭。
    customer = make_admin(factory, username="pricing-viewer", role="customer")
    browser = _app_client(factory)
    browser.cookies.set(SESSION_COOKIE, new_session_token(factory, customer))
    assert browser.get("/api/v1/upstream-models").status_code == 403
    # 公开模型只暴露已售花费单价，售价读挂在 public_models:read 下，仍可读。
    price_row = browser.get("/api/v1/prices/public-models").json()["items"][0]
    assert price_row["price_input_per_1m"] == "3.000000"
    assert "cost_input_per_1m" not in price_row

    # 有 upstream_models:read 但无 billing:cost 的自定义角色：成本键整体缺席。
    created = client.post(
        "/api/v1/roles",
        json={"name": "价目只读", "permissions": ["upstream_models:read"]},
    )
    assert created.status_code == 201, created.text
    viewer = make_admin(factory, username="pricing-model-viewer", role=created.json()["key"])
    viewer_browser = _app_client(factory)
    viewer_browser.cookies.set(SESSION_COOKIE, new_session_token(factory, viewer))
    rows = viewer_browser.get("/api/v1/upstream-models").json()["items"]
    assert rows[0]["name"] == "glm-5.3"
    assert "cost_input_per_1m" not in rows[0]
    assert "cost_output_per_1m" not in rows[0]
    assert "markup" not in rows[0]


def test_public_model_price_is_derived_and_read_only(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    client.patch(
        "/api/v1/upstream-models/umdl_test",
        json={"cost_input_per_1m": "2.5", "cost_output_per_1m": "10", "markup": "1.2"},
    )
    payload = client.get("/api/v1/prices/public-models").json()
    rows = payload["items"]
    assert payload["total"] == 1
    flagship = rows[0]
    assert flagship["public_model_id"] == "pmdl_test"
    assert flagship["price_input_per_1m"] == "3.000000"  # 2.5 x 1.2
    assert flagship["price_output_per_1m"] == "12.000000"
    assert flagship["read_only"] is True
    assert flagship["available"] is True
    # Read-only means no write verb is exposed on this derived view.
    assert client.post("/api/v1/prices/public-models", json={}).status_code == 405
    # Nothing is persisted by reading the derived average: it is computed.


def test_logs_expose_cost_charge_margin_and_field_permissions(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    # W10 ticket 44：账本按可见子树过滤，事件要落在这位客户自己的节点上。
    admin_id = make_admin(factory, username="ledger-user", role="customer", user_id="usr_ledger")
    now = now_ms()
    with factory() as session:
        session.add(
            GatewayUsageEventORM(
                event_id="evt_ledger",
                started_at_ms=now - 1000,
                http_status=200,
                public_model="flagship",
                upstream_model="glm-5.3",
                billed_at_ms=now - 1000,
                cost_status="ok",
                cost_amount_micro=800,
                cost_currency="CNY",
                charge_status="ok",
                charge_amount_micro=960,
                charge_currency="CNY",
                charge_user_id="usr_ledger",
            )
        )
        session.commit()

    admin_rows = client.get("/api/v1/logs").json()["items"]
    assert len(admin_rows) == 1
    row = admin_rows[0]
    assert row["cost_micro"] == 800
    assert row["charge_micro"] == 960
    assert row["margin_micro"] == 160

    # 普通用户: billing:spend + ledger:read but no billing:cost -> spend only, 且只见自己
    browser = _app_client(factory)
    browser.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
    user_rows = browser.get("/api/v1/logs").json()["items"]
    assert len(user_rows) == 1
    assert user_rows[0]["charge_micro"] == 960
    assert "cost_micro" not in user_rows[0]
    assert "margin_micro" not in user_rows[0]
    assert browser.get("/api/v1/cost/entries").status_code == 404


def test_cost_book_write_requires_billing_cost(client, engine_and_sessionmaker):
    """写成本账同样要 billing:cost：只有 upstream_models:write 的自定义角色被拒。

    The PATCH route already had the gate; the CREATE route (same cost/markup
    payload) now carries it too (P2 symmetric write permission).
    """
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    created = client.post(
        "/api/v1/roles",
        json={
            "name": "价目维护",
            "description": "可维护上游模型，但看不到成本",
            "permissions": ["upstream_models:read", "upstream_models:write", "prices:read"],
        },
    )
    assert created.status_code == 201, created.text
    operator = make_admin(factory, username="pricing-editor", role=created.json()["key"])
    browser = _app_client(factory)
    browser.cookies.set(SESSION_COOKIE, new_session_token(factory, operator))
    denied = browser.patch("/api/v1/upstream-models/umdl_test", json={"markup": "1.2"})
    assert denied.status_code == 403
    denied_create = browser.post(
        "/api/v1/upstream-models",
        json={
            "upstream_id": "ups_test",
            "name": "glm-6",
            "model_type": "chat",
            "cost_input_per_1m": "2.5",
        },
    )
    assert denied_create.status_code == 403
    rows = browser.get("/api/v1/upstream-models").json()["items"]
    assert rows[0]["name"] == "glm-5.3"
    assert "markup" not in rows[0]


def test_editing_price_book_updates_the_derived_public_price(client, engine_and_sessionmaker):
    """改成本/倍率后派生公开模型价立即变：看板与模型管理读的是同一派生值。"""
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    client.patch(
        "/api/v1/upstream-models/umdl_test",
        json={"cost_input_per_1m": "2.5", "cost_output_per_1m": "10", "markup": "1.2"},
    )
    first = client.get("/api/v1/prices/public-models").json()["items"][0]
    assert first["price_input_per_1m"] == "3.000000"
    assert first["price_output_per_1m"] == "12.000000"

    client.patch("/api/v1/upstream-models/umdl_test", json={"markup": "2"})
    second = client.get("/api/v1/prices/public-models").json()["items"][0]
    assert second["price_input_per_1m"] == "5.000000"
    assert second["price_output_per_1m"] == "20.000000"

    # 清空输入价：输入价变 null，输出价仍可计算，公开模型仍算可计算。
    client.patch("/api/v1/upstream-models/umdl_test", json={"cost_input_per_1m": None})
    third = client.get("/api/v1/prices/public-models").json()["items"][0]
    assert third["price_input_per_1m"] is None
    assert third["price_output_per_1m"] == "20.000000"
    assert third["available"] is True


def test_ui_priced_model_bills_from_model_row_with_empty_price_books(
    client, engine_and_sessionmaker
):
    """ADR-020 end to end: UI model + price, empty price books, ingest -> bill.

    The two versioned books hold nothing (not even cache rows), so a correct
    cost and charge can only come from the model row: input/output cost and the
    markup are its columns, and the user is debited once.
    """
    from l02_domain.models import UsageEvent
    from l04_repo.orm import UserORM
    from l05_service import usage_ingest

    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    now = now_ms()

    # UI path: create the model with its cost fields (no markup sent). A fresh
    # name keeps the resolver off the unpriced seed row of the same name.
    created = client.post(
        "/api/v1/upstream-models",
        json={
            "upstream_id": seed["upstream_id"],
            "name": "glm-5.3-air",
            "model_type": "chat",
            "cost_input_per_1m": "2.5",
            "cost_output_per_1m": "10",
        },
    )
    assert created.status_code == 201, created.text
    # A model row created without a markup bills at the 1.2 house rate.
    assert created.json()["markup"] == "1.2000"
    model_id = created.json()["id"]

    with factory() as session:
        event = UsageEvent(
            event_id="evt_ui_priced",
            started_at_ms=now,
            http_status=200,
            public_model="flagship",
            upstream_model="glm-5.3-air",
            provider=seed["upstream_id"],
            api_key_id=seed["key_id"],
            input_tokens=1000,
            output_tokens=2000,
            total_tokens=3000,
        )
        assert usage_ingest.ingest_usage_events(session, [event]) == 1
        usage_ingest.process_billing(session)
        session.commit()

        row = session.get(GatewayUsageEventORM, "evt_ui_priced")
        assert row.cost_amount_micro == 22_500  # 1000 x 2.5 + 2000 x 10
        assert row.cost_status == "ok"
        assert row.upstream_model_id == model_id
        # 22_500 x 1.2 = 27_000, rounded once at the micro boundary.
        assert row.charge_amount_micro == 27_000
        assert row.charge_status == "ok"
        assert session.get(UserORM, seed["user_id"]).balance_micro == 50_000_000 - 27_000


def test_cache_price_on_the_model_row_bills_cache_tokens(client, engine_and_sessionmaker):
    """Cache prices live on the model row now: cache tokens are money there.

    Input/output and the cache-read price are columns of the same row, so one
    PATCH configures the whole price and billing has no second book to read.
    """
    from l02_domain.models import UsageEvent
    from l05_service import usage_ingest

    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    now = now_ms()
    client.patch(
        "/api/v1/upstream-models/umdl_test",
        json={
            "cost_input_per_1m": "2.5",
            "cost_output_per_1m": "10",
            "cache_read_per_1m": "1.0",
            "markup": "1.2",
        },
    )
    with factory() as session:
        event = UsageEvent(
            event_id="evt_cache",
            started_at_ms=now,
            http_status=200,
            public_model="flagship",
            upstream_model="glm-5.3",
            provider=seed["upstream_id"],
            api_key_id=seed["key_id"],
            input_tokens=1000,
            output_tokens=2000,
            total_tokens=3000,
            cache_read_tokens=500,
        )
        usage_ingest.ingest_usage_events(session, [event])
        usage_ingest.process_billing(session)
        session.commit()

        row = session.get(GatewayUsageEventORM, "evt_cache")
        # Folded input: net input = 500 x 2.5 + output 2000 x 10 + cache_read
        # 500 x 1.0 = 21_750; charge = 21_750 x 1.2 = 26_100.
        assert row.cost_amount_micro == 21_750
        assert row.charge_amount_micro == 26_100
