"""W6 ticket 71 工作包 C: dashboard reports are cached until the next usage pull.

The dashboard's four cards (plus the sankey) re-run the same expensive window
scans on every open, while the numbers can only change when a usage pull lands -
that is exactly the "数据约 60 秒更新一次" promise the UI prints. These tests pin
the three invariants the ticket asks for:

1. a second identical request inside the same pull interval never queries the
   usage table (SQL counted on the engine, and the payload is byte-identical);
2. a successful usage pull clears the cache, so the next request sees the rows
   the pull just added;
3. two different logins never read each other's cached payload - not even for
   the same URL - and the unrestricted admin scope is its own key.

W13 ticket 98 adds the comparison period: one overview request fills two
entries - the window asked for and the equal-length window right before it -
and the second identical request still reads nothing from the usage table.
"""

from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import event
from tests.conftest import _app_client, make_admin, new_session_token

from l03_adapters.spi import UsageCursor, UsagePage
from l04_repo.orm import GatewayUsageEventORM, UserORM
from l04_repo.repository import ensure_settings_row
from l05_service import report_cache
from l05_service.usage_pull import pull_once
from l06_api.deps import SESSION_COOKIE

TZ = ZoneInfo("Asia/Shanghai")
AT = int(datetime(2026, 3, 10, 12, 0, tzinfo=TZ).timestamp() * 1000)
DAY_MS = 86_400_000
FROM_MS = AT - DAY_MS
TO_MS = AT + DAY_MS


@pytest.fixture()
def fixed_now(monkeypatch):
    import l05_service.aggregates as aggregates
    import l06_api.routers_reports as reports

    monkeypatch.setattr(aggregates, "now_ms", lambda: AT)
    monkeypatch.setattr(reports, "now_ms", lambda: AT)
    return AT


class _StubAdapter:
    """Returns one empty usage page; enough to run the real pull path."""

    def __init__(self, next_cursor: str | None = None) -> None:
        self.next_cursor = next_cursor
        self.calls = 0

    def usage(self, cursor: UsageCursor | None) -> UsagePage:
        self.calls += 1
        return UsagePage(
            events=(), next_cursor=UsageCursor(self.next_cursor) if self.next_cursor else None
        )


def _seed(factory, events: list[dict], *, user_id: str = "usr_cache") -> None:
    with factory() as session:
        ensure_settings_row(session).report_currency = "CNY"
        if session.get(UserORM, user_id) is None:
            session.add(
                UserORM(id=user_id, name=user_id, balance_micro=50_000_000, created_at_ms=AT)
            )
        for spec in events:
            input_tokens = spec.get("input_tokens", 10)
            output_tokens = spec.get("output_tokens", 5)
            session.add(
                GatewayUsageEventORM(
                    event_id=spec["event_id"],
                    started_at_ms=spec.get("at_ms", AT - 1000),
                    completed_at_ms=spec["at_ms"] + 1000 if "at_ms" in spec else AT,
                    duration_ms=1000,
                    time_to_first_token_ms=100,
                    http_status=200,
                    public_model="nebula-chat-1",
                    upstream_model="nebula-01",
                    upstream_name="青岚云",
                    input_tokens=input_tokens,
                    output_tokens=output_tokens,
                    total_tokens=input_tokens + output_tokens,
                    billed_at_ms=AT,
                    cost_status="ok",
                    cost_amount_micro=800,
                    cost_currency="CNY",
                    charge_status="ok",
                    charge_amount_micro=1000,
                    charge_currency="CNY",
                    charge_user_id=spec.get("user_id", user_id),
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


def _browser(factory, role: str, username: str):
    admin_id = make_admin(factory, username=username, role=role)
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
    return client, admin_id


DASHBOARD_URLS = (
    "/api/v1/reports/overview?from_ms={from_ms}&to_ms={to_ms}",
    "/api/v1/reports/latency?range=7d",
    "/api/v1/reports/timeseries?range=7d&dimension=combo&metric=tokens",
    "/api/v1/reports/timeseries?range=7d&dimension=combo&metrics=cost_micro,charge_micro",
    "/api/v1/reports/heatmap?range=7d&metric=tokens",
    "/api/v1/reports/flow?range=7d&metric=requests",
)


@pytest.mark.parametrize("template", DASHBOARD_URLS)
def test_second_identical_request_never_reads_the_usage_table(
    client, engine_and_sessionmaker, fixed_now, template: str
) -> None:
    engine, factory = engine_and_sessionmaker
    _seed(factory, [{"event_id": "evt_cache_1"}, {"event_id": "evt_cache_2", "at_ms": AT - 2_000}])
    url = template.format(from_ms=FROM_MS, to_ms=TO_MS)

    first = client.get(url)
    assert first.status_code == 200, first.text

    seen, recorder = _record_queries(engine)
    try:
        second = client.get(url)
    finally:
        _stop(engine, recorder)
    assert second.status_code == 200, second.text
    assert seen == [], (url, seen)
    assert second.json() == first.json(), url


def test_a_different_window_is_a_different_entry(
    client, engine_and_sessionmaker, fixed_now
) -> None:
    engine, factory = engine_and_sessionmaker
    _seed(factory, [{"event_id": "evt_cache_scope"}])
    narrow = client.get(f"/api/v1/reports/overview?from_ms={FROM_MS}&to_ms={TO_MS}")
    wide = client.get(f"/api/v1/reports/overview?from_ms={FROM_MS - DAY_MS}&to_ms={TO_MS}")
    assert narrow.status_code == wide.status_code == 200
    # W13 ticket 98: each overview request fills two entries - the window asked
    # for and the equal-length comparison window before it - and both windows
    # differ here, so two requests make four entries.
    assert report_cache.size() == 4


def test_two_windows_inside_the_same_minute_share_one_entry(
    client, engine_and_sessionmaker, fixed_now
) -> None:
    """W13 ticket 106: the browser builds the overview window from its own `now`.

    The key rounds both endpoints down to the minute, so two requests whose
    windows differ by less than a minute hit the same entry - otherwise every
    request would carry a fresh millisecond pair and the cache would never hit.
    The second request must read nothing from the usage table and add no entry.
    """
    engine, factory = engine_and_sessionmaker
    _seed(factory, [{"event_id": "evt_cache_minute"}])
    first = client.get(f"/api/v1/reports/overview?from_ms={FROM_MS}&to_ms={TO_MS}")
    assert first.status_code == 200, first.text
    assert report_cache.size() == 2

    seen, recorder = _record_queries(engine)
    try:
        second = client.get(
            f"/api/v1/reports/overview?from_ms={FROM_MS + 30_000}&to_ms={TO_MS + 59_999}"
        )
    finally:
        _stop(engine, recorder)
    assert second.status_code == 200, second.text
    assert seen == [], seen
    assert report_cache.size() == 2
    assert second.json() == first.json()


def test_successful_usage_pull_clears_the_cache(client, engine_and_sessionmaker, fixed_now) -> None:
    engine, factory = engine_and_sessionmaker
    _seed(factory, [{"event_id": "evt_cache_pull"}])
    url = f"/api/v1/reports/overview?from_ms={FROM_MS}&to_ms={TO_MS}"

    first = client.get(url).json()
    assert first["requests"] == 1
    # The requested window plus its comparison window (W13 ticket 98).
    assert report_cache.size() == 2

    adapter = _StubAdapter(next_cursor="cursor-2")
    with factory() as session:
        assert pull_once(session, adapter) == 0
        session.commit()
    assert adapter.calls == 1
    assert report_cache.size() == 0

    # The next request recomputes and sees what the pull just added.
    _seed(factory, [{"event_id": "evt_cache_pull_2"}])
    seen, recorder = _record_queries(engine)
    try:
        second = client.get(url).json()
    finally:
        _stop(engine, recorder)
    assert seen, "the cache clear must send the next request back to the database"
    assert second["requests"] == 2


def test_two_logins_never_share_a_cached_report(engine_and_sessionmaker, fixed_now) -> None:
    _, factory = engine_and_sessionmaker
    alice, alice_id = _browser(factory, "customer", "u-cache-alice")
    bob, bob_id = _browser(factory, "customer", "u-cache-bob")
    # Charge each event to the login's own users.id: visible_ids is the account
    # id, so the subtree scope resolves to exactly one user per customer.
    _seed(
        factory,
        [
            {"event_id": "evt_alice", "user_id": alice_id, "input_tokens": 10},
            {"event_id": "evt_bob", "user_id": bob_id, "input_tokens": 20},
        ],
    )
    url = f"/api/v1/reports/overview?from_ms={FROM_MS}&to_ms={TO_MS}"

    alice_first = alice.get(url)
    bob_first = bob.get(url)
    assert alice_first.status_code == 200, alice_first.text
    assert bob_first.status_code == 200, bob_first.text
    assert alice_first.json()["requests"] == 1
    assert bob_first.json()["requests"] == 1
    # Same shape, different rows: the payloads must carry each caller's numbers.
    assert alice_first.json()["input_tokens"] == 10
    assert bob_first.json()["input_tokens"] == 20

    # Two separate windows, two comparison windows: four entries, none shared.
    assert report_cache.size() == 4
    assert alice.get(url).json() == alice_first.json()
    assert bob.get(url).json() == bob_first.json()


def test_unrestricted_admin_scope_is_its_own_key(engine_and_sessionmaker, fixed_now) -> None:
    _, factory = engine_and_sessionmaker
    admin, admin_id = _browser(factory, "admin", "u-cache-admin")
    customer, customer_id = _browser(factory, "customer", "u-cache-customer")
    _seed(
        factory,
        [
            {"event_id": "evt_admin_a", "user_id": admin_id, "input_tokens": 10},
            {"event_id": "evt_admin_b", "user_id": customer_id, "input_tokens": 20},
        ],
    )
    url = f"/api/v1/reports/overview?from_ms={FROM_MS}&to_ms={TO_MS}"

    admin_payload = admin.get(url).json()
    assert admin_payload["requests"] == 2
    # The customer's own window holds exactly its one event: the unrestricted
    # admin payload (which also counts the other user) must not be reused.
    customer_payload = customer.get(url).json()
    assert customer_payload["requests"] == 1
    assert customer_payload != admin_payload
    # Window + comparison window per login, and the scopes never mix.
    assert report_cache.size() == 4


def test_cache_is_cleared_between_tests(client, engine_and_sessionmaker, fixed_now) -> None:
    """Guard for the conftest fixture: no test inherits another test's payload."""
    assert report_cache.size() == 0
