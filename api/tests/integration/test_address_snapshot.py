"""W10 票 03：三地址统一保存、公开地址规则与只读地址快照。

Seam：运营设置 HTTP 接口（GET/PUT settings、GET settings/addresses）。这里只
断言管理员保存什么、读回什么、不同角色能读到什么；回退矩阵的纯规则由
tests/unit/test_gateway_addresses.py 覆盖。
"""

from __future__ import annotations

import json

from sqlalchemy import select
from tests.conftest import seed_channel

from l01_core.settings import reset_settings_cache
from l03_adapters.agentgateway.adapter import AgentgatewayAdapter
from l04_repo.orm import ConfigRevisionORM
from l05_service.rollout import Rollout
from l06_api import routers_meta

ADDRESS_KEYS = ("gateway_base_url", "gateway_internal_url", "gateway_admin_url")


def _settings_values(client) -> dict[str, str]:
    body = client.get("/api/v1/settings").json()
    return {item["key"]: item["value"] for item in body["items"]}


def _addresses(client) -> dict[str, dict]:
    response = client.get("/api/v1/settings/addresses")
    assert response.status_code == 200, response.text
    return {item["key"]: item for item in response.json()["items"]}


def _save(client, values: dict[str, str], version: int | None = None) -> object:
    body: dict[str, object] = {"values": values}
    if version is not None:
        body["version"] = version
    return client.put("/api/v1/settings", json=body)


def test_address_snapshot_requires_the_settings_permission(anon_client, login_cookies):
    assert anon_client.get("/api/v1/settings/addresses").status_code == 401

    customer = login_cookies("customer")
    denied = anon_client.get("/api/v1/settings/addresses", cookies=customer)
    assert denied.status_code == 403


def test_snapshot_returns_three_effective_addresses_and_sources(client):
    body = client.get("/api/v1/settings/addresses").json()
    items = {item["key"]: item for item in body["items"]}

    assert list(items) == list(ADDRESS_KEYS)
    assert body["versions"]["ops"] == client.get("/api/v1/settings").json()["versions"]["ops"]

    # 公开地址为空时保持空生效值；浏览器默认由前端计算，服务端不猜 host。
    assert items["gateway_base_url"]["value"] == ""
    assert items["gateway_base_url"]["effective"] == ""
    assert items["gateway_base_url"]["source"] == "browser"

    # 测试部署关闭了管理探测，内网走适配器本机端口；管理地址为未启用。
    assert items["gateway_internal_url"]["source"] == "local"
    assert items["gateway_internal_url"]["effective"] == "http://127.0.0.1:3600"
    assert items["gateway_admin_url"]["source"] == "disabled"
    assert items["gateway_admin_url"]["effective"] == ""

    raw = json.dumps(body, ensure_ascii=False)
    assert "admin_addr" not in raw
    assert "SLIPSTREAM_AG_ADMIN_ADDR" not in raw


def test_snapshot_reports_setting_and_public_fallback_sources(client):
    saved = _save(
        client,
        {
            "gateway_base_url": "https://api.example.com/gw/",
            "gateway_internal_url": "",
            "gateway_admin_url": "http://gateway:15000",
        },
    )
    assert saved.status_code == 200, saved.text

    items = _addresses(client)
    assert items["gateway_base_url"]["value"] == "https://api.example.com/gw"
    assert items["gateway_base_url"]["effective"] == "https://api.example.com/gw"
    assert items["gateway_base_url"]["source"] == "setting"
    # 内网留空先回退已保存的公开地址。
    assert items["gateway_internal_url"]["effective"] == "https://api.example.com/gw"
    assert items["gateway_internal_url"]["source"] == "public"
    assert items["gateway_admin_url"]["source"] == "setting"
    assert items["gateway_admin_url"]["effective"] == "http://gateway:15000"


def test_snapshot_reports_deployment_and_local_sources_without_binding_address(client, monkeypatch):
    monkeypatch.setenv("SLIPSTREAM_DATA_PLANE_BASE_URL", "http://deploy.lan:3600/")
    monkeypatch.setenv("SLIPSTREAM_AG_ADMIN_ADDR", "0.0.0.0:15000")
    reset_settings_cache()
    try:
        body = client.get("/api/v1/settings/addresses").json()
    finally:
        reset_settings_cache()

    items = {item["key"]: item for item in body["items"]}
    assert items["gateway_internal_url"]["source"] == "deployment"
    assert items["gateway_internal_url"]["effective"] == "http://deploy.lan:3600"
    # 通配绑定不是拨号目标，回退到本机管理地址；绑定地址本身不出现在响应里。
    assert items["gateway_admin_url"]["source"] == "local"
    assert items["gateway_admin_url"]["effective"] == "http://127.0.0.1:15000"
    raw = json.dumps(body, ensure_ascii=False)
    assert "0.0.0.0" not in raw
    assert "SLIPSTREAM_AG_ADMIN_ADDR" not in raw


def test_snapshot_never_returns_a_concrete_management_binding_address(client, monkeypatch):
    monkeypatch.setenv("SLIPSTREAM_AG_ADMIN_ADDR", "10.1.2.3:15999")
    reset_settings_cache()
    try:
        body = client.get("/api/v1/settings/addresses").json()
    finally:
        reset_settings_cache()

    admin = {item["key"]: item for item in body["items"]}["gateway_admin_url"]
    assert admin["source"] == "bind"
    # 可以让管理员知道“部署绑定”在生效，但监听地址本身不进入响应。
    assert admin["effective"] == ""
    raw = json.dumps(body, ensure_ascii=False)
    assert "10.1.2.3" not in raw
    assert "15999" not in raw


def test_public_address_shares_the_dial_base_rules(client):
    for bad in (
        "https://api.example.com/v1",
        "https://api.example.com/v1/",
        "https://api.example.com/API",
        "https://api.example.com/gateway/api",
        "https://api.example.com/v1/chat/completions",
        "https://api.example.com/gateway/v1/models",
        "https://api.example.com/api/runtime",
    ):
        rejected = _save(client, {"gateway_base_url": bad})
        assert rejected.status_code == 422, (bad, rejected.text)

    assert _settings_values(client)["gateway_base_url"] == ""

    accepted = _save(client, {"gateway_base_url": "https://api.example.com/slipstream/"})
    assert accepted.status_code == 200, accepted.text
    assert _settings_values(client)["gateway_base_url"] == "https://api.example.com/slipstream"


def test_any_invalid_address_rejects_the_whole_three_address_save(client):
    before = _settings_values(client)
    rejected = _save(
        client,
        {
            "gateway_base_url": "https://api.example.com",
            "gateway_internal_url": "http://gateway.lan:3600/gw",
            "gateway_admin_url": "http://gateway:15000/v1",
        },
    )
    assert rejected.status_code == 422, rejected.text

    after = _settings_values(client)
    for key in ADDRESS_KEYS:
        assert after[key] == before[key], key


def test_one_save_writes_all_three_addresses_and_bumps_ops_once(client):
    before = client.get("/api/v1/settings").json()
    ops_before = int(before["versions"]["ops"])

    saved = _save(
        client,
        {
            "gateway_base_url": "https://api.example.com/gw/",
            "gateway_internal_url": "http://gateway.lan:3600/gw/",
            "gateway_admin_url": "http://gateway:15000/gw/",
        },
        version=ops_before,
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["values"] == {
        "gateway_base_url": "https://api.example.com/gw",
        "gateway_internal_url": "http://gateway.lan:3600/gw",
        "gateway_admin_url": "http://gateway:15000/gw",
    }

    after = client.get("/api/v1/settings").json()
    assert int(after["versions"]["ops"]) == ops_before + 1
    values = {item["key"]: item["value"] for item in after["items"]}
    assert values["gateway_base_url"] == "https://api.example.com/gw"
    assert values["gateway_internal_url"] == "http://gateway.lan:3600/gw"
    assert values["gateway_admin_url"] == "http://gateway:15000/gw"


def test_address_save_honours_the_shared_ops_version(client):
    latest = int(client.get("/api/v1/settings").json()["versions"]["ops"])
    stale = latest - 1

    conflict = _save(
        client,
        {
            "gateway_base_url": "https://api.example.com",
            "gateway_internal_url": "http://gateway.lan:3600",
            "gateway_admin_url": "http://gateway:15000",
        },
        version=stale,
    )
    assert conflict.status_code == 409, conflict.text
    for key in ADDRESS_KEYS:
        assert _settings_values(client)[key] == ""


def _revision_ids(factory) -> list[str]:
    with factory() as session:
        rows = session.scalars(
            select(ConfigRevisionORM).order_by(ConfigRevisionORM.created_at_ms)
        ).all()
        return [row.id for row in rows]


def test_saving_all_three_addresses_does_not_create_a_config_revision(
    client, engine_and_sessionmaker, tmp_path
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = AgentgatewayAdapter(str(tmp_path / "ag"), ag_binary="")
    with factory() as session:
        first = Rollout(session, adapter).save_and_apply("tester", reason="baseline")
    assert first.revision is not None
    before = _revision_ids(factory)

    saved = _save(
        client,
        {
            "gateway_base_url": "https://api.example.com",
            "gateway_internal_url": "http://gateway.lan:3600",
            "gateway_admin_url": "http://gateway:15000",
        },
    )

    assert saved.status_code == 200, saved.text
    assert _revision_ids(factory) == before


def test_address_only_save_without_an_active_revision_never_touches_the_rollout(
    client, engine_and_sessionmaker, monkeypatch
):
    """空库/无 active revision 时保存地址不得为了地址去渲染、下发或等确认。

    spec §85：三项地址不进入渲染配置，因此既不创建配置版本，也不应触发实际
    下发。全新控制面第一次保存地址时，入口不能因为“没有 active revision”而
    走完整的 apply + 确认流程（会 502 或白等 30 秒）。
    """
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    ops_before = int(client.get("/api/v1/settings").json()["versions"]["ops"])

    def _forbidden(*_args, **_kwargs):
        raise AssertionError("地址保存不应触发出配置版本的下发")

    monkeypatch.setattr(routers_meta, "save_and_apply", _forbidden)

    saved = _save(
        client,
        {
            "gateway_base_url": "https://api.example.com",
            "gateway_internal_url": "http://gateway.lan:3600",
            "gateway_admin_url": "http://gateway:15000",
        },
    )

    assert saved.status_code == 200, saved.text
    assert saved.json()["values"] == {
        "gateway_base_url": "https://api.example.com",
        "gateway_internal_url": "http://gateway.lan:3600",
        "gateway_admin_url": "http://gateway:15000",
    }
    assert _revision_ids(factory) == []
    assert int(client.get("/api/v1/settings").json()["versions"]["ops"]) == ops_before + 1
    assert _settings_values(client)["gateway_base_url"] == "https://api.example.com"


def test_address_save_with_a_gateway_affecting_setting_still_applies(
    client, engine_and_sessionmaker
):
    """地址与会影响渲染的设置同一次提交时，仍走正常 apply 并产生版本。"""
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)

    saved = _save(
        client,
        {
            "gateway_internal_url": "http://gateway.lan:3600",
            "payload_logging": "full",
        },
    )

    assert saved.status_code == 200, saved.text
    assert len(_revision_ids(factory)) == 1
    values = _settings_values(client)
    assert values["gateway_internal_url"] == "http://gateway.lan:3600"
    assert values["payload_logging"] == "full"


def test_customer_connection_info_never_carries_internal_or_admin_addresses(
    client, anon_client, login_cookies
):
    saved = _save(
        client,
        {
            "gateway_base_url": "https://api.example.com/",
            "gateway_internal_url": "http://internal.lan:3600",
            "gateway_admin_url": "http://admin.internal:15000",
        },
    )
    assert saved.status_code == 200, saved.text

    customer = login_cookies("customer")
    response = anon_client.get("/api/v1/connection", cookies=customer)
    assert response.status_code == 200, response.text
    info = response.json()
    assert info["base_url"] == "https://api.example.com"
    assert info["configured"] is True
    assert set(info) >= {
        "base_url",
        "configured",
        "default_port",
        "endpoints",
        "updated_at",
        "editable",
    }
    raw = json.dumps(info, ensure_ascii=False)
    assert "internal.lan" not in raw
    assert "admin.internal" not in raw
    assert "gateway_internal_url" not in raw
    assert "gateway_admin_url" not in raw
