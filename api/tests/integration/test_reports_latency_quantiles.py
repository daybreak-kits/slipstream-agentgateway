"""W6 ticket 70: the quantile fast path must return exactly the old values.

The latency report used to read every quantile with its own
ORDER BY <col> LIMIT 1 OFFSET <k> position query, re-sorting the whole window
per rank. It now takes all ranks out of one ROW_NUMBER pass. This suite replays
the old position reads (aggregates._position_value, kept as the reference
implementation) over fixed fixtures and asserts both agree - empty window,
single sample, even sample count, ties, non-streaming rows (ttft = 0) and NULL
latency columns - on SQLite and on PostgreSQL.
"""

from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import event, text

from conftest import seed_chat_upstream_model
from l04_repo.orm import GatewayUsageEventORM
from l05_service import aggregates

TZ = ZoneInfo("Asia/Shanghai")
AT = int(datetime(2026, 3, 10, 12, 0, tzinfo=TZ).timestamp() * 1000)
DAY_MS = 86_400_000


def _seed(factory, rows: list[dict]) -> None:
    with factory() as session:
        # 票 180：分位只统计 chat 类型，样本必须 join 得到 chat 上游模型行。
        model_id = seed_chat_upstream_model(session)
        for index, spec in enumerate(rows):
            session.add(
                GatewayUsageEventORM(
                    event_id="evt_q" + str(index),
                    started_at_ms=spec.get("at_ms", AT - (index + 1) * 1000),
                    completed_at_ms=spec.get("at_ms", AT - (index + 1) * 1000),
                    duration_ms=spec.get("duration"),
                    time_to_first_token_ms=spec.get("ttft"),
                    http_status=200,
                    public_model="nebula-chat-1",
                    upstream_model="nebula-01",
                    upstream_name="青岚云",
                    upstream_model_id=model_id,
                    input_tokens=10,
                    output_tokens=5,
                    total_tokens=15,
                )
            )
        session.commit()


# ---------------------------------------------------------- old implementation


def _old_window(*, from_ms: int, to_ms: int) -> tuple[str, str, dict]:
    params = {"from_ms": from_ms, "to_ms": to_ms}
    window = "e.started_at_ms >= :from_ms AND e.started_at_ms < :to_ms AND 1=1"
    paired = window + " AND e.time_to_first_token_ms > 0 AND e.duration_ms > 0"
    return window, paired, params


def _old_count(session, where: str, params: dict) -> int:
    return int(
        session.execute(
            text("SELECT COUNT(*) FROM gateway_usage_events e WHERE " + where), params
        ).scalar_one()
    )


def _old_block(session, where, params, column, fractions, min_samples) -> dict:
    count = _old_count(session, where, params)
    block: dict = {"samples": count}
    for name, fraction in fractions:
        offset = aggregates._nearest_rank_offset(fraction, count) if count >= min_samples else None
        block[name] = (
            aggregates._position_value(session, column, where, params, offset)
            if offset is not None
            else None
        )
    return block


def _old_output_speed(session, where: str, params: dict) -> dict:
    """W14 平均输出速度的参考实现：流式（is_stream 为空按 ttft>0）+ 生成窗 ≥ 100ms。"""
    rows = session.execute(
        text(
            "SELECT output_tokens, duration_ms, time_to_first_token_ms, is_stream "
            "FROM gateway_usage_events e WHERE " + where
        ),
        params,
    ).all()

    def _streaming(row) -> bool:
        if row.is_stream is not None:
            return bool(row.is_stream)
        return int(row.time_to_first_token_ms or 0) > 0

    samples = [
        row
        for row in rows
        if _streaming(row)
        and int(row.output_tokens or 0) > 0
        and int(row.time_to_first_token_ms or 0) > 0
        and int(row.duration_ms or 0) - int(row.time_to_first_token_ms or 0) >= 100
    ]
    tokens = sum(int(row.output_tokens or 0) for row in samples)
    generation_ms = sum(
        int(row.duration_ms or 0) - int(row.time_to_first_token_ms or 0) for row in samples
    )
    return {
        "samples": len(samples),
        "tokens": tokens,
        "generation_ms": generation_ms,
        "tps": (round(tokens * 1000.0 / generation_ms, 2) if generation_ms > 0 else None),
    }


def _old_latency_report(session, *, from_ms: int, to_ms: int, min_samples: int) -> dict:
    window, paired, params = _old_window(from_ms=from_ms, to_ms=to_ms)
    paired_samples = _old_count(session, paired, params)
    all_samples = _old_count(session, window, params)
    return {
        "paired_samples": paired_samples,
        "min_samples": min_samples,
        "ttft": _old_block(
            session,
            paired,
            params,
            "time_to_first_token_ms",
            aggregates._PAIRED_FRACTIONS,
            min_samples,
        ),
        "total": _old_block(
            session, paired, params, "duration_ms", aggregates._PAIRED_FRACTIONS, min_samples
        ),
        "all": {
            "samples": all_samples,
            "ttft": _old_block(
                session,
                window,
                params,
                "time_to_first_token_ms",
                aggregates._ALL_FRACTIONS,
                min_samples,
            ),
            "total": _old_block(
                session, window, params, "duration_ms", aggregates._ALL_FRACTIONS, min_samples
            ),
        },
        "output_speed": _old_output_speed(session, window, params),
    }


def _old_flat(session, where: str, params: dict, column: str, fraction: float) -> int:
    count = _old_count(session, where, params)
    index = aggregates._rounded_index(fraction, count)
    if index is None:
        return 0
    value = aggregates._position_value(session, column, where, params, index)
    return int(value) if value is not None else 0


def _old_flat_latency(session, *, from_ms: int, to_ms: int) -> dict:
    window, _paired, params = _old_window(from_ms=from_ms, to_ms=to_ms)
    return {
        "latency_p50_ms": _old_flat(
            session, window + " AND e.duration_ms > 0", params, "duration_ms", 0.5
        ),
        "latency_p95_ms": _old_flat(
            session, window + " AND e.duration_ms > 0", params, "duration_ms", 0.95
        ),
        "ttft_p50_ms": _old_flat(
            session,
            window + " AND e.time_to_first_token_ms > 0",
            params,
            "time_to_first_token_ms",
            0.5,
        ),
    }


# ------------------------------------------------------------------- fixtures

DATASETS: dict[str, list[dict]] = {
    "empty": [],
    "single": [{"ttft": 10, "duration": 100}],
    "even_four": [
        {"ttft": 10, "duration": 100},
        {"ttft": 20, "duration": 200},
        {"ttft": 30, "duration": 300},
        {"ttft": 40, "duration": 400},
    ],
    "even_six_with_ties": [
        {"ttft": 10, "duration": 100},
        {"ttft": 10, "duration": 100},
        {"ttft": 20, "duration": 200},
        {"ttft": 20, "duration": 200},
        {"ttft": 30, "duration": 300},
        {"ttft": 30, "duration": 300},
    ],
    "odd_with_non_streaming": [
        {"ttft": 10, "duration": 100},
        {"ttft": 20, "duration": 200},
        {"ttft": 30, "duration": 300},
        {"ttft": 0, "duration": 950},
        {"ttft": 0, "duration": 0},
        {"ttft": 7, "duration": 0},
        {"ttft": 0, "duration": 1},
    ],
    "below_min_samples": [{"ttft": 5, "duration": 50} for _ in range(4)],
}


@pytest.mark.parametrize("name", sorted(DATASETS))
@pytest.mark.parametrize("min_samples", [1, aggregates.MIN_PERCENTILE_SAMPLES])
def test_quantile_fast_path_matches_position_reads(
    engine_and_sessionmaker, name: str, min_samples: int
) -> None:
    _, factory = engine_and_sessionmaker
    _seed(factory, DATASETS[name])
    with factory() as session:
        expected = _old_latency_report(
            session, from_ms=AT - DAY_MS, to_ms=AT + DAY_MS, min_samples=min_samples
        )
        actual = aggregates.latency_report(
            session, from_ms=AT - DAY_MS, to_ms=AT + DAY_MS, min_samples=min_samples
        )
        assert actual == expected
        assert aggregates.overview_flat_latency(
            session, from_ms=AT - DAY_MS, to_ms=AT + DAY_MS
        ) == (_old_flat_latency(session, from_ms=AT - DAY_MS, to_ms=AT + DAY_MS))


def test_null_latency_columns_do_not_break_the_fast_path(engine_and_sessionmaker) -> None:
    """NULL duration/ttft rows keep the dialect's ORDER BY placement and never raise.

    The old position read did int(row[0]) and would raise on a NULL landing on
    the rank; the window-function pass returns None for that rank instead, which
    is the only intentional difference (documented, not a value change).
    """
    _, factory = engine_and_sessionmaker
    _seed(
        factory,
        [
            {"ttft": 10, "duration": 100},
            {"ttft": None, "duration": None},
            {"ttft": 30, "duration": 300},
            {"ttft": 40, "duration": 400},
            {"ttft": 50, "duration": 500},
            {"ttft": 60, "duration": 600},
        ],
    )
    with factory() as session:
        report = aggregates.latency_report(session, from_ms=AT - DAY_MS, to_ms=AT + DAY_MS)
        assert report["all"]["samples"] == 6
        assert report["paired_samples"] == 5
        for block in (report["ttft"], report["total"]):
            for key in ("p50_ms", "p75_ms", "p95_ms", "p99_ms"):
                assert block[key] is None or isinstance(block[key], int)


def test_latency_report_runs_three_statements_for_all_calibres(
    engine_and_sessionmaker,
) -> None:
    """Regression guard for W6 tickets 70/71: statements scale with neither the
    number of ranks nor the number of calibres (paired / all-sample / flat)."""
    engine, factory = engine_and_sessionmaker
    _seed(factory, [{"ttft": (i % 50) + 1, "duration": (i % 100) + 1} for i in range(40)])
    statements: list[str] = []

    def _record(conn, cursor, statement, parameters, context, executemany) -> None:
        head = statement.lstrip().upper()
        # The ranked pass is a WITH ... SELECT, the counts are plain SELECTs.
        if head.startswith("SELECT") or head.startswith("WITH"):
            statements.append(statement)

    event.listen(engine, "before_cursor_execute", _record)
    try:
        with factory() as session:
            aggregates.latency_report(session, from_ms=AT - DAY_MS, to_ms=AT + DAY_MS)
    finally:
        event.remove(engine, "before_cursor_execute", _record)
    # one aggregate (counters + every calibre's sample count) and one ranked
    # pass per column; the calibres share the sort through a running count.
    assert len(statements) == 3, statements
