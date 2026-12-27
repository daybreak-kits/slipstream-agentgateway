"""Notification center sources (W10 ticket 58).

The endpoint computes every item from data that already exists; there is no
notifications table. These tests seed one row per source and pin:

* the four required fields on the wire (type/title/summary/at_ms + link);
* one entry per offline episode (app.state holds the episode, not the DB);
* the W3 list envelope plus unread_count;
* the login gate.

W16 ticket 146 adds what the cache and the count route promise: a second read
inside the TTL does not recompute, the five write paths that change an item drop
the cache immediately, the count route answers with the same ids the list would
return, and the two scans the list used to run are capped and filtered in SQL.
"""

from __future__ import annotations

import json

from sqlalchemy import event

from l01_core.timeutil import now_ms
from l02_domain.models import RuntimeInfo
from l03_adapters.spi import UsageCursor, UsagePage
from l04_repo.orm import (
    ApiKeyORM,
    ConfigRevisionORM,
    GatewayUsageEventORM,
    UserORM,
)
from l04_repo.repository import (
    JOB_DAILY_STATUS_CHECK,
    JOB_RECONCILE,
    JOB_USAGE_PULL,
    get_job,
    put_job_state,
)
from l05_service import balances, notification_cache, notifications
from l05_service.notifications import Notification
from l05_service.rollout import apply_queue_turn
from l05_service.usage_pull import pull_once
from l07_jobs.runner import JobRunner

URL = "/api/v1/notifications"
COUNT_URL = "/api/v1/notifications/count"


class _Probe:
    """A fake runtime probe exposing the offline episode the endpoint reads."""

    def __init__(self, info: RuntimeInfo, since_ms: int = 9_000) -> None:
        self.info = info
        self.since_ms = since_ms
        self.notified = False
        self.marked = 0

    def snapshot(self) -> RuntimeInfo:
        return self.info

    def offline_episode(self) -> dict:
        if self.since_ms <= 0:
            return {"since_ms": 0, "notified": False}
        return {"since_ms": self.since_ms, "notified": self.notified}

    def mark_offline_notified(self, since_ms: int) -> None:
        self.marked += 1
        self.notified = True


def _config_failure(factory, revision: str, trigger: str, at_ms: int, detail: str) -> None:
    with factory() as session:
        session.add(
            ConfigRevisionORM(
                id=revision,
                trigger=trigger,
                artifact="",
                artifact_hash="a" * 64,
                status="failed",
                error_detail=detail,
                created_at_ms=at_ms,
            )
        )
        session.commit()


def _job_failure(factory, job: str, at_ms: int, failures: int) -> None:
    with factory() as session:
        row = get_job(session, job)
        row.last_run_at_ms = at_ms
        row.last_status = "error"
        row.consecutive_failures = failures
        row.recent_runs_json = json.dumps(
            [
                {
                    "started_at_ms": at_ms,
                    "finished_at_ms": at_ms,
                    "duration_ms": 1,
                    "ok": False,
                    "skipped": False,
                    "summary": "失败：上游 502",
                    "error": "上游 502",
                }
            ]
        )
        session.commit()


def _status_store(factory, at_ms: int) -> None:
    with factory() as session:
        put_job_state(
            session,
            JOB_DAILY_STATUS_CHECK,
            {
                "notice_store": {
                    "checked_at_ms": at_ms,
                    "checks": {
                        "config_hash": {
                            "status": "mismatch",
                            "expected": "a" * 64,
                            "actual": "b" * 64,
                            "detail": "基座网关运行版本与最新配置不一致",
                        },
                        "attribution_missing": {
                            "status": "mismatch",
                            "expected": 0,
                            "actual": 3,
                            "detail": "3 组用量没有归属到公开模型或上游模型",
                        },
                    },
                    "notices": {},
                },
                "state": {"problems": {}},
            },
        )
        session.commit()


def _suspended_user(factory, at_ms: int) -> None:
    with factory() as session:
        session.add(
            UserORM(
                id="user_broke",
                name="欠费用户",
                balance_micro=0,
                status="active",
                updated_at_ms=at_ms,
            )
        )
        session.add(
            ApiKeyORM(
                id="key_broke",
                user_id="user_broke",
                name="default",
                prefix="sk-broke",
                key_hash="hash-broke",
                status="active",
            )
        )
        session.commit()


def _unpriced_event(factory, at_ms: int) -> None:
    with factory() as session:
        session.add(
            GatewayUsageEventORM(
                event_id="evt_unpriced",
                completed_at_ms=at_ms,
                requested_model="mystery-model",
                cost_status="unpriced",
                charge_status="unpriced",
            )
        )
        session.commit()


def _reconcile_drift(factory, at_ms: int) -> None:
    with factory() as session:
        put_job_state(
            session,
            JOB_RECONCILE,
            {
                "last_result": {
                    "checked_at_ms": at_ms,
                    "changed_count": 2,
                    "changed_user_ids": ["user_a", "user_b"],
                    "apply_failed": False,
                }
            },
        )
        session.commit()


def _pull_timeout(factory, last_success_ms: int) -> None:
    with factory() as session:
        row = get_job(session, JOB_USAGE_PULL)
        row.last_run_at_ms = last_success_ms
        row.last_status = "ok"
        row.consecutive_failures = 0
        put_job_state(session, JOB_USAGE_PULL, {"last_success_at_ms": last_success_ms})
        session.commit()


def _ids(client) -> set[str]:
    body = client.get(URL).json()
    return {item["id"] for item in body["items"]}


def test_every_source_becomes_one_typed_notification(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _config_failure(factory, "rev_apply", "manual", 1_000, "写配置文件失败")
    _config_failure(factory, "rev_rollback", "rollback", 2_000, "回滚下发失败")
    _status_store(factory, 3_000)
    _job_failure(factory, "cooldown_rerender", 4_000, 3)
    _suspended_user(factory, 5_000)
    _unpriced_event(factory, 6_000)
    _reconcile_drift(factory, 7_000)
    _pull_timeout(factory, 8_000)

    response = client.get(URL)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == 9, [item["id"] for item in body.get("items", [])]
    assert body["total_capped"] is False
    assert body["next_offset"] is None
    assert body["unread_count"] == body["total"]
    items = body["items"]
    assert [item["at_ms"] for item in items] == sorted(
        (item["at_ms"] for item in items), reverse=True
    )
    by_id = {item["id"]: item for item in items}

    apply_failed = by_id["config:apply_failed:rev_apply"]
    assert apply_failed["type"] == "config"
    assert apply_failed["title"] == "配置下发失败"
    assert "写配置文件失败" in apply_failed["summary"]
    assert apply_failed["link"] == "/gateway-policies?tab=revisions"

    rollback_failed = by_id["config:rollback_failed:rev_rollback"]
    assert rollback_failed["type"] == "config"
    assert rollback_failed["title"] == "配置回滚失败"
    assert rollback_failed["link"] == "/gateway-policies?tab=revisions"

    not_applied = by_id["config:not_applied"]
    assert not_applied["type"] == "config"
    assert not_applied["title"] == "配置未生效"
    assert "不一致" in not_applied["summary"]
    assert not_applied["at_ms"] == 3_000

    job_failed = by_id["runtime:job_failed:cooldown_rerender"]
    assert job_failed["type"] == "runtime"
    assert job_failed["title"] == "后台任务失败：冷却到期重新下发"
    assert "3 次" in job_failed["summary"] and "502" in job_failed["summary"]
    assert job_failed["link"] == "/ops-settings/runtime"

    suspended = by_id["billing:balance_suspended"]
    assert suspended["type"] == "billing"
    assert "欠费用户" in suspended["summary"]
    assert suspended["link"] == "/users"

    unpriced = by_id["billing:unpriced"]
    assert unpriced["type"] == "billing"
    assert unpriced["title"].startswith("有待补价")
    assert "1" in unpriced["summary"] and "mystery-model" in unpriced["summary"]
    assert unpriced["link"] == "/models?tab=pricing"

    drift = by_id["billing:reconcile_drift"]
    assert drift["type"] == "billing"
    assert drift["title"] == "余额与流水对不上"
    assert "2" in drift["summary"]
    assert drift["link"] == "/users"

    attribution = by_id["runtime:attribution_missing"]
    assert attribution["type"] == "runtime"
    assert attribution["title"] == "归属缺失"
    assert "3 组" in attribution["summary"]
    # 票 157：日志类通知不再只落列表，带日志页自己的筛选参数（归属缺失只收窄时间窗）。
    assert attribution["link"] == "/logs?window=30d"

    pull = by_id["runtime:usage_pull"]
    assert pull["type"] == "runtime"
    assert pull["title"] == "日志回流超时"
    assert pull["link"] == "/logs?window=24h&status=error"


def test_failure_streak_stays_visible_after_a_skip(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    with factory() as session:
        row = get_job(session, "cooldown_rerender")
        row.last_run_at_ms = 4_500
        row.last_status = "skipped"
        row.consecutive_failures = 3
        row.recent_runs_json = json.dumps(
            [
                {
                    "started_at_ms": 4_000,
                    "finished_at_ms": 4_000,
                    "duration_ms": 1,
                    "ok": False,
                    "skipped": False,
                    "summary": "失败：上游 502",
                    "error": "上游 502",
                },
                {
                    "started_at_ms": 4_500,
                    "finished_at_ms": 4_500,
                    "duration_ms": 1,
                    "ok": True,
                    "skipped": True,
                    "summary": "跳过：今日已执行",
                },
            ]
        )
        session.commit()

    body = client.get(URL).json()
    assert body["total"] == 1
    failed = body["items"][0]
    assert failed["id"] == "runtime:job_failed:cooldown_rerender"
    assert failed["at_ms"] == 4_000
    assert "3 次" in failed["summary"] and "502" in failed["summary"]


def test_offline_episode_yields_exactly_one_stable_entry(client):
    probe = _Probe(
        RuntimeInfo(
            available=True,
            online=False,
            checked_at_ms=9_000,
            last_error="connection refused",
        )
    )
    client.app.state.runtime_probe = probe

    first = client.get(URL).json()
    second = client.get(URL).json()

    assert first["total"] == 1, [item["id"] for item in first["items"]]
    assert second["total"] == 1
    offline = first["items"][0]
    assert offline["id"] == "runtime:gateway_offline"
    assert offline["type"] == "runtime"
    assert offline["title"] == "基座网关离线"
    assert offline["at_ms"] == 9_000
    assert "connection refused" in offline["summary"]
    assert offline["link"] == "/ops-settings/runtime"
    assert second["items"][0] == offline
    assert probe.marked == 1

    probe.info = RuntimeInfo(available=True, online=True, synchronized=True, checked_at_ms=10_000)
    probe.since_ms = 0
    # W16 ticket 146: the collection is cached for 30 s, so the recovery shows up
    # when the cache is dropped - not on the next poll. Pinned here because the
    # alternative (one cached entry per probe change) is what the ticket rules out.
    assert client.get(URL).json()["total"] == 1
    notification_cache.clear_notification_cache()
    assert client.get(URL).json()["total"] == 0


def test_unconfigured_gateway_wait_is_not_an_outage_notification(client):
    probe = _Probe(
        RuntimeInfo(
            available=True,
            online=False,
            synchronized=False,
            checked_at_ms=9_000,
            last_error="",
        )
    )
    client.app.state.runtime_probe = probe

    body = client.get(URL).json()
    assert body["total"] == 0, [item["id"] for item in body["items"]]
    assert probe.marked == 0


def test_pagination_uses_the_w3_envelope(client, monkeypatch):
    items = [
        Notification(
            id=f"test:{i}",
            type="runtime",
            title=f"第 {i} 条",
            summary="分页",
            at_ms=10_000 - i,
            link="/ops-settings/runtime",
        )
        for i in range(26)
    ]
    monkeypatch.setattr(
        "l06_api.routers_notifications.collect_cached",
        lambda state, session, **kwargs: items,
    )

    first = client.get(URL, params={"page_size": 25}).json()
    assert len(first["items"]) == 25
    assert first["total"] == 26
    assert first["unread_count"] == 26
    assert first["next_offset"] == 25

    second = client.get(URL, params={"page_size": 25, "offset": 25}).json()
    assert len(second["items"]) == 1
    assert second["next_offset"] is None


def test_notifications_require_a_session(anon_client):
    assert anon_client.get(URL).status_code == 401
    assert anon_client.get(COUNT_URL).status_code == 401


# --- W16 ticket 146: the read is cached, split, and cheap on the server ------


class _EmptyPull:
    """A data-plane adapter that answers one empty usage page (the real path)."""

    def __init__(self) -> None:
        self.calls = 0

    def usage(self, cursor: UsageCursor | None) -> UsagePage:
        self.calls += 1
        return UsagePage(events=(), next_cursor=None)


def _record_statements(engine) -> tuple[list[str], object]:
    """Record every statement that touches the notification sources."""
    seen: list[str] = []

    def _record(conn, cursor, statement, parameters, context, executemany) -> None:
        if "gateway_usage_events" in statement or "FROM users" in statement:
            seen.append(statement)

    event.listen(engine, "before_cursor_execute", _record)
    return seen, _record


def test_a_second_read_inside_the_ttl_does_not_recompute(client, monkeypatch):
    """The two routes share one cached collection (W16 ticket 146)."""
    calls: list[int] = []
    monkeypatch.setattr(notifications, "collect", lambda *args, **kwargs: calls.append(1) or [])

    assert client.get(COUNT_URL).json() == {"unread_count": 0, "unread_ids": []}
    assert client.get(URL).json()["total"] == 0
    assert client.get(COUNT_URL).json()["unread_count"] == 0

    assert len(calls) == 1, "三个请求里有两次必须命中缓存"
    assert notification_cache.size() == 1


def test_the_count_route_answers_with_the_ids_the_list_returns(client, engine_and_sessionmaker):
    """The badge subtracts what this browser marked read, so ids must match."""
    _, factory = engine_and_sessionmaker
    _suspended_user(factory, 9_000)
    _unpriced_event(factory, 9_500)

    listed = client.get(URL).json()
    counted = client.get(COUNT_URL).json()

    assert counted["unread_count"] == listed["total"] == 2
    assert counted["unread_ids"] == [item["id"] for item in listed["items"]]


def test_the_two_scans_are_capped_and_filtered_by_the_database(client, engine_and_sessionmaker):
    """No naked full-table count, no full user table loaded into Python."""
    engine, factory = engine_and_sessionmaker
    _suspended_user(factory, 9_000)
    _unpriced_event(factory, 9_500)

    seen, recorder = _record_statements(engine)
    try:
        assert client.get(URL).json()["total"] == 2
    finally:
        event.remove(engine, "before_cursor_execute", recorder)

    counts = [s for s in seen if "count(*)" in s and "gateway_usage_events" in s]
    assert counts, "待补价 still needs its count"
    for statement in counts:
        assert "LIMIT" in statement.upper(), statement

    user_reads = [s for s in seen if "FROM users" in s]
    assert not any("JOIN api_keys" in s for s in user_reads), (
        "用户表不能 join 后全量载入再在 Python 里筛"
    )
    suspending = [s for s in user_reads if "coalesce" in s.lower() and "balance_micro" in s]
    assert suspending, "余额不足 must be decided by a WHERE clause"
    for statement in suspending:
        assert "<=" in statement, statement
        assert "LIMIT" in statement.upper(), statement

    assert not any("max(" in s.lower() and "completed_at_ms" in s for s in seen), (
        "the newest waiting request must be one indexed row, not max() over the matches"
    )


def test_a_balance_movement_drops_the_cached_list(client, engine_and_sessionmaker):
    """余额调整 is one of the five events that invalidate immediately."""
    _, factory = engine_and_sessionmaker
    _suspended_user(factory, 9_000)
    assert client.get(COUNT_URL).json()["unread_count"] == 1
    assert notification_cache.size() == 1

    with factory() as session:
        balances.record_topup(session, user_id="user_broke", amount_micro=5_000_000, currency="USD")
        session.commit()

    assert notification_cache.size() == 0, "余额变动后必须清掉通知缓存"
    assert client.get(COUNT_URL).json()["unread_count"] == 0


def test_a_usage_pull_drops_the_cached_list(client, engine_and_sessionmaker):
    """用量回流成功 is one of the five events that invalidate immediately."""
    _, factory = engine_and_sessionmaker
    assert client.get(COUNT_URL).json()["unread_count"] == 0
    assert notification_cache.size() == 1

    with factory() as session:
        pull_once(session, _EmptyPull())
        session.commit()

    assert notification_cache.size() == 0, "回流成功后必须清掉通知缓存"


def test_an_apply_turn_drops_the_cached_list(engine_and_sessionmaker):
    """配置下发与回滚 both run inside the apply turn."""
    _, factory = engine_and_sessionmaker
    with factory() as session:
        notification_cache.NOTIFICATION_CACHE.put(now_ms(), [])
        with apply_queue_turn(session):
            assert notification_cache.size() == 1
    assert notification_cache.size() == 0, "下发或回滚后必须清掉通知缓存"


async def test_a_finished_job_pass_drops_the_cached_list(engine_and_sessionmaker):
    """后台任务状态变化 is the fifth event; the runner persists it, then clears."""
    _, factory = engine_and_sessionmaker
    runner = JobRunner(session_factory=factory, clock=lambda: 1_700_000_000.0)

    async def passing() -> int:
        return 0

    runner.register("notif_cache_demo", passing, 60.0)
    notification_cache.NOTIFICATION_CACHE.put(now_ms(), [])

    await runner.run_job("notif_cache_demo")

    assert notification_cache.size() == 0, "任务状态落库后必须清掉通知缓存"
