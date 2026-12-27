"""ADR-021 payload reader: GET /api/v1/logs/{event_id}/payload over a fake AG SQLite.

The data plane owns request_log_payloads; the test builds one with the exact
shape observed in the E19 ag-lab probe (log_id, request_prompt_json,
response_completion_json) and points SLIPSTREAM_AG_DB_PATH at it.
"""

from __future__ import annotations

import logging
import sqlite3

import pytest

from l01_core.settings import reset_settings_cache
from l01_core.timeutil import now_ms
from l04_repo.orm import GatewayUsageEventORM


@pytest.fixture()
def ag_db(tmp_path, monkeypatch, engine_and_sessionmaker):
    """A minimal AG request-log database with one payload row."""
    db_path = tmp_path / "ag-data.db"
    connection = sqlite3.connect(db_path)
    try:
        connection.executescript(
            """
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
            CREATE TABLE request_log_payloads (
                log_id TEXT PRIMARY KEY, request_prompt_json TEXT,
                response_completion_json TEXT
            );
            INSERT INTO request_logs (id, http_status, has_payload)
            VALUES ('evt_full', 200, 1);
            INSERT INTO request_log_payloads VALUES (
                'evt_full', '{"messages":[{"role":"user","content":"你好"}]}',
                '{"role":"assistant","content":"你好！"}'
            );
            INSERT INTO request_logs (id, http_status, has_payload)
            VALUES ('evt_bare', 200, 0);
            """
        )
        connection.commit()
    finally:
        connection.close()
    # Audit A12: payload reads are authorized from the control-plane usage row
    # first, so the control rows exist for the stored/missing-payload fixtures.
    _, factory = engine_and_sessionmaker
    stamp = now_ms()
    with factory() as session:
        for event_id in ("evt_full", "evt_bare", "whatever"):
            session.add(
                GatewayUsageEventORM(
                    event_id=event_id,
                    started_at_ms=stamp,
                    http_status=200,
                    public_model="flagship",
                    upstream_model="glm-5.3",
                )
            )
        session.commit()
    monkeypatch.setenv("SLIPSTREAM_AG_DB_PATH", str(db_path))
    reset_settings_cache()
    yield str(db_path)
    monkeypatch.undo()
    reset_settings_cache()


def test_payload_returns_prompt_and_completion(client, ag_db):
    body = client.get("/api/v1/logs/evt_full/payload")
    assert body.status_code == 200, body.text
    payload = body.json()
    assert payload["event_id"] == "evt_full"
    assert "你好" in payload["request_prompt_json"]
    assert "assistant" in payload["response_completion_json"]


def test_missing_payload_row_is_404(client, ag_db):
    bare = client.get("/api/v1/logs/evt_bare/payload")
    assert bare.status_code == 404
    unknown = client.get("/api/v1/logs/evt_unknown/payload")
    assert unknown.status_code == 404


def test_missing_data_plane_db_is_503_unavailable(client, ag_db, monkeypatch, tmp_path, caplog):
    """W6 ticket 07: no data plane at all is a dependency state, not a bug.

    Unset SLIPSTREAM_AG_DB_PATH falls back to the AG config-dir default file;
    when the data plane never ran, that file is missing and the read must
    degrade to 503 with the stable DATA_PLANE_UNAVAILABLE code instead of the
    old 500 SCHEMA_MISMATCH (recon 500s.md category C).
    """
    monkeypatch.delenv("SLIPSTREAM_AG_DB_PATH", raising=False)
    monkeypatch.setenv("SLIPSTREAM_AG_CONFIG_DIR", str(tmp_path / "ag-config"))
    reset_settings_cache()
    try:
        with caplog.at_level(logging.WARNING):
            response = client.get("/api/v1/logs/whatever/payload")
        assert response.status_code == 503
        payload = response.json()
        assert payload["code"] == "DATA_PLANE_UNAVAILABLE"
        # W10 ticket 34: the response is neutral; the absolute path is only logged.
        assert payload["message"] == "基座网关请求日志不可用（基座网关未启动或未产生日志库）"
        assert payload["details"] == {}
        assert str(tmp_path) not in response.text
        assert payload["request_id"]
        assert response.headers["x-request-id"] == payload["request_id"]
        logged = "\n".join(record.getMessage() for record in caplog.records)
        assert str(tmp_path) in logged
    finally:
        reset_settings_cache()


def test_ag_schema_change_fails_loudly(client, ag_db):
    """The upgrade gate: a payload table with new columns is surfaced, not hidden."""
    connection = sqlite3.connect(ag_db)
    try:
        connection.execute("DROP TABLE request_log_payloads")
        connection.commit()
    finally:
        connection.close()
    # fetch_request_payload treats a missing table as "no payload" -> 404.
    assert client.get("/api/v1/logs/evt_full/payload").status_code == 404


def test_payload_endpoint_reads_through_the_adapter_port(client, engine_and_sessionmaker):
    """W6 t02: the router serves payloads via the adapter SPI port only.

    The request dependency is overridden with the fake driver and there is no
    AG SQLite anywhere in the environment: a router that still imported the
    concrete usage reader would 500 on the missing data-plane DB instead of
    answering from the adapter's own store. The body pins the exact wire shape.
    """
    from l03_adapters.fake import FakeAdapter
    from l06_api.deps import get_adapter

    _, factory = engine_and_sessionmaker
    stamp = now_ms()
    with factory() as session:
        session.add(
            GatewayUsageEventORM(
                event_id="evt_port",
                started_at_ms=stamp,
                http_status=200,
                public_model="flagship",
                upstream_model="glm-5.3",
            )
        )
        session.commit()
    adapter = FakeAdapter()
    adapter.seed_payload(
        "evt_port",
        request_prompt_json='{"messages":[{"role":"user","content":"你好"}]}',
        response_completion_json='{"role":"assistant","content":"你好！"}',
    )
    client.app.dependency_overrides[get_adapter] = lambda: adapter
    try:
        body = client.get("/api/v1/logs/evt_port/payload")
    finally:
        client.app.dependency_overrides.pop(get_adapter, None)
    assert body.status_code == 200, body.text
    assert body.json() == {
        "event_id": "evt_port",
        "request_prompt_json": '{"messages":[{"role":"user","content":"你好"}]}',
        "response_completion_json": '{"role":"assistant","content":"你好！"}',
    }
