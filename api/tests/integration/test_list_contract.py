"""Ticket 50: unified list envelope, page-size tiers, q/sort on config lists."""

from __future__ import annotations

from tests.conftest import seed_channel

from l01_core.timeutil import now_ms
from l04_repo.orm import UpstreamORM


def _add_upstream(factory, *, upstream_id: str, name: str) -> None:
    with factory() as session:
        session.add(
            UpstreamORM(
                id=upstream_id,
                name=name,
                base_url="https://" + upstream_id + ".example/v1",
                api_style="openai_chat",
                created_at_ms=now_ms(),
            )
        )
        session.commit()


def test_upstream_list_uses_the_unified_envelope_and_page_size_tiers(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _add_upstream(factory, upstream_id="ups_alpha", name="Alpha-Lake")
    _add_upstream(factory, upstream_id="ups_beta", name="beta-lake")

    first = client.get("/api/v1/upstreams")
    assert first.status_code == 200, first.text
    body = first.json()
    assert set(body) == {"items", "total", "total_capped", "next_offset"}
    assert body["total"] == 3
    assert body["total_capped"] is False
    assert body["next_offset"] is None
    assert len(body["items"]) == 3

    paged = client.get("/api/v1/upstreams", params={"page_size": 25, "offset": 25}).json()
    assert paged["items"] == []
    assert paged["total"] == 3
    assert paged["next_offset"] is None

    bad = client.get("/api/v1/upstreams", params={"page_size": 30})
    assert bad.status_code == 422
    assert bad.json()["message"] == "page_size: 只接受 25、50、100、200"


def test_page_of_25_sets_next_offset_and_default_page_is_50(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    with factory() as session:
        session.add_all(
            [
                UpstreamORM(
                    id=f"ups_page_{index:03d}",
                    name=f"paged-upstream-{index:03d}",
                    base_url=f"https://paged-{index:03d}.example/v1",
                    api_style="openai_chat",
                    created_at_ms=1000 + index,
                )
                for index in range(60)
            ]
        )
        session.commit()

    first = client.get("/api/v1/upstreams", params={"page_size": 25}).json()
    assert len(first["items"]) == 25
    assert first["total"] == 61
    assert first["next_offset"] == 25

    default = client.get("/api/v1/upstreams").json()
    assert len(default["items"]) == 50
    assert default["next_offset"] == 50

    last = client.get("/api/v1/upstreams", params={"page_size": 25, "offset": 50}).json()
    assert len(last["items"]) == 11
    assert last["next_offset"] is None


def test_upstream_list_searches_case_insensitively_and_sorts(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _add_upstream(factory, upstream_id="ups_alpha", name="Alpha-Lake")
    _add_upstream(factory, upstream_id="ups_beta", name="beta-lake")

    hits = client.get("/api/v1/upstreams", params={"q": "LAKE"}).json()
    assert [item["name"] for item in hits["items"]] == ["Alpha-Lake", "beta-lake"]
    assert hits["total"] == 2

    by_name = client.get("/api/v1/upstreams", params={"sort": "name.desc", "page_size": 25}).json()
    assert [item["name"] for item in by_name["items"]] == [
        "upstream-example",
        "beta-lake",
        "Alpha-Lake",
    ]

    old_style = client.get(
        "/api/v1/upstreams", params={"sort": "name", "order": "asc", "page_size": 25}
    ).json()
    assert [item["name"] for item in old_style["items"]] == [
        "Alpha-Lake",
        "beta-lake",
        "upstream-example",
    ]

    rejected = client.get("/api/v1/upstreams", params={"sort": "base_url.desc"})
    assert rejected.status_code == 422
    assert rejected.json()["code"] == "VALIDATION_ERROR"
    assert "sort" in rejected.json()["message"]


def _add_ledger(factory, *, entry_id: str, user_id: str, created_at_ms: int, kind: str = "topup"):
    from l04_repo.orm import LedgerEntryORM

    with factory() as session:
        session.add(
            LedgerEntryORM(
                id=entry_id,
                user_id=user_id,
                kind=kind,
                delta_micro=1000,
                balance_after_micro=1000,
                currency="USD",
                ref_type="test",
                ref_id=entry_id,
                note="ticket 50 ledger row",
                created_by="pytest",
                created_at_ms=created_at_ms,
            )
        )
        session.commit()


def test_ledger_is_one_scoped_list_with_stable_same_millisecond_order(
    client, engine_and_sessionmaker
):
    from tests.conftest import _app_client, make_admin, new_session_token

    from l06_api.deps import SESSION_COOKIE

    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    other_id = make_admin(factory, username="t50-other", role="customer", user_id="usr_t50_other")
    stamp = now_ms()
    _add_ledger(factory, entry_id="led_a", user_id=ids["user_id"], created_at_ms=stamp)
    _add_ledger(factory, entry_id="led_b", user_id=ids["user_id"], created_at_ms=stamp)
    _add_ledger(factory, entry_id="led_c", user_id=other_id, created_at_ms=stamp)

    first = client.get("/api/v1/ledger").json()
    second = client.get("/api/v1/ledger").json()
    assert set(first) == {"items", "total", "total_capped", "next_offset"}
    assert first["total"] == 3
    assert [row["id"] for row in first["items"]] == ["led_c", "led_b", "led_a"]
    assert [row["id"] for row in second["items"]] == [row["id"] for row in first["items"]]

    filtered = client.get("/api/v1/ledger", params={"user_id": ids["user_id"]}).json()
    assert filtered["total"] == 2
    assert {row["user_id"] for row in filtered["items"]} == {ids["user_id"]}

    # The retired paths must be gone, not aliased.
    for old_path in (
        "/api/v1/billing/ledger",
        "/api/v1/usage/ledger",
        f"/api/v1/users/{ids['user_id']}/ledger",
    ):
        assert client.get(old_path).status_code == 404, old_path

    # A customer sees only its own rows and cannot filter by a sibling user id.
    browser = _app_client(factory)
    browser.cookies.set(SESSION_COOKIE, new_session_token(factory, other_id))
    own = browser.get("/api/v1/ledger").json()
    assert [row["id"] for row in own["items"]] == ["led_c"]
    denied = browser.get("/api/v1/ledger", params={"user_id": ids["user_id"]})
    assert denied.status_code == 403


def test_audit_log_filters_are_pushed_down_and_use_the_shared_envelope(
    client, engine_and_sessionmaker
):
    from l04_repo.orm import AuditLogORM

    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    base = now_ms()
    with factory() as session:
        session.add_all(
            [
                AuditLogORM(
                    id="aud_a",
                    actor="Alice",
                    action="issue_key",
                    entity_type="api_key",
                    entity_id="key-a",
                    detail_json="{}",
                    created_at_ms=base - 2000,
                ),
                AuditLogORM(
                    id="aud_b",
                    actor="bob",
                    action="update_user",
                    entity_type="user",
                    entity_id="usr-x",
                    detail_json="{}",
                    created_at_ms=base - 1000,
                ),
            ]
        )
        session.commit()

    body = client.get("/api/v1/audit-logs", params={"q": "ISSUE"}).json()
    assert set(body) == {"items", "total", "total_capped", "next_offset"}
    assert [row["id"] for row in body["items"]] == ["aud_a"]
    assert body["total"] == 1
    assert body["total_capped"] is False

    by_actor = client.get(
        "/api/v1/audit-logs",
        params={"actor": "ALICE", "from_ms": base - 3000, "to_ms": base - 1500},
    ).json()
    assert [row["id"] for row in by_actor["items"]] == ["aud_a"]

    by_object = client.get("/api/v1/audit-logs", params={"q": "usr-x"}).json()
    assert [row["id"] for row in by_object["items"]] == ["aud_b"]

    paged = client.get("/api/v1/audit-logs", params={"page_size": 25, "offset": 0}).json()
    assert paged["total"] == 2
    assert paged["next_offset"] is None


def test_remaining_config_lists_share_the_envelope(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    for path in (
        "/api/v1/upstream-models",
        "/api/v1/public-models",
        "/api/v1/model-targets",
        "/api/v1/availability-rules",
        "/api/v1/api-keys",
        "/api/v1/users",
        "/api/v1/my/models",
        "/api/v1/config/revisions",
        "/api/v1/logs",
    ):
        response = client.get(path)
        assert response.status_code == 200, (path, response.text)
        body = response.json()
        assert set(body) == {"items", "total", "total_capped", "next_offset"}, path
        assert isinstance(body["items"], list), path
        assert isinstance(body["total"], int), path
        assert isinstance(body["total_capped"], bool), path
