"""Minimal async job runner: per-job next-due scheduling with graceful shutdown.

Each registered job carries its own interval: the loop waits until the earliest
per-job due time, runs only the due jobs (sequentially awaited, so one job can
never re-enter itself), then advances that job by its own interval. A job
registered with ``daily=True`` anchors its first due time to just after the
NEXT local midnight (a random offset inside 00:05 spreads multi-replica
deployments) and re-anchors to the following midnight after each pass, so a
daily job really runs once per local day instead of once per fastest interval
(W6 review P1-1). Wall-clock (``time.time``) is the scheduler clock: daily
anchoring is inherently local-time based.

W10 ticket 58 adds two durable facts to the same jobs row:

* failure backoff -- each consecutive failure doubles the wait starting at the
  job's normal interval, capped at one hour; one success restores the interval;
* a recent-run ring -- every pass (success, failure or self-gated skip) appends
  time, duration, outcome and a one-line summary, keeping the newest fifty.

Both live on ``jobs.next_run_at_ms`` / ``jobs.consecutive_failures`` /
``jobs.recent_runs_json``, so a restart resumes the backoff instead of
retrying immediately. A bare ``JobRunner()`` (no session factory) still works
for tests and one-off runs, keeping the same in-memory scheduling.
"""

from __future__ import annotations

import asyncio
import json
import logging
import random
import time
from collections.abc import Awaitable, Callable, Iterable
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy.orm import sessionmaker

from l01_core.logging import setup_logging
from l01_core.timeutil import ms_to_iso
from l04_repo.repository import get_job
from l05_service import notification_cache
from l05_service.jobs_status import decode_runs

LOGGER = logging.getLogger("slipstream.jobs")

#: Daily jobs fire inside this window after local midnight; the random offset
#: keeps several replicas from hitting the same target at the same second.
DAILY_ANCHOR_JITTER_S = 5 * 60

#: Backoff ceiling (W10 ticket 58): consecutive failures never wait longer.
MAX_BACKOFF_S = 60 * 60.0

#: How many recent passes one job keeps in jobs.recent_runs_json.
MAX_RECENT_RUNS = 50

Factory = Callable[[], Awaitable[Any]]


def next_local_midnight(epoch_seconds: float) -> float:
    """Epoch seconds of the NEXT local midnight (strictly the following day)."""
    local = datetime.fromtimestamp(epoch_seconds).astimezone()
    following = (local + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    return following.timestamp()


def _one_line(text: str, limit: int = 300) -> str:
    """Collapse whitespace so one run record stays one readable line."""
    collapsed = " ".join(str(text).split())
    return collapsed[:limit]


def describe_result(result: Any) -> tuple[bool, str]:
    """(skipped, one-line summary) for one job's return value.

    Jobs signal a self-gated pass either with ``{}`` (the cleanup wrapper's
    historical shape) or with ``{"skipped": True, "reason": ...}`` (the status,
    models.dev and usage-pull wrappers).
    """
    if result is None:
        return False, "完成"
    if isinstance(result, bool):
        return False, f"完成：{'是' if result else '否'}"
    if isinstance(result, int):
        return False, f"完成：处理 {result} 条"
    if isinstance(result, str):
        return False, _one_line(f"完成：{result}")
    if isinstance(result, dict):
        if not result:
            return True, "跳过：本轮无需执行"
        if result.get("skipped"):
            reason = result.get("reason") or result.get("detail") or "本轮无需执行"
            return True, _one_line(f"跳过：{reason}")
        compact = json.dumps(result, ensure_ascii=False)
        return False, _one_line(f"完成：{compact}")
    if isinstance(result, (list, tuple)):
        return False, f"完成：处理 {len(result)} 项"
    return False, _one_line(f"完成：{result}")


class JobRunner:
    """Runs registered async callables on per-job intervals until stopped."""

    def __init__(
        self,
        *,
        session_factory: sessionmaker | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._jobs: dict[str, tuple[Factory, float]] = {}
        self._daily: set[str] = set()
        self._stop = asyncio.Event()
        self._session_factory = session_factory
        self._clock = clock
        self._next_run: dict[str, float] = {}
        self._failures: dict[str, int] = {}
        self._recent: dict[str, list[dict[str, Any]]] = {}

    def register(
        self, name: str, coroutine_factory: Factory, interval_seconds: float, *, daily: bool = False
    ) -> None:
        """Register one job; ``daily=True`` anchors each pass to local midnight."""
        self._jobs[name] = (coroutine_factory, float(interval_seconds))
        if daily:
            self._daily.add(name)

    def update_interval(
        self,
        name: str,
        interval_seconds: float,
        *,
        factory: Factory | None = None,
    ) -> None:
        """Apply an operator-changed interval without restarting the runner.

        Existing jobs keep their name (the loop iterates keys, not the tuple), and
        a job that was already scheduled later than the new interval is pulled
        forward to now + interval so the next pass reflects the setting.
        """
        if name not in self._jobs:
            return
        old_factory, _old_interval = self._jobs[name]
        seconds = max(1.0, float(interval_seconds))
        self._jobs[name] = (factory or old_factory, seconds)
        if name in self._next_run:
            self._next_run[name] = min(self._next_run[name], self._clock() + seconds)

    def stop(self) -> None:
        self._stop.set()

    def _daily_anchor(self, epoch_seconds: float) -> float:
        return next_local_midnight(epoch_seconds) + random.uniform(0.0, DAILY_ANCHOR_JITTER_S)

    def _advance(self, name: str, epoch_seconds: float) -> float:
        """The job's next due time after a pass: its own interval, daily re-anchored."""
        if name in self._daily:
            return self._daily_anchor(epoch_seconds)
        return epoch_seconds + self._jobs[name][1]

    def _next_state(
        self, name: str, record: dict[str, Any], failures: int, finished_s: float
    ) -> tuple[int, float, str]:
        """Failure count, next due epoch and last_status for one finished pass."""
        interval = self._jobs[name][1]
        if record["skipped"]:
            # A self-gated skip is not a success: an earlier failure streak stays
            # visible until a real pass succeeds (ticket 58 acceptance).
            return failures, self._advance(name, finished_s), "skipped"
        if record["ok"]:
            return 0, self._advance(name, finished_s), "ok"
        after = failures + 1
        delay = min(interval * (2 ** (after - 1)), MAX_BACKOFF_S)
        return after, finished_s + delay, "error"

    def load_schedule(self, now: float | None = None) -> dict[str, float]:
        """Seed next-due times from jobs rows (restart-safe), returning them.

        A persisted ``next_run_at_ms`` wins, so a backoff survives a restart; a
        missing one initializes daily jobs to the next midnight and the rest to
        "now". The computed value is written back once so the system-status page
        can show a due time even before the first pass.
        """
        current = self._clock() if now is None else float(now)
        pending: dict[str, float] = {}
        if self._session_factory is not None:
            try:
                with self._session_factory() as session:
                    for name in self._jobs:
                        row = get_job(session, name)
                        if row.next_run_at_ms > 0:
                            due = row.next_run_at_ms / 1000.0
                        elif name in self._daily:
                            due = self._daily_anchor(current)
                            row.next_run_at_ms = int(due * 1000)
                        else:
                            due = current
                            row.next_run_at_ms = int(due * 1000)
                        pending[name] = due
                    session.commit()
            except Exception:  # external boundary: scheduling must not die
                LOGGER.exception("job schedule could not be loaded; using in-memory defaults")
                pending = {}
        for name in self._jobs:
            if name in pending:
                continue
            if name in self._daily:
                due = self._daily_anchor(current)
            else:
                due = current
            pending[name] = due
        self._next_run = pending
        for name, due in pending.items():
            LOGGER.info("job %s next due at %s", name, ms_to_iso(int(due * 1000)))
        return dict(pending)

    def _finish(self, name: str, record: dict[str, Any], *, finished_s: float) -> None:
        """Append the run record and persist backoff state, surviving DB failures."""
        failures = self._failures.get(name, 0)
        recent = list(self._recent.get(name, []))
        after, next_due, last_status = self._next_state(name, record, failures, finished_s)
        if self._session_factory is not None:
            try:
                with self._session_factory() as session:
                    row = get_job(session, name)
                    failures = int(row.consecutive_failures or 0)
                    recent = decode_runs(row.recent_runs_json)
                    after, next_due, last_status = self._next_state(
                        name, record, failures, finished_s
                    )
                    recent = (recent + [record])[-MAX_RECENT_RUNS:]
                    row.last_run_at_ms = int(record["finished_at_ms"])
                    row.last_status = last_status
                    row.consecutive_failures = after
                    row.next_run_at_ms = int(next_due * 1000)
                    row.recent_runs_json = json.dumps(recent, ensure_ascii=False)
                    row.updated_at_ms = max(int(record["finished_at_ms"]), 0)
                    session.commit()
                    # W16 ticket 146: the job row just changed status, and the
                    # notification list derives its 任务失败 / 回流超时 items from
                    # exactly these columns. Only the committed branch clears -
                    # a rollback above left the rows untouched.
                    notification_cache.clear_notification_cache()
            except Exception:  # external boundary: a broken DB must not stop the loop
                LOGGER.exception("job %s run record could not be persisted", name)
                after, next_due, last_status = self._next_state(
                    name, record, self._failures.get(name, 0), finished_s
                )
                recent = (list(self._recent.get(name, [])) + [record])[-MAX_RECENT_RUNS:]
        else:
            recent = (recent + [record])[-MAX_RECENT_RUNS:]
        self._failures[name] = after
        self._recent[name] = recent
        self._next_run[name] = next_due

    async def run_job(self, name: str) -> dict[str, Any]:
        """Run one registered job now (the loop's unit; also used by tests)."""
        factory, _interval = self._jobs[name]
        started_s = self._clock()
        started_ms = int(started_s * 1000)
        error = ""
        result: Any = None
        ok = True
        try:
            # 所有已注册任务都会做同步的数据库/网关文件/子进程工作；直接在事件循环里
            # await 会让一次慢计费、配置确认或清理把 /health 和整个控制台一起冻住。
            # 每次完整任务放到独立工作线程运行（任务本身仍由本 runner 顺序等待，
            # 不会自我重入），主事件循环只负责唤醒、取消与持久化运行记录。
            result = await asyncio.to_thread(lambda: asyncio.run(factory()))
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # external boundary: keep the loop alive
            ok = False
            error = _one_line(str(exc) or exc.__class__.__name__, 500)
            LOGGER.exception("job %s failed: %s", name, exc)
        finished_s = self._clock()
        finished_ms = max(started_ms, int(finished_s * 1000))
        if ok:
            skipped, summary = describe_result(result)
        else:
            skipped, summary = False, _one_line(f"失败：{error}")
        record: dict[str, Any] = {
            "started_at_ms": started_ms,
            "finished_at_ms": finished_ms,
            "duration_ms": max(0, finished_ms - started_ms),
            "ok": ok,
            "skipped": skipped,
            "summary": summary,
        }
        if error:
            record["error"] = error
        self._finish(name, record, finished_s=finished_s)
        return record

    async def run_forever(self) -> None:
        setup_logging()
        self.load_schedule()
        LOGGER.info("job runner started with %d jobs", len(self._jobs))
        while not self._stop.is_set():
            now = self._clock()
            for name in self._jobs:
                if self._stop.is_set():
                    break
                if self._next_run.get(name, now) > now:
                    continue
                await self.run_job(name)
            if self._stop.is_set():
                break
            delay = min(self._next_run.values()) - self._clock() if self._next_run else None
            try:
                await asyncio.wait_for(
                    self._stop.wait(),
                    timeout=max(delay, 0.0) if delay is not None else None,
                )
            except TimeoutError:
                continue
        LOGGER.info("job runner stopped cleanly")


async def run_once(jobs: Iterable[Callable[[], Awaitable[None]]]) -> None:
    """Run the given coroutine factories once, sequentially (tests and smoke runs)."""
    for factory in jobs:
        await factory()
