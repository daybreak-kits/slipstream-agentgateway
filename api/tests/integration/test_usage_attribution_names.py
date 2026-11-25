"""Ticket 40 (W2 甲-1): usage attribution by public name and request upstream name.

Acceptance of the ticket:

* the public model is the client's public name (`requested_model`), never the
  model sent upstream;
* the upstream model row is located by request upstream model + access point and
  must be unique - an unresolved pair stays blank instead of taking the first
  same-named row;
* cost and charge are priced by the request upstream model row; a model the
  upstream answered with (the response name) is a recorded fact only.

The seeded channel already separates the names: public "flagship", upstream
model "glm-5.3". The decoy upstream model row named like the response model
proves that pricing does not drift to the reply name.
"""

from __future__ import annotations

from tests.conftest import seed_channel

from l02_domain.models import UsageEvent
from l04_repo.orm import (
    GatewayUsageEventORM,
    PublicModelORM,
    UpstreamModelORM,
    UpstreamORM,
)
from l05_service import usage_ingest

NOW = 1_800_000_000_000
SECOND_UPSTREAM_ID = "ups_second"
SECOND_MODEL_ROW_ID = "umdl_second"
REPLY_MODEL_ROW_ID = "umdl_reply"
REPLY_MODEL_NAME = "glm-reply-5.3"


def _seed_two_upstreams(engine_and_sessionmaker) -> tuple[object, dict]:
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    with factory() as session:
        session.add(
            UpstreamORM(
                id=SECOND_UPSTREAM_ID,
                name="testv-02",
                base_url="https://second.example/v1",
                api_style="openai_chat",
                created_at_ms=NOW,
            )
        )
        session.add(
            UpstreamModelORM(
                id=SECOND_MODEL_ROW_ID,
                upstream_id=SECOND_UPSTREAM_ID,
                name="glm-5.3",
                model_type="chat",
                created_at_ms=NOW,
                cost_input_per_1m_micro=5_000_000,
                cost_output_per_1m_micro=20_000_000,
                markup_bp=15_000,
            )
        )
        # Decoy: a real row bearing the response name, with absurd prices. A naive
        # implementation pricing `upstream_model` would land on it.
        session.add(
            UpstreamModelORM(
                id=REPLY_MODEL_ROW_ID,
                upstream_id=seed["upstream_id"],
                name=REPLY_MODEL_NAME,
                model_type="chat",
                created_at_ms=NOW,
                cost_input_per_1m_micro=900_000_000,
                cost_output_per_1m_micro=900_000_000,
                markup_bp=10_000,
            )
        )
        first = session.get(UpstreamModelORM, seed["upstream_model_id"])
        first.cost_input_per_1m_micro = 2_500_000
        first.cost_output_per_1m_micro = 10_000_000
        first.markup_bp = 12_000
        # A second public model that must never swallow an unknown public name.
        session.add(PublicModelORM(id="pmdl_other", name="other-model", created_at_ms=NOW))
        session.commit()
    return factory, seed


def _event(event_id: str, seed: dict, **overrides) -> UsageEvent:
    facts = {
        "event_id": event_id,
        "started_at_ms": NOW,
        "http_status": 200,
        "requested_model": "flagship",
        "public_model": "flagship",
        "request_upstream_model": "glm-5.3",
        "upstream_model": REPLY_MODEL_NAME,
        "provider": f"{seed['upstream_id']}#1",
        "api_key_id": seed["key_id"],
        "input_tokens": 1000,
        "output_tokens": 2000,
        "total_tokens": 3000,
    }
    facts.update(overrides)
    return UsageEvent(**facts)


def test_public_and_upstream_attribution_use_their_own_names(engine_and_sessionmaker) -> None:
    factory, seed = _seed_two_upstreams(engine_and_sessionmaker)
    events = [_event("evt_named", seed)]
    with factory() as session:
        assert usage_ingest.ingest_usage_events(session, events) == 1
        usage_ingest.process_billing(session)
        session.commit()
        row = session.get(GatewayUsageEventORM, "evt_named")

    assert row.public_model_id == seed["public_id"]
    assert row.public_model == "flagship"
    assert row.upstream_model_id == seed["upstream_model_id"]
    assert row.request_upstream_model == "glm-5.3"
    # The reply name stays a recorded fact and never drives attribution/price.
    assert row.upstream_model == REPLY_MODEL_NAME
    assert row.upstream_name == f"{seed['upstream_id']}#1"
    # 1000 x 2.5 + 2000 x 10 = 22_500 micro from the REQUEST model row.
    assert row.cost_status == "ok"
    assert row.cost_amount_micro == 22_500
    # 22_500 x 1.2 = 27_000 micro charge.
    assert row.charge_status == "ok"
    assert row.charge_amount_micro == 27_000
    assert row.charge_user_id == seed["user_id"]


def test_same_model_name_on_two_upstreams_attributes_by_access_point(
    engine_and_sessionmaker,
) -> None:
    factory, seed = _seed_two_upstreams(engine_and_sessionmaker)
    events = [
        _event("evt_first_upstream", seed),
        _event(
            "evt_second_upstream",
            seed,
            provider=f"{SECOND_UPSTREAM_ID}#3",
            upstream_model="glm-5.3-reply",
        ),
    ]
    with factory() as session:
        assert usage_ingest.ingest_usage_events(session, events) == len(events)
        usage_ingest.process_billing(session)
        session.commit()
        rows = {
            row.event_id: row
            for row in session.query(GatewayUsageEventORM)
            .filter(GatewayUsageEventORM.event_id.in_([event.event_id for event in events]))
            .all()
        }

    first = rows["evt_first_upstream"]
    assert first.upstream_model_id == "umdl_test"
    assert first.cost_amount_micro == 22_500

    # Same request upstream model name, different access point: the second
    # upstream's own row prices the event (1000 x 5 + 2000 x 20 = 45_000) and the
    # charge follows its own markup (45_000 x 1.5 = 67_500).
    second = rows["evt_second_upstream"]
    assert second.upstream_model_id == SECOND_MODEL_ROW_ID
    assert second.upstream_name == f"{SECOND_UPSTREAM_ID}#3"
    assert second.cost_amount_micro == 45_000
    assert second.charge_amount_micro == 67_500
    assert second.public_model_id == seed["public_id"]


def test_unknown_public_name_stays_blank_without_a_snapshot_fallback(
    engine_and_sessionmaker,
) -> None:
    factory, seed = _seed_two_upstreams(engine_and_sessionmaker)
    events = [
        _event("evt_ghost_public", seed, requested_model="ghost-model", public_model="ghost-model")
    ]
    with factory() as session:
        assert usage_ingest.ingest_usage_events(session, events) == 1
        usage_ingest.process_billing(session)
        session.commit()
        row = session.get(GatewayUsageEventORM, "evt_ghost_public")
    assert row.requested_model == "ghost-model"
    assert row.public_model == "ghost-model"
    assert row.public_model_id is None
    # The upstream side is unaffected by the unknown public name.
    assert row.upstream_model_id == seed["upstream_model_id"]
    assert row.cost_amount_micro == 22_500


def test_unknown_upstream_pair_stays_blank_and_unpriced(engine_and_sessionmaker) -> None:
    factory, seed = _seed_two_upstreams(engine_and_sessionmaker)
    events = [
        _event("evt_ghost_model", seed, request_upstream_model="ghost-model"),
        # Only the access point is unknown: still no first-same-named-row fallback,
        # even though exactly one row bears the requested model name.
        _event("evt_display_provider", seed, provider="青岚云"),
    ]
    with factory() as session:
        assert usage_ingest.ingest_usage_events(session, events) == len(events)
        usage_ingest.process_billing(session)
        session.commit()
        rows = {
            row.event_id: row
            for row in session.query(GatewayUsageEventORM)
            .filter(GatewayUsageEventORM.event_id.in_([event.event_id for event in events]))
            .all()
        }

    for event_id in ("evt_ghost_model", "evt_display_provider"):
        row = rows[event_id]
        assert row.upstream_model_id is None, event_id
        assert row.public_model_id == seed["public_id"], event_id
        assert row.cost_status == "unpriced", event_id
        assert row.cost_amount_micro is None, event_id
        assert row.charge_status == "unpriced", event_id
        assert row.charge_amount_micro is None, event_id
    # failed attribution is not a failure: the key still owns the (unpriced) charge row.
    assert rows["evt_ghost_model"].charge_user_id == seed["user_id"]
    assert rows["evt_display_provider"].upstream_name == "青岚云"


def test_legacy_row_without_a_request_name_prices_by_the_recorded_name(
    engine_and_sessionmaker,
) -> None:
    factory, seed = _seed_two_upstreams(engine_and_sessionmaker)
    events = [
        _event(
            "evt_legacy",
            seed,
            requested_model="",
            public_model="glm-5.3",
            request_upstream_model="",
            upstream_model="glm-5.3",
        )
    ]
    with factory() as session:
        assert usage_ingest.ingest_usage_events(session, events) == 1
        usage_ingest.process_billing(session)
        session.commit()
        row = session.get(GatewayUsageEventORM, "evt_legacy")
    # Old rows predate the request-name column: the recorded upstream name is the
    # only available request fact (documented degradation, not a row fallback).
    assert row.upstream_model_id == seed["upstream_model_id"]
    assert row.cost_amount_micro == 22_500
    # The public snapshot "glm-5.3" is not a public model name and stays unattributed.
    assert row.public_model_id is None
