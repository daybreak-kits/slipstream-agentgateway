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
