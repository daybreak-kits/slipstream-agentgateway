"""Backend gaps ticket 53's server-side pages exposed (W3 票53 后补).

1. Log rows must carry request_upstream_model so the console can flag a routing
   mismatch (the two columns differ when the adapter saw another request model).
2. GET /api/v1/prices/public-models is a list envelope with q/sort/page/id filters.
3. UserOut carries key_count (disabled keys included) so the user page stops
   aggregating keys client-side.
4. has_error=true means "failed request": 4xx/5xx without an error text count
   too. W13 ticket 101 unified the definition: the response field has_error and
   the has_error filter are the same predicate (error text, result class, or
   http_status >= 400), so a 4xx/5xx row now reports has_error=true as well..
"""

from __future__ import annotations

from tests.conftest import seed_channel

from l01_core.timeutil import now_ms
from l04_repo.orm import GatewayUsageEventORM, PublicModelORM


def _seed_log_rows(factory, rows: list[dict]) -> None:
    now = now_ms()
    with factory() as session:
        for index, row in enumerate(rows):
            session.add(
                GatewayUsageEventORM(
                    event_id=row["event_id"],
                    started_at_ms=now - 10_000 + index,
                    completed_at_ms=now - 9_000 + index,
                    duration_ms=1_000,
                    http_status=row.get("http_status", 200),
                    public_model="pub-a",
                    upstream_model="up-served",
                    request_upstream_model=row.get("request_upstream_model", "up-served"),
                    upstream_name="testv",
                    error=row.get("error", ""),
                    input_tokens=10,
                    output_tokens=5,
                    total_tokens=15,
                )
            )
        session.commit()


def _items_by_id(body: dict) -> dict[str, dict]:
    return {item["event_id"]: item for item in body["items"]}


def test_log_rows_carry_the_request_side_upstream_model(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _seed_log_rows(
        factory,
        [
            {
                "event_id": "evt_mismatch",
                "request_upstream_model": "up-requested",
            }
        ],
    )

    row = _items_by_id(client.get("/api/v1/logs").json())["evt_mismatch"]
    assert row["request_upstream_model"] == "up-requested"
    assert row["upstream_model"] == "up-served"


def test_public_model_prices_is_a_filterable_list_envelope(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    with factory() as session:
        session.add(PublicModelORM(id="pmdl_beta", name="beta", created_at_ms=now_ms()))
        session.add(PublicModelORM(id="pmdl_gamma", name="gamma", created_at_ms=now_ms()))
        for index in range(60):
            session.add(
                PublicModelORM(
                    id=f"pmdl_bulk_{index:03d}",
                    name=f"model-{index:03d}",
                    created_at_ms=now_ms(),
                )
            )
        session.commit()

    page = client.get("/api/v1/prices/public-models", params={"page_size": 25}).json()
    assert set(page) == {"items", "total", "total_capped", "next_offset"}
    assert page["total"] == 63 and page["total_capped"] is False
    assert len(page["items"]) == 25 and page["next_offset"] == 25
    assert page["items"][0]["name"] == "beta"

    second = client.get(
        "/api/v1/prices/public-models", params={"page_size": 25, "offset": 25}
    ).json()
    assert len(second["items"]) == 25 and second["next_offset"] == 50

    searched = client.get("/api/v1/prices/public-models", params={"q": "BET"}).json()
    assert [item["public_model_id"] for item in searched["items"]] == ["pmdl_beta"]

    sorted_desc = client.get("/api/v1/prices/public-models", params={"sort": "name.desc"}).json()
    assert sorted_desc["items"][0]["name"] == "model-059"

    picked = client.get(
        "/api/v1/prices/public-models", params={"ids": "pmdl_test,pmdl_gamma"}
    ).json()
    assert picked["total"] == 2
    assert {item["public_model_id"] for item in picked["items"]} == {
        "pmdl_test",
        "pmdl_gamma",
    }

    unknown = client.get("/api/v1/prices/public-models", params={"ids": "pmdl_missing"}).json()
    assert unknown["items"] == [] and unknown["total"] == 0

    bad_size = client.get("/api/v1/prices/public-models", params={"page_size": 30})
    assert bad_size.status_code == 422
    assert bad_size.json()["message"].startswith("page_size:")

    too_many = client.get(
        "/api/v1/prices/public-models",
        params={"ids": ",".join(f"pmdl_{index}" for index in range(201))},
    )
    assert too_many.status_code == 422, too_many.text
    assert too_many.json()["code"] == "VALIDATION_ERROR"
    assert too_many.json()["message"].startswith("ids: 最多 200 个")


def test_user_rows_carry_key_count_including_disabled_keys(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)

    issued = client.post(f"/api/v1/users/{ids['user_id']}/api-keys", json={"name": "备用密钥"})
    assert issued.status_code == 201, issued.text
    key_id = issued.json()["id"]
    detail = client.get(f"/api/v1/api-keys/{key_id}").json()
    disabled = client.patch(
        f"/api/v1/api-keys/{key_id}/status",
        json={"version": detail["version"], "status": "disabled"},
    )
    assert disabled.status_code == 200, disabled.text

    listed = client.get("/api/v1/users", params={"q": "alice"}).json()["items"]
    mine = next(item for item in listed if item["id"] == ids["user_id"])
    assert mine["key_count"] == 2

    assert client.get(f"/api/v1/users/{ids['user_id']}").json()["key_count"] == 2

    tree = client.get("/api/v1/users/tree").json()
    node = next(item for item in tree["nodes"] if item["id"] == ids["user_id"])
    assert node["key_count"] == 2


def test_failed_request_filter_includes_http_errors_without_error_text(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    _seed_log_rows(
        factory,
        [
            {"event_id": "evt_ok", "http_status": 200},
            {"event_id": "evt_error_text", "http_status": 200, "error": "boom"},
            {"event_id": "evt_401", "http_status": 401},
            {"event_id": "evt_500", "http_status": 500},
        ],
    )

    failed = _items_by_id(client.get("/api/v1/logs", params={"has_error": "true"}).json())
    assert set(failed) == {"evt_error_text", "evt_401", "evt_500"}
    # W13 ticket 101: the field and the filter are one predicate, so a 4xx/5xx row
    # is has_error=true even though no adapter error text exists on it.
    assert failed["evt_401"]["error"] == ""
    assert failed["evt_401"]["has_error"] is True
    assert failed["evt_500"]["has_error"] is True
    assert failed["evt_error_text"]["has_error"] is True

    clean = _items_by_id(client.get("/api/v1/logs", params={"has_error": "false"}).json())
    assert set(clean) == {"evt_ok"}
