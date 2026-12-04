"""Ticket 40 (W2 甲-1): the attempt chain only counts real upstream calls.

AG 1.7 marks the category of every client-scope span with the fixed attribute
`agentgateway.outbound.kind` (E19 evidence: "Primary" with subtype "Llm").
Guardrail callbacks and the internal `/response` round-trip are client-scope
spans too, so a chain built from "every client span" overstates the attempts.

Only Primary spans whose path is a real upstream call are attempts; each step
keeps its own access point (upstream_ref), request upstream model, status code
and duration. A chain whose correlation key is empty is never written.
"""

from __future__ import annotations

from tests.conftest import seed_channel
from tests.otlp_builder import (
    BASE_NS,
    ROOT_SPAN_ID,
    TRACE_ID,
    attempt_root_span,
    export,
    upstream_call_span,
)

from l02_domain.models import RequestAttempt
from l03_adapters.agentgateway.otel import decode_trace_export
from l03_adapters.agentgateway.telemetry import decode_attempts
from l04_repo.orm import RequestAttemptORM
from l05_service.attempts import record_attempts

_MS = 1_000_000


def _start(offset_ms: int) -> int:
    return BASE_NS + offset_ms * _MS


def _attempts(*spans: bytes) -> tuple[RequestAttempt, ...]:
    return decode_attempts(decode_trace_export(export(*spans)))


def test_only_primary_upstream_calls_become_attempts() -> None:
    attempts = _attempts(
        attempt_root_span(retry_attempt=3),
        upstream_call_span(
            "aa" * 8, path="/up-a/v1/chat/completions", status=200, start_ns=_start(1)
        ),
        # Guardrail callback: a client span, but not an upstream model call.
        upstream_call_span(
            "bb" * 8,
            path="/guardrail/check",
            outbound_kind="Guardrail",
            start_ns=_start(2),
        ),
        # Internal response round-trip reuses the Primary kind with a /response path.
        upstream_call_span("cc" * 8, path="/response", start_ns=_start(3)),
        upstream_call_span(
            "dd" * 8, path="/up-b/v1/chat/completions", status=502, start_ns=_start(4)
        ),
    )

    assert [attempt.attempt_no for attempt in attempts] == [1, 2]
    assert [attempt.status_code for attempt in attempts] == [200, 502]
    assert [attempt.upstream_ref for attempt in attempts] == [
        "/up-a/v1/chat/completions",
        "/up-b/v1/chat/completions",
    ]


def test_client_span_without_the_category_marker_is_not_an_attempt() -> None:
    attempts = _attempts(
        attempt_root_span(),
        upstream_call_span("aa" * 8, path="/unknown/chat/completions", outbound_kind=None),
    )
    assert attempts == ()


def test_each_attempt_keeps_its_own_access_point_model_status_and_duration() -> None:
    attempts = _attempts(
        attempt_root_span(request_model="public-model", response_model="answer-model"),
        upstream_call_span(
            "aa" * 8,
            path="/up-a/v1/chat/completions",
            request_model="up-a-request",
            status=504,
            error_type="504",
            start_ns=_start(10),
            duration_ms=7,
        ),
        # No per-span model: AG 1.8 fills it from the access log later; the
        # root's final model must never be copied onto an individual try.
        upstream_call_span(
            "bb" * 8, path="/up-b/v1/chat/completions", start_ns=_start(20), duration_ms=3
        ),
    )

    first, second = attempts
    assert first.upstream_ref == "/up-a/v1/chat/completions"
    assert first.model == "up-a-request"
    assert first.status_code == 504
    assert first.error_type == "504"
    assert first.duration_ms == 7
    assert first.started_at_ms == BASE_NS // _MS + 10
    assert first.outcome == "error"
    assert first.correlation_key == f"{TRACE_ID}:{ROOT_SPAN_ID}"

    assert second.upstream_ref == "/up-b/v1/chat/completions"
    # Neither the root request model nor the routed response name ("answer-model")
    # is a per-attempt fact; AG 1.8's access log supplies it during ingestion.
    assert second.model == ""
    assert second.status_code == 200
    assert second.duration_ms == 3
    assert second.outcome == "ok"


def test_root_response_name_is_never_used_as_the_attempt_model() -> None:
    attempts = _attempts(
        attempt_root_span(request_model="", response_model="answer-only"),
        upstream_call_span("aa" * 8, path="/up-a/v1/chat/completions"),
    )
    assert [attempt.model for attempt in attempts] == [""]


def test_one_trace_with_two_server_roots_keeps_two_chains() -> None:
    """W3C lets a client reuse a trace id for a whole session.

    The opencode client did: 661 gateway requests shared 89 traces, one trace
    carrying 77 requests. Grouping by trace id merged them into a single chain
    and the console reported retries that never happened; the root span id keeps
    one chain per HTTP request.
    """
    second_root = "ee" * 8
    attempts = _attempts(
        attempt_root_span(),
        attempt_root_span(span_id=second_root),
        upstream_call_span("aa" * 8, path="/up-a/v1/chat/completions", status=200),
        upstream_call_span(
            "bb" * 8,
            path="/up-b/v1/chat/completions",
            status=502,
            parent_span_id=second_root,
        ),
    )

    assert [(a.correlation_key, a.attempt_no, a.status_code) for a in attempts] == [
        (f"{TRACE_ID}:{ROOT_SPAN_ID}", 1, 200),
        (f"{TRACE_ID}:{second_root}", 1, 502),
    ]


def test_attempts_without_a_correlation_key_are_not_written(engine_and_sessionmaker) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    with factory() as session:
        written = record_attempts(
            session,
            [
                RequestAttempt(
                    correlation_key="",
                    attempt_no=1,
                    upstream_ref="ups_test",
                    model="glm-5.3",
                    status_code=200,
                    duration_ms=2,
                    outcome="ok",
                    adapter_id="agentgateway",
                )
            ],
        )
        session.commit()
        assert session.query(RequestAttemptORM).count() == 0
    assert written == 0
