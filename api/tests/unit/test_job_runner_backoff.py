"""JobRunner backoff and run-history persistence (W10 ticket 58).

The scheduler is the only place that knows whether a pass failed, so it owns
three durable facts per job: the consecutive-failure count, the next due time
(so a restart keeps waiting on the backoff instead of retrying immediately) and
the recent-run ring (50 entries, newest last). These tests drive one job at a
time with an injected clock -- no sleeping, no background loop.
"""

from __future__ import annotations

import json

from l04_repo.repository import get_job
from l07_jobs.runner import MAX_BACKOFF_S, MAX_RECENT_RUNS, JobRunner


def _row(factory, job: str):
    with factory() as session:
        return get_job(session, job)


def _runs(factory, job: str) -> list[dict]:
    return json.loads(_row(factory, job).recent_runs_json)


async def test_three_consecutive_failures_double_the_wait_and_record_three_runs(
    engine_and_sessionmaker,
):
    _, factory = engine_and_sessionmaker
    clock = {"now": 1_700_000_000.0}
    runner = JobRunner(session_factory=factory, clock=lambda: clock["now"])

    async def failing() -> int:
        raise RuntimeError("模拟上游超时")

    runner.register("demo", failing, 60.0)
    expected_delays = [60.0, 120.0, 240.0]
    for attempt, delay in enumerate(expected_delays, start=1):
        record = await runner.run_job("demo")
        assert record["ok"] is False
        assert "模拟上游超时" in record["error"]
        row = _row(factory, "demo")
        assert row.consecutive_failures == attempt
        assert row.last_status == "error"
        assert row.last_run_at_ms == int(clock["now"] * 1000)
        assert row.next_run_at_ms == int((clock["now"] + delay) * 1000)
        runs = _runs(factory, "demo")
        assert len(runs) == attempt
        assert runs[-1]["ok"] is False
        assert runs[-1]["skipped"] is False
        assert "模拟上游超时" in runs[-1]["error"]
        clock["now"] += 1000.0


async def test_a_success_resets_the_streak_and_the_original_interval(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    clock = {"now": 1_700_000_000.0}
    runner = JobRunner(session_factory=factory, clock=lambda: clock["now"])
    healthy = {"ok": False}

    async def flaky() -> int:
        if not healthy["ok"]:
            raise RuntimeError("第一次失败")
        return 7

    runner.register("flaky", flaky, 60.0)
    await runner.run_job("flaky")
    clock["now"] += 1000.0
    healthy["ok"] = True
    record = await runner.run_job("flaky")

    assert record["ok"] is True
    assert record["skipped"] is False
    assert "7" in record["summary"]
    row = _row(factory, "flaky")
    assert row.consecutive_failures == 0
    assert row.last_status == "ok"
    assert row.next_run_at_ms == int((clock["now"] + 60.0) * 1000)
    assert [run["ok"] for run in _runs(factory, "flaky")] == [False, True]


async def test_backoff_is_capped_at_one_hour(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    clock = {"now": 1_700_000_000.0}
    runner = JobRunner(session_factory=factory, clock=lambda: clock["now"])

    async def failing() -> None:
        raise RuntimeError("一直失败")

    runner.register("cap", failing, 60.0)
    with factory() as session:
        row = get_job(session, "cap")
        row.consecutive_failures = 6  # 60 * 2**6 = 3840s, above the cap
        session.commit()

    await runner.run_job("cap")
    row = _row(factory, "cap")
    assert row.consecutive_failures == 7
    assert row.next_run_at_ms == int((clock["now"] + MAX_BACKOFF_S) * 1000)


async def test_recent_runs_keep_the_newest_fifty(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    clock = {"now": 1_700_000_000.0}
    runner = JobRunner(session_factory=factory, clock=lambda: clock["now"])

    async def ok() -> str:
        return "done"

    runner.register("ring", ok, 60.0)
    with factory() as session:
        row = get_job(session, "ring")
        row.recent_runs_json = json.dumps([{"summary": f"old-{i}"} for i in range(MAX_RECENT_RUNS)])
        session.commit()

    await runner.run_job("ring")
    runs = _runs(factory, "ring")
    assert len(runs) == MAX_RECENT_RUNS
    assert runs[0]["summary"] == "old-1"
    assert runs[-1]["summary"] == "完成：done"
    assert _row(factory, "ring").last_status == "ok"


async def test_restart_resumes_from_the_persisted_next_due_time(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    clock = {"now": 1_700_000_000.0}
    first = JobRunner(session_factory=factory, clock=lambda: clock["now"])

    async def failing() -> None:
        raise RuntimeError("挂了")

    first.register("resume", failing, 60.0)
    await first.run_job("resume")
    persisted = _row(factory, "resume").next_run_at_ms
    assert persisted == int((clock["now"] + 60.0) * 1000)

    second = JobRunner(session_factory=factory, clock=lambda: clock["now"])
    second.register("resume", failing, 60.0)
    schedule = second.load_schedule(clock["now"])

    assert schedule["resume"] == persisted / 1000.0
    assert _row(factory, "resume").next_run_at_ms == persisted


async def test_skipped_pass_is_recorded_without_resetting_an_earlier_failure_streak(
    engine_and_sessionmaker,
):
    _, factory = engine_and_sessionmaker
    clock = {"now": 1_700_000_000.0}
    runner = JobRunner(session_factory=factory, clock=lambda: clock["now"])
    mode = {"fail": True}

    async def gated():
        if mode["fail"]:
            raise RuntimeError("先失败一次")
        return {"skipped": True, "reason": "今日已执行"}

    runner.register("gated", gated, 60.0)
    await runner.run_job("gated")
    clock["now"] += 120.0
    mode["fail"] = False
    record = await runner.run_job("gated")

    assert record["ok"] is True
    assert record["skipped"] is True
    assert "今日已执行" in record["summary"]
    row = _row(factory, "gated")
    assert row.consecutive_failures == 1  # a skip is not a successful pass
    assert row.last_status == "skipped"
    assert [run["skipped"] for run in _runs(factory, "gated")] == [False, True]
