"""Round4 R07: report cache must follow report currency and effective FX rates.

Covers the v3 D4 audit: switching report currency or any FX rate must never
serve old-currency / old-rate cached money. Pull/reprice/cleanup invalidation is
pinned by test_report_cache.py and stays unchanged.
"""

from __future__ import annotations

import json
from contextlib import contextmanager
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import event

from l04_repo.orm import GatewayUsageEventORM, UserORM
from l04_repo.repository import ensure_settings_row
from l05_service import fx_sync, report_cache

TZ = ZoneInfo("Asia/Shanghai")
AT = int(datetime(2026, 3, 10, 12, 0, tzinfo=TZ).timestamp() * 1000)
DAY_MS = 86_400_000
FROM_MS = AT - DAY_MS
TO_MS = AT + DAY_MS
RATE_CNY = 125_000  # 1 CNY = 0.125 USD -> 1 USD = 8 CNY
RATE_CNY_V2 = 250_000  # 1 CNY = 0.25 USD -> 1 USD = 4 CNY
OVERVIEW_URL = f"/api/v1/reports/overview?from_ms={FROM_MS}&to_ms={TO_MS}"
TIMESERIES_URL = (
    "/api/v1/reports/timeseries?range=7d&dimension=combo&metrics=cost_micro,charge_micro"
)
HEATMAP_URL = "/api/v1/reports/heatmap?range=7d&metric=charge_micro"
FLOW_URL = "/api/v1/reports/flow?range=7d&metric=requests"


@pytest.fixture()
def fixed_now(monkeypatch):
    import l05_service.aggregates as aggregates
    import l06_api.routers_reports as reports

    monkeypatch.setattr(aggregates, "now_ms", lambda: AT)
    monkeypatch.setattr(reports, "now_ms", lambda: AT)
    return AT


def _seed(factory, *, report_currency: str = "USD", rates: dict[str, int] | None = None) -> None:
    """One USD event in the current window and one in the equal-length previous window."""
    table = {
        code: {"rate_micro": rate, "as_of_ms": AT - 5000, "source": "test"}
        for code, rate in (rates or {}).items()
    }
    with factory() as session:
        row = ensure_settings_row(session)
        row.report_currency = report_currency
        row.fx_rates_json = json.dumps(table)
        if session.get(UserORM, "usr_cache_fx") is None:
            session.add(
                UserORM(
                    id="usr_cache_fx", name="cache-fx", balance_micro=50_000_000, created_at_ms=AT
                )
            )
        for event_id, at_ms, cost, charge in (
            ("evt_cache_fx_current", AT - 1000, 800, 1000),
            ("evt_cache_fx_previous", AT - DAY_MS - 1000, 1600, 2000),
        ):
            session.add(
                GatewayUsageEventORM(
                    event_id=event_id,
                    started_at_ms=at_ms,
                    completed_at_ms=at_ms + 500,
                    duration_ms=500,
                    time_to_first_token_ms=100,
                    http_status=200,
                    public_model="nebula-chat-1",
                    upstream_model="nebula-01",
                    upstream_name="青岚云",
                    input_tokens=10,
                    output_tokens=5,
                    billed_at_ms=at_ms,
                    cost_status="ok",
                    cost_amount_micro=cost,
                    cost_currency="USD",
                    charge_status="ok",
                    charge_amount_micro=charge,
                    charge_currency="USD",
                    charge_user_id="usr_cache_fx",
                )
            )
        session.commit()


@contextmanager
def _usage_queries(engine):
    seen: list[str] = []

    def record(conn, cursor, statement, parameters, context, executemany):
        if "gateway_usage_events" in statement.lower():
            seen.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    try:
        yield seen
    finally:
        event.remove(engine, "before_cursor_execute", record)


def _money(kind: str, body: dict) -> dict:
    """The converted money visible in each cached dashboard payload."""
    if kind == "overview":
        previous = body["previous"]
        return {
            "currency": body["currency"],
            "cost": body["cost_micro"],
            "charge": body["charge_micro"],
            "previous_currency": previous["currency"],
            "previous_cost": previous["cost_micro"],
            "previous_charge": previous["charge_micro"],
        }
    if kind == "timeseries":
        return {
            "currency": body["currency"],
            "cost": body["totals"]["cost_micro"],
            "charge": body["totals"]["charge_micro"],
        }
    if kind == "heatmap":
        return {"currency": body["currency"], "charge": body["total"], "max": body["max"]}
    if kind == "flow":
        return {
            "currency": body["currency"],
            "cost": body["totals"]["cost_micro"],
            "charge": body["totals"]["charge_micro"],
        }
    raise AssertionError(kind)


@pytest.mark.parametrize(
    ("kind", "url", "expected_v1", "expected_v2"),
    [
        (
            "overview",
            OVERVIEW_URL,
            {
                "currency": "CNY",
                "cost": 6400,
                "charge": 8000,
                "previous_currency": "CNY",
                "previous_cost": 12800,
                "previous_charge": 16000,
            },
            {
                "currency": "CNY",
                "cost": 3200,
                "charge": 4000,
                "previous_currency": "CNY",
                "previous_cost": 6400,
                "previous_charge": 8000,
            },
        ),
        # 7d windows include both the current (1000/800 micro) and previous (2000/1600)
        # USD events, so totals are 24000/19200 CNY at rate 8 and 12000/9600 at rate 4.
        (
            "timeseries",
            TIMESERIES_URL,
            {"currency": "CNY", "cost": 19200, "charge": 24000},
            {"currency": "CNY", "cost": 9600, "charge": 12000},
        ),
        (
            "heatmap",
            HEATMAP_URL,
            {"currency": "CNY", "charge": 24000, "max": 16000},
            {"currency": "CNY", "charge": 12000, "max": 8000},
        ),
        (
            "flow",
            FLOW_URL,
            {"currency": "CNY", "cost": 19200, "charge": 24000},
            {"currency": "CNY", "cost": 9600, "charge": 12000},
        ),
    ],
    ids=["overview.previous", "timeseries", "heatmap", "flow"],
)
def test_cached_money_recomputed_after_any_fx_rate_change(
    client, engine_and_sessionmaker, fixed_now, kind, url, expected_v1, expected_v2
):
    engine, factory = engine_and_sessionmaker
    _seed(factory, report_currency="CNY", rates={"CNY": RATE_CNY})

    first = client.get(url)
    assert first.status_code == 200, first.text
    assert _money(kind, first.json()) == expected_v1
    second = client.get(url)
    assert second.json() == first.json()
    assert report_cache.size() == (2 if kind == "overview" else 1)

    changed = client.put("/api/v1/settings/fx", json={"rates": {"CNY": RATE_CNY_V2}})
    assert changed.status_code == 200, changed.text
    assert report_cache.size() == 0, "PUT /settings/fx must clear report cache after a rate change"

    with _usage_queries(engine) as seen:
        third = client.get(url)
    assert seen, "after a FX change the same GET must recompute, not reuse the old rate"
    assert third.status_code == 200, third.text
    assert _money(kind, third.json()) == expected_v2

    with _usage_queries(engine) as seen_hit:
        fourth = client.get(url)
    assert seen_hit == [], "unchanged currency/rates must still hit the recomputed cache"
    assert fourth.json() == third.json()


def test_report_currency_switch_invalidates_and_previous_uses_new_currency(
    client, engine_and_sessionmaker, fixed_now
):
    engine, factory = engine_and_sessionmaker
    _seed(factory, report_currency="USD", rates={"CNY": RATE_CNY})
    first = client.get(OVERVIEW_URL)
    assert first.status_code == 200, first.text
    assert _money("overview", first.json()) == {
        "currency": "USD",
        "cost": 800,
        "charge": 1000,
        "previous_currency": "USD",
        "previous_cost": 1600,
        "previous_charge": 2000,
    }
    assert report_cache.size() == 2

    switched = client.put("/api/v1/settings", json={"values": {"report_currency": "CNY"}})
    assert switched.status_code == 200, switched.text
    assert report_cache.size() == 0
    with _usage_queries(engine) as seen:
        second = client.get(OVERVIEW_URL)
    assert seen
    assert second.status_code == 200, second.text
    assert _money("overview", second.json()) == {
        "currency": "CNY",
        "cost": 6400,
        "charge": 8000,
        "previous_currency": "CNY",
        "previous_cost": 12800,
        "previous_charge": 16000,
    }
    with _usage_queries(engine) as seen_hit:
        third = client.get(OVERVIEW_URL)
    assert seen_hit == []
    assert third.json() == second.json()


def test_cache_key_itself_carries_currency_and_effective_rates(
    client, engine_and_sessionmaker, fixed_now
):
    """Double insurance: even a DB change without route-level clear cannot reuse old money."""
    _, factory = engine_and_sessionmaker
    _seed(factory, report_currency="USD", rates={"CNY": RATE_CNY})
    first = client.get(OVERVIEW_URL)
    assert _money("overview", first.json())["currency"] == "USD"
    assert report_cache.size() == 2

    # Simulate another process / direct service commit (no HTTP invalidation hook).
    with factory() as session:
        row = ensure_settings_row(session)
        row.report_currency = "CNY"
        session.commit()
    second = client.get(OVERVIEW_URL)
    assert second.json() != first.json()
    assert _money("overview", second.json())["charge"] == 8000
    assert _money("overview", second.json())["previous_charge"] == 16000
    assert second.json()["previous"]["currency"] == "CNY"

    before_rate = set(report_cache.REPORT_CACHE.keys())
    with factory() as session:
        row = ensure_settings_row(session)
        table = json.loads(row.fx_rates_json)
        table["CNY"]["rate_micro"] = RATE_CNY_V2
        row.fx_rates_json = json.dumps(table)
        session.commit()
    third = client.get(OVERVIEW_URL)
    assert _money("overview", third.json())["charge"] == 4000
    assert _money("overview", third.json())["previous_charge"] == 8000
    new_keys = set(report_cache.REPORT_CACHE.keys()) - before_rate
    assert len(new_keys) == 2, (
        "new effective rates must produce distinct keys for current and previous"
    )


def test_unrelated_setting_keeps_cache_and_still_hits(client, engine_and_sessionmaker, fixed_now):
    engine, factory = engine_and_sessionmaker
    _seed(factory, report_currency="CNY", rates={"CNY": RATE_CNY})
    first = client.get(OVERVIEW_URL)
    assert first.status_code == 200, first.text
    assert report_cache.size() == 2

    saved = client.put("/api/v1/settings", json={"values": {"log_retention_days": 31}})
    assert saved.status_code == 200, saved.text
    assert report_cache.size() == 2, "an unrelated setting must not evict report cache"
    with _usage_queries(engine) as seen:
        second = client.get(OVERVIEW_URL)
    assert seen == []
    assert second.json() == first.json()

    # Re-saving the same report currency changes neither key nor cache.
    same = client.put("/api/v1/settings", json={"values": {"report_currency": "CNY"}})
    assert same.status_code == 200, same.text
    assert report_cache.size() == 2
    with _usage_queries(engine) as seen_same:
        third = client.get(OVERVIEW_URL)
    assert seen_same == []
    assert third.json() == first.json()


def test_same_value_rate_save_still_hits_and_unrelated_rate_change_misses(
    client, engine_and_sessionmaker, fixed_now
):
    engine, factory = engine_and_sessionmaker
    _seed(factory, report_currency="CNY", rates={"CNY": RATE_CNY, "EUR": 1_000_000})
    first = client.get(OVERVIEW_URL)
    assert first.status_code == 200, first.text
    assert report_cache.size() == 2

    same = client.put("/api/v1/settings/fx", json={"rates": {"CNY": RATE_CNY}})
    assert same.status_code == 200, same.text
    assert report_cache.size() == 2, "saving the identical rate must keep cached reports"
    with _usage_queries(engine) as seen_hit:
        second = client.get(OVERVIEW_URL)
    assert seen_hit == []
    assert second.json() == first.json()

    # Changing an unrelated currency (EUR) still changes the FX context and clears.
    unrelated = client.put("/api/v1/settings/fx", json={"rates": {"EUR": 1_100_000}})
    assert unrelated.status_code == 200, unrelated.text
    assert report_cache.size() == 0
    with _usage_queries(engine) as seen_miss:
        third = client.get(OVERVIEW_URL)
    assert seen_miss, "any stored rate change invalidates the FX fingerprint"
    assert third.status_code == 200, third.text
    assert _money("overview", third.json())["charge"] == 8000
    assert _money("overview", third.json())["previous_charge"] == 16000


def test_fx_auto_sync_invalidates_report_cache(client, engine_and_sessionmaker, fixed_now):
    engine, factory = engine_and_sessionmaker
    _seed(factory, report_currency="CNY", rates={"CNY": RATE_CNY})
    configured = client.put(
        "/api/v1/settings/fx",
        json={
            "values": {
                "fx_mode": "api",
                "fx_api_url": "https://rates.example.test/latest",
                "fx_extract_mode": "field",
                "fx_rules_json": json.dumps({"CNY": "rates.CNY"}),
            }
        },
    )
    assert configured.status_code == 200, configured.text
    first = client.get(OVERVIEW_URL)
    assert first.status_code == 200, first.text
    assert _money("overview", first.json())["charge"] == 8000
    assert report_cache.size() == 2

    # The same function the background job and the immediate-sync button call.
    with factory() as session:
        result = fx_sync.sync_rates(session, fetcher=lambda _url: {"rates": {"CNY": 0.25}})
        session.commit()
    assert result["updated"] == ["CNY"], result
    assert report_cache.size() == 0, "automatic FX sync must clear cached report money"
    with _usage_queries(engine) as seen:
        second = client.get(OVERVIEW_URL)
    assert seen
    assert second.status_code == 200, second.text
    assert _money("overview", second.json()) == {
        "currency": "CNY",
        "cost": 3200,
        "charge": 4000,
        "previous_currency": "CNY",
        "previous_cost": 6400,
        "previous_charge": 8000,
    }


def test_noop_fx_sync_does_not_evict_cache(client, engine_and_sessionmaker, fixed_now):
    _, factory = engine_and_sessionmaker
    _seed(factory, report_currency="CNY", rates={"CNY": RATE_CNY})
    configured = client.put(
        "/api/v1/settings/fx",
        json={
            "values": {
                "fx_mode": "api",
                "fx_api_url": "https://rates.example.test/latest",
                "fx_extract_mode": "field",
                "fx_rules_json": json.dumps({"CNY": "rates.CNY"}),
            }
        },
    )
    assert configured.status_code == 200, configured.text
    first = client.get(OVERVIEW_URL)
    assert report_cache.size() == 2
    with factory() as session:
        result = fx_sync.sync_rates(session, fetcher=lambda _url: {"rates": {"CNY": 0.125}})
        session.commit()
    assert result["updated"] == ["CNY"]
    assert report_cache.size() == 2, "a sync that returns the same effective rate changes no report"
    assert client.get(OVERVIEW_URL).json() == first.json()
