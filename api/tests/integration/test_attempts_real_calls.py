"""Ticket 40 (W2 甲-1): only real upstream calls reach the attempt chain end to end.

The adapter receiver is exercised through its ASGI app and the real attempt
sink, so the OTLP tree goes decoder -> normalized RequestAttempt -> DB -> API.
The tree mixes the real upstream calls with a guardrail callback and the
internal `/response` round-trip; only the real calls may appear in the chain,
each with its own access point, request upstream model, status code, duration
and outcome.
"""

from __future__ import annotations

from fastapi.testclient import TestClient
from sqlalchemy import select
from tests.conftest import seed_channel
from tests.otlp_builder import (
    BASE_NS,
    ROOT_SPAN_ID,
    TRACE_ID,
    attempt_root_span,
    export,
    upstream_call_span,
)

from l02_domain.models import UsageEvent
from l03_adapters.agentgateway.telemetry import create_telemetry_app
from l04_repo.orm import RequestAttemptORM
from l05_service.attempts import build_attempt_sink
from l05_service.usage_ingest import ingest_usage_events

CONTENT_TYPE = "application/x-protobuf"
#: request_logs 与 request_attempts 的 join 键：trace + 服务端根 span（ADR-028 修订）。
CHAIN_KEY = f"{TRACE_ID}:{ROOT_SPAN_ID}"
_MS = 1_000_000
EVENT_ID = "evt_real_calls"


def _mixed_export() -> bytes:
    return export(
        attempt_root_span(
            request_model="glm-5.3",
            response_model="glm-reply-5.3",
            retry_attempt=2,
        ),
        upstream_call_span(
            "aa" * 8,
            path="/up-a/v1/chat/completions",
            request_model="up-a-model",
            duration_ms=5,
            start_ns=BASE_NS + 1 * _MS,
        ),
        # Guardrail callback: client scope, but never an upstream model call.
        upstream_call_span(
            "bb" * 8,
            path="/guardrail/check",
            outbound_kind="Guardrail",
            start_ns=BASE_NS + 2 * _MS,
        ),
        # Internal response assembly: Primary kind with the /response path.
        upstream_call_span("cc" * 8, path="/response", start_ns=BASE_NS + 3 * _MS),
        upstream_call_span(
            "dd" * 8,
            path="/up-b/v1/chat/completions",
            request_model="up-b-model",
            status=503,
            error_type="503",
            duration_ms=9,
            start_ns=BASE_NS + 4 * _MS,
        ),
    )


def test_receiver_and_api_expose_only_real_upstream_calls(client, engine_and_sessionmaker) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)

    with TestClient(create_telemetry_app(build_attempt_sink(factory))) as receiver:
        response = receiver.post(
            "/v1/traces", content=_mixed_export(), headers={"content-type": CONTENT_TYPE}
        )
    assert response.status_code == 200, response.text

    with factory() as session:
        rows = session.scalars(
            select(RequestAttemptORM).order_by(RequestAttemptORM.attempt_no)
        ).all()
        assert [row.attempt_no for row in rows] == [1, 2]
        assert [row.upstream_ref for row in rows] == [
            "/up-a/v1/chat/completions",
            "/up-b/v1/chat/completions",
        ]
        assert [row.model for row in rows] == ["up-a-model", "up-b-model"]
        assert [row.status_code for row in rows] == [200, 503]
        assert [row.duration_ms for row in rows] == [5, 9]
        assert [row.started_at_ms for row in rows] == [
            1_800_000_000_001,
            1_800_000_000_004,
        ]
        assert [row.outcome for row in rows] == ["ok", "error"]
        assert {row.correlation_key for row in rows} == {CHAIN_KEY}

        ingest_usage_events(
            session,
            [
                UsageEvent(
                    event_id=EVENT_ID,
                    started_at_ms=1_800_000_000_000,
                    completed_at_ms=1_800_000_000_020,
                    duration_ms=20,
                    http_status=200,
                    public_model="flagship",
                    correlation_key=CHAIN_KEY,
                )
            ],
        )
        session.commit()

    body = client.get(f"/api/v1/logs/{EVENT_ID}/attempts").json()
    assert body["correlation_key"] == CHAIN_KEY
    assert [attempt["attempt"] for attempt in body["attempts"]] == [1, 2]
    assert [attempt["model"] for attempt in body["attempts"]] == ["up-a-model", "up-b-model"]
    assert [attempt["status_code"] for attempt in body["attempts"]] == [200, 503]
    assert [attempt["duration_ms"] for attempt in body["attempts"]] == [5, 9]
    assert [attempt["outcome"] for attempt in body["attempts"]] == ["ok", "error"]

    item = client.get("/api/v1/logs").json()["items"][0]
    assert item["attempts_count"] == 2
