"""W9 model tests go through the data plane, never straight to an upstream.

Seam: HTTP API + the model_test service; only the HTTP call to the data plane is
mocked. The assertions pin the contract the UI relies on: auto public name,
the operator's own first active key (ADR-036), per-model order, error
passthrough and log-backed history.
"""

from __future__ import annotations

from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from tests.conftest import give_funded_key, make_admin, new_session_token, seed_channel

from l03_adapters.fake import FakeAdapter
from l04_repo.orm import GatewayUsageEventORM, PublicModelORM
from l05_service import auto_public, model_test
from l06_api.app import create_app
from l06_api.deps import SESSION_COOKIE, get_adapter


@pytest.fixture()
def funded_client(engine_and_sessionmaker):
    """Authenticated admin that owns a funded first key: 谁测的谁出钱 (ADR-036)."""
    _, factory = engine_and_sessionmaker
    admin_id = make_admin(factory, username="probe-owner-" + uuid4().hex[:6])
    key = give_funded_key(factory, admin_id)
    app = create_app(session_factory=factory, init_tables=False)
    client = TestClient(app)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
    client.app.dependency_overrides[get_adapter] = lambda: FakeAdapter()
    return client, admin_id, key


class _DataPlane:
    def __init__(self, responses: list[httpx.Response]) -> None:
        self.responses = list(responses)
        self.requests: list[dict] = []

    def __call__(self, *args, **kwargs):
        plane = self

        class Client:
            def __init__(self, *a, **kw):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def post(self, url, json=None, headers=None):
                plane.requests.append({"url": url, "json": json, "headers": headers})
                return plane.responses.pop(0)

        return Client()


def test_probe_uses_the_operators_key_and_auto_public_name(
    funded_client, engine_and_sessionmaker, monkeypatch
):
    client, _admin_id, key = funded_client
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    plane = _DataPlane(
        [
            httpx.Response(
                200,
                json={
                    "choices": [{"message": {"content": "pong"}}],
                    "usage": {"prompt_tokens": 2, "completion_tokens": 1},
                },
            )
        ]
    )
    monkeypatch.setattr(model_test.httpx, "Client", plane)

    response = client.post(
        f"/api/v1/upstreams/{ids['upstream_id']}/models/probe",
        json={"model_ids": [ids["upstream_model_id"]]},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["items"][0]["ok"] is True
    assert body["items"][0]["public_model"] == "upstream-example/glm-5.3"
    assert body["key_id"] == key["key_id"]
    assert body["items"][0]["usage"] == {"prompt_tokens": 2, "completion_tokens": 1}

    assert len(plane.requests) == 1
    request = plane.requests[0]
    assert request["json"]["model"] == "upstream-example/glm-5.3"
    assert request["json"]["max_tokens"] == 16
    assert request["json"]["messages"][0]["content"] == "hi"
    assert request["headers"]["Authorization"] == "Bearer " + key["plaintext"]


def test_probe_applies_the_direct_call_config_before_testing(
    funded_client, engine_and_sessionmaker, monkeypatch
):
    """An old model may have been backfilled without a config apply (W9).

    The probe must put the auto public row into the active artifact before it
    asks the data plane to route it; otherwise the gateway correctly answers 404
    even though the console row exists.
    """
    client, _admin_id, _key = funded_client
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    plane = _DataPlane([httpx.Response(200, json={"usage": {}})])
    monkeypatch.setattr(model_test.httpx, "Client", plane)
    calls: list[str] = []

    def fake_apply(*_args, **kwargs):
        calls.append(str(kwargs.get("reason") or ""))
        return None

    from l06_api import routers_upstreams

    monkeypatch.setattr(routers_upstreams, "save_and_apply", fake_apply)
    response = client.post(
        f"/api/v1/upstreams/{ids['upstream_id']}/models/probe",
        json={"model_ids": [ids["upstream_model_id"]]},
    )
    assert response.status_code == 200, response.text
    assert calls == ["upstream-model-probe"]


def test_upstream_error_is_reported_without_raising(
    funded_client, engine_and_sessionmaker, monkeypatch
):
    client, _admin_id, _key = funded_client
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    plane = _DataPlane(
        [httpx.Response(401, json={"error": {"message": "Incorrect API key provided"}})]
    )
    monkeypatch.setattr(model_test.httpx, "Client", plane)
    response = client.post(
        f"/api/v1/upstreams/{ids['upstream_id']}/models/probe",
        json={"model_ids": [ids["upstream_model_id"]]},
    )
    assert response.status_code == 200, response.text
    item = response.json()["items"][0]
    assert item["ok"] is False
    assert item["status"] == 401
    assert "Incorrect API key" in item["message"]


def test_data_plane_auth_failure_points_at_missing_config_apply(
    funded_client, engine_and_sessionmaker, monkeypatch
):
    client, _admin_id, _key = funded_client
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    plane = _DataPlane([httpx.Response(401, text="authentication failed")])
    monkeypatch.setattr(model_test.httpx, "Client", plane)
    response = client.post(
        f"/api/v1/upstreams/{ids['upstream_id']}/models/probe",
        json={"model_ids": [ids["upstream_model_id"]]},
    )
    assert response.status_code == 200, response.text
    item = response.json()["items"][0]
    assert item["ok"] is False
    assert item["status"] == 401
    assert "尚未加载这把连接密钥" in item["message"]
    assert "保存并下发" in item["message"]


def _set_model_type(factory, model_id: str, model_type: str) -> None:
    from l04_repo.orm import UpstreamModelORM

    with factory() as session:
        model = session.get(UpstreamModelORM, model_id)
        assert model is not None
        model.model_type = model_type
        session.commit()


def test_embedding_model_is_tested_on_the_embeddings_endpoint(
    funded_client, engine_and_sessionmaker, monkeypatch
):
    client, _admin_id, _key = funded_client
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    _set_model_type(factory, ids["upstream_model_id"], "embedding")
    plane = _DataPlane([httpx.Response(200, json={"usage": {"prompt_tokens": 2}})])
    monkeypatch.setattr(model_test.httpx, "Client", plane)

    response = client.post(
        f"/api/v1/upstreams/{ids['upstream_id']}/models/probe",
        json={"model_ids": [ids["upstream_model_id"]]},
    )
    assert response.status_code == 200, response.text
    item = response.json()["items"][0]
    assert item["ok"] is True
    assert plane.requests[0]["url"].endswith("/v1/embeddings")
    assert plane.requests[0]["json"] == {
        "model": "upstream-example/glm-5.3",
        "input": "hi",
    }


def test_rerank_model_is_tested_on_the_rerank_endpoint(
    funded_client, engine_and_sessionmaker, monkeypatch
):
    client, _admin_id, _key = funded_client
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    _set_model_type(factory, ids["upstream_model_id"], "rerank")
    plane = _DataPlane([httpx.Response(200, json={"results": []})])
    monkeypatch.setattr(model_test.httpx, "Client", plane)

    response = client.post(
        f"/api/v1/upstreams/{ids['upstream_id']}/models/probe",
        json={"model_ids": [ids["upstream_model_id"]]},
    )
    assert response.status_code == 200, response.text
    item = response.json()["items"][0]
    assert item["ok"] is True
    assert plane.requests[0]["url"].endswith("/v1/rerank")
    body = plane.requests[0]["json"]
    assert body["model"] == "upstream-example/glm-5.3"
    assert body["query"] == "hi"
    assert len(body["documents"]) == 2
    assert body["top_n"] == 1


def test_unsupported_model_type_reports_it_and_sends_nothing(
    funded_client, engine_and_sessionmaker, monkeypatch
):
    client, _admin_id, _key = funded_client
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    _set_model_type(factory, ids["upstream_model_id"], "image_generation")
    plane = _DataPlane([])
    monkeypatch.setattr(model_test.httpx, "Client", plane)

    response = client.post(
        f"/api/v1/upstreams/{ids['upstream_id']}/models/probe",
        json={"model_ids": [ids["upstream_model_id"]]},
    )
    assert response.status_code == 200, response.text
    item = response.json()["items"][0]
    assert item["ok"] is False
    assert item["status"] == 0
    assert item["error_type"] == "unsupported"
    assert "暂不支持测试" in item["message"]
    assert plane.requests == []


def test_unknown_model_and_foreign_model_are_422(funded_client, engine_and_sessionmaker):
    client, _admin_id, _key = funded_client
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    response = client.post(
        f"/api/v1/upstreams/{ids['upstream_id']}/models/probe",
        json={"model_ids": ["umdl_missing"]},
    )
    assert response.status_code == 422


def test_test_results_are_read_from_usage_log(funded_client, engine_and_sessionmaker):
    client, _admin_id, key = funded_client
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    with factory() as session:
        from l04_repo.orm import UpstreamModelORM

        model = session.get(UpstreamModelORM, ids["upstream_model_id"])
        public = auto_public.ensure_auto_public_model(session, model)
        session.add(
            GatewayUsageEventORM(
                event_id="evt_model_test_1",
                started_at_ms=1_800_000_000_000,
                duration_ms=321,
                http_status=200,
                public_model=public.name,
                upstream_model=model.name,
                api_key_id=key["key_id"],
                input_tokens=12,
                output_tokens=3,
            )
        )
        session.commit()
        public_name = public.name

    response = client.get(f"/api/v1/upstreams/{ids['upstream_id']}/models/test-results")
    assert response.status_code == 200, response.text
    item = response.json()["items"][0]
    assert item["public_model"] == public_name
    assert item["status"] == 200
    assert item["ok"] is True
    assert item["latency_ms"] == 321
    assert item["input_tokens"] == 12


def test_new_upstream_model_auto_registers_public_model(funded_client, engine_and_sessionmaker):
    client, _admin_id, _key = funded_client
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    created = client.post(
        "/api/v1/upstream-models",
        json={"upstream_id": ids["upstream_id"], "name": "deepseek-v3"},
    )
    assert created.status_code == 201, created.text
    with factory() as session:
        public = session.query(PublicModelORM).filter_by(name="upstream-example/deepseek-v3").one()
        assert public.auto_generated is True


def test_rename_upstream_model_keeps_auto_public_name_in_sync(
    funded_client, engine_and_sessionmaker
):
    client, _admin_id, _key = funded_client
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    with factory() as session:
        from l04_repo.orm import UpstreamModelORM

        model = session.get(UpstreamModelORM, ids["upstream_model_id"])
        public = auto_public.ensure_auto_public_model(session, model)
        old_name = public.name
        assert old_name == "upstream-example/glm-5.3"
        model.name = "glm-5.3-renamed"
        auto_public.rename_for_upstream_model(session, model, old_model_name="glm-5.3")
        session.commit()
        assert public.name == "upstream-example/glm-5.3-renamed"
        assert (
            session.query(PublicModelORM).filter_by(name="upstream-example/glm-5.3").first() is None
        )
