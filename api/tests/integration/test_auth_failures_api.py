"""W10 review-12: AG client-auth failures have a separate audit stream.

The AG request log already contains these rows (no model/key/user), and
usage-pull stores them in gateway_usage_events. They must not appear in the
ordinary usage list, and reading them requires the dedicated admin permission.
"""

from __future__ import annotations

from tests.conftest import _authenticated_client

from l01_core.timeutil import now_ms
from l04_repo.orm import GatewayUsageEventORM


def _seed_auth_failure(factory) -> str:
    now = now_ms()
    with factory() as session:
        session.add(
            GatewayUsageEventORM(
                event_id="evt_auth_failure",
                started_at_ms=now - 1000,
                completed_at_ms=now - 990,
                duration_ms=10,
                http_status=401,
                public_model="",
                upstream_name="",
                api_key_id=None,
                error="api key authentication failure: invalid credentials",
                is_auth_failure=True,
                source_addr="192.0.2.10:4567",
                http_path="/v1/chat/completions",
                http_method="POST",
                user_agent_name="curl/8.0",
                correlation_key="trace-auth",
            )
        )
        session.add(
            GatewayUsageEventORM(
                event_id="evt_normal",
                started_at_ms=now - 500,
                completed_at_ms=now - 400,
                duration_ms=100,
                http_status=200,
                public_model="pub-a",
                upstream_name="up-a",
                correlation_key="trace-normal",
            )
        )
        session.commit()
    return "evt_auth_failure"


def test_usage_log_excludes_auth_failures(client, engine_and_sessionmaker) -> None:
    _, factory = engine_and_sessionmaker
    event_id = _seed_auth_failure(factory)
    response = client.get("/api/v1/logs?page_size=25")
    assert response.status_code == 200, response.text
    ids = [item["event_id"] for item in response.json()["items"]]
    assert "evt_normal" in ids
    assert event_id not in ids


def test_auth_failures_endpoint_is_admin_only(client, engine_and_sessionmaker) -> None:
    _, factory = engine_and_sessionmaker
    event_id = _seed_auth_failure(factory)
    response = client.get("/api/v1/auth-failures?page_size=25")
    assert response.status_code == 200, response.text
    items = response.json()["items"]
    assert [item["event_id"] for item in items] == [event_id]
    assert items[0]["source_addr"] == "192.0.2.10:4567"
    assert items[0]["http_path"] == "/v1/chat/completions"
    assert items[0]["http_method"] == "POST"
    assert items[0]["user_agent_name"] == "curl/8.0"

    customer = _authenticated_client(factory, "customer")
    denied = customer.get("/api/v1/auth-failures?page_size=25")
    assert denied.status_code == 403, denied.text
