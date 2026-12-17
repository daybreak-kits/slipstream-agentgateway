"""票 191：失败请求只有一个定义——HTTP 状态不在 200 至 299 即失败。

看板（overview / timeseries 的 error_count）、日志行字段 has_error、has_error
筛选与状态计数必须给出同一批行。200 但流式中断（带报错原文/结果分类）不算失败；
200 至 299（含 206）都是成功，304 等 3xx 仍算失败。
"""

from __future__ import annotations

from l01_core.timeutil import now_ms
from l04_repo.orm import GatewayUsageEventORM

#: 按口径算失败的行：不在 200 至 299；含 304 与没有最终响应的 0。
FAILED = {
    "evt_304",
    "evt_400",
    "evt_500",
    "evt_zero_error",
    "evt_zero_bare",
}
#: 成功口径的行：200 至 299（含 206）；200 但流式中断仍成功（错误文案保留）。
SUCCESS = {"evt_200", "evt_204", "evt_206", "evt_299", "evt_200_interrupted"}


def _seed(factory) -> None:
    now = now_ms()
    rows = [
        # event_id, status, error, result_kind
        ("evt_200", 200, "", ""),
        ("evt_204", 204, "", ""),
        ("evt_299", 299, "", ""),
        ("evt_206", 206, "", ""),
        ("evt_304", 304, "", ""),
        ("evt_400", 400, "", ""),
        ("evt_500", 500, "", ""),
        ("evt_zero_error", 0, "upstream connection refused", "upstream_error"),
        ("evt_zero_bare", 0, "", ""),
        (
            "evt_200_interrupted",
            200,
            "client disconnected before response",
            "client_abort",
        ),
    ]
    with factory() as session:
        for index, (event_id, status, error, result_kind) in enumerate(rows):
            session.add(
                GatewayUsageEventORM(
                    event_id=event_id,
                    started_at_ms=now - index * 1000,
                    duration_ms=10,
                    http_status=status,
                    public_model="flagship",
                    upstream_model="glm-5.3",
                    upstream_name="testv",
                    error=error,
                    result_kind=result_kind,
                )
            )
        session.commit()


def _items(client) -> dict[str, dict]:
    response = client.get("/api/v1/logs", params={"page_size": 50})
    assert response.status_code == 200, response.text
    return {item["event_id"]: item for item in response.json()["items"]}


def _filtered(client, has_error: bool) -> set[str]:
    response = client.get(
        "/api/v1/logs", params={"page_size": 50, "has_error": str(has_error).lower()}
    )
    assert response.status_code == 200, response.text
    return {item["event_id"] for item in response.json()["items"]}


def _status_counts(client) -> dict[str, int]:
    response = client.get("/api/v1/logs", params={"page_size": 50})
    assert response.status_code == 200, response.text
    groups = response.json()["filter_counts"]["groups"]
    assert [group["key"] for group in groups] == ["status"]
    return groups[0]["counts"]


def test_the_row_field_uses_status_outside_200_299(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _seed(factory)
    items = _items(client)
    assert {event_id for event_id, item in items.items() if item["has_error"]} == FAILED
    # 200 但流式中断：错误文案仍显示，但不进失败计数。
    interrupted = items["evt_200_interrupted"]
    assert interrupted["has_error"] is False
    assert interrupted["error"] == "client disconnected before response"
    assert interrupted["result_kind"] == "client_abort"


def test_304_fails_and_206_succeeds(client, engine_and_sessionmaker):
    """维护者口径：只有 200 至 299 成功；206 在 2xx 内成功，304 在 3xx 仍失败。"""
    _, factory = engine_and_sessionmaker
    _seed(factory)
    items = _items(client)
    assert items["evt_206"]["has_error"] is False
    assert items["evt_304"]["has_error"] is True
    assert "evt_206" not in _filtered(client, True)
    assert "evt_304" in _filtered(client, True)


def test_the_filter_and_status_counts_agree_with_the_row_field(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _seed(factory)
    assert _filtered(client, True) == FAILED
    assert _filtered(client, False) == SUCCESS
    counts = _status_counts(client)
    assert counts["error"] == len(FAILED)
    assert counts["ok"] == len(SUCCESS)
    assert counts["2xx"] == len(SUCCESS)


def test_dashboard_error_count_uses_the_same_definition(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _seed(factory)
    overview = client.get("/api/v1/reports/overview")
    assert overview.status_code == 200, overview.text
    assert overview.json()["error_count"] == len(FAILED)

    timeseries = client.get(
        "/api/v1/reports/timeseries", params={"range": "7d", "metric": "requests"}
    )
    assert timeseries.status_code == 200, timeseries.text
    assert timeseries.json()["totals"]["error_count"] == len(FAILED)
