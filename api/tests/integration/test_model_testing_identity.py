"""W10 ticket 45 (ADR-036): model tests and Playground use the operator's key.

The hidden Playground account is gone. Both surfaces relay with the operator's
own first active connection key, so the data plane attributes usage, cost and
the ledger to the person who clicked. No key and a balance at or below 0.01 USD
are clear 409s raised before any data-plane request is sent.
"""

from __future__ import annotations

from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from tests.conftest import give_funded_key, make_admin, new_session_token, seed_channel

from l02_domain.models import UsageEvent
from l03_adapters.fake import FakeAdapter
from l04_repo.orm import (
    ApiKeyORM,
    GatewayUsageEventORM,
    JobORM,
    LedgerEntryORM,
    UpstreamModelORM,
    UserORM,
)
from l05_service import auto_public, model_test, usage_ingest
from l05_service.suspension import SUSPEND_THRESHOLD_MICRO
from l06_api import routers_ops
from l06_api.app import create_app
from l06_api.deps import SESSION_COOKIE, get_adapter

STREAM_BODY = {"model": "flagship", "messages": [{"role": "user", "content": "hi"}]}


# ---------------------------------------------------------------- helpers


def _app_client(factory) -> TestClient:
    """Real app on the injected sessionmaker (jobs off: the test owns the writes)."""
    return TestClient(create_app(session_factory=factory, init_tables=False))


def _login(
    factory,
    client: TestClient,
    *,
    balance_micro: int = 50_000_000,
    name: str = "",
) -> tuple[str, dict]:
    """Create one admin, fund it, issue its first key and log the client in."""
    user_id = make_admin(factory, username="t45-" + uuid4().hex[:8])
    key = give_funded_key(factory, user_id, balance_micro=balance_micro, name=name)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return user_id, key


def _add_key(factory, user_id: str, *, name: str = "") -> dict:
    """Issue one more key for an already funded operator (no extra top-up)."""
    return give_funded_key(factory, user_id, balance_micro=0, name=name)


def _no_hidden_account(session) -> None:
    assert session.query(UserORM).filter_by(name="playground").count() == 0
    assert session.get(JobORM, "playground_identity") is None


# ---------------------------------------------------------------- data-plane stubs


class _StubAsyncResponse:
    status_code = 200
    headers = {"content-type": "text/event-stream"}

    async def aiter_text(self):
        yield 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'
        yield "data: [DONE]\n\n"

    async def aread(self) -> bytes:
        return b""

    async def aclose(self) -> None:
        return None


class _StubAsyncClient:
    """Stand-in for httpx.AsyncClient: records the relayed request, returns SSE."""

    relayed: list[dict] = []

    def __init__(self, *args, **kwargs) -> None:
        pass

    def build_request(self, method, url, json=None, headers=None):
        type(self).relayed.append({"method": method, "url": url, "json": json, "headers": headers})
        return {"method": method, "url": url}

    async def send(self, request, stream=False):
        return _StubAsyncResponse()

    async def aclose(self) -> None:
        return None


@pytest.fixture()
def relay_spy(monkeypatch) -> list[dict]:
    """Capture every relayed Playground request instead of dialing a data plane."""
    _StubAsyncClient.relayed = []
    monkeypatch.setattr(routers_ops.httpx, "AsyncClient", _StubAsyncClient)
    return _StubAsyncClient.relayed


class _SyncPlane:
    """Stand-in for the model test's sync httpx.Client."""

    def __init__(self, responses: list[httpx.Response]) -> None:
        self.responses = list(responses)
        self.requests: list[dict] = []

    def __call__(self, *args, **kwargs):
        plane = self

        class Client:
            def __init__(self, *a, **kw) -> None:
                pass

            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def post(self, url, json=None, headers=None):
                plane.requests.append({"url": url, "json": json, "headers": headers})
                return plane.responses.pop(0)

        return Client()


def _public_name(session, upstream_model_id: str) -> str:
    model = session.get(UpstreamModelORM, upstream_model_id)
    return auto_public.ensure_auto_public_model(session, model).name


# ---------------------------------------------------------------- startup / apply


def test_startup_does_not_create_the_hidden_playground_account(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _app_client(factory)  # create_app runs the startup seed

    with factory() as session:
        _no_hidden_account(session)
        assert session.query(ApiKeyORM).count() == 0


# ---------------------------------------------------------------- playground


def test_playground_without_a_key_is_a_clear_conflict_and_sends_nothing(
    engine_and_sessionmaker, relay_spy
):
    _, factory = engine_and_sessionmaker
    client = _app_client(factory)
    user_id = make_admin(factory, username="t45-no-key")
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))

    response = client.post("/api/v1/playground/stream", json=STREAM_BODY)

    assert response.status_code == 409, response.text
    body = response.json()
    assert body["code"] == "CONFLICT"
    assert body["message"] == "必须先创建密钥才能测试"
    assert body["details"]["reason"] == "no_active_key"
    assert relay_spy == []


def test_playground_insufficient_balance_is_a_clear_conflict_and_sends_nothing(
    engine_and_sessionmaker, relay_spy
):
    _, factory = engine_and_sessionmaker
    client = _app_client(factory)
    user_id, key = _login(factory, client, balance_micro=SUSPEND_THRESHOLD_MICRO)

    response = client.post("/api/v1/playground/stream", json=STREAM_BODY)

    assert response.status_code == 409, response.text
    body = response.json()
    assert body["code"] == "CONFLICT"
    assert body["message"] == "余额不足"
    assert body["details"] == {
        "reason": "insufficient_balance",
        "user_id": user_id,
        "balance_micro": SUSPEND_THRESHOLD_MICRO,
        "min_balance_micro": SUSPEND_THRESHOLD_MICRO,
    }
    assert relay_spy == []
    with factory() as session:
        assert session.get(ApiKeyORM, key["key_id"]).status == "active"


def test_playground_relays_with_the_operators_own_first_key(engine_and_sessionmaker, relay_spy):
    _, factory = engine_and_sessionmaker
    client = _app_client(factory)
    user_id, key = _login(factory, client)
    with factory() as session:
        users_before = session.query(UserORM).count()
        keys_before = session.query(ApiKeyORM).count()

    response = client.post("/api/v1/playground/stream", json=STREAM_BODY)

    assert response.status_code == 200, response.text
    assert b"[DONE]" in response.content
    assert len(relay_spy) == 1
    assert relay_spy[0]["headers"]["Authorization"] == "Bearer " + key["plaintext"]
    with factory() as session:
        _no_hidden_account(session)
        # A test call never provisions an account or a key.
        assert session.query(UserORM).count() == users_before
        assert session.query(ApiKeyORM).count() == keys_before
        assert session.get(ApiKeyORM, key["key_id"]).user_id == user_id


@pytest.mark.parametrize("effect", ["disabled", "deleted"])
def test_playground_moves_on_to_the_next_active_key(engine_and_sessionmaker, relay_spy, effect):
    _, factory = engine_and_sessionmaker
    client = _app_client(factory)
    user_id, first = _login(factory, client, name="密钥 1")
    second = _add_key(factory, user_id, name="密钥 2")
    with factory() as session:
        # Pin creation order; a same-millisecond tie would otherwise fall back to ids.
        session.get(ApiKeyORM, first["key_id"]).created_at_ms = 100
        session.get(ApiKeyORM, second["key_id"]).created_at_ms = 200
        if effect == "disabled":
            session.get(ApiKeyORM, first["key_id"]).status = "disabled"
        else:
            session.delete(session.get(ApiKeyORM, first["key_id"]))
        session.commit()

    response = client.post("/api/v1/playground/stream", json=STREAM_BODY)

    assert response.status_code == 200, response.text
    assert relay_spy[0]["headers"]["Authorization"] == "Bearer " + second["plaintext"]


# ---------------------------------------------------------------- model tests


def _probe_client(
    factory, monkeypatch, responses: list[httpx.Response]
) -> tuple[TestClient, _SyncPlane]:
    client = _app_client(factory)
    client.app.dependency_overrides[get_adapter] = lambda: FakeAdapter()
    plane = _SyncPlane(responses)
    monkeypatch.setattr(model_test.httpx, "Client", plane)
    return client, plane


def test_model_test_uses_the_operators_own_key(engine_and_sessionmaker, monkeypatch):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    client, plane = _probe_client(
        factory,
        monkeypatch,
        [
            httpx.Response(
                200,
                json={
                    "choices": [{"message": {"content": "pong"}}],
                    "usage": {"prompt_tokens": 2, "completion_tokens": 1},
                },
            )
        ],
    )
    user_id, key = _login(factory, client)

    response = client.post(
        f"/api/v1/upstreams/{ids['upstream_id']}/models/probe",
        json={"model_ids": [ids["upstream_model_id"]]},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["key_id"] == key["key_id"]
    assert body["items"][0]["ok"] is True
    assert body["items"][0]["public_model"] == "upstream-example/glm-5.3"
    assert len(plane.requests) == 1
    assert plane.requests[0]["headers"]["Authorization"] == "Bearer " + key["plaintext"]
    with factory() as session:
        _no_hidden_account(session)
        assert session.get(ApiKeyORM, key["key_id"]).user_id == user_id


def test_model_test_without_a_key_is_409_and_sends_nothing(engine_and_sessionmaker, monkeypatch):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    client, plane = _probe_client(factory, monkeypatch, [])
    user_id = make_admin(factory, username="t45-probe-no-key")
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))

    response = client.post(
        f"/api/v1/upstreams/{ids['upstream_id']}/models/probe",
        json={"model_ids": [ids["upstream_model_id"]]},
    )

    assert response.status_code == 409, response.text
    assert response.json()["message"] == "必须先创建密钥才能测试"
    assert plane.requests == []


def test_model_test_insufficient_balance_is_409_and_sends_nothing(
    engine_and_sessionmaker, monkeypatch
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    client, plane = _probe_client(factory, monkeypatch, [])
    _login(factory, client, balance_micro=SUSPEND_THRESHOLD_MICRO)

    response = client.post(
        f"/api/v1/upstreams/{ids['upstream_id']}/models/probe",
        json={"model_ids": [ids["upstream_model_id"]]},
    )

    assert response.status_code == 409, response.text
    assert response.json()["message"] == "余额不足"
    assert plane.requests == []


def test_model_test_results_are_scoped_to_the_operators_own_key(
    engine_and_sessionmaker, monkeypatch
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    client, _plane = _probe_client(factory, monkeypatch, [])
    _user_id, key = _login(factory, client)
    with factory() as session:
        public_name = _public_name(session, ids["upstream_model_id"])
        session.add(
            GatewayUsageEventORM(
                event_id="evt_t45_mine",
                started_at_ms=1_800_000_000_000,
                duration_ms=250,
                http_status=200,
                public_model=public_name,
                upstream_model="glm-5.3",
                api_key_id=key["key_id"],
                input_tokens=12,
                output_tokens=3,
            )
        )
        session.add(
            GatewayUsageEventORM(
                event_id="evt_t45_other",
                started_at_ms=1_800_000_100_000,
                duration_ms=999,
                http_status=200,
                public_model=public_name,
                upstream_model="glm-5.3",
                api_key_id=ids["key_id"],
                input_tokens=99,
                output_tokens=99,
            )
        )
        session.commit()

    response = client.get(f"/api/v1/upstreams/{ids['upstream_id']}/models/test-results")

    assert response.status_code == 200, response.text
    items = response.json()["items"]
    assert len(items) == 1
    assert items[0]["status"] == 200
    assert items[0]["latency_ms"] == 250
    assert items[0]["input_tokens"] == 12

    # Another operator sees none of those rows.
    other_id = make_admin(factory, username="t45-other-operator")
    give_funded_key(factory, other_id)
    other = _app_client(factory)
    other.cookies.set(SESSION_COOKIE, new_session_token(factory, other_id))
    other.app.dependency_overrides[get_adapter] = lambda: FakeAdapter()
    other_items = other.get(f"/api/v1/upstreams/{ids['upstream_id']}/models/test-results")
    assert other_items.status_code == 200, other_items.text
    assert other_items.json()["items"] == []


# ---------------------------------------------------------------- attribution


def test_usage_cost_and_ledger_land_on_the_operator_and_that_key(engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    client = _app_client(factory)
    user_id, key = _login(factory, client)
    with factory() as session:
        model = session.get(UpstreamModelORM, ids["upstream_model_id"])
        model.cost_input_per_1m_micro = 2_500_000
        model.cost_output_per_1m_micro = 10_000_000
        model.markup_bp = 12_000
        session.commit()

    event = UsageEvent(
        event_id="evt_t45_usage",
        started_at_ms=1_800_000_000_000,
        http_status=200,
        public_model="flagship",
        upstream_model="glm-5.3",
        provider=ids["upstream_id"],
        api_key_id=key["key_id"],
        input_tokens=1000,
        output_tokens=2000,
        total_tokens=3000,
    )
    with factory() as session:
        assert usage_ingest.ingest_usage_events(session, [event]) == 1
        usage_ingest.process_billing(session)
        session.commit()

        row = session.get(GatewayUsageEventORM, "evt_t45_usage")
        assert row.charge_user_id == user_id
        assert row.cost_amount_micro == 22_500
        assert row.charge_amount_micro == 27_000
        ledger = session.query(LedgerEntryORM).filter_by(ref_id="evt_t45_usage").one()
        assert ledger.user_id == user_id
        assert ledger.delta_micro == -27_000
        assert session.get(UserORM, user_id).balance_micro == 50_000_000 - 27_000
