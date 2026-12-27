"""R22: cooldown/periodic-window reconciliation survives downtime and gaps.

The job keeps a durable signature of the effective availability state it last
confirmed. It reconciles the current expected state to the active artifact on
first start (no watermark), and on every later scan compares signatures instead
of only looking for transitions inside the last poll interval.
"""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime

import pytest
from sqlalchemy import select
from tests.conftest import seed_channel

from l01_core.errors import AppError
from l02_domain.models import RuntimeInfo
from l03_adapters.agentgateway.render import render_artifact
from l03_adapters.fake import FakeAdapter
from l03_adapters.spi import ApplyResult
from l04_repo.orm import AvailabilityRuleORM, ConfigRevisionORM
from l04_repo.repository import JOB_COOLDOWN_RERENDER, ensure_settings_row, job_state
from l05_service import rendering
from l05_service.rollout import TriggerKind, save_and_apply
from l07_jobs import cooldown_rerender
from l07_jobs.cooldown_rerender import make_rerender_job, rerender_job

SIG_KEY = "last_applied_signature"
PENDING_KEY = "pending_signature"
MODEL_NAME = "glm-5.3"  # seed_channel's upstream model name


def _at(year: int, month: int, day: int, hour: int, minute: int, second: int = 0) -> int:
    return int(datetime(year, month, day, hour, minute, second, tzinfo=UTC).timestamp() * 1000)


class _ReconAdapter(FakeAdapter):
    """Fake transport with real AG YAML render and a controllable runtime probe."""

    def __init__(self) -> None:
        super().__init__()
        self.runtime = RuntimeInfo(available=True, online=True, synchronized=True, checked_at_ms=1)
        self.probe_runtime = lambda admin_base_url: self.runtime
        self.apply_calls = 0
        self.apply_plan: list[ApplyResult] = []

    def render(self, ir):
        return render_artifact(ir, llm_port=4000)

    def apply(self, artifact):
        self.apply_calls += 1
        if self.apply_plan:
            return self.apply_plan.pop(0)
        return super().apply(artifact)


@pytest.fixture
def clock(monkeypatch):
    state = {"now": _at(2026, 6, 1, 1, 50, 0)}
    # Both the job's evaluation instant and the renderer's availability stamp
    # must describe the same wall-clock moment.
    monkeypatch.setattr(cooldown_rerender, "now_ms", lambda: state["now"])
    monkeypatch.setattr(rendering, "now_ms", lambda: state["now"])
    return state


def _setup(engine_and_sessionmaker) -> tuple[_ReconAdapter, dict]:
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    with factory() as session:
        ensure_settings_row(session).timezone = "UTC"
        session.commit()
    return _ReconAdapter(), {"factory": factory, "ids": ids}


def _add_once_rule(factory, model_id: str, expires_at_ms: int, rule_id: str = "rule_once") -> None:
    with factory() as session:
        session.add(
            AvailabilityRuleORM(
                id=rule_id,
                kind="cooldown",
                scope="upstream_model",
                scope_id=model_id,
                recurrence="once",
                expires_at_ms=expires_at_ms,
                schedule_json=None,
                note="",
                created_at_ms=0,
            )
        )
        session.commit()


def _add_daily_rule(
    factory, model_id: str, start: str, end: str, rule_id: str = "rule_daily"
) -> None:
    with factory() as session:
        session.add(
            AvailabilityRuleORM(
                id=rule_id,
                kind="cooldown",
                scope="upstream_model",
                scope_id=model_id,
                recurrence="daily",
                schedule_json=json.dumps({"windows": [{"start": start, "end": end}]}),
                note="",
                created_at_ms=0,
            )
        )
        session.commit()


def _save_initial(factory, adapter: _ReconAdapter):
    with factory() as session:
        outcome = save_and_apply(
            session,
            adapter,
            "tester",
            reason="seed-initial",
            trigger=TriggerKind.MANUAL,
        )
    assert outcome.confirmed is True and outcome.unavailable is False
    assert outcome.revision is not None
    return outcome.revision


def _state(factory) -> dict:
    with factory() as session:
        return job_state(session, JOB_COOLDOWN_RERENDER)


def _active_revisions(factory) -> list[ConfigRevisionORM]:
    with factory() as session:
        return list(
            session.scalars(
                select(ConfigRevisionORM).where(ConfigRevisionORM.status == "active")
            ).all()
        )


def _run_job(factory) -> str | None:
    return asyncio.run(rerender_job(factory, 10.0))


def test_expired_once_cooldown_during_downtime_reconciles_without_watermark(
    engine_and_sessionmaker, clock, monkeypatch
):
    adapter, ctx = _setup(engine_and_sessionmaker)
    factory, ids = ctx["factory"], ctx["ids"]
    monkeypatch.setattr(cooldown_rerender, "get_adapter", lambda: adapter)
    _add_once_rule(factory, ids["upstream_model_id"], clock["now"] + 30_000)
    initial = _save_initial(factory, adapter)
    assert initial.status == "active" and initial.trigger == "manual"
    assert adapter.apply_calls == 1
    assert MODEL_NAME not in adapter._current.content, "cooldown must exclude the model"
    # Long outage: the one-shot expired minutes ago; both since and now are inactive.
    clock["now"] += 300_000
    assert _state(factory) == {}, "fresh job row has no persisted watermark"

    revision = _run_job(factory)

    assert revision is not None, "first start must reconcile stale active artifact"
    assert adapter.apply_calls == 2
    assert MODEL_NAME in adapter._current.content
    active = _active_revisions(factory)
    assert len(active) == 1
    assert active[0].id == revision and active[0].trigger == "auto"
    assert active[0].reason == "cooldown-expiry" and active[0].operator == "job"
    assert active[0].artifact == adapter._current.content
    state = _state(factory)
    assert isinstance(state.get(SIG_KEY), str) and state[SIG_KEY]
    assert state.get("last_reconciled_at_ms") == clock["now"]

    # Same effective state on the next scheduled poll: no repeated apply/revision.
    assert _run_job(factory) is None
    assert adapter.apply_calls == 2
    assert len(_active_revisions(factory)) == 1


def test_periodic_window_opened_during_downtime_while_now_inside_window(
    engine_and_sessionmaker, clock, monkeypatch
):
    adapter, ctx = _setup(engine_and_sessionmaker)
    factory, ids = ctx["factory"], ctx["ids"]
    monkeypatch.setattr(cooldown_rerender, "get_adapter", lambda: adapter)
    _add_daily_rule(factory, ids["upstream_model_id"], "02:00", "04:00")
    assert clock["now"] == _at(2026, 6, 1, 1, 50, 0)
    initial = _save_initial(factory, adapter)
    assert MODEL_NAME in adapter._current.content
    assert adapter.apply_calls == 1
    # First successful scan before the window: baseline is the inactive state.
    assert _run_job(factory) is None
    assert adapter.apply_calls == 1
    untouched = _active_revisions(factory)
    assert [row.id for row in untouched] == [initial.id]
    assert untouched[0].trigger == "manual", "bootstrap no-op must not create an auto revision"
    baseline = _state(factory)[SIG_KEY]
    assert isinstance(baseline, str) and baseline

    # Downtime spans the 02:00 opening; at 02:10 both old since and now are active.
    clock["now"] = _at(2026, 6, 1, 2, 10, 0)
    job = make_rerender_job(factory, 10.0)
    revision = asyncio.run(job())
    assert revision is not None
    assert adapter.apply_calls == 2
    assert MODEL_NAME not in adapter._current.content
    active = _active_revisions(factory)
    assert len(active) == 1 and active[0].trigger == "auto"
    assert active[0].id == revision and active[0].artifact == adapter._current.content
    inside_state = _state(factory)
    assert inside_state[SIG_KEY] != baseline

    # Still inside the same window two minutes later: no repeated apply.
    clock["now"] = _at(2026, 6, 1, 2, 12, 0)
    assert _run_job(factory) is None
    assert adapter.apply_calls == 2
    assert _state(factory)[SIG_KEY] == inside_state[SIG_KEY]

    # Window closes during the next long gap: one restore apply, then quiet polls.
    clock["now"] = _at(2026, 6, 1, 4, 5, 0)
    restored = _run_job(factory)
    assert restored is not None and restored != revision
    assert adapter.apply_calls == 3
    assert MODEL_NAME in adapter._current.content
    assert _state(factory)[SIG_KEY] == baseline
    assert _run_job(factory) is None
    assert adapter.apply_calls == 3


def test_window_that_opens_and_closes_between_polls_returns_to_applied_state_without_apply(
    engine_and_sessionmaker, clock, monkeypatch
):
    adapter, ctx = _setup(engine_and_sessionmaker)
    factory, ids = ctx["factory"], ctx["ids"]
    monkeypatch.setattr(cooldown_rerender, "get_adapter", lambda: adapter)
    # A short 02:00-02:01 window is entirely inside a 10-minute scheduling gap.
    _add_daily_rule(factory, ids["upstream_model_id"], "02:00", "02:01")
    initial = _save_initial(factory, adapter)
    assert _run_job(factory) is None
    assert [row.id for row in _active_revisions(factory)] == [initial.id]
    baseline = _state(factory)[SIG_KEY]
    applies = adapter.apply_calls
    active_id = _active_revisions(factory)[0].id

    clock["now"] = _at(2026, 6, 1, 2, 2, 0)  # window already closed
    assert _run_job(factory) is None
    assert adapter.apply_calls == applies
    assert _active_revisions(factory)[0].id == active_id
    assert MODEL_NAME in adapter._current.content
    assert _state(factory)[SIG_KEY] == baseline


def test_operator_save_then_expiry_during_gap_is_not_masked_by_old_baseline(
    engine_and_sessionmaker, clock, monkeypatch
):
    """A persisted signature from before an operator save is not a valid claim
    about the newer active artifact, even when the signature later returns to
    the same inactive state before the job ever scanned the active window."""
    adapter, ctx = _setup(engine_and_sessionmaker)
    factory, ids = ctx["factory"], ctx["ids"]
    monkeypatch.setattr(cooldown_rerender, "get_adapter", lambda: adapter)
    initial = _save_initial(factory, adapter)
    assert _run_job(factory) is None  # baseline: inactive, active=initial manual
    baseline = _state(factory)[SIG_KEY]
    stored_revision = _state(factory)["last_reconciled_revision_id"]
    assert stored_revision == initial.id
    assert adapter.apply_calls == 1

    # Operator sets a one-shot cooldown and the route immediately applies it.
    _add_once_rule(factory, ids["upstream_model_id"], clock["now"] + 30_000)
    with factory() as session:
        manual = save_and_apply(
            session, adapter, "operator", reason="model-cooldown", trigger=TriggerKind.MANUAL
        )
    assert manual.revision is not None and manual.revision.id != initial.id
    assert adapter.apply_calls == 2
    assert MODEL_NAME not in adapter._current.content

    # Process is down until after expiry: effective signature is back to the
    # old inactive baseline, but active still holds the operator's cooling build.
    clock["now"] += 120_000
    assert _state(factory)[SIG_KEY] == baseline
    revision = _run_job(factory)
    assert revision is not None
    assert revision != manual.revision.id
    assert adapter.apply_calls == 3, (
        "changed active artifact must be reconciled, not trusted by signature alone"
    )
    assert MODEL_NAME in adapter._current.content
    active = _active_revisions(factory)
    assert len(active) == 1 and active[0].id == revision and active[0].trigger == "auto"
    assert _state(factory)["last_reconciled_revision_id"] == revision
    assert _run_job(factory) is None
    assert adapter.apply_calls == 3


def test_unconfirmed_unavailable_outcome_keeps_watermark_and_next_poll_forces_retry(
    engine_and_sessionmaker, clock, monkeypatch
):
    adapter, ctx = _setup(engine_and_sessionmaker)
    factory, ids = ctx["factory"], ctx["ids"]
    monkeypatch.setattr(cooldown_rerender, "get_adapter", lambda: adapter)
    _add_once_rule(factory, ids["upstream_model_id"], clock["now"] + 30_000)
    _save_initial(factory, adapter)
    assert _run_job(factory) is None  # record the applied active signature
    applied = _state(factory)[SIG_KEY]
    assert isinstance(applied, str)
    assert adapter.apply_calls == 1

    clock["now"] += 120_000
    adapter.runtime = RuntimeInfo.unavailable()  # admin off: write cannot be confirmed
    first = _run_job(factory)
    assert first is None, "unconfirmed apply must not report a confirmed revision"
    assert adapter.apply_calls == 2
    assert MODEL_NAME in adapter._current.content
    unconfirmed = _state(factory)
    assert unconfirmed[SIG_KEY] == applied, "watermark advances only on confirmation/no-op"
    assert isinstance(unconfirmed.get(PENDING_KEY), str) and unconfirmed[PENDING_KEY]

    # Gateway admin returns. Even though the active artifact already equals the
    # desired content, pending work forces a real apply/confirmation (A15 rule).
    adapter.runtime = RuntimeInfo(available=True, online=True, synchronized=True, checked_at_ms=2)
    assert _run_job(factory) is None  # retried apply, content already equal: no new version
    assert adapter.apply_calls == 3, "pending retry must use force=True, not AUTO skip"
    final_state = _state(factory)
    assert final_state[SIG_KEY] != applied
    assert PENDING_KEY not in final_state
    assert len(_active_revisions(factory)) == 1
    assert _run_job(factory) is None
    assert adapter.apply_calls == 3


def test_failed_apply_keeps_old_watermark_and_retries_next_poll(
    engine_and_sessionmaker, clock, monkeypatch
):
    adapter, ctx = _setup(engine_and_sessionmaker)
    factory, ids = ctx["factory"], ctx["ids"]
    monkeypatch.setattr(cooldown_rerender, "get_adapter", lambda: adapter)
    _add_once_rule(factory, ids["upstream_model_id"], clock["now"] + 30_000)
    _save_initial(factory, adapter)
    assert _run_job(factory) is None
    applied = _state(factory)[SIG_KEY]
    assert isinstance(applied, str)

    clock["now"] += 120_000
    adapter.apply_plan.append(ApplyResult(ok=False, message="gate rejected transiently"))
    with pytest.raises(AppError) as raised:
        _run_job(factory)
    assert "gate rejected transiently" in raised.value.message
    assert adapter.apply_calls == 2
    assert _state(factory)[SIG_KEY] == applied, "failure must not advance watermark"
    assert MODEL_NAME not in adapter._current.content

    revision = _run_job(factory)
    assert revision is not None
    assert adapter.apply_calls == 3
    assert MODEL_NAME in adapter._current.content
    assert _state(factory)[SIG_KEY] != applied
    assert PENDING_KEY not in _state(factory)
    assert _run_job(factory) is None
    assert adapter.apply_calls == 3
