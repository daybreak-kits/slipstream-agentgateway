"""Ticket 40 (W2 甲-1): the AG request log carries three distinct model facts.

The adapter must keep them apart instead of collapsing them into one name:

* `agw.ai.original_model` - the client's public model name (requested_model);
* `gen_ai.request_model` - the model requested from the upstream (the pricing and
  attribution dimension, `request_upstream_model`);
* `gen_ai.response_model` - the model the upstream answered with (a fact only).

Rows written before the W2 adapter change only have the wire request/response
columns; those degrade to the recorded request name (no invented names).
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


def _fetch_one(row: dict):
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    try:
        conn.executescript(_AG_SCHEMA)
        columns = ", ".join(row)
        placeholders = ", ".join("?" for _ in row)
        conn.execute(
            f"INSERT INTO request_logs ({columns}) VALUES ({placeholders})",
            tuple(row.values()),
        )
        return fetch_events(conn, None).events[0]
    finally:
        conn.close()


def _row(**overrides) -> dict:
    row = {
        "id": "evt_wire",
        "started_at": "2026-11-19T16:33:34.791243+00:00",
        "http_status": 200,
        "gen_ai_provider_name": "ups_one#1",
        "gen_ai_request_model": "up-request-v2",
        "gen_ai_response_model": "up-reply-v2",
    }
    row.update(overrides)
    return row


def test_public_name_and_upstream_names_are_decoded_from_their_own_facts() -> None:
    event = _fetch_one(
        _row(
            attributes_json=json.dumps({"agw.ai.original_model": "public-flagship"}),
            gen_ai_request_model="glm-request-5.3",
            gen_ai_response_model="glm-reply-5.3",
        )
    )

    # The public model is the client name, never the model heading upstream.
    assert event.requested_model == "public-flagship"
    assert event.public_model == "public-flagship"
    # Pricing/attribution read the request upstream model; the response name is a
    # separate fact stored in the legacy upstream_model column.
    assert event.request_upstream_model == "glm-request-5.3"
    assert event.upstream_model == "glm-reply-5.3"
    assert event.provider == "ups_one#1"


def test_protocol_provider_name_is_not_an_access_point() -> None:
    # AG 1.7 writes the provider config name (the protocol implementation, e.g.
    # "openai") into gen_ai_provider_name, never the rendered access point
    # ("<upstream_id>#<seq>"). The event's provider fact is the access point, so
    # a protocol name must not be recorded there; the attempt chain supplies it
    # at ingestion, and the raw payload keeps the wire value.
    event = _fetch_one(_row(gen_ai_provider_name="openai"))
    assert event.provider == ""


def test_response_name_never_becomes_the_request_upstream_model() -> None:
    event = _fetch_one(
        _row(
            gen_ai_request_model="glm-request-5.3",
            gen_ai_response_model="some-other-reply",
        )
    )
    assert event.request_upstream_model == "glm-request-5.3"
    assert event.upstream_model == "some-other-reply"


def test_failed_request_records_the_request_name_as_the_upstream_fact() -> None:
    # Upstream failures have no gen_ai.response_model on the wire; the plan says
    # the legacy upstream_model column then stores the requested upstream name.
    event = _fetch_one(
        _row(
            http_status=502,
            gen_ai_response_model=None,
            attributes_json=json.dumps({"agw.ai.original_model": "public-flagship"}),
        )
    )
    assert event.request_upstream_model == "up-request-v2"
    assert event.upstream_model == "up-request-v2"
    assert event.public_model == "public-flagship"


def test_legacy_row_without_the_public_attribute_keeps_the_recorded_request_name() -> None:
    # Full-form/old rows lack agw.ai.original_model: the adapter cannot invent a
    # public name, so it degrades to the recorded request model (documented
    # snapshot behaviour) and never backfills requested_model.
    event = _fetch_one(_row(attributes_json=None, gen_ai_response_model=None))
    assert event.requested_model == ""
    assert event.public_model == "up-request-v2"
    assert event.request_upstream_model == "up-request-v2"
    # A row with a response name keeps both facts distinct.
    replied = _fetch_one(_row(attributes_json=None))
    assert replied.public_model == "up-request-v2"
    assert replied.upstream_model == "up-reply-v2"
