"""Usage fact normalization lives in the adapter (W6 ticket 05, ADR-029).

The AG request log stores client-facing facts in wire columns and wire
attributes (attributes_json); only the adapter may decode them. The system
consumes one neutral UsageEvent: requested model, streaming verdict, error
text, payload flag and the correlation key. Malformed or old rows degrade to
neutral defaults — the system API never re-parses raw attributes.
"""

from __future__ import annotations

import json
import sqlite3

from l03_adapters.agentgateway.usage import fetch_events

_AG_SCHEMA = """
CREATE TABLE request_logs (
    id TEXT PRIMARY KEY, started_at TEXT, completed_at TEXT,
    duration_ms INTEGER, trace_id TEXT, span_id TEXT,
    http_status INTEGER, error TEXT, gen_ai_operation_name TEXT,
    gen_ai_provider_name TEXT, gen_ai_request_model TEXT,
    gen_ai_response_model TEXT, input_tokens INTEGER,
    output_tokens INTEGER, total_tokens INTEGER, cost REAL,
    agentgateway_user TEXT, agentgateway_group TEXT,
    user_agent_name TEXT, has_payload INTEGER, attributes_json TEXT,
    cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER,
    reasoning_tokens INTEGER, time_to_first_token_ms INTEGER,
    time_per_output_token_ms INTEGER
);
"""


def _conn_with(*rows: dict) -> sqlite3.Connection:
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    try:
        conn.executescript(_AG_SCHEMA)
        for row in rows:
            columns = ", ".join(row)
            placeholders = ", ".join("?" for _ in row)
            conn.execute(
                f"INSERT INTO request_logs ({columns}) VALUES ({placeholders})",
                tuple(row.values()),
            )
        return conn
    except BaseException:
        conn.close()
        raise


def _fetch_one(row: dict):
    conn = _conn_with(row)
    try:
        return fetch_events(conn, None).events[0]
    finally:
        conn.close()


def test_usage_reader_keys_the_chain_by_trace_and_root_span() -> None:
    event = _fetch_one(
        {
            "id": "evt_1",
            "started_at": "2026-11-19T16:33:34.791243+00:00",
            "trace_id": "12379ecdbe383b2adf77ac4b61fa6898",
            "span_id": "3614b578e3f41fbb",
            "http_status": 200,
        }
    )
    # Trace ids repeat across requests (W3C session traces), so the per-request
    # root span id is part of the join key; wire column names stay adapter-internal.
    assert event.correlation_key == "12379ecdbe383b2adf77ac4b61fa6898:3614b578e3f41fbb"
    assert '"trace_id": "12379ecdbe383b2adf77ac4b61fa6898"' in event.raw_json


def test_usage_reader_falls_back_to_the_trace_id_without_a_span_id() -> None:
    event = _fetch_one(
        {
            "id": "evt_1b",
            "started_at": "2026-11-19T16:33:34.791243+00:00",
            "trace_id": "12379ecdbe383b2adf77ac4b61fa6898",
            "http_status": 200,
        }
    )
    assert event.correlation_key == "12379ecdbe383b2adf77ac4b61fa6898"


def test_usage_reader_decodes_requested_model_from_wire_attributes() -> None:
    attrs = {"agw.ai.original_model": "pub-a", "gen_ai.request.stream": True}
    event = _fetch_one(
        {
            "id": "evt_2",
            "started_at": "2026-11-19T16:33:34.791243+00:00",
            "http_status": 200,
            "gen_ai_request_model": "up-a",
            "attributes_json": json.dumps(attrs),
        }
    )
    assert event.requested_model == "pub-a"
    # W10 ticket 40: the public model is the client name itself; the model sent
    # upstream is the pricing dimension, and the response name is a separate fact.
    assert event.public_model == "pub-a"
    assert event.request_upstream_model == "up-a"
    # No response model on this row: the legacy answer-name column keeps the
    # requested name (the documented degradation for unanswered/failed rows).
    assert event.upstream_model == "up-a"


def test_usage_reader_decodes_ag18_access_log_attempt_facts() -> None:
    attrs = {
        "attempt_models": ["sensenova-6.8-flash", "stepfun-ai/step-5-preview"],
        "attempt_status": ["429", "200"],
        "attempt_targets": ["token.sensenova.cn:443", "integrate.api.nvidia.com:443"],
        "attempt_errors": ["upstream call failed: rate limited", ""],
    }
    event = _fetch_one(
        {
            "id": "evt_facts",
            "started_at": "2026-11-19T16:33:34.791243+00:00",
            "http_status": 200,
            "attributes_json": json.dumps(attrs),
        }
    )
    assert [
        (fact.model, fact.status_code, fact.target, fact.error) for fact in event.attempt_facts
    ] == [
        (
            "sensenova-6.8-flash",
            429,
            "token.sensenova.cn:443",
            "upstream call failed: rate limited",
        ),
        ("stepfun-ai/step-5-preview", 200, "integrate.api.nvidia.com:443", ""),
    ]


def test_usage_reader_tolerates_partial_or_malformed_attempt_arrays() -> None:
    event = _fetch_one(
        {
            "id": "evt_facts_partial",
            "started_at": "2026-11-19T16:33:34.791243+00:00",
            "http_status": 200,
            "attributes_json": json.dumps(
                {"attempt_models": ["only-model"], "attempt_status": "not-an-array"}
            ),
        }
    )
    assert [(fact.model, fact.status_code) for fact in event.attempt_facts] == [
        ("only-model", None)
    ]


def test_usage_reader_decodes_stream_flag_from_wire_attributes() -> None:
    event = _fetch_one(
        {
            "id": "evt_3",
            "started_at": "2026-11-19T16:33:34.791243+00:00",
            "http_status": 200,
            "attributes_json": json.dumps({"gen_ai.request.stream": True}),
        }
    )
    assert event.is_stream is True


def test_usage_reader_leaves_stream_unverdicted_without_an_explicit_signal() -> None:
    # Mixed-form rows without any stream attribute: the system falls back to its
    # own TTFT rule, so the adapter must NOT invent a verdict here.
    event = _fetch_one(
        {
            "id": "evt_4",
            "started_at": "2026-11-19T16:33:34.791243+00:00",
            "http_status": 200,
            "time_to_first_token_ms": 400,
        }
    )
    assert event.is_stream is None


def test_usage_reader_normalizes_error_and_payload_flag() -> None:
    event = _fetch_one(
        {
            "id": "evt_5",
            "started_at": "2026-11-19T16:33:34.791243+00:00",
            "http_status": 429,
            "error": "upstream rate limited",
            "has_payload": 1,
        }
    )
    assert event.error == "upstream rate limited"
    assert event.has_payload is True


def test_usage_reader_degrades_malformed_wire_attributes_to_neutral_defaults() -> None:
    stamp = "2026-11-19T16:33:34.791243+00:00"
    broken = [
        # attributes_json that is not JSON at all
        {"id": "evt_bad", "started_at": stamp, "attributes_json": "{not json"},
        # attributes_json that parses to a non-object
        {"id": "evt_arr", "started_at": stamp, "attributes_json": "[1, 2]"},
        # requested model value that is not a string
        {
            "id": "evt_num",
            "started_at": stamp,
            "attributes_json": json.dumps({"agw.ai.original_model": 7}),
        },
        # old full-form row: no attributes content at all
        {"id": "evt_old", "started_at": stamp},
    ]
    for row in broken:
        event = _fetch_one(row)
        assert event.requested_model == "", row["id"]
        assert event.is_stream is None, row["id"]
        assert event.error == "", row["id"]
        assert event.has_payload is False, row["id"]


def test_usage_reader_marks_client_auth_failure_without_usage_facts() -> None:
    attrs = {
        "src.addr": "192.0.2.10:4567",
        "http.path": "/v1/chat/completions",
        "http.method": "POST",
    }
    event = _fetch_one(
        {
            "id": "evt_auth",
            "started_at": "2026-11-29T03:24:01.311942+00:00",
            "http_status": 401,
            "error": "api key authentication failure: invalid credentials",
            "user_agent_name": "curl/8.0",
            "attributes_json": json.dumps(attrs),
        }
    )
    assert event.is_auth_failure is True
    assert event.source_addr == "192.0.2.10:4567"
    assert event.http_path == "/v1/chat/completions"
    assert event.http_method == "POST"
    assert event.user_agent_name == "curl/8.0"
    assert event.api_key_id is None


def test_usage_reader_reads_the_calling_key_from_pinned_attributes() -> None:
    # Pinned 1.8 no longer fills the wire column: the calling key id rides in the
    # access-log attribute agw.api_key.name. Without this fallback every
    # post-upgrade event lost its identity and its charge lost its owner.
    event = _fetch_one(
        {
            "id": "evt_key_attr",
            "started_at": "2026-12-05T02:17:20+00:00",
            "http_status": 200,
            "attributes_json": json.dumps(
                {
                    "agw.api_key.name": "keyc61b88bd5222467c9065940bb349d255",
                    "agw.ai.original_model": "qbasis",
                }
            ),
        }
    )
    assert event.api_key_id == "keyc61b88bd5222467c9065940bb349d255"
    assert event.is_auth_failure is False


def test_usage_reader_prefers_the_wire_column_over_the_attribute() -> None:
    event = _fetch_one(
        {
            "id": "evt_key_both",
            "started_at": "2026-12-05T02:17:20+00:00",
            "http_status": 200,
            "agentgateway_user": "key-from-column",
            "attributes_json": json.dumps({"agw.api_key.name": "key-from-attribute"}),
        }
    )
    assert event.api_key_id == "key-from-column"


def test_usage_reader_does_not_mark_an_upstream_401_as_client_auth_failure() -> None:
    event = _fetch_one(
        {
            "id": "evt_upstream_401",
            "started_at": "2026-11-29T03:24:01.311942+00:00",
            "http_status": 401,
            "error": "Unauthorized",
            "agentgateway_user": "keyed-user",
            "gen_ai_request_model": "up-a",
        }
    )
    assert event.is_auth_failure is False


def test_usage_reader_excludes_model_catalog_calls_but_keeps_real_outcomes() -> None:
    stamp = "2026-12-31T13:54:39.431273+00:00"

    def catalog(event_id: str, **extra: object) -> dict:
        row = {
            "id": event_id,
            "started_at": stamp,
            "http_status": 200,
            "gen_ai_operation_name": "model_discovery",
            "attributes_json": json.dumps(
                {
                    "http.method": "GET",
                    "http.path": "/v1/models",
                    "agw.api_key.name": "key-from-catalog-request",
                }
            ),
        }
        row.update(extra)
        return row

    conn = _conn_with(
        {
            "id": "infer_ok",
            "started_at": "2026-12-31T13:54:38Z",
            "http_status": 200,
            "gen_ai_operation_name": "chat",
            "gen_ai_request_model": "deepseek-flash",
            "input_tokens": 9,
            "attributes_json": json.dumps({"agw.ai.original_model": "public-chat"}),
        },
        catalog("discover_explicit"),
        catalog(
            "discover_legacy",
            gen_ai_operation_name=None,
            attributes_json=json.dumps(
                {
                    "http.method": "GET",
                    "http.path": "/v1/models/",
                    "agw.api_key.name": "key-from-catalog-request",
                }
            ),
        ),
        catalog(
            "probe_without_key",
            http_status=401,
            gen_ai_operation_name=None,
            error="api key authentication failure: no API Key found",
            attributes_json=json.dumps({"http.method": "GET", "http.path": "/v1/models"}),
        ),
        {
            "id": "infer_failed",
            "started_at": "2026-12-31T13:54:40Z",
            "http_status": 503,
            "gen_ai_operation_name": "chat",
            "gen_ai_request_model": "deepseek-flash",
            "error": "upstream unavailable",
        },
        catalog("discover_trailing", started_at="2026-12-31T13:54:41Z"),
    )
    try:
        page = fetch_events(conn, None)
    finally:
        conn.close()
    assert [event.event_id for event in page.events] == [
        "infer_ok",
        "probe_without_key",
        "infer_failed",
    ]
    kept = {event.event_id: event for event in page.events}
    assert kept["infer_ok"].requested_model == "public-chat"
    assert kept["infer_ok"].input_tokens == 9
    assert kept["probe_without_key"].is_auth_failure is True
    assert kept["infer_failed"].http_status == 503
    assert kept["infer_failed"].error == "upstream unavailable"
    # The trailing discovery row was not emitted, but it is still the cursor
    # anchor so the next pull moves past it instead of reading it forever.
    assert page.next_cursor is not None
    assert page.next_cursor.value == "2026-12-31T13:54:41Z|discover_trailing"


def test_usage_cursor_advances_when_a_whole_page_is_model_discovery() -> None:
    first = "2026-12-31T13:54:39.392482+00:00"
    second = "2026-12-31T13:54:39.431273+00:00"
    row = {
        "http_status": 200,
        "gen_ai_operation_name": "model_discovery",
        "attributes_json": json.dumps({"http.method": "GET", "http.path": "/v1/models"}),
    }
    conn = _conn_with({"id": "catalog_1", "started_at": first, **row})
    try:
        page = fetch_events(conn, None)
        assert page.events == ()
        assert page.next_cursor is not None
        assert page.next_cursor.value == f"{first}|catalog_1"

        conn.execute(
            "INSERT INTO request_logs (id, started_at, http_status, gen_ai_operation_name, "
            "attributes_json) VALUES (?, ?, ?, ?, ?)",
            ("catalog_2", second, 200, "model_discovery", row["attributes_json"]),
        )
        skipped = fetch_events(conn, page.next_cursor)
        assert skipped.events == ()
        assert skipped.next_cursor is not None
        assert skipped.next_cursor.value == f"{second}|catalog_2"

        conn.execute(
            "INSERT INTO request_logs (id, started_at, http_status, gen_ai_operation_name, "
            "gen_ai_request_model, input_tokens) VALUES (?, ?, ?, ?, ?, ?)",
            ("infer_next", "2026-12-31T13:55:01Z", 200, "chat", "deepseek-flash", 12),
        )
        page = fetch_events(conn, skipped.next_cursor)
        assert [event.event_id for event in page.events] == ["infer_next"]
    finally:
        conn.close()
