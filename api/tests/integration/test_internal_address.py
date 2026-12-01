"""W10 票 02：网关内网接入地址端到端。

Seam：运营设置 HTTP（schema / GET / PUT）、地址解析矩阵、模型测试与模型试验的
真实调用路径。内网地址只供平台后端拨 /v1；客户连接接口仍然只暴露公开地址。
"""

from __future__ import annotations

from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from tests.conftest import give_funded_key, make_admin, new_session_token, seed_channel

from l03_adapters.agentgateway.adapter import AgentgatewayAdapter
from l03_adapters.fake import FakeAdapter
from l04_repo.orm import ConfigRevisionORM
from l05_service import model_test
from l05_service.rollout import Rollout
from l06_api import routers_ops
from l06_api.app import create_app
from l06_api.deps import SESSION_COOKIE, get_adapter

STREAM_BODY = {"model": "flagship", "messages": [{"role": "user", "content": "hi"}]}


@pytest.fixture()
def funded_client(engine_and_sessionmaker):
    """Authenticated admin with a funded key (whoever tests pays, ADR-036)."""
    _, factory = engine_and_sessionmaker
    admin_id = make_admin(factory, username="internal-" + uuid4().hex[:6])
    give_funded_key(factory, admin_id)
    app = create_app(session_factory=factory, init_tables=False)
    client = TestClient(app)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
    client.app.dependency_overrides[get_adapter] = lambda: FakeAdapter()
    return client, admin_id


class _DataPlane:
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
    """Stand-in for the Playground's httpx.AsyncClient: records the relay URL."""

    relayed: list[str] = []

    def __init__(self, *args, **kwargs) -> None:
        pass

    def build_request(self, method, url, json=None, headers=None):
        type(self).relayed.append(url)
        return {"method": method, "url": url}

    async def send(self, request, stream=False):
        return _StubAsyncResponse()

    async def aclose(self) -> None:
        return None


def _probe(client, ids) -> object:
    return client.post(
        f"/api/v1/upstreams/{ids['upstream_id']}/models/probe",
        json={"model_ids": [ids["upstream_model_id"]]},
    )


def _values(client) -> dict[str, str]:
    return {item["key"]: item["value"] for item in client.get("/api/v1/settings").json()["items"]}


def _field(client, key: str) -> dict:
    groups = client.get("/api/v1/settings/schema").json()["groups"]
    for group in groups:
        for field in group["fields"]:
            if field["key"] == key:
                return field
    raise AssertionError(f"{key} missing from settings schema")


def test_internal_address_is_an_operator_setting_with_fallback_help(client):
    field = _field(client, "gateway_internal_url")

    assert field["label"] == "网关内网接入地址"
    assert field["default"] == ""
    assert field["kind"] == "text"
    assert "模型测试" in field["description"]
    assert "公开接入地址" in field["description"]
    assert "data_plane" in field["description"]
    assert "本机" in field["description"]
    assert "/v1" in field["description"]
    assert _values(client)["gateway_internal_url"] == ""


def test_internal_address_roundtrip_clears_and_never_stores_a_version_segment(client):
    saved = client.put(
        "/api/v1/settings",
        json={"values": {"gateway_internal_url": "http://gateway.lan:3600/gw/"}},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["values"]["gateway_internal_url"] == "http://gateway.lan:3600/gw"
    values = _values(client)
    assert values["gateway_internal_url"] == "http://gateway.lan:3600/gw"
    # 只改内网地址：公开地址与管理地址都不受影响。
    assert values["gateway_base_url"] == ""
    assert values["gateway_admin_url"] == ""

    for bad in (
        "http://gateway.lan:3600/v1",
        "http://gateway.lan:3600/v1/",
        "http://gateway.lan:3600/api",
        "http://gateway.lan:3600/gateway/v1",
        "http://gateway.lan:3600/v1/chat/completions",
        "http://gateway.lan:3600/v1/models",
        "http://gateway.lan:3600/v1/embeddings",
        "http://gateway.lan:3600/api/runtime",
        "http://gateway.lan:3600/gateway/api/config/effective",
        "ftp://gateway.lan:3600",
        "gateway.lan:3600",
        "http://user:pw@gateway.lan:3600",
        "http://gateway.lan:3600?x=1",
        "http://gateway.lan:3600#top",
        "http://exa mple.com/gateway",
        "http://gateway.lan:99999",
    ):
        rejected = client.put("/api/v1/settings", json={"values": {"gateway_internal_url": bad}})
        assert rejected.status_code == 422, (bad, rejected.text)
    # 校验失败不覆盖已保存值。
    assert _values(client)["gateway_internal_url"] == "http://gateway.lan:3600/gw"

    cleared = client.put("/api/v1/settings", json={"values": {"gateway_internal_url": ""}})
    assert cleared.status_code == 200
    assert _values(client)["gateway_internal_url"] == ""


def test_model_probe_dials_the_saved_internal_base(
    funded_client, engine_and_sessionmaker, monkeypatch
):
    client, _admin_id = funded_client
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    plane = _DataPlane([httpx.Response(200, json={"usage": {}})])
    monkeypatch.setattr(model_test.httpx, "Client", plane)

    saved = client.put(
        "/api/v1/settings",
        json={"values": {"gateway_internal_url": "http://gateway.lan:3600/gw/"}},
    )
    assert saved.status_code == 200, saved.text
    response = _probe(client, ids)

    assert response.status_code == 200, response.text
    assert [request["url"] for request in plane.requests] == [
        "http://gateway.lan:3600/gw/v1/chat/completions"
    ]


def test_model_probe_falls_back_to_the_public_access_address(
    funded_client, engine_and_sessionmaker, monkeypatch
):
    client, _admin_id = funded_client
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    plane = _DataPlane([httpx.Response(200, json={"usage": {}})])
    monkeypatch.setattr(model_test.httpx, "Client", plane)

    saved = client.put(
        "/api/v1/settings", json={"values": {"gateway_base_url": "https://api.example.com/"}}
    )
    assert saved.status_code == 200, saved.text
    response = _probe(client, ids)

    assert response.status_code == 200, response.text
    assert [request["url"] for request in plane.requests] == [
        "https://api.example.com/v1/chat/completions"
    ]


def test_model_probe_falls_back_to_the_deployment_data_plane(
    funded_client, engine_and_sessionmaker, monkeypatch
):
    from l01_core.settings import reset_settings_cache

    client, _admin_id = funded_client
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    plane = _DataPlane([httpx.Response(200, json={"usage": {}})])
    monkeypatch.setattr(model_test.httpx, "Client", plane)
    monkeypatch.setenv("SLIPSTREAM_DATA_PLANE_BASE_URL", "http://deploy.lan:3600/")
    reset_settings_cache()
    try:
        response = _probe(client, ids)
    finally:
        reset_settings_cache()

    assert response.status_code == 200, response.text
    assert [request["url"] for request in plane.requests] == [
        "http://deploy.lan:3600/v1/chat/completions"
    ]


def test_playground_relays_to_the_saved_internal_base(funded_client, monkeypatch):
    client, _admin_id = funded_client
    _StubAsyncClient.relayed = []
    monkeypatch.setattr(routers_ops.httpx, "AsyncClient", _StubAsyncClient)

    saved = client.put(
        "/api/v1/settings",
        json={"values": {"gateway_internal_url": "http://gateway.lan:3600/gw"}},
    )
    assert saved.status_code == 200, saved.text
    response = client.post("/api/v1/playground/stream", json=STREAM_BODY)

    assert response.status_code == 200, response.text
    assert _StubAsyncClient.relayed == ["http://gateway.lan:3600/gw/v1/chat/completions"]


def _revision_ids(factory) -> list[str]:
    with factory() as session:
        rows = session.scalars(
            select(ConfigRevisionORM).order_by(ConfigRevisionORM.created_at_ms)
        ).all()
        return [row.id for row in rows]


def test_changing_the_internal_address_does_not_create_a_config_revision(
    client, engine_and_sessionmaker, tmp_path
):
    """内网地址只影响平台拨号，不进渲染配置：保存不新增版本，也不触发下发。"""
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = AgentgatewayAdapter(str(tmp_path / "ag"), ag_binary="")
    with factory() as session:
        first = Rollout(session, adapter).save_and_apply("tester", reason="baseline")
    assert first.revision is not None
    before = _revision_ids(factory)

    saved = client.put(
        "/api/v1/settings",
        json={"values": {"gateway_internal_url": "http://gateway.lan:3600"}},
    )

    assert saved.status_code == 200, saved.text
    assert _revision_ids(factory) == before
    assert _values(client)["gateway_internal_url"] == "http://gateway.lan:3600"


def test_customer_connection_info_still_only_carries_the_public_address(client):
    """客户能拿到的仍只有公开接入地址；内网地址不出现在 /connection。"""
    before = client.get("/api/v1/connection").json()

    saved = client.put(
        "/api/v1/settings",
        json={"values": {"gateway_internal_url": "http://gateway.lan:3600"}},
    )

    assert saved.status_code == 200, saved.text
    after = client.get("/api/v1/connection").json()
    for key in ("base_url", "configured", "default_port", "endpoints", "editable"):
        assert after[key] == before[key], key
    assert "gateway_internal_url" not in after
    assert "gateway.lan" not in str(after)


def test_a_customer_cannot_read_or_write_the_internal_address(anon_client, login_cookies):
    cookies = login_cookies("customer")
    assert anon_client.get("/api/v1/settings", cookies=cookies).status_code == 403
    denied = anon_client.put(
        "/api/v1/settings",
        cookies=cookies,
        json={"values": {"gateway_internal_url": "http://gateway.lan:3600"}},
    )
    assert denied.status_code == 403
