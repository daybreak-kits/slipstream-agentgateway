"""分流图零值链路回归：失败/中止请求不因词元为 0 被画成幽灵分流。"""

from __future__ import annotations

import pytest
from tests.integration.test_reports_v2 import AT, _seed


@pytest.fixture()
def fixed_now(monkeypatch):
    import l05_service.aggregates as aggregates
    import l06_api.routers_reports as reports

    monkeypatch.setattr(aggregates, "now_ms", lambda: AT)
    monkeypatch.setattr(reports, "now_ms", lambda: AT)
    return AT


def _zero_token_event(event_id: str, offset: int) -> dict:
    return {
        "event_id": event_id,
        "at_ms": AT - offset,
        "public": "",
        "upstream": "",
        "provider": "",
        "input_tokens": 0,
        "output_tokens": 0,
        "cost": None,
        "charge": None,
        "charge_user": "",
        "http_status": 401,
    }


def test_tokens_flow_omits_zero_token_ghost_paths_but_keeps_raw_totals(
    client, engine_and_sessionmaker, fixed_now
):
    _, factory = engine_and_sessionmaker
    _seed(
        factory,
        [
            _zero_token_event("evt_ghost_1", 1000),
            _zero_token_event("evt_ghost_2", 1100),
            _zero_token_event("evt_ghost_3", 1200),
            {
                "event_id": "evt_real_tokens",
                "at_ms": AT - 1500,
                "public": "real-public",
                "upstream": "real-upstream",
                "provider": "实时渠道",
                "input_tokens": 10,
                "output_tokens": 5,
                "cost": 800,
                "charge": 1000,
            },
        ],
    )

    tokens = client.get("/api/v1/reports/flow", params={"metric": "tokens"}).json()
    assert tokens["metric"] == "tokens"
    assert tokens["links"], "真实正词元链路应保留"
    assert all(link["value"] > 0 and link["tokens"] > 0 for link in tokens["links"])
    assert {node for node in tokens["nodes"] if node.startswith("model:")} == {"model:real-public"}
    for ghost in ("user:anonymous", "model:未命名", "umodel:未命名", "channel:未知上游"):
        assert ghost not in tokens["nodes"]
    # 真实失败请求仍计入原始总量，只是不占词元流量的线。
    assert tokens["totals"]["requests"] == 4
    assert tokens["totals"]["tokens"] == 15
    assert tokens["totals"]["cost_micro"] == 800
    assert tokens["totals"]["charge_micro"] == 1000

    requests = client.get("/api/v1/reports/flow", params={"metric": "requests"}).json()
    assert requests["metric"] == "requests"
    assert "user:anonymous" in requests["nodes"]
    assert {"model:未命名", "umodel:未命名", "channel:未知上游"} <= set(requests["nodes"])
    assert all(link["value"] > 0 and link["requests"] > 0 for link in requests["links"])
    assert requests["totals"]["requests"] == 4


def test_tokens_flow_keeps_positive_legacy_anonymous_traffic(
    client, engine_and_sessionmaker, fixed_now
):
    _, factory = engine_and_sessionmaker
    _seed(
        factory,
        [
            {
                "event_id": "evt_legacy_anonymous_tokens",
                "at_ms": AT - 1000,
                "public": "legacy-public",
                "upstream": "legacy-upstream",
                "provider": "历史渠道",
                "input_tokens": 5,
                "output_tokens": 0,
                "cost": None,
                "charge": None,
                "charge_user": "",
            }
        ],
    )
    body = client.get("/api/v1/reports/flow", params={"metric": "tokens"}).json()
    assert "user:anonymous" in body["nodes"]
    assert "model:legacy-public" in body["nodes"]
    assert all(link["value"] == 5 for link in body["links"])
    assert body["totals"]["tokens"] == 5
