"""W6 ticket 70: a model delete removes configuration now, history in the background.

The delete request used to cascade through gateway_usage_events; on the W6
baseline that is ~10 s for a model with ~100k events, so the request now only
deletes configuration rows and queues the scope. These tests pin both halves of
that split: the request leaves the history in place, the background pass removes
the events, their attachments and the attempts of the same chain, and reads keep
working while the history is still there.
"""

from __future__ import annotations

from time import perf_counter

from sqlalchemy import func, select

from conftest import make_admin
from l01_core.crypto import SecretBox
from l04_repo.orm import (
    GatewayUsageEventORM,
    LedgerEntryORM,
    RequestAttemptORM,
    UsageEventPayloadORM,
)
from l05_service import crud, usage_cleanup

NOW_MS = 1_795_000_000_000


def _count(factory, model) -> int:
    with factory() as session:
        return int(session.scalar(select(func.count()).select_from(model)) or 0)


def _seed_model(factory, *, name: str = "perf-model-1", owner_id: str) -> tuple[str, str]:
    """One upstream + model with 8 events, 2 attachments, 2 traced chains."""
    with factory() as session:
        upstream = crud.create_upstream(
            session,
            base_url="https://api.example/v1/" + name,
            api_style="openai_chat",
            api_key="sk-upstream-secret",
            secret_box=SecretBox("test-secret"),
            actor="pytest",
        )
        model = crud.create_upstream_model(
            session, upstream_id=upstream.id, name=name, model_type="chat", actor="pytest"
        )
        for index in range(8):
            key = "trace-" + name + "-" + str(index) if index < 2 else ""
            event = GatewayUsageEventORM(
                event_id="evt-" + name + "-" + str(index),
                started_at_ms=NOW_MS - index * 1000,
                completed_at_ms=NOW_MS - index * 1000 + 500,
                duration_ms=500,
                time_to_first_token_ms=120,
                http_status=200,
                requested_model=name,
                public_model_id=None,
                public_model=name,
                upstream_model_id=model.id,
                request_upstream_model=name,
                upstream_model=name,
                upstream_name=upstream.name,
                api_key_name="",
                input_tokens=10,
                output_tokens=5,
                total_tokens=15,
                correlation_key=key,
                ingested_at_ms=NOW_MS,
                billed_at_ms=NOW_MS,
                cost_status="ok",
                cost_amount_micro=10,
                cost_currency="USD",
                charge_status="ok",
                charge_amount_micro=12,
                charge_currency="USD",
                charge_user_id=owner_id,
            )
            session.add(event)
            if index < 2:
                session.add(
                    UsageEventPayloadORM(
                        event_id=event.event_id,
                        payload={"request": {"model": name}},
                        bytes=24,
                        created_at_ms=NOW_MS,
                    )
                )
                for attempt in range(2):
                    session.add(
                        RequestAttemptORM(
                            correlation_key=key,
                            attempt_no=attempt + 1,
                            upstream_ref=upstream.id,
                            model=name,
                            status_code=200,
                            error_type="",
                            error_message="",
                            started_at_ms=NOW_MS - index * 1000 + attempt * 100,
                            duration_ms=100,
                            outcome="ok",
                            adapter_id="agentgateway",
                            recorded_at_ms=NOW_MS,
                        )
                    )
        session.add(
            LedgerEntryORM(
                id="ledger-" + name,
                user_id=owner_id,
                kind="charge",
                delta_micro=-12,
                balance_after_micro=0,
                currency="USD",
                ref_type="usage_event",
                ref_id="evt-" + name + "-0",
                note="",
                created_by="pytest",
                created_at_ms=NOW_MS,
            )
        )
        session.commit()
        return upstream.id, model.id


def _events_for(factory, model_id: str) -> int:
    with factory() as session:
        return int(
            session.scalar(
                select(func.count())
                .select_from(GatewayUsageEventORM)
                .where(GatewayUsageEventORM.upstream_model_id == model_id)
            )
            or 0
        )


def test_delete_request_only_removes_configuration(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    owner = make_admin(factory, username="cleanup-owner-1")
    _, model_id = _seed_model(factory, owner_id=owner)

    started = perf_counter()
    response = client.delete("/api/v1/upstream-models/" + model_id)
    elapsed = perf_counter() - started

    assert response.status_code == 204, response.text
    # The history is the background job's problem now; the request never spends
    # its budget deleting events.
    assert _events_for(factory, model_id) == 8
    assert elapsed < 2.0
    with factory() as session:
        scopes = usage_cleanup.pending_scopes(session)
    assert [(entry["column"], entry["value"]) for entry in scopes] == [
        ("upstream_model_id", model_id)
    ]
    assert scopes[0]["label"] == "上游模型 perf-model-1"
    assert scopes[0]["cap_ms"] >= NOW_MS - 1000


def test_reads_work_while_the_history_is_still_queued(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    owner = make_admin(factory, username="cleanup-owner-2")
    _, model_id = _seed_model(factory, owner_id=owner)
    assert client.delete("/api/v1/upstream-models/" + model_id).status_code == 204

    logs = client.get("/api/v1/logs", params={"page_size": 50})
    assert logs.status_code == 200, logs.text
    items = logs.json()["items"]
    assert [row["event_id"] for row in items] == [
        "evt-perf-model-1-" + str(index) for index in range(8)
    ]
    # The model row is gone; the event's own name snapshot is what the log
    # shows - no empty cell, no dangling-id error.
    assert {row["upstream_model"] for row in items} == {"perf-model-1"}

    reports = client.get("/api/v1/reports/timeseries", params={"range": "7d"})
    assert reports.status_code == 200, reports.text


def test_background_pass_removes_events_attachments_and_chain_attempts(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    owner = make_admin(factory, username="cleanup-owner-3")
    _, model_id = _seed_model(factory, owner_id=owner)
    with factory() as session:
        crud.delete_upstream_model(session, model_id, actor="pytest")
        session.commit()

    totals = usage_cleanup.cleanup_pending(factory, batch_size=3, max_batches=10)

    assert totals["events"] == 8
    assert totals["attempts"] == 4
    assert totals["scopes_done"] == 1
    assert totals["scopes_left"] == 0
    assert _events_for(factory, model_id) == 0
    assert _count(factory, UsageEventPayloadORM) == 0
    assert _count(factory, RequestAttemptORM) == 0
    # The ledger keeps the money trail: ref_id is a plain reference, not a row.
    assert _count(factory, LedgerEntryORM) == 1
    with factory() as session:
        assert usage_cleanup.pending_scopes(session) == []

    # Idempotent: a second pass finds nothing left and stays quiet.
    again = usage_cleanup.cleanup_pending(factory, batch_size=3, max_batches=10)
    assert again["events"] == 0 and again["attempts"] == 0 and again["scopes_left"] == 0


def test_cleanup_leaves_other_models_alone(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    owner = make_admin(factory, username="cleanup-owner-4")
    _, model_id = _seed_model(factory, name="perf-model-1", owner_id=owner)
    _, other_id = _seed_model(factory, name="perf-model-2", owner_id=owner)
    with factory() as session:
        crud.delete_upstream_model(session, model_id, actor="pytest")
        session.commit()

    usage_cleanup.cleanup_pending(factory, batch_size=4, max_batches=10)

    assert _events_for(factory, model_id) == 0
    assert _events_for(factory, other_id) == 8
    assert _count(factory, RequestAttemptORM) == 4
    assert _count(factory, UsageEventPayloadORM) == 2


def test_public_model_delete_queues_its_own_scope(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    owner = make_admin(factory, username="cleanup-owner-5")
    with factory() as session:
        public = crud.create_public_model(session, name="perf-public-1", actor="pytest")
        public_id = public.id
        for index in range(3):
            session.add(
                GatewayUsageEventORM(
                    event_id="evt-public-" + str(index),
                    started_at_ms=NOW_MS - index * 1000,
                    public_model_id=public_id,
                    public_model="perf-public-1",
                    upstream_model_id=None,
                    upstream_model="",
                    upstream_name="",
                    charge_user_id=owner,
                )
            )
        session.commit()

    with factory() as session:
        crud.delete_public_model(session, public_id, actor="pytest")
        session.commit()

    with factory() as session:
        scopes = usage_cleanup.pending_scopes(session)
    assert [(entry["column"], entry["value"]) for entry in scopes] == [
        ("public_model_id", public_id)
    ]
    totals = usage_cleanup.cleanup_pending(factory, batch_size=2, max_batches=10)
    assert totals["events"] == 3
    assert _count(factory, GatewayUsageEventORM) == 0
