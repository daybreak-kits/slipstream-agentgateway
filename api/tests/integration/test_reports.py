"""Report regressions: margin window defaults, currency hygiene, overview money.

Guards the defects t1 found: an argument-less margin call used to report the empty
[0, 0) window, failed requests leaked a bogus "" currency bucket, the report
currency needed an fx snapshot (now rate 1), and overview money ignored the window
while its card claims "today".
"""

from __future__ import annotations

from l01_core.timeutil import now_ms
from l04_repo.orm import GatewayUsageEventORM
from l04_repo.repository import ensure_settings_row

DAY_MS = 86_400_000


def _event(session, *, rid: str, at_ms: int, **money) -> None:
    session.add(
        GatewayUsageEventORM(
            event_id="evt_" + rid,
            started_at_ms=at_ms,
            http_status=200,
            public_model="flagship",
            upstream_model="glm-5.3",
            input_tokens=10,
            output_tokens=5,
            billed_at_ms=at_ms,
            **money,
        )
    )


def _charge(
    session, *, rid: str, amount: int, currency: str, at_ms: int, status: str = "ok"
) -> None:
    _event(
        session,
        rid=rid,
        at_ms=at_ms,
        charge_status=status,
        charge_amount_micro=amount,
        charge_currency=currency,
    )


def _cost(session, *, rid: str, amount: int, currency: str, at_ms: int) -> None:
    _event(
        session,
        rid=rid,
        at_ms=at_ms,
        cost_status="ok",
        cost_amount_micro=amount,
        cost_currency=currency,
    )


def _seed_money(factory) -> None:
    now = now_ms()
    with factory() as session:
        ensure_settings_row(session).report_currency = "CNY"
        _charge(session, rid="ce_today", amount=1_000_000, currency="CNY", at_ms=now - 1000)
        _cost(session, rid="co_today", amount=800_000, currency="CNY", at_ms=now - 1000)
        # failed request: zero amount, no currency (must not create a "" bucket)
        _charge(session, rid="ce_failed", amount=0, currency="", at_ms=now - 900, status="free")
        _cost(session, rid="co_failed", amount=0, currency="", at_ms=now - 900)
        # old money, outside a "today" window
        _charge(session, rid="ce_old", amount=5_000_000, currency="CNY", at_ms=now - 2 * DAY_MS)
        _cost(session, rid="co_old", amount=4_000_000, currency="CNY", at_ms=now - 2 * DAY_MS)
        session.commit()


def test_margin_defaults_cover_all_time(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _seed_money(factory)
    body = client.get("/api/v1/reports/margin").json()
    assert body["from_ms"] == 0
    assert body["to_ms"] > now_ms() - 60_000
    assert "" not in body["by_currency"]
    cny = body["by_currency"]["CNY"]
    assert cny["charge_micro"] == 6_000_000
    assert cny["cost_micro"] == 4_800_000
    assert cny["margin_micro"] == 1_200_000
    assert cny["fx_rate_micro_to_report"] == 1_000_000  # report currency is its own unit
    assert body["report_currency_margin_micro"] == 1_200_000
    assert body["fx_missing"] == []


def test_margin_respects_explicit_window(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _seed_money(factory)
    now = now_ms()
    body = client.get(f"/api/v1/reports/margin?from_ms={now - DAY_MS}&to_ms={now}").json()
    assert body["by_currency"]["CNY"]["charge_micro"] == 1_000_000
    assert body["report_currency_margin_micro"] == 200_000
    empty = client.get("/api/v1/reports/margin?from_ms=1&to_ms=2").json()
    assert empty["by_currency"] == {}
    assert empty["report_currency_margin_micro"] is None


def test_margin_foreign_currency_needs_fx_then_converts(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    now = now_ms()
    with factory() as session:
        ensure_settings_row(session).report_currency = "CNY"
        _cost(session, rid="co_usd", amount=500_000, currency="USD", at_ms=now - 1000)
        session.commit()
    body = client.get("/api/v1/reports/margin").json()
    assert body["fx_missing"] == ["USD"]
    assert body["by_currency"]["USD"]["fx_rate_micro_to_report"] is None
    assert body["report_currency_margin_micro"] is None
    assert body["report_currency_cost_micro"] is None

    # 1 CNY = 0.125 USD (W10 票 68: rates quote the base currency) -> 1 USD = 8 CNY.
    saved = client.put("/api/v1/settings/fx", json={"rates": {"CNY": 125_000}})
    assert saved.status_code == 200, saved.text
    converted = client.get("/api/v1/reports/margin").json()
    assert converted["fx_missing"] == []
    assert converted["by_currency"]["USD"]["fx_rate_micro_to_report"] == 8_000_000
    assert converted["report_currency_cost_micro"] == 4_000_000
    assert converted["report_currency_margin_micro"] == -4_000_000


def test_overview_money_follows_window(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _seed_money(factory)
    now = now_ms()
    today = client.get(f"/api/v1/reports/overview?from_ms={now - DAY_MS}&to_ms={now}").json()
    assert today["charge_micro"] == 1_000_000
    assert today["cost_micro"] == 800_000
    assert today["margin_micro"] == 200_000
    assert today["currency"] == "CNY"
    assert today["money_scope"] == "converted"
    assert today["fx_missing"] == []

    all_time = client.get("/api/v1/reports/overview").json()
    assert all_time["money_scope"] == "converted"
    assert all_time["charge_micro"] == 6_000_000
    assert all_time["cost_micro"] == 4_800_000
    assert all_time["margin_micro"] == 1_200_000
