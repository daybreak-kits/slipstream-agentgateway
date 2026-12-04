"""Manual usage pull response and the quiet offline skip (W10 ticket 58).

The log page's refresh button needs two extra facts beyond the added count: when
this pull happened and when the last successful pull happened. When the data
plane is known offline the scheduled pull must skip quietly (one skipped run
record, no exception) and log one recovery line when it comes back.
"""

from __future__ import annotations

import logging

import pytest
from fastapi.testclient import TestClient
from tests.conftest import make_admin, new_session_token

from l01_core.settings import Settings, reset_settings_cache
from l02_domain.models import RuntimeInfo
from l03_adapters.fake import FakeAdapter
from l04_repo.repository import JOB_USAGE_PULL, get_job, job_state
from l05_service.usage_pull import LAST_SUCCESS_KEY
from l06_api.deps import SESSION_COOKIE
from l07_jobs.runner import JobRunner
from l07_jobs.usage_pull import make_pull_job
from server import create_app

FAKE_ADAPTER_ENV = "SLIPSTREAM_DATA_PLANE_ADAPTER"


class _OfflineAdapter(FakeAdapter):
    def probe_runtime(self, admin_base_url: str) -> RuntimeInfo:
        return RuntimeInfo(
            available=True,
            online=False,
            checked_at_ms=1_700_000_000_000,
            last_error="connection refused",
        )


class _OnlineAdapter(FakeAdapter):
    def probe_runtime(self, admin_base_url: str) -> RuntimeInfo:
        return RuntimeInfo(
            available=True,
            online=True,
            synchronized=True,
            checked_at_ms=1_700_000_000_000,
        )


@pytest.fixture()
def pull_client(engine_and_sessionmaker, monkeypatch):
    _, factory = engine_and_sessionmaker
    monkeypatch.setenv(FAKE_ADAPTER_ENV, "fake")
    monkeypatch.setenv("SLIPSTREAM_JOBS_ENABLED", "0")
    reset_settings_cache()
    app = create_app(session_factory=factory, init_tables=False, jobs=False)
    admin_id = make_admin(factory, username="pull-owner")
    token = new_session_token(factory, admin_id)
    with TestClient(app) as client:
        client.cookies.set(SESSION_COOKIE, token)
        yield client, factory
    reset_settings_cache()


def test_manual_pull_returns_count_and_last_success_time(pull_client) -> None:
    client, factory = pull_client
    expected = len(FakeAdapter().usage(None).events)

    response = client.post("/api/v1/usage/pull")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["added"] == expected
    assert body["skipped"] is False
    assert body["reason"] == ""
    assert body["pulled_at_ms"] > 0
    assert body["pulled_at"].endswith("Z")
    assert body["last_success_at_ms"] == body["pulled_at_ms"]
    assert body["last_success_at"].endswith("Z")

    with factory() as session:
        assert job_state(session, JOB_USAGE_PULL)[LAST_SUCCESS_KEY] == body["pulled_at_ms"]

    status = client.get("/api/v1/system-status").json()
    assert status["usage_pull"]["last_success_at_ms"] == body["last_success_at_ms"]
    assert status["usage_pull"]["interval_seconds"] == 10.0
    # Eight periodic jobs register today: usage_pull, cooldown_rerender and
    # usage_cleanup share one interval; the rest are daily.
    assert {job["job"] for job in status["jobs"]} == {
        "usage_pull",
        "cooldown_rerender",
        "usage_cleanup",
        "reconcile",
        "log_cleanup",
        "models_dev_sync",
        "fx_sync",
        "daily_status_check",
    }
    assert next(job for job in status["jobs"] if job["job"] == "usage_pull")["label"] == "日志回流"


def test_manual_pull_skips_quietly_while_the_gateway_is_offline(pull_client, monkeypatch) -> None:
    client, factory = pull_client
    monkeypatch.setattr("l06_api.routers_usage.make_adapter", lambda settings: _OfflineAdapter())

    response = client.post("/api/v1/usage/pull")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["added"] == 0
    assert body["skipped"] is True
    assert "离线" in body["reason"]
    assert body["last_success_at_ms"] == 0

    again = client.post("/api/v1/usage/pull")
    assert again.status_code == 200
    assert again.json()["added"] == 0

    with factory() as session:
        state = job_state(session, JOB_USAGE_PULL)
        assert state["offline"] is True
        row = get_job(session, JOB_USAGE_PULL, create=False)
        assert row.last_status == "skipped"
        assert row.last_run_at_ms > 0


async def test_scheduled_offline_pull_records_one_skip_and_logs_recovery(
    engine_and_sessionmaker, monkeypatch, caplog
) -> None:
    _, factory = engine_and_sessionmaker
    monkeypatch.setattr("l07_jobs.usage_pull.make_adapter", lambda settings: _OfflineAdapter())
    runner = JobRunner(session_factory=factory)
    runner.register("usage_pull", make_pull_job(factory, Settings()), 60.0)

    caplog.set_level(logging.INFO, logger="slipstream.usage_pull")
    skipped = await runner.run_job("usage_pull")
    assert skipped["ok"] is True
    assert skipped["skipped"] is True
    assert "离线" in skipped["summary"]
    with factory() as session:
        row = get_job(session, JOB_USAGE_PULL, create=False)
        assert row.last_status == "skipped"
        import json

        runs = json.loads(row.recent_runs_json)
        assert len(runs) == 1
        assert runs[0]["skipped"] is True
        assert job_state(session, JOB_USAGE_PULL)["offline"] is True

    monkeypatch.setattr("l07_jobs.usage_pull.make_adapter", lambda settings: _OnlineAdapter())
    recovered = await runner.run_job("usage_pull")
    assert recovered["ok"] is True
    assert recovered["skipped"] is False
    assert "恢复" in caplog.text
    with factory() as session:
        row = get_job(session, JOB_USAGE_PULL, create=False)
        assert row.last_status == "ok"
        assert not job_state(session, JOB_USAGE_PULL).get("offline")
