"""票 180：延迟分位只统计 chat 类型。

三套口径（配对样本、全样本、旧版扁平值）都只收「能证明是 chat」的事件：上游模型行
解析得到，且 model_type 明确是 chat（白名单，维护者 2026-12-15 裁定）。embedding 与
rerank 极快又高频，混进来会把各档分位拉得完全失真；image_generation、audio_tts 等其它
类型同样不该与对话模型的延迟混在一起；关联不到上游模型行的事件证明不了是 chat，
一并排除。不设首字时间阈值，分位算法本身不变。
"""

from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from l04_repo.orm import GatewayUsageEventORM, UpstreamModelORM, UpstreamORM
from l05_service import aggregates

TZ = ZoneInfo("Asia/Shanghai")
AT = int(datetime(2026, 3, 10, 12, 0, tzinfo=TZ).timestamp() * 1000)
DAY_MS = 86_400_000
FROM_MS, TO_MS = AT - DAY_MS, AT + DAY_MS

#: 5 条 chat 配对样本：ttft 100..500，duration 1000..5000（最近秩各档可手算）。
CHAT_ROWS = [{"ttft": 100 * (i + 1), "duration": 1000 * (i + 1)} for i in range(5)]


@pytest.fixture()
def seeded(engine_and_sessionmaker):
    _engine, factory = engine_and_sessionmaker
    with factory() as session:
        session.add(
            UpstreamORM(id="ups_180", name="青岚云", base_url="https://a", created_at_ms=AT)
        )
        for model_id, name, model_type in (
            ("um_chat", "nebula-chat", "chat"),
            ("um_embed", "nebula-embed", "embedding"),
            ("um_rerank", "nebula-rerank", "rerank"),
            ("um_image", "nebula-image", "image_generation"),
        ):
            session.add(
                UpstreamModelORM(
                    id=model_id,
                    upstream_id="ups_180",
                    name=name,
                    model_type=model_type,
                    created_at_ms=AT,
                )
            )
        session.commit()
    return factory


def _seed(factory, rows: list[dict]) -> None:
    """rows: {event_id, umodel (None = 关联不到上游模型行), ttft, duration}."""
    with factory() as session:
        for index, spec in enumerate(rows):
            at_ms = AT - (index + 1) * 1000
            session.add(
                GatewayUsageEventORM(
                    event_id=spec["event_id"],
                    started_at_ms=at_ms,
                    completed_at_ms=at_ms + spec["duration"],
                    duration_ms=spec["duration"],
                    time_to_first_token_ms=spec["ttft"],
                    http_status=200,
                    public_model="nebula-chat-1",
                    upstream_model="nebula-01",
                    upstream_name="青岚云",
                    upstream_model_id=spec.get("umodel"),
                    input_tokens=10,
                    output_tokens=5,
                    total_tokens=15,
                )
            )
        session.commit()


def _chat_rows() -> list[dict]:
    return [
        {"event_id": f"evt_chat{i}", "umodel": "um_chat", **row} for i, row in enumerate(CHAT_ROWS)
    ]


def _numbers(session) -> dict:
    """三套口径一起取：配对块、全样本块、旧版扁平值。"""
    latency = aggregates.latency_report(session, from_ms=FROM_MS, to_ms=TO_MS)
    flat = aggregates.overview_flat_latency(session, from_ms=FROM_MS, to_ms=TO_MS)
    return {"latency": latency, "flat": flat}


def test_embedding_and_rerank_never_enter_any_calibre(seeded):
    """embedding（极快）与 rerank（极慢）都不进配对、全样本、扁平三套口径。"""
    # 40 条极端样本把它们混进来就会明显移动各档分位；chat 只有 5 条。
    noise = [
        {"event_id": f"evt_embed{i}", "umodel": "um_embed", "ttft": 5, "duration": 50}
        for i in range(20)
    ] + [
        {"event_id": f"evt_rerank{i}", "umodel": "um_rerank", "ttft": 900, "duration": 9000}
        for i in range(20)
    ]
    _seed(seeded, _chat_rows() + noise)

    with seeded() as session:
        got = _numbers(session)

    latency = got["latency"]
    assert latency["paired_samples"] == 5
    assert latency["ttft"] == {
        "samples": 5,
        "p50_ms": 300,
        "p75_ms": 400,
        "p95_ms": 500,
        "p99_ms": 500,
    }
    assert latency["total"] == {
        "samples": 5,
        "p50_ms": 3000,
        "p75_ms": 4000,
        "p95_ms": 5000,
        "p99_ms": 5000,
    }
    assert latency["all"]["samples"] == 5
    assert latency["all"]["ttft"] == {"samples": 5, "p50_ms": 300, "p75_ms": 400, "p95_ms": 500}
    assert latency["all"]["total"] == {
        "samples": 5,
        "p50_ms": 3000,
        "p75_ms": 4000,
        "p95_ms": 5000,
    }
    # 旧版扁平值（round(f*(n-1)) 索引法）同样只数 chat。
    assert got["flat"] == {"latency_p50_ms": 3000, "latency_p95_ms": 5000, "ttft_p50_ms": 300}


def test_other_non_chat_model_types_never_enter_any_calibre(seeded):
    """白名单口径：image_generation 这类「不是 embedding/rerank 也不是 chat」同样不进分位。"""
    noise = [
        {"event_id": f"evt_image{i}", "umodel": "um_image", "ttft": 7, "duration": 70}
        for i in range(20)
    ]
    _seed(seeded, _chat_rows() + noise)

    with seeded() as session:
        got = _numbers(session)

    assert got["latency"]["paired_samples"] == 5
    assert got["latency"]["ttft"]["p50_ms"] == 300
    assert got["latency"]["all"]["samples"] == 5
    assert got["flat"] == {"latency_p50_ms": 3000, "latency_p95_ms": 5000, "ttft_p50_ms": 300}


def test_events_without_upstream_model_row_never_enter_any_calibre(seeded):
    """关联不到上游模型行 = 证明不了是 chat，同样不进分位。"""
    unlinked = [
        {"event_id": f"evt_orphan{i}", "umodel": None, "ttft": 1000, "duration": 10_000}
        for i in range(5)
    ]
    _seed(seeded, _chat_rows() + unlinked)

    with seeded() as session:
        got = _numbers(session)

    latency = got["latency"]
    assert latency["paired_samples"] == 5
    assert latency["ttft"]["p50_ms"] == 300
    assert latency["ttft"]["p99_ms"] == 500
    assert latency["total"]["p95_ms"] == 5000
    assert latency["all"]["samples"] == 5
    assert latency["all"]["total"]["p95_ms"] == 5000
    assert got["flat"] == {"latency_p50_ms": 3000, "latency_p95_ms": 5000, "ttft_p50_ms": 300}


def test_non_chat_samples_cannot_pad_the_min_samples_gate(seeded):
    """样本门槛按 chat 条数算：chat 只有 3 条，embedding 再多也不出分位。"""
    _seed(
        seeded,
        _chat_rows()[:3]
        + [
            {"event_id": f"evt_embed{i}", "umodel": "um_embed", "ttft": 5, "duration": 50}
            for i in range(30)
        ],
    )

    with seeded() as session:
        latency = aggregates.latency_report(session, from_ms=FROM_MS, to_ms=TO_MS)

    assert latency["paired_samples"] == 3
    assert latency["ttft"] == {
        "samples": 3,
        "p50_ms": None,
        "p75_ms": None,
        "p95_ms": None,
        "p99_ms": None,
    }
    assert latency["total"]["p50_ms"] is None
    assert latency["all"] == {
        "samples": 3,
        "ttft": {"samples": 3, "p50_ms": None, "p75_ms": None, "p95_ms": None},
        "total": {"samples": 3, "p50_ms": None, "p75_ms": None, "p95_ms": None},
    }
