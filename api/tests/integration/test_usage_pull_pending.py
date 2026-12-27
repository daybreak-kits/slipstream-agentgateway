"""A15: failed balance-line rollouts stay pending and retry on later pulls."""

from __future__ import annotations

import asyncio

import pytest
from sqlalchemy import select
from tests.conftest import seed_channel

from l01_core.crypto import AesGcmBox
from l01_core.timeutil import now_ms
from l02_domain.models import RuntimeInfo, UsageEvent
from l03_adapters.fake import FakeAdapter
from l03_adapters.spi import ApplyResult, ValidationResult
from l04_repo.orm import ConfigRevisionORM, LedgerEntryORM, UpstreamModelORM, UserORM
from l04_repo.repository import JOB_USAGE_PULL, job_state, put_job_state
from l05_service.client_keys import issue_client_key
from l05_service.rollout import RolloutOutcome, TriggerKind, save_and_apply
from l05_service.usage_pull import pull_once
from l07_jobs.usage_pull import pull_job

PENDING_KEY = "pending_balance_crossings"
ONLINE_SYNCED = RuntimeInfo(available=True, online=True, synchronized=True, checked_at_ms=1)
ONLINE_UNSYNCED = RuntimeInfo(
    available=True,
    online=True,
    synchronized=False,
    last_error="gateway still loading",
    checked_at_ms=1,
)


class _ScriptedAdapter(FakeAdapter):
    """Fake data plane with scripted apply outcomes and confirmation probes."""

    def __init__(
        self,
        *,
        outcomes: list[ApplyResult] | None = None,
        raises: int = 0,
        usage_events: tuple[UsageEvent, ...] = (),
    ) -> None:
        super().__init__(usage_events=usage_events)
        self.outcomes = list(outcomes or [])
        self.raises = raises
        self.apply_calls = 0
        self.applied_contents: list[str] = []
        self.probe_queue: list[RuntimeInfo] = []
        self.probe_calls = 0

    def apply(self, artifact):
        self.apply_calls += 1
        self.applied_contents.append(artifact.content)
        if self.raises:
            self.raises -= 1
            raise RuntimeError("injected apply exception")
        if self.outcomes:
            return self.outcomes.pop(0)
        return super().apply(artifact)

    def probe_runtime(self, admin_base_url: str) -> RuntimeInfo:
        self.probe_calls += 1
        if self.probe_queue:
            return self.probe_queue.pop(0)
        return ONLINE_SYNCED


def _add_user_key(factory, user_id: str, balance_micro: int) -> str:
    with factory() as session:
        session.add(
            UserORM(
                id=user_id,
                name=user_id,
                balance_micro=balance_micro,
                created_at_ms=now_ms(),
            )
        )
        session.flush()
        issued = issue_client_key(
            session, user_id=user_id, box=AesGcmBox("test-secret"), name=user_id
        )
        session.commit()
        return issued.key_id


def _set_input_price(factory, micro_per_1m: int) -> None:
    with factory() as session:
        model = session.get(UpstreamModelORM, "umdl_test")
        assert model is not None
        model.cost_input_per_1m_micro = micro_per_1m
        model.cost_output_per_1m_micro = 0
        session.commit()


def _usage(event_id: str, *, key_id: str, upstream_id: str, tokens: int = 1000) -> UsageEvent:
    return UsageEvent(
        event_id=event_id,
        started_at_ms=now_ms(),
        http_status=200,
        requested_model="flagship",
        public_model="flagship",
        upstream_model="glm-5.3",
        provider=upstream_id,
        api_key_id=key_id,
        input_tokens=tokens,
        total_tokens=tokens,
    )


def _pending(factory):
    with factory() as session:
        return job_state(session, JOB_USAGE_PULL).get(PENDING_KEY)


def _seed_pending(factory, *, suspended=(), resumed=()) -> None:
    with factory() as session:
        state = job_state(session, JOB_USAGE_PULL)
        state[PENDING_KEY] = {
            "suspended": list(suspended),
            "resumed": list(resumed),
        }
        put_job_state(session, JOB_USAGE_PULL, state)
        session.commit()


def _served(adapter: _ScriptedAdapter) -> str:
    assert adapter._current is not None
    return adapter._current.content


def _ledger_count(factory, user_id: str) -> int:
    with factory() as session:
        return len(
            session.scalars(select(LedgerEntryORM).where(LedgerEntryORM.user_id == user_id)).all()
        )


@pytest.mark.parametrize("failure", ["ok_false", "raised", "rejected"])
def test_apply_failure_keeps_pending_and_retries_without_new_events(
    engine_and_sessionmaker, failure
) -> None:
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_input_price(factory, 10_000_000)  # 1000 tokens -> 12_000 charge
    key_a = _add_user_key(factory, "usr_a", 12_000)
    event = _usage("evt_a", key_id=key_a, upstream_id=seed["upstream_id"])
    if failure == "ok_false":
        adapter = _ScriptedAdapter(
            usage_events=(event,),
            outcomes=[ApplyResult(ok=False, message="injected apply failure")],
        )
    elif failure == "raised":
        adapter = _ScriptedAdapter(usage_events=(event,), raises=1)
    else:
        adapter = _ScriptedAdapter(
            usage_events=(event,),
            outcomes=[
                ApplyResult(
                    ok=False,
                    rejected=True,
                    message="gateway rejected config",
                    errors=("bad field",),
                    validation_note="rejected by validator",
                )
            ],
        )

    with factory() as session:
        assert pull_once(session, adapter) == 1
        session.commit()
    assert _ledger_count(factory, "usr_a") == 1
    assert _pending(factory) == {"suspended": ["usr_a"], "resumed": []}
    assert adapter.apply_calls == 1
    assert key_a not in adapter.applied_contents[-1]
    assert adapter._current is None

    # No new events and no new crossing: the persisted pending set still retries.
    with factory() as session:
        assert pull_once(session, adapter) == 0
        session.commit()
    assert adapter.apply_calls == 2
    served = _served(adapter)
    assert key_a not in served
    assert _pending(factory) is None
    assert _ledger_count(factory, "usr_a") == 1, "retry must not bill the event twice"
    with factory() as session:
        assert session.get(UserORM, "usr_a").balance_micro == 0
        revisions = list(session.scalars(select(ConfigRevisionORM)).all())
        assert any(row.status == "active" and row.trigger == "auto" for row in revisions)
        assert all(row.trigger == "auto" for row in revisions if row.status == "active")

    # A quiet pull after the confirmed rollout must not re-apply forever.
    with factory() as session:
        assert pull_once(session, adapter) == 0
        session.commit()
    assert adapter.apply_calls == 2
    assert _pending(factory) is None


def test_pending_retry_merges_new_crossings_and_keeps_union_until_confirmed(
    engine_and_sessionmaker,
) -> None:
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_input_price(factory, 10_000_000)
    key_a = _add_user_key(factory, "usr_a", 12_000)
    key_b = _add_user_key(factory, "usr_b", 20_000)
    evt_a = _usage("evt_a", key_id=key_a, upstream_id=seed["upstream_id"])
    evt_b = _usage("evt_b", key_id=key_b, upstream_id=seed["upstream_id"])
    adapter = _ScriptedAdapter(
        usage_events=(evt_a,),
        outcomes=[
            ApplyResult(ok=False, message="first failure"),
            ApplyResult(ok=False, message="second failure"),
        ],
    )

    with factory() as session:
        assert pull_once(session, adapter) == 1
        session.commit()
    assert _pending(factory) == {"suspended": ["usr_a"], "resumed": []}

    # Next round has a new crossing (usr_b) while usr_a is still pending.
    adapter._usage_events = (evt_a, evt_b)
    with factory() as session:
        assert pull_once(session, adapter) == 1
        session.commit()
    assert adapter.apply_calls == 2
    assert key_b not in adapter.applied_contents[-1]
    assert key_a not in adapter.applied_contents[-1]
    assert _pending(factory) == {"suspended": ["usr_a", "usr_b"], "resumed": []}

    # Third round has no new crossing; the union retries and clears on confirm.
    with factory() as session:
        assert pull_once(session, adapter) == 0
        session.commit()
    assert adapter.apply_calls == 3
    served = _served(adapter)
    assert key_a not in served and key_b not in served
    assert _pending(factory) is None
    assert _ledger_count(factory, "usr_a") == 1
    assert _ledger_count(factory, "usr_b") == 1


def test_unavailable_confirmation_keeps_pending_and_forces_reapply_next_pull(
    engine_and_sessionmaker,
) -> None:
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_input_price(factory, 10_000_000)
    key_a = _add_user_key(factory, "usr_a", 12_000)
    event = _usage("evt_a", key_id=key_a, upstream_id=seed["upstream_id"])
    adapter = _ScriptedAdapter(usage_events=(event,))
    # Establish an active revision before the crossing.
    with factory() as session:
        initial = save_and_apply(session, adapter, "tester", reason="initial")
        assert initial.revision is not None and initial.confirmed is True
    initial_applies = adapter.apply_calls

    # The billing apply writes successfully, archives an auto revision, but the
    # management interface is unavailable so it is not confirmed.
    adapter.probe_queue = [RuntimeInfo.unavailable()]
    with factory() as session:
        assert pull_once(session, adapter) == 1
        session.commit()
    assert adapter.apply_calls == initial_applies + 1
    assert _pending(factory) == {"suspended": ["usr_a"], "resumed": []}
    assert key_a not in _served(adapter)
    with factory() as session:
        active = [
            row
            for row in session.scalars(select(ConfigRevisionORM)).all()
            if row.status == "active"
        ]
        assert len(active) == 1 and active[0].trigger == "auto"

    # No new events: pending forces a real apply + confirmation despite the
    # rendered content being identical to the active revision.
    with factory() as session:
        assert pull_once(session, adapter) == 0
        session.commit()
    assert adapter.apply_calls == initial_applies + 2
    assert _pending(factory) is None
    assert key_a not in _served(adapter)
    assert adapter.probe_calls >= 2

    with factory() as session:
        assert pull_once(session, adapter) == 0
        session.commit()
    assert adapter.apply_calls == initial_applies + 2


def test_unconfirmed_timeout_keeps_pending_and_retries_next_pull(
    engine_and_sessionmaker, monkeypatch
) -> None:
    monkeypatch.setattr("l05_service.runtime_status.CONFIRM_DEADLINE_S", 0.01)
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_input_price(factory, 10_000_000)
    key_a = _add_user_key(factory, "usr_a", 12_000)
    event = _usage("evt_a", key_id=key_a, upstream_id=seed["upstream_id"])
    adapter = _ScriptedAdapter(usage_events=(event,))
    with factory() as session:
        initial = save_and_apply(session, adapter, "tester", reason="initial")
        assert initial.revision is not None and initial.confirmed is True
    initial_applies = adapter.apply_calls
    assert key_a in _served(adapter)

    adapter.probe_queue = [ONLINE_UNSYNCED] * 20
    with factory() as session:
        assert pull_once(session, adapter) == 1
        session.commit()
    assert adapter.apply_calls == initial_applies + 1
    assert _pending(factory) == {"suspended": ["usr_a"], "resumed": []}
    # The unconfirmed candidate was rolled back to the old active artifact.
    assert key_a in _served(adapter)
    with factory() as session:
        active = [
            row
            for row in session.scalars(select(ConfigRevisionORM)).all()
            if row.status == "active"
        ]
        assert [row.id for row in active] == [initial.revision.id]

    adapter.probe_queue = []
    with factory() as session:
        assert pull_once(session, adapter) == 0
        session.commit()
    assert adapter.apply_calls == initial_applies + 2
    assert key_a not in _served(adapter)
    assert _pending(factory) is None
    assert _ledger_count(factory, "usr_a") == 1


def test_confirmed_but_unavailable_outcome_never_clears_pending(
    engine_and_sessionmaker,
    monkeypatch,
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _seed_pending(factory, suspended=("usr_a",))
    adapter = _ScriptedAdapter()
    calls: list[dict] = []

    def fake_save(*args, **kwargs):
        calls.append(kwargs)
        return RolloutOutcome(revision=None, confirmed=True, unavailable=True, detail="no probe")

    monkeypatch.setattr("l05_service.usage_pull.save_and_apply", fake_save)
    with factory() as session:
        assert pull_once(session, adapter) == 0
        session.commit()
    assert len(calls) == 1
    assert calls[0]["trigger"] == TriggerKind.AUTO
    assert calls[0]["force"] is True
    assert calls[0]["on_failure"] == "keep-booked"
    assert calls[0]["reason"] == "balance-suspend"
    assert _pending(factory) == {"suspended": ["usr_a"], "resumed": []}


def test_pending_resume_is_retried_symmetrically_and_restores_key(
    engine_and_sessionmaker,
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    key_b = _add_user_key(factory, "usr_b", 20_000)
    adapter = _ScriptedAdapter(outcomes=[ApplyResult(ok=False, message="resume apply failed")])
    _seed_pending(factory, resumed=("usr_b",))

    with factory() as session:
        assert pull_once(session, adapter) == 0
        session.commit()
    assert adapter.apply_calls == 1
    assert key_b in adapter.applied_contents[-1]
    assert _pending(factory) == {"suspended": [], "resumed": ["usr_b"]}
    assert adapter._current is None

    with factory() as session:
        assert pull_once(session, adapter) == 0
        session.commit()
    assert adapter.apply_calls == 2
    assert key_b in _served(adapter)
    assert _pending(factory) is None
    with factory() as session:
        latest = [
            row
            for row in session.scalars(select(ConfigRevisionORM)).all()
            if row.status == "active"
        ]
        assert len(latest) == 1 and latest[0].trigger == "auto"


def test_pull_job_commits_pending_after_failed_rollout_and_clears_after_retry(
    engine_and_sessionmaker,
) -> None:
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_input_price(factory, 10_000_000)
    key_a = _add_user_key(factory, "usr_a", 12_000)
    event = _usage("evt_a", key_id=key_a, upstream_id=seed["upstream_id"])
    adapter = _ScriptedAdapter(
        usage_events=(event,),
        outcomes=[ApplyResult(ok=False, message="job apply failure")],
    )
    # pull_quietly probes once before pull_once; queued probes feed those checks.
    adapter.probe_queue = [ONLINE_SYNCED, ONLINE_SYNCED]
    assert asyncio.run(pull_job(factory, adapter)) == 1
    assert _pending(factory) == {"suspended": ["usr_a"], "resumed": []}
    assert adapter.apply_calls == 1

    adapter.probe_queue = [ONLINE_SYNCED, ONLINE_SYNCED]
    assert asyncio.run(pull_job(factory, adapter)) == 0
    assert _pending(factory) is None
    assert adapter.apply_calls == 2
    assert key_a not in _served(adapter)
    assert _ledger_count(factory, "usr_a") == 1


def test_pre_apply_validation_error_keeps_pending_and_retries_next_pull(
    engine_and_sessionmaker,
) -> None:
    class _RejectValidationOnce(_ScriptedAdapter):
        def __init__(self, **kwargs) -> None:
            super().__init__(**kwargs)
            self.invalid = True

        def validate(self, ir):
            if self.invalid:
                self.invalid = False
                return ValidationResult(ok=False, errors=("injected adapter validation error",))
            return super().validate(ir)

    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_input_price(factory, 10_000_000)
    key_a = _add_user_key(factory, "usr_a", 12_000)
    event = _usage("evt_a", key_id=key_a, upstream_id=seed["upstream_id"])
    adapter = _RejectValidationOnce(usage_events=(event,))

    # save_and_apply re-raises pre-apply validation errors even with
    # keep-booked; pull_once must still keep the committed charge and pending.
    with factory() as session:
        assert pull_once(session, adapter) == 1
        session.commit()
    assert adapter.apply_calls == 0
    assert _ledger_count(factory, "usr_a") == 1
    assert _pending(factory) == {"suspended": ["usr_a"], "resumed": []}

    with factory() as session:
        assert pull_once(session, adapter) == 0
        session.commit()
    assert adapter.apply_calls == 1
    assert key_a not in _served(adapter)
    assert _pending(factory) is None
    assert _ledger_count(factory, "usr_a") == 1


def test_forced_retry_still_applies_and_records_failure_when_content_unchanged(
    engine_and_sessionmaker,
) -> None:
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _set_input_price(factory, 10_000_000)
    key_a = _add_user_key(factory, "usr_a", 12_000)
    event = _usage("evt_a", key_id=key_a, upstream_id=seed["upstream_id"])
    adapter = _ScriptedAdapter(usage_events=(event,))
    with factory() as session:
        initial = save_and_apply(session, adapter, "tester", reason="initial")
        assert initial.revision is not None and initial.confirmed is True

    # First billing apply archives the new auto artifact but is unavailable.
    adapter.probe_queue = [RuntimeInfo.unavailable()]
    with factory() as session:
        assert pull_once(session, adapter) == 1
        session.commit()
    active_id = None
    with factory() as session:
        active = [
            row
            for row in session.scalars(select(ConfigRevisionORM)).all()
            if row.status == "active"
        ]
        assert len(active) == 1 and active[0].trigger == "auto"
        active_id = active[0].id
    assert _pending(factory) == {"suspended": ["usr_a"], "resumed": []}
    applies_after_unavailable = adapter.apply_calls

    # The forced retry still calls adapter.apply and records a real failure
    # instead of taking the unchanged AUTO skip.
    adapter.outcomes = [ApplyResult(ok=False, message="forced retry gate failure")]
    with factory() as session:
        assert pull_once(session, adapter) == 0
        session.commit()
    assert adapter.apply_calls == applies_after_unavailable + 1
    assert _pending(factory) == {"suspended": ["usr_a"], "resumed": []}
    with factory() as session:
        rows = list(session.scalars(select(ConfigRevisionORM)).all())
        assert any(row.status == "failed" and row.trigger == "auto" for row in rows)
        active = [row for row in rows if row.status == "active"]
        assert [row.id for row in active] == [active_id]

    with factory() as session:
        assert pull_once(session, adapter) == 0
        session.commit()
    assert adapter.apply_calls == applies_after_unavailable + 2
    assert _pending(factory) is None
    assert key_a not in _served(adapter)
