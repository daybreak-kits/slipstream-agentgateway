"""W13 ticket 98: the dashboard cards need a comparison period (环比).

GET /api/v1/reports/overview now carries the numbers of the equal-length window
right before the requested one, plus the bounds of that window so the card can
name it (spec 6.8). These tests pin the rules the handover fixes:

* the earlier window is [start - length, start) - the same rule for presets and
  custom windows, half-open like every other report window;
* a window with no usage event in it has no comparison at all (no estimated
  numbers), while a measured zero stays a zero;
* the comparison period is computed and cached on its own;
* money, currency and permissions follow the current period exactly.
"""

from __future__ import annotations

from sqlalchemy import event
from tests.conftest import _app_client, make_admin, new_session_token

from l01_core.timeutil import now_ms
from l04_repo.orm import GatewayUsageEventORM, UserORM
from l04_repo.repository import ensure_settings_row
from l05_service import report_cache
from l06_api.deps import SESSION_COOKIE

DAY_MS = 86_400_000
USER_ID = "usr_previous"


def _seed(factory, events: list[dict], *, user_id: str = USER_ID) -> None:
    """Seed usage events; every spec carries its own token and money amounts."""
    with factory() as session:
        ensure_settings_row(session).report_currency = "CNY"
        if session.get(UserORM, user_id) is None:
            session.add(
                UserORM(id=user_id, name=user_id, balance_micro=50_000_000, created_at_ms=now_ms())
            )
        for spec in events:
            input_tokens = spec.get("input_tokens", 0)
            output_tokens = spec.get("output_tokens", 0)
            session.add(
                GatewayUsageEventORM(
                    event_id=spec["event_id"],
                    started_at_ms=spec["at_ms"],
                    completed_at_ms=spec["at_ms"] + 10,
                    duration_ms=10,
                    time_to_first_token_ms=5,
                    http_status=spec.get("http_status", 200),
                    public_model="flagship",
                    upstream_model="glm-5.3",
                    upstream_name="testv",
                    input_tokens=input_tokens,
                    output_tokens=output_tokens,
                    total_tokens=input_tokens + output_tokens,
                    billed_at_ms=spec["at_ms"],
                    cost_status="ok",
                    cost_amount_micro=spec.get("cost_micro", 0),
                    cost_currency="CNY",
                    charge_status="ok",
                    charge_amount_micro=spec.get("charge_micro", 0),
                    charge_currency="CNY",
                    charge_user_id=user_id,
                )
            )
        session.commit()


def _record_queries(engine) -> tuple[list[str], object]:
    """Record every statement that reads the usage-event table."""
    seen: list[str] = []

    def _record(conn, cursor, statement, parameters, context, executemany) -> None:
        if "gateway_usage_events" in statement:
            seen.append(statement)

    event.listen(engine, "before_cursor_execute", _record)
    return seen, _record


def _stop(engine, recorder) -> None:
    event.remove(engine, "before_cursor_execute", recorder)


def _browser(factory, role: str, username: str, user_id: str = ""):
    admin_id = make_admin(factory, username=username, role=role, user_id=user_id)
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
    return client


def _role_browser(admin_client, factory, permissions: list[str], name: str):
    """One account with exactly these permissions, charged the seeded events."""
    created = admin_client.post("/api/v1/roles", json={"name": name, "permissions": permissions})
    assert created.status_code == 201, created.text
    return _browser(factory, created.json()["key"], "custom-" + name, user_id=USER_ID)


def _overview(client, start: int, end: int) -> dict:
    response = client.get(f"/api/v1/reports/overview?from_ms={start}&to_ms={end}")
    assert response.status_code == 200, response.text
    return response.json()


def test_previous_is_the_equal_length_window_right_before(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    end = now_ms()
    start = end - DAY_MS
    _seed(
        factory,
        [
            {
                "event_id": "evt_previous",
                "at_ms": start - DAY_MS + 1000,
                "input_tokens": 10,
                "output_tokens": 5,
            },
            {
                "event_id": "evt_current",
                "at_ms": start + 1000,
                "input_tokens": 20,
                "output_tokens": 6,
            },
        ],
    )

    body = _overview(client, start, end)

    assert body["previous_from_ms"] == start - DAY_MS
    assert body["previous_to_ms"] == start
    assert body["previous"]["requests"] == 1
    assert body["previous"]["input_tokens"] == 10
    assert body["previous"]["output_tokens"] == 5
    # The requested window keeps its own numbers.
    assert body["requests"] == 1
    assert body["input_tokens"] == 20


def test_previous_window_is_half_open(client, engine_and_sessionmaker):
    """[previous_from, previous_to): the first millisecond counts as previous, the
    last one belongs to the requested window, earlier rows belong to neither."""
    _, factory = engine_and_sessionmaker
    end = now_ms()
    start = end - DAY_MS
    _seed(
        factory,
        [
            {"event_id": "evt_on_previous_start", "at_ms": start - DAY_MS},
            {"event_id": "evt_on_previous_end", "at_ms": start},
            {"event_id": "evt_before_previous", "at_ms": start - DAY_MS - 1},
        ],
    )

    body = _overview(client, start, end)

    assert body["previous"]["requests"] == 1
    assert body["requests"] == 1


def test_all_time_default_has_no_comparison_window(client, engine_and_sessionmaker):
    """The documented 0/0 default covers everything - it has no length, so it
    has no equal-length window before it."""
    _, factory = engine_and_sessionmaker
    _seed(factory, [{"event_id": "evt_all_time", "at_ms": now_ms() - 1000, "input_tokens": 5}])

    body = client.get("/api/v1/reports/overview").json()

    assert body["requests"] == 1
    assert body["previous"] is None
    assert body["previous_from_ms"] is None
    assert body["previous_to_ms"] is None


def test_previous_is_empty_when_the_earlier_window_had_no_usage(client, engine_and_sessionmaker):
    """No usage in the earlier window means no comparison - not a made-up zero."""
    _, factory = engine_and_sessionmaker
    end = now_ms()
    start = end - DAY_MS
    _seed(factory, [{"event_id": "evt_only_now", "at_ms": start + 1000, "input_tokens": 7}])

    body = _overview(client, start, end)

    assert body["requests"] == 1
    assert body["previous"] is None
    # The window is still named: the card can say which period had no data.
    assert body["previous_from_ms"] == start - DAY_MS
    assert body["previous_to_ms"] == start


def test_previous_keeps_measured_zeros(client, engine_and_sessionmaker):
    """An earlier window with traffic but no tokens or money is a measured zero,
    not a missing period: the card can print the zero and skip the percentage."""
    _, factory = engine_and_sessionmaker
    end = now_ms()
    start = end - DAY_MS
    _seed(factory, [{"event_id": "evt_zero_previous", "at_ms": start - DAY_MS + 500}])

    body = _overview(client, start, end)

    assert body["previous"]["requests"] == 1
    assert body["previous"]["input_tokens"] == 0
    assert body["previous"]["output_tokens"] == 0
    assert body["previous"]["charge_micro"] == 0


def test_previous_money_uses_the_same_window_and_currency(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    end = now_ms()
    start = end - DAY_MS
    _seed(
        factory,
        [
            {
                "event_id": "evt_previous_money",
                "at_ms": start - DAY_MS + 1000,
                "input_tokens": 10,
                "output_tokens": 5,
                "charge_micro": 1_000_000,
                "cost_micro": 800_000,
            }
        ],
    )

    body = _overview(client, start, end)

    assert body["previous"]["charge_micro"] == 1_000_000
    assert body["previous"]["cost_micro"] == 800_000
    assert body["previous"]["margin_micro"] == 200_000
    assert body["previous"]["currency"] == body["currency"] == "CNY"
    assert body["previous"]["money_scope"] == body["money_scope"]


def test_the_comparison_period_is_cached_on_its_own(client, engine_and_sessionmaker):
    """One request fills two cache entries (the window asked for, the one before
    it) and a second identical request never reads the usage table again."""
    engine, factory = engine_and_sessionmaker
    end = now_ms()
    start = end - DAY_MS
    _seed(factory, [{"event_id": "evt_cached_previous", "at_ms": start - DAY_MS + 1000}])
    url = f"/api/v1/reports/overview?from_ms={start}&to_ms={end}"

    first = client.get(url)
    assert first.status_code == 200, first.text
    assert report_cache.size() == 2

    seen, recorder = _record_queries(engine)
    try:
        second = client.get(url)
    finally:
        _stop(engine, recorder)
    assert second.status_code == 200, second.text
    assert seen == [], seen
    assert second.json() == first.json()


def test_a_cache_write_failure_still_returns_the_comparison(
    client, engine_and_sessionmaker, monkeypatch
):
    """The comparison is best-effort in the cache: a failing cache write must not
    take the card down, the numbers are still returned."""
    _, factory = engine_and_sessionmaker
    end = now_ms()
    start = end - DAY_MS
    _seed(factory, [{"event_id": "evt_cache_down", "at_ms": start - DAY_MS + 1000}])
    real_put = report_cache.put

    def _boom(key, value):
        if key[0] == "reports.overview.previous":
            raise RuntimeError("cache is down")
        return real_put(key, value)

    monkeypatch.setattr(report_cache, "put", _boom)

    body = _overview(client, start, end)

    assert body["requests"] == 0
    assert body["previous"]["requests"] == 1


def test_previous_hides_money_without_billing_permission(client, engine_and_sessionmaker):
    """The comparison follows the current period's permissions: without billing
    the money keys are absent inside previous too - never null."""
    _, factory = engine_and_sessionmaker
    end = now_ms()
    start = end - DAY_MS
    # The login owns the seeded rows: its user id is the report scope.
    browser = _role_browser(client, factory, ["reports:read"], "环比无金额")
    _seed(
        factory,
        [
            {
                "event_id": "evt_previous_money_hidden",
                "at_ms": start - DAY_MS + 1000,
                "charge_micro": 1_000_000,
                "cost_micro": 800_000,
            }
        ],
    )

    body = _overview(browser, start, end)

    assert body["previous"]["requests"] == 1
    for key in ("cost_micro", "charge_micro", "margin_micro"):
        assert key not in body["previous"], key
