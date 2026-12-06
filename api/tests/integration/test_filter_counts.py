"""W13 ticket 103: finite-set filters carry per-option hit counts.

A count answers "what would the list return if only this option were chosen?":
the dimension's own condition is dropped, every other filter stays applied, and
the numbers are grouped in one query (ADR-053 / spec 6.7). These tests pin that
rule per list, the log cap behaviour (withheld, never zero), the wire vocabulary
of the "all" bucket and that the counts mirror the lists' permissions.
"""

from __future__ import annotations

import pytest
from tests.conftest import _authenticated_client

from l01_core.crypto import AesGcmBox
from l01_core.timeutil import now_ms
from l04_repo.orm import (
    ApiKeyORM,
    GatewayUsageEventORM,
    PublicModelORM,
    UpstreamModelORM,
    UpstreamORM,
    UserORM,
)
from l04_repo.paging import CappedCount
from l05_service import log_search
from l05_service.client_keys import issue_client_key
from l06_api.list_support import FILTER_COUNT_ALL_KEY


def _seed(factory) -> None:
    """One small world per list: two live rows, one closed row, one keyword variant."""
    now = now_ms()
    with factory() as session:
        session.add_all(
            [
                UpstreamORM(
                    id="ups_a", name="alpha", base_url="https://a.example/v1", created_at_ms=now
                ),
                UpstreamORM(
                    id="ups_b", name="beta", base_url="https://b.example/v1", created_at_ms=now
                ),
                UpstreamORM(
                    id="ups_c",
                    name="gamma",
                    base_url="https://c.example/v1",
                    enabled=False,
                    created_at_ms=now,
                ),
            ]
        )
        session.add_all(
            [
                UpstreamModelORM(
                    id="um_a1", upstream_id="ups_a", name="glm-5", created_at_ms=now
                ),
                UpstreamModelORM(
                    id="um_a2",
                    upstream_id="ups_a",
                    name="glm-5-air",
                    enabled=False,
                    created_at_ms=now,
                ),
                UpstreamModelORM(
                    id="um_b1",
                    upstream_id="ups_b",
                    name="glm-5",
                    model_type="embedding",
                    created_at_ms=now,
                ),
                UpstreamModelORM(
                    id="um_c1", upstream_id="ups_c", name="other-model", created_at_ms=now
                ),
            ]
        )
        session.add_all(
            [
                PublicModelORM(id="pm_a", name="flagship", created_at_ms=now),
                PublicModelORM(
                    id="pm_b", name="auto-flagship", auto_generated=True, created_at_ms=now
                ),
                PublicModelORM(id="pm_c", name="retired", enabled=False, created_at_ms=now),
            ]
        )
        session.add_all(
            [
                UserORM(
                    id="user_a",
                    name="Alice",
                    username="alice",
                    role="admin",
                    status="active",
                    created_at_ms=now,
                ),
                UserORM(
                    id="user_b",
                    name="Bob",
                    username="bob",
                    role="customer",
                    status="active",
                    created_at_ms=now,
                ),
                UserORM(
                    id="user_c",
                    name="Carol",
                    username="carol",
                    role="customer",
                    status="disabled",
                    created_at_ms=now,
                ),
                UserORM(
                    id="user_d",
                    name="Dave",
                    username="dave",
                    role="reseller",
                    status="deleted",
                    created_at_ms=now,
                ),
            ]
        )
        session.flush()
        active_key = issue_client_key(session, user_id="user_a", box=AesGcmBox("test-secret"))
        closed_key = issue_client_key(session, user_id="user_b", box=AesGcmBox("test-secret"))
        session.flush()
        closed_row = session.get(ApiKeyORM, closed_key.key_id)
        assert closed_row is not None
        closed_row.status = "disabled"
        assert active_key.key_id
        session.add_all(
            [
                GatewayUsageEventORM(
                    event_id="evt_ok_200",
                    started_at_ms=now - 6000,
                    duration_ms=10,
                    http_status=200,
                    public_model="pub-a",
                    upstream_name="alpha",
                ),
                GatewayUsageEventORM(
                    event_id="evt_ok_201",
                    started_at_ms=now - 5000,
                    duration_ms=10,
                    http_status=201,
                    public_model="pub-a",
                    upstream_name="alpha",
                ),
                GatewayUsageEventORM(
                    event_id="evt_404",
                    started_at_ms=now - 4000,
                    duration_ms=10,
                    http_status=404,
                    public_model="pub-b",
                    upstream_name="beta",
                    error="upstream 404",
                ),
                GatewayUsageEventORM(
                    event_id="evt_timeout",
                    started_at_ms=now - 3000,
                    duration_ms=10,
                    http_status=504,
                    public_model="pub-c",
                    upstream_name="gamma",
                    error="upstream timeout",
                    result_kind="timeout",
                ),
                GatewayUsageEventORM(
                    event_id="evt_client_abort",
                    started_at_ms=now - 2000,
                    duration_ms=10,
                    http_status=499,
                    public_model="pub-c",
                    upstream_name="gamma",
                    error="client closed",
                    result_kind="client_abort",
                ),
                GatewayUsageEventORM(
                    event_id="evt_upstream_error",
                    started_at_ms=now - 1000,
                    duration_ms=10,
                    http_status=502,
                    public_model="pub-c",
                    upstream_name="gamma",
                    error="bad gateway",
                    result_kind="upstream_error",
                ),
                GatewayUsageEventORM(
                    event_id="evt_auth_failure",
                    started_at_ms=now - 500,
                    duration_ms=10,
                    http_status=401,
                    error="api key authentication failure",
                    is_auth_failure=True,
                ),
            ]
        )
        session.commit()


def _counts(client, path: str, **params) -> dict[str, dict[str, int]]:
    response = client.get(path, params=params)
    assert response.status_code == 200, response.text
    payload = response.json()
    return {group["key"]: group["counts"] for group in payload["groups"]}


def _list_total(client, path: str, **params) -> int:
    response = client.get(path, params={"page_size": 25, **params})
    assert response.status_code == 200, response.text
    return int(response.json()["total"])


def test_upstream_status_counts_drop_their_own_dimension(client, engine_and_sessionmaker) -> None:
    """The count for "启用" is exactly the list total for enabled=true, q kept applied."""
    _, factory = engine_and_sessionmaker
    _seed(factory)
    counts = _counts(client, "/api/v1/upstreams/filter-counts")["enabled"]
    assert counts == {FILTER_COUNT_ALL_KEY: 3, "enabled": 2, "disabled": 1}
    assert counts["enabled"] == _list_total(client, "/api/v1/upstreams", enabled="true")
    assert counts["disabled"] == _list_total(client, "/api/v1/upstreams", enabled="false")
    assert counts[FILTER_COUNT_ALL_KEY] == _list_total(client, "/api/v1/upstreams")

    # The keyword filter is the other dimension: it stays applied to every count.
    narrowed = _counts(client, "/api/v1/upstreams/filter-counts", q="alpha")["enabled"]
    assert narrowed == {FILTER_COUNT_ALL_KEY: 1, "enabled": 1, "disabled": 0}
    assert narrowed["enabled"] == _list_total(
        client, "/api/v1/upstreams", q="alpha", enabled="true"
    )


def test_model_status_counts_keep_the_other_filters(client, engine_and_sessionmaker) -> None:
    """Upstream models: q/type/priced stay applied; the status condition does not."""
    _, factory = engine_and_sessionmaker
    _seed(factory)
    counts = _counts(client, "/api/v1/upstream-models/filter-counts")["enabled"]
    assert counts == {FILTER_COUNT_ALL_KEY: 4, "enabled": 3, "disabled": 1}
    assert counts["disabled"] == _list_total(client, "/api/v1/upstream-models", enabled="false")

    by_type = _counts(client, "/api/v1/upstream-models/filter-counts", model_type="embedding")
    assert by_type["enabled"] == {FILTER_COUNT_ALL_KEY: 1, "enabled": 1, "disabled": 0}
    by_keyword = _counts(client, "/api/v1/upstream-models/filter-counts", q="glm-5")
    assert by_keyword["enabled"] == {FILTER_COUNT_ALL_KEY: 3, "enabled": 2, "disabled": 1}

    public = _counts(client, "/api/v1/public-models/filter-counts")["enabled"]
    # Manual and automatic rows share the page, so the count covers both groups.
    assert public == {FILTER_COUNT_ALL_KEY: 3, "enabled": 2, "disabled": 1}
    assert public["disabled"] == _list_total(client, "/api/v1/public-models", enabled="false")
    public_keyword = _counts(client, "/api/v1/public-models/filter-counts", q="flagship")
    assert public_keyword["enabled"] == {FILTER_COUNT_ALL_KEY: 2, "enabled": 2, "disabled": 0}


def test_user_status_and_role_counts_use_each_other(client, engine_and_sessionmaker) -> None:
    """Two dimensions on one list: each keeps the other dimension's condition."""
    _, factory = engine_and_sessionmaker
    _seed(factory)
    unfiltered = _counts(client, "/api/v1/users/filter-counts")
    status = unfiltered["status"]
    role = unfiltered["role"]
    assert status[FILTER_COUNT_ALL_KEY] == _list_total(client, "/api/v1/users")
    # Every offered status is present, including the measured zero.
    assert {"active", "disabled", "deleted"} <= set(status)
    for value in ("active", "disabled", "deleted"):
        assert status[value] == _list_total(client, "/api/v1/users", status=value)
    for key in ("admin", "customer", "reseller"):
        assert role[key] == _list_total(client, "/api/v1/users", role=key)

    by_role = _counts(client, "/api/v1/users/filter-counts", role="customer")["status"]
    assert by_role[FILTER_COUNT_ALL_KEY] == _list_total(client, "/api/v1/users", role="customer")
    for value in ("active", "disabled", "deleted"):
        assert by_role[value] == _list_total(
            client, "/api/v1/users", role="customer", status=value
        )

    by_status = _counts(client, "/api/v1/users/filter-counts", status="active")["role"]
    assert by_status[FILTER_COUNT_ALL_KEY] == _list_total(client, "/api/v1/users", status="active")
    for key in ("admin", "customer", "reseller"):
        assert by_status[key] == _list_total(client, "/api/v1/users", status="active", role=key)

    by_keyword = _counts(client, "/api/v1/users/filter-counts", q="carol")["status"]
    assert by_keyword[FILTER_COUNT_ALL_KEY] == 1
    assert by_keyword["disabled"] == 1
    assert by_keyword["active"] == 0


def test_key_status_counts_follow_keyword_and_user_filters(client, engine_and_sessionmaker) -> None:
    _, factory = engine_and_sessionmaker
    _seed(factory)
    counts = _counts(client, "/api/v1/api-keys/filter-counts")["status"]
    assert counts[FILTER_COUNT_ALL_KEY] == _list_total(client, "/api/v1/api-keys")
    assert counts["active"] == _list_total(client, "/api/v1/api-keys", status="active")
    assert counts["disabled"] == _list_total(client, "/api/v1/api-keys", status="disabled")

    by_user = _counts(client, "/api/v1/api-keys/filter-counts", user_id="user_b")["status"]
    assert by_user[FILTER_COUNT_ALL_KEY] == 1
    assert by_user["active"] == 0
    assert by_user["disabled"] == 1


def test_log_status_counts_drop_the_whole_status_dimension(
    client, engine_and_sessionmaker
) -> None:
    """Response status and result class are one dimension: both drop, keyword stays."""
    _, factory = engine_and_sessionmaker
    _seed(factory)
    counts = _counts(client, "/api/v1/logs/filter-counts")["status"]
    assert counts == {
        FILTER_COUNT_ALL_KEY: 6,
        "ok": 2,
        "error": 4,
        "2xx": 2,
        "4xx": 2,
        "5xx": 2,
        "timeout": 1,
        "client_abort": 1,
        "upstream_error": 1,
    }

    # A status token in the free-text query belongs to the dimension and is dropped.
    same = _counts(client, "/api/v1/logs/filter-counts", query="status:2xx")["status"]
    assert same == counts
    # A model token is another dimension: it narrows every count.
    narrowed = _counts(client, "/api/v1/logs/filter-counts", query="model:pub-a")["status"]
    assert narrowed[FILTER_COUNT_ALL_KEY] == 2
    assert narrowed["ok"] == 2
    assert narrowed["2xx"] == 2
    assert narrowed["error"] == 0
    # The auth-failure audit stream never feeds the usage counts.
    assert counts["4xx"] == 2


def test_log_counts_are_withheld_when_the_total_is_capped(
    client, engine_and_sessionmaker, monkeypatch
) -> None:
    """At the 10000 cap the numbers are unknown: empty groups, never a zero."""
    _, factory = engine_and_sessionmaker
    _seed(factory)
    monkeypatch.setattr(
        log_search,
        "capped_count",
        lambda session, statement, cap=10_000: CappedCount(total=cap, capped=True),
    )
    response = client.get("/api/v1/logs/filter-counts")
    assert response.status_code == 200, response.text
    assert response.json() == {"groups": []}


LIST_WITH_COUNTS = [
    ("/api/v1/upstreams/filter-counts", "/api/v1/upstreams"),
    ("/api/v1/upstream-models/filter-counts", "/api/v1/upstream-models"),
    ("/api/v1/public-models/filter-counts", "/api/v1/public-models"),
    ("/api/v1/api-keys/filter-counts", "/api/v1/api-keys"),
    ("/api/v1/users/filter-counts", "/api/v1/users"),
    ("/api/v1/logs/filter-counts", "/api/v1/logs"),
]


@pytest.mark.parametrize(("counts_path", "list_path"), LIST_WITH_COUNTS)
def test_counts_mirror_the_list_permission(
    counts_path: str,
    list_path: str,
    engine_and_sessionmaker,
    anon_client,
) -> None:
    """Same permission as the list: anonymous is 401 on both, no 200 leak."""
    assert anon_client.get(counts_path).status_code == 401
    assert anon_client.get(list_path).status_code == 401
    _, factory = engine_and_sessionmaker
    customer = _authenticated_client(factory, "customer")
    assert customer.get(counts_path).status_code == customer.get(list_path).status_code


def test_counts_are_not_shadowed_by_the_parametrized_routes(
    client, engine_and_sessionmaker
) -> None:
    """filter-counts is declared before {id}: a model/upstream/key id lookup cannot win."""
    _, factory = engine_and_sessionmaker
    _seed(factory)
    for path in (
        "/api/v1/upstreams/filter-counts",
        "/api/v1/upstream-models/filter-counts",
        "/api/v1/public-models/filter-counts",
        "/api/v1/api-keys/filter-counts",
        "/api/v1/logs/filter-counts",
    ):
        response = client.get(path)
        assert response.status_code == 200, path + " -> " + response.text
