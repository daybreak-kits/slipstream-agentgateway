"""Audit A12 payload-scope regressions using SQLite plus a spying FakeAdapter.

A stored request/response body may be read only after the control-plane usage
row proves the caller's scope. A missing local row, an orphan row, a foreign
branch row or a cleaned local row must never fall through to the adapter.
"""

from __future__ import annotations

from tests.conftest import (
    _app_client,
    give_funded_key,
    make_admin,
    new_session_token,
)

from l01_core.timeutil import now_ms
from l03_adapters.fake import FakeAdapter
from l04_repo.orm import GatewayUsageEventORM, UserORM
from l06_api.deps import SESSION_COOKIE, get_adapter

SECRETS = {
    "evt_own": "OWN_CHILD_PROMPT",
    "evt_child_key": "CHILD_KEY_PROMPT",
    "evt_other": "OTHER_TENANT_PROMPT",
    "evt_orphan": "ORPHAN_PROMPT",
    "evt_missing": "UNINGESTED_PROMPT",
    "evt_cleaned": "CLEANED_STALE_PROMPT",
}


class SpyAdapter(FakeAdapter):
    def __init__(self) -> None:
        super().__init__()
        self.payload_reads: list[str] = []

    def read_log_payload(self, event_id: str):
        self.payload_reads.append(event_id)
        return super().read_log_payload(event_id)


def _browser(factory, user_id: str | None, adapter: SpyAdapter):
    browser = _app_client(factory)
    if user_id is not None:
        browser.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    browser.app.dependency_overrides[get_adapter] = lambda: adapter
    return browser


def _seed_event(
    session,
    event_id: str,
    *,
    owner: str | None = None,
    api_key_id: str | None = None,
) -> None:
    stamp = now_ms()
    session.add(
        GatewayUsageEventORM(
            event_id=event_id,
            started_at_ms=stamp,
            completed_at_ms=stamp + 100,
            duration_ms=100,
            http_status=200,
            public_model="public-boundary",
            upstream_model="boundary-model",
            input_tokens=10,
            output_tokens=5,
            total_tokens=15,
            billed_at_ms=stamp,
            cost_status="ok",
            cost_amount_micro=40,
            cost_currency="USD",
            charge_status="ok",
            charge_amount_micro=60,
            charge_currency="USD",
            charge_user_id=owner,
            api_key_id=api_key_id,
        )
    )


def _seed_world(factory):
    reseller = make_admin(
        factory, username="payload-reseller", role="reseller", user_id="usr_payload_r"
    )
    child = make_admin(factory, username="payload-child", role="customer", user_id="usr_payload_c")
    other = make_admin(factory, username="payload-other", role="customer", user_id="usr_payload_o")
    admin = make_admin(factory, username="payload-admin", role="admin", user_id="usr_payload_a")
    child_key = give_funded_key(factory, child)["key_id"]

    with factory() as session:
        r = session.get(UserORM, reseller)
        assert r is not None
        r.parent_user_id = None
        c = session.get(UserORM, child)
        assert c is not None
        c.parent_user_id = reseller
        session.flush()

        _seed_event(session, "evt_own", owner=child)
        _seed_event(session, "evt_child_key", owner=None, api_key_id=child_key)
        _seed_event(session, "evt_other", owner=other)
        _seed_event(session, "evt_orphan", owner=None)
        _seed_event(session, "evt_bare", owner=child)
        _seed_event(session, "evt_cleaned", owner=child)
        session.commit()

    adapter = SpyAdapter()
    for event_id, marker in SECRETS.items():
        adapter.seed_payload(
            event_id,
            request_prompt_json='{"messages":[{"role":"user","content":"' + marker + '"}]}',
            response_completion_json='{"role":"assistant","content":"' + marker + '_ANSWER"}',
        )
    return {
        "reseller": reseller,
        "child": child,
        "other": other,
        "admin": admin,
        "adapter": adapter,
    }


def test_missing_local_row_never_reaches_adapter_even_for_admin(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    world = _seed_world(factory)
    adapter = world["adapter"]

    customer = _browser(factory, world["child"], adapter)
    denied = customer.get("/api/v1/logs/evt_missing/payload")
    assert denied.status_code == 404, denied.text
    assert denied.json()["code"] == "NOT_FOUND"
    assert SECRETS["evt_missing"] not in denied.text
    assert "request_prompt_json" not in denied.text
    assert adapter.payload_reads == []

    admin = _browser(factory, world["admin"], adapter)
    missing_for_admin = admin.get("/api/v1/logs/evt_missing/payload")
    assert missing_for_admin.status_code == 404, missing_for_admin.text
    assert missing_for_admin.json()["code"] == "NOT_FOUND"
    assert SECRETS["evt_missing"] not in missing_for_admin.text
    assert adapter.payload_reads == []


def test_orphan_row_is_denied_for_tenant_and_readable_by_global_admin(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    world = _seed_world(factory)
    adapter = world["adapter"]

    customer = _browser(factory, world["child"], adapter)
    denied = customer.get("/api/v1/logs/evt_orphan/payload")
    assert denied.status_code == 403, denied.text
    assert denied.json()["code"] == "FORBIDDEN"
    assert SECRETS["evt_orphan"] not in denied.text
    assert "request_prompt_json" not in denied.text
    assert adapter.payload_reads == []

    admin = _browser(factory, world["admin"], adapter)
    allowed = admin.get("/api/v1/logs/evt_orphan/payload")
    assert allowed.status_code == 200, allowed.text
    assert SECRETS["evt_orphan"] in allowed.text
    assert adapter.payload_reads == ["evt_orphan"]


def test_payload_scope_cross_branch_denied_subtree_and_admin_allowed(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    world = _seed_world(factory)
    adapter = world["adapter"]

    other = _browser(factory, world["other"], adapter)
    foreign = other.get("/api/v1/logs/evt_own/payload")
    assert foreign.status_code == 403, foreign.text
    assert SECRETS["evt_own"] not in foreign.text
    assert adapter.payload_reads == []

    reseller = _browser(factory, world["reseller"], adapter)
    sibling_denied = reseller.get("/api/v1/logs/evt_other/payload")
    assert sibling_denied.status_code == 403, sibling_denied.text
    assert SECRETS["evt_other"] not in sibling_denied.text
    assert adapter.payload_reads == []

    visible_child = reseller.get("/api/v1/logs/evt_own/payload")
    assert visible_child.status_code == 200, visible_child.text
    assert SECRETS["evt_own"] in visible_child.text
    assert adapter.payload_reads == ["evt_own"]

    visible_by_key = reseller.get("/api/v1/logs/evt_child_key/payload")
    assert visible_by_key.status_code == 200, visible_by_key.text
    assert SECRETS["evt_child_key"] in visible_by_key.text
    assert adapter.payload_reads == ["evt_own", "evt_child_key"]

    child = _browser(factory, world["child"], adapter)
    own = child.get("/api/v1/logs/evt_own/payload")
    assert own.status_code == 200, own.text
    assert SECRETS["evt_own"] in own.text
    assert adapter.payload_reads == ["evt_own", "evt_child_key", "evt_own"]

    denied_again = child.get("/api/v1/logs/evt_other/payload")
    assert denied_again.status_code == 403, denied_again.text
    assert SECRETS["evt_other"] not in denied_again.text
    assert adapter.payload_reads == ["evt_own", "evt_child_key", "evt_own"]

    admin = _browser(factory, world["admin"], adapter)
    operational = admin.get("/api/v1/logs/evt_other/payload")
    assert operational.status_code == 200, operational.text
    assert SECRETS["evt_other"] in operational.text
    assert adapter.payload_reads == ["evt_own", "evt_child_key", "evt_own", "evt_other"]


def test_cleaned_control_row_closes_payload_access_even_with_stale_adapter_body(
    engine_and_sessionmaker,
):
    _, factory = engine_and_sessionmaker
    world = _seed_world(factory)
    adapter = world["adapter"]
    child = _browser(factory, world["child"], adapter)

    before = child.get("/api/v1/logs/evt_cleaned/payload")
    assert before.status_code == 200, before.text
    assert SECRETS["evt_cleaned"] in before.text
    assert adapter.payload_reads == ["evt_cleaned"]

    with factory() as session:
        row = session.get(GatewayUsageEventORM, "evt_cleaned")
        assert row is not None
        session.delete(row)
        session.commit()

    adapter.payload_reads.clear()
    after = child.get("/api/v1/logs/evt_cleaned/payload")
    assert after.status_code == 404, after.text
    assert after.json()["code"] == "NOT_FOUND"
    assert SECRETS["evt_cleaned"] not in after.text
    assert "request_prompt_json" not in after.text
    assert adapter.payload_reads == []

    admin = _browser(factory, world["admin"], adapter)
    after_admin = admin.get("/api/v1/logs/evt_cleaned/payload")
    assert after_admin.status_code == 404, after_admin.text
    assert SECRETS["evt_cleaned"] not in after_admin.text
    assert adapter.payload_reads == []


def test_visible_row_without_payload_keeps_existing_404_and_auth_stays_closed(
    engine_and_sessionmaker,
):
    _, factory = engine_and_sessionmaker
    world = _seed_world(factory)
    adapter = world["adapter"]

    anonymous = _browser(factory, None, adapter)
    unauthenticated = anonymous.get("/api/v1/logs/evt_own/payload")
    assert unauthenticated.status_code == 401, unauthenticated.text
    assert SECRETS["evt_own"] not in unauthenticated.text
    assert adapter.payload_reads == []

    child = _browser(factory, world["child"], adapter)
    metadata_miss = child.get("/api/v1/logs/evt_bare/payload")
    assert metadata_miss.status_code == 404, metadata_miss.text
    assert metadata_miss.json()["code"] == "NOT_FOUND"
    assert adapter.payload_reads == ["evt_bare"]
