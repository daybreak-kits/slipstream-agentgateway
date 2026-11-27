"""W10 票 68：报表币种与汇率来源（接口侧）。

Seam: the ops-settings fx section (GET/PUT /api/v1/settings/fx and
POST /api/v1/settings/fx/sync), the currency switch on PUT /api/v1/settings,
and the money the console then reads (report margin, dashboard, ledger). The
fx source under test is a scripted local HTTP server on an ephemeral port, so
the real fetcher, the real extraction rules and the real run records are
exercised -- no transport injection in these tests.
"""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from l01_core.timeutil import now_ms
from l04_repo.orm import GatewayUsageEventORM, JobORM, LedgerEntryORM
from l04_repo.repository import JOB_FX_SYNC, ensure_settings_row
from l05_service import fx_sync

#: 1 CNY = 0.125 USD -> 1 USD = 8 CNY: a synthetic quote that keeps the
#: expected amounts exact in the assertions below.
CNY_QUOTE_MICRO = 125_000


def _fx_server(payload: dict[str, Any]) -> ThreadingHTTPServer:
    """A scripted rate feed; the payload can be swapped between requests."""

    class Handler(BaseHTTPRequestHandler):
        current = dict(payload)

        def do_GET(self) -> None:  # noqa: N802 - http.server naming
            body = json.dumps(Handler.current).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def _url(server: ThreadingHTTPServer) -> str:
    return f"http://127.0.0.1:{server.server_address[1]}/rates"


def _answer(server: ThreadingHTTPServer, payload: dict[str, Any]) -> None:
    server.RequestHandlerClass.current = dict(payload)


def _close(server: ThreadingHTTPServer | None) -> None:
    if server is None:
        return
    server.shutdown()
    server.server_close()


def _charge(session, *, rid: str, amount: int, currency: str, at_ms: int) -> None:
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
            charge_status="ok",
            charge_amount_micro=amount,
            charge_currency=currency,
        )
    )


def _ledger(session, *, rid: str, amount: int, currency: str) -> None:
    session.add(
        LedgerEntryORM(
            id="led_" + rid,
            user_id="usr_money",
            kind="topup",
            delta_micro=amount,
            balance_after_micro=amount,
            currency=currency,
            ref_type="topup",
            ref_id=rid,
            note="",
            created_by="test",
            created_at_ms=now_ms(),
        )
    )


def _seed_money(factory) -> None:
    """One CNY charge and one USD charge, plus one ledger row in each currency."""
    from l04_repo.orm import UserORM

    now = now_ms()
    with factory() as session:
        session.add(UserORM(id="usr_money", name="钱包", created_at_ms=now))
        _charge(session, rid="cny", amount=1_000_000, currency="CNY", at_ms=now - 1000)
        _charge(session, rid="usd", amount=500_000, currency="USD", at_ms=now - 900)
        _ledger(session, rid="usd", amount=500_000, currency="USD")
        _ledger(session, rid="cny", amount=1_000_000, currency="CNY")
        session.commit()


def _settings_currency(factory, currency: str) -> None:
    with factory() as session:
        ensure_settings_row(session).report_currency = currency
        session.commit()


def test_switching_the_report_currency_needs_a_rate_first(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    response = client.put("/api/v1/settings", json={"values": {"report_currency": "CNY"}})
    assert response.status_code == 422
    detail = response.json()["details"]
    assert detail["report_currency"] == "CNY"
    assert "汇率" in response.json()["message"]
    served = {item["key"]: item["value"] for item in client.get("/api/v1/settings").json()["items"]}
    assert served["report_currency"] == "USD"

    saved = client.put("/api/v1/settings/fx", json={"rates": {"CNY": CNY_QUOTE_MICRO}})
    assert saved.status_code == 200, saved.text
    switched = client.put("/api/v1/settings", json={"values": {"report_currency": "CNY"}})
    assert switched.status_code == 200, switched.text
    assert switched.json()["values"]["report_currency"] == "CNY"


def test_reports_dashboard_and_ledger_follow_the_report_currency(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _seed_money(factory)
    _settings_currency(factory, "CNY")
    with factory() as session:
        ensure_settings_row(session).fx_rates_json = json.dumps(
            {"CNY": {"rate_micro": CNY_QUOTE_MICRO, "as_of_ms": now_ms(), "source": "test"}}
        )
        session.commit()

    margin = client.get("/api/v1/reports/margin").json()
    assert margin["report_currency"] == "CNY"
    assert margin["by_currency"]["USD"]["fx_rate_micro_to_report"] == 8_000_000
    assert margin["report_currency_charge_micro"] == 5_000_000  # 1 CNY + 0.5 USD x 8
    assert margin["fx_missing"] == []

    overview = client.get("/api/v1/reports/overview").json()
    assert overview["currency"] == "CNY"
    assert overview["charge_micro"] == 5_000_000

    ledger = client.get("/api/v1/ledger").json()["items"]
    by_id = {row["id"]: row for row in ledger}
    assert by_id["led_cny"]["currency"] == "CNY"
    assert by_id["led_cny"]["delta_micro"] == 1_000_000
    assert by_id["led_usd"]["currency"] == "CNY"
    assert by_id["led_usd"]["source_currency"] == "USD"
    assert by_id["led_usd"]["delta_micro"] == 4_000_000
    assert by_id["led_usd"]["fx_missing"] is False


def test_ledger_flags_a_row_without_a_rate(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _seed_money(factory)
    _settings_currency(factory, "CNY")
    ledger = client.get("/api/v1/ledger").json()["items"]
    usd = next(row for row in ledger if row["id"] == "led_usd")
    assert usd["currency"] == "USD"  # native amount kept, never guessed
    assert usd["fx_missing"] is True
    assert usd["delta_micro"] == 500_000


def test_fx_section_reads_the_table_and_the_four_settings(client):
    body = client.get("/api/v1/settings/fx").json()
    assert body["base_currency"] == "USD"
    assert body["report_currency"] == "USD"
    assert body["rates"] == []
    assert body["values"]["fx_mode"] == "manual"
    assert body["values"]["fx_extract_mode"] == "field"
    assert body["values"]["fx_rules_json"] == "{}"
    assert body["versions"]["ops"] >= 0
    assert body["last_sync"] is None

    saved = client.put(
        "/api/v1/settings/fx",
        json={
            "values": {
                "fx_mode": "api",
                "fx_api_url": "http://127.0.0.1:9/rates?key=1",
                "fx_extract_mode": "field",
                "fx_rules_json": json.dumps({"CNY": "rates.CNY"}),
            },
            "rates": {"CNY": CNY_QUOTE_MICRO},
            "version": body["versions"]["ops"],
        },
    )
    assert saved.status_code == 200, saved.text
    payload = saved.json()
    assert payload["values"]["fx_mode"] == "api"
    assert payload["values"]["fx_api_url"] == "http://127.0.0.1:9/rates?key=1"
    assert payload["values"]["fx_rules_json"] == json.dumps({"CNY": "rates.CNY"})
    assert payload["rates"] == [
        {
            "currency": "CNY",
            "rate_micro": CNY_QUOTE_MICRO,
            "as_of_ms": payload["rates"][0]["as_of_ms"],
            "source": "manual",
        }
    ]


def test_fx_rules_are_bounded_at_save_time(client):
    too_long = "a" * (fx_sync.FX_RULE_MAX_LENGTH + 1)
    response = client.put(
        "/api/v1/settings/fx",
        json={"values": {"fx_rules_json": json.dumps({"CNY": too_long})}},
    )
    assert response.status_code == 422
    assert "200" in response.json()["message"]

    nested = client.put(
        "/api/v1/settings/fx",
        json={
            "values": {
                "fx_extract_mode": "regex",
                "fx_rules_json": json.dumps({"CNY": "(a+)+$"}),
            }
        },
    )
    assert nested.status_code == 422
    assert "嵌套量词" in nested.json()["message"]

    unknown_currency = client.put(
        "/api/v1/settings/fx",
        json={"values": {"fx_rules_json": json.dumps({"cny-usd": "x"})}},
    )
    assert unknown_currency.status_code == 422


def test_fx_sync_from_an_endpoint_keeps_the_previous_rate(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    server = _fx_server({"rates": {"CNY": 0.125, "EUR": 1.1}})
    try:
        saved = client.put(
            "/api/v1/settings/fx",
            json={
                "values": {
                    "fx_mode": "api",
                    "fx_api_url": _url(server),
                    "fx_extract_mode": "field",
                    "fx_rules_json": json.dumps({"CNY": "rates.CNY", "EUR": "rates.EUR"}),
                }
            },
        )
        assert saved.status_code == 200, saved.text
        first = client.post("/api/v1/settings/fx/sync").json()
        assert first["ok"] is True
        assert first["result"]["updated"] == ["CNY", "EUR"]
        assert first["result"]["missing"] == []
        assert {row["currency"]: row["rate_micro"] for row in first["rates"]} == {
            "CNY": 125_000,
            "EUR": 1_100_000,
        }
        assert all(row["source"] == "api" for row in first["rates"])

        # The feed loses EUR: the stored quote stays, the pass records the miss.
        _answer(server, {"rates": {"CNY": 0.126}})
        second = client.post("/api/v1/settings/fx/sync").json()
        assert second["ok"] is True
        assert second["result"]["updated"] == ["CNY"]
        assert second["result"]["missing"] == ["EUR"]
        assert "取不到" in second["result"]["detail"]
        rates = {row["currency"]: row["rate_micro"] for row in second["rates"]}
        assert rates == {"CNY": 126_000, "EUR": 1_100_000}

        with factory() as session:
            job = session.get(JobORM, JOB_FX_SYNC)
            runs = json.loads(job.recent_runs_json)
            assert "取不到" in runs[-1]["summary"]
            assert runs[-1]["manual"] is True

        notices = client.get("/api/v1/notifications").json()["items"]
        fx_notice = next(item for item in notices if item["id"] == "runtime:fx_missing")
        assert fx_notice["title"] == "汇率取不到"
        assert "EUR" in fx_notice["summary"]
        assert fx_notice["link"] == "/ops-settings/fx"
        assert fx_notice["type"] == "runtime"
    finally:
        _close(server)


def test_immediate_sync_reports_a_dead_endpoint_without_five_hundred(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    saved = client.put(
        "/api/v1/settings/fx",
        json={
            "values": {
                "fx_mode": "api",
                "fx_api_url": "http://127.0.0.1:9/rates",
                "fx_rules_json": json.dumps({"CNY": "rates.CNY"}),
            }
        },
    )
    assert saved.status_code == 200, saved.text
    response = client.post("/api/v1/settings/fx/sync")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["ok"] is False
    assert "汇率接口请求失败" in body["error"]
    with factory() as session:
        runs = json.loads(session.get(JobORM, JOB_FX_SYNC).recent_runs_json)
        assert runs[-1]["ok"] is False


def test_manual_mode_sync_is_a_skip(client):
    response = client.post("/api/v1/settings/fx/sync")
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["result"]["skipped"] is True
    assert body["run"]["summary"]


def test_the_old_fx_routes_are_gone(client):
    assert client.get("/api/v1/fx").status_code in (404, 405)
    assert client.put("/api/v1/fx", json={"currency": "USD", "rate_micro": 1}).status_code in (
        404,
        405,
    )


def test_system_settings_save_three_values_in_one_request(client):
    response = client.put(
        "/api/v1/settings",
        json={
            "values": {
                "timezone": "UTC",
                "payload_logging": "full",
            }
        },
    )
    assert response.status_code == 200, response.text
    served = {item["key"]: item["value"] for item in response.json()["items"]}
    assert served["timezone"] == "UTC"
    assert served["payload_logging"] == "full"
    assert set(response.json()["values"]) == {"timezone", "payload_logging"}
