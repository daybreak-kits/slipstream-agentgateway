"""票 190：行级 cache_ratio 是唯一实现；展示值与 cache>N 过滤用同一个取整结果。

拔高口径（维护者 2026-12-17 裁定）：计入 cache_write；四舍五入 half-up（away
from zero）；分母按 GLOSSARY 的 containment 规则。这里从 HTTP API seam 断言行
字段与筛选，避免只测内部函数而漏掉 SQL 侧。
"""

from __future__ import annotations

from l01_core.timeutil import now_ms
from l04_repo.orm import GatewayUsageEventORM


def _seed(factory) -> None:
    now = now_ms()
    rows = [
        # event_id, input, cache_read, cache_write
        ("evt_tie", 16, 1, 0),
        ("evt_write", 1000, 250, 50),
        ("evt_parallel", 6, 10, 2),
        ("evt_write_only", 10, 0, 5),
        ("evt_no_cache", 10, 0, 0),
    ]
    with factory() as session:
        for index, (event_id, input_tokens, cache_read, cache_write) in enumerate(rows):
            session.add(
                GatewayUsageEventORM(
                    event_id=event_id,
                    started_at_ms=now - index * 1000,
                    duration_ms=10,
                    http_status=200,
                    public_model="flagship",
                    upstream_model="glm-5.3",
                    upstream_name="testv",
                    input_tokens=input_tokens,
                    output_tokens=0,
                    total_tokens=input_tokens,
                    cache_read_tokens=cache_read,
                    cache_write_tokens=cache_write,
                    error="",
                )
            )
        session.commit()


def _items(client) -> dict[str, dict]:
    response = client.get("/api/v1/logs", params={"page_size": 50})
    assert response.status_code == 200, response.text
    return {item["event_id"]: item for item in response.json()["items"]}


def test_row_ratio_includes_write_and_rounds_half_up(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _seed(factory)
    items = _items(client)
    # 1/16 = 6.25%：half-up 6.3（round() 会给 6.2）。
    assert items["evt_tie"]["cache_ratio"] == 6.3
    # 250 read + 50 write / 1000 input = 30.0（旧实现只看 read，给 25.0）。
    assert items["evt_write"]["cache_ratio"] == 30.0
    # cache > input：input 是净输入，分母 = input + cache（12/18 = 66.7）。
    assert items["evt_parallel"]["cache_ratio"] == 66.7
    # 只有 write 也是缓存。
    assert items["evt_write_only"]["cache_ratio"] == 50.0
    assert items["evt_no_cache"]["cache_ratio"] is None
    # 详情抽屉复用同一行形状：同一个值，不另算。
    detail = client.get("/api/v1/logs/evt_tie").json()
    assert detail["cache_ratio"] == 6.3


def test_cache_filter_uses_the_same_rounded_value_as_the_row(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _seed(factory)

    def ids(query: str) -> set[str]:
        response = client.get("/api/v1/logs", params={"query": query, "page_size": 50})
        assert response.status_code == 200, response.text
        return {item["event_id"] for item in response.json()["items"]}

    # 显示 6.3 的平局行必须被 cache>6.3 命中（同一个取整结果再比较）。
    assert ids("cache>6.3") == {"evt_tie", "evt_write", "evt_parallel", "evt_write_only"}
    # 6.3 < 6.35：平局行不命中；30.0、66.7、50.0 仍命中。
    assert ids("cache>6.35") == {"evt_write", "evt_parallel", "evt_write_only"}
    # 只有 write 的 50.0 也参与筛选（旧实现把它的比例当无缓存）。
    assert ids("cache>49") == {"evt_parallel", "evt_write_only"}
    assert ids("cache>50") == {"evt_parallel", "evt_write_only"}
    assert ids("cache>66.7") == {"evt_parallel"}
    assert ids("cache>66.8") == set()
