"""Ticket 15: billing attribution strips the ADR-026 provider "#seq" suffix.

The renderer expands every upstream key row into its own AG provider, so a real
usage row's gen_ai_provider_name is "{upstream_id}#{seq}" - never the bare
upstream id. The billing resolver used to compare that raw string against the
upstream id, which never matched: two upstreams exposing the same model name
both attributed to whichever row came first in the table (the ledger
degenerated to the first same-named upstream).
"""

from __future__ import annotations

from dataclasses import replace

from tests.conftest import seed_channel

from l02_domain.models import RequestAttempt, UsageEvent
from l04_repo.orm import GatewayUsageEventORM, UpstreamModelORM, UpstreamORM
from l05_service import usage_ingest
from l05_service.attempts import record_attempts

NOW = 1_800_000_000_000
SECOND_UPSTREAM_ID = "ups_second"
SECOND_MODEL_ROW_ID = "umdl_second"


def _second_upstream_sharing_the_model_name(factory, seed: dict) -> None:
    """Second upstream, same upstream-model name, its own (more expensive) price row."""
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
        first = session.get(UpstreamModelORM, seed["upstream_model_id"])
        first.cost_input_per_1m_micro = 2_500_000
        first.cost_output_per_1m_micro = 10_000_000
        first.markup_bp = 12_000
        session.commit()


def _event(event_id: str, seed: dict, provider: str) -> UsageEvent:
    return UsageEvent(
        event_id=event_id,
        started_at_ms=NOW,
        http_status=200,
        public_model="flagship",
        upstream_model="glm-5.3",
        provider=provider,
        api_key_id=seed["key_id"],
        input_tokens=1000,
        output_tokens=2000,
        total_tokens=3000,
    )


def _billed_costs(engine_and_sessionmaker) -> dict[str, GatewayUsageEventORM]:
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _second_upstream_sharing_the_model_name(factory, seed)
    events = [
        _event("evt_first_key", seed, f"{seed['upstream_id']}#1"),
        _event("evt_second_key", seed, f"{SECOND_UPSTREAM_ID}#3"),
        _event("evt_second_no_suffix", seed, SECOND_UPSTREAM_ID),
        _event("evt_unknown_provider", seed, "青岚云"),
    ]
    with factory() as session:
        assert usage_ingest.ingest_usage_events(session, events) == len(events)
        usage_ingest.process_billing(session)
        session.commit()
        return {row.event_id: row for row in session.query(GatewayUsageEventORM).all()}


def test_key_expanded_provider_selects_its_own_upstream_model_row(
    engine_and_sessionmaker,
) -> None:
    costs = _billed_costs(engine_and_sessionmaker)

    # 1000 x 2.5 + 2000 x 10 = 22_500 micro (the first channel's row) vs
    # 1000 x 5 + 2000 x 20 = 45_000 micro (the second's): the amount proves
    # which model row priced the event.
    first = costs["evt_first_key"]
    assert first.upstream_model_id == "umdl_test"
    assert first.cost_amount_micro == 22_500

    second = costs["evt_second_key"]
    assert second.upstream_model_id == SECOND_MODEL_ROW_ID
    assert second.cost_amount_micro == 45_000

    # Backward compatibility: a pre-ADR-026 row carried the bare upstream id.
    legacy = costs["evt_second_no_suffix"]
    assert legacy.upstream_model_id == SECOND_MODEL_ROW_ID
    assert legacy.cost_amount_micro == 45_000


def test_unmatched_provider_stays_blank_without_a_row_fallback(
    engine_and_sessionmaker,
) -> None:
    """W10 ticket 40 removes the v1 approximation: a display-name/unrelated
    provider no longer falls back to the first same-named row. The pair
    (request upstream model, access point) has no match, so attribution stays
    blank and the event stays unpriced instead of guessing a price row."""
    fallback = _billed_costs(engine_and_sessionmaker)["evt_unknown_provider"]
    assert fallback.upstream_model_id is None
    assert fallback.cost_status == "unpriced"
    assert fallback.cost_amount_micro is None


def _record_attempt(
    factory,
    *,
    correlation_key: str,
    upstream_ref: str,
    attempt_no: int = 1,
    status_code: int = 200,
) -> None:
    with factory() as session:
        record_attempts(
            session,
            [
                RequestAttempt(
                    correlation_key=correlation_key,
                    attempt_no=attempt_no,
                    upstream_ref=upstream_ref,
                    model="glm-5.3",
                    status_code=status_code,
                    outcome="ok" if status_code == 200 else "error",
                    adapter_id="agentgateway",
                )
            ],
        )
        session.commit()


def _protocol_event(event_id: str, seed: dict, correlation_key: str) -> UsageEvent:
    """A real AG 1.7 row: gen_ai_provider_name carries the protocol name."""
    return replace(
        _event(event_id, seed, "openai"),
        correlation_key=correlation_key,
    )


def test_protocol_provider_is_replaced_by_the_attempt_access_point(
    engine_and_sessionmaker,
) -> None:
    """AG 1.7 writes the protocol implementation name (openai) to
    gen_ai_provider_name, not the rendered provider "<upstream_id>#<seq>". The
    access point exists only in the attempt chain joined by trace_id; ingest must
    use it, or a real row never prices (ticket 43 gate red)."""
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _second_upstream_sharing_the_model_name(factory, seed)
    _record_attempt(
        factory,
        correlation_key="trace_real",
        upstream_ref=f"{seed['upstream_id']}#1",
    )
    with factory() as session:
        assert (
            usage_ingest.ingest_usage_events(
                session, [_protocol_event("evt_real", seed, "trace_real")]
            )
            == 1
        )
        usage_ingest.process_billing(session)
        session.commit()
        row = session.get(GatewayUsageEventORM, "evt_real")

    assert row.upstream_name == f"{seed['upstream_id']}#1"
    assert row.upstream_model_id == "umdl_test"
    assert row.cost_amount_micro == 22_500


def test_last_attempt_of_the_chain_names_the_access_point(
    engine_and_sessionmaker,
) -> None:
    """A failover chain has one attempt per upstream; the last attempt is the
    one that served the request, so it names the access point that prices it."""
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _second_upstream_sharing_the_model_name(factory, seed)
    _record_attempt(
        factory,
        correlation_key="trace_failover",
        upstream_ref=f"{SECOND_UPSTREAM_ID}#3",
        attempt_no=1,
        status_code=503,
    )
    _record_attempt(
        factory,
        correlation_key="trace_failover",
        upstream_ref=f"{seed['upstream_id']}#1",
        attempt_no=2,
    )
    with factory() as session:
        assert (
            usage_ingest.ingest_usage_events(
                session, [_protocol_event("evt_failover", seed, "trace_failover")]
            )
            == 1
        )
        usage_ingest.process_billing(session)
        session.commit()
        row = session.get(GatewayUsageEventORM, "evt_failover")

    assert row.upstream_name == f"{seed['upstream_id']}#1"
    assert row.upstream_model_id == "umdl_test"
    assert row.cost_amount_micro == 22_500


def test_protocol_provider_without_a_chain_stays_blank_and_unpriced(
    engine_and_sessionmaker,
) -> None:
    """No attempt chain means no access-point fact: the protocol name must not
    masquerade as one. The event keeps its unpriced/no-fallback handling."""
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _second_upstream_sharing_the_model_name(factory, seed)
    with factory() as session:
        assert (
            usage_ingest.ingest_usage_events(
                session, [_protocol_event("evt_orphan", seed, "trace_missing")]
            )
            == 1
        )
        usage_ingest.process_billing(session)
        session.commit()
        row = session.get(GatewayUsageEventORM, "evt_orphan")

    assert row.upstream_name == ""
    assert row.upstream_model_id is None
    assert row.cost_status == "unpriced"
