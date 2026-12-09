"""W14: 平均输出速度（看板八卡之一）的口径与边界。

口径与日志页「输出速度」同一套（aggregates._SPEED_PREDICATE）：

- 只算流式请求：非流式没有首字时刻，排队时间会混进分母；
  is_stream 为空时按 log_facts.stream_verdict 的规则用 ttft > 0 兜底；
- 生成窗 = 总耗时 − 首字耗时，短于 100ms 的样本不进（除出来的数没有意义）；
- 区间内先求和再相除（token 加权），不是每条速率的算术平均。

数字手算：本用例的 5 条事件里 3 条可算（500/1000ms、100/500ms、400/1000ms），
合计 1000 词元 ÷ 2.5 秒 = 400.0 t/s；非流式与生成窗 50ms 的两条被排除。
"""

from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from l04_repo.orm import GatewayUsageEventORM, UserORM

TZ = ZoneInfo("Asia/Shanghai")
AT = int(datetime(2026, 3, 10, 12, 0, tzinfo=TZ).timestamp() * 1000)
DAY_MS = 86_400_000


@pytest.fixture()
def fixed_now(monkeypatch):
    import l05_service.aggregates as aggregates
    import l06_api.routers_reports as reports

    monkeypatch.setattr(aggregates, "now_ms", lambda: AT)
    monkeypatch.setattr(reports, "now_ms", lambda: AT)
    return AT


def _seed(factory, events: list[dict]) -> None:
    with factory() as session:
        if session.get(UserORM, "usr_speed") is None:
            session.add(
                UserORM(id="usr_speed", name="速度", balance_micro=10_000_000, created_at_ms=AT)
            )
        for spec in events:
            duration = spec.get("duration", 1000)
            session.add(
                GatewayUsageEventORM(
                    event_id=spec["event_id"],
                    started_at_ms=spec["at_ms"],
                    completed_at_ms=spec["at_ms"] + duration,
                    duration_ms=duration,
                    time_to_first_token_ms=spec.get("ttft", 100),
                    is_stream=spec.get("is_stream"),
                    http_status=200,
                    public_model="nebula-chat-1",
                    upstream_model="nebula-01",
                    upstream_name="青岚云",
                    input_tokens=10,
                    output_tokens=spec.get("output", 5),
                    total_tokens=10 + spec.get("output", 5),
                )
            )
        session.commit()


def test_average_output_speed_is_token_weighted_over_streaming_samples(
    client, engine_and_sessionmaker, fixed_now
):
    _, factory = engine_and_sessionmaker
    _seed(
        factory,
        [
            # 可算：生成窗 1000ms / 500 词元
            {
                "event_id": "sp_1",
                "at_ms": AT - 1000,
                "ttft": 100,
                "duration": 1100,
                "is_stream": True,
                "output": 500,
            },
            # 可算：生成窗 500ms / 100 词元
            {
                "event_id": "sp_2",
                "at_ms": AT - 2000,
                "ttft": 200,
                "duration": 700,
                "is_stream": True,
                "output": 100,
            },
            # 可算（is_stream 为空 → ttft>0 兜底）：生成窗 1000ms / 400 词元
            {"event_id": "sp_3", "at_ms": AT - 3000, "ttft": 50, "duration": 1050, "output": 400},
            # 排除：非流式，没有首字时刻
            {
                "event_id": "sp_nonstream",
                "at_ms": AT - 4000,
                "ttft": 0,
                "duration": 800,
                "is_stream": False,
                "output": 900,
            },
            # 排除：生成窗只有 50ms，短于 100ms 下限
            {
                "event_id": "sp_short",
                "at_ms": AT - 5000,
                "ttft": 100,
                "duration": 150,
                "is_stream": True,
                "output": 30,
            },
        ],
    )
    body = client.get("/api/v1/reports/latency?range=7d").json()
    assert body["output_speed"] == {
        "samples": 3,
        "tokens": 1000,
        "generation_ms": 2500,
        "tps": 400.0,
    }
    # 环比取的是 overview.previous.latency.output_speed，所以当期 overview 必须是同一份值
    overview = client.get(f"/api/v1/reports/overview?from_ms={AT - DAY_MS}&to_ms={AT}").json()
    assert overview["latency"]["output_speed"]["tps"] == 400.0


def test_no_eligible_sample_reports_null_speed(client, engine_and_sessionmaker, fixed_now):
    """只有非流式事件时不算速度：tps 为 None，卡片写「样本不足」而不是 0。"""
    _, factory = engine_and_sessionmaker
    _seed(
        factory,
        [
            {
                "event_id": "sp_only_1",
                "at_ms": AT - 1000,
                "ttft": 0,
                "duration": 900,
                "is_stream": False,
                "output": 700,
            },
            {
                "event_id": "sp_only_2",
                "at_ms": AT - 2000,
                "ttft": 0,
                "duration": 1200,
                "is_stream": False,
                "output": 300,
            },
        ],
    )
    body = client.get("/api/v1/reports/latency?range=7d").json()
    assert body["output_speed"] == {
        "samples": 0,
        "tokens": 0,
        "generation_ms": 0,
        "tps": None,
    }
