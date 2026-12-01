"""W10 票 01：运营设置里的「网关管理接口地址」。

Seam：HTTP 运营设置接口（GET schema、PUT settings、GET settings）。这里只
断言管理员保存什么、系统能读回什么；管理接口实际怎么拨由解析器与适配器
测试覆盖。
"""

from __future__ import annotations

import json
import threading
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from sqlalchemy import select
from tests.conftest import seed_channel

from l03_adapters.agentgateway.adapter import AgentgatewayAdapter
from l04_repo.orm import ConfigRevisionORM, PublicModelORM
from l05_service.rollout import Rollout


def _values(client) -> dict[str, str]:
    body = client.get("/api/v1/settings").json()
    return {item["key"]: item["value"] for item in body["items"]}


def _field(client, key: str) -> dict:
    body = client.get("/api/v1/settings/schema").json()
    for group in body["groups"]:
        for field in group["fields"]:
            if field["key"] == key:
                return field
    raise AssertionError(f"schema 里没有 {key}")


def test_the_connection_group_exposes_a_management_address_field(client):
    field = _field(client, "gateway_admin_url")

    assert field["label"] == "网关管理接口地址"
    assert field["default"] == ""
    assert "绑定" in field["description"]
    assert "公开" in field["description"]

def test_management_address_round_trips_and_clears(client):
    saved = client.put(
        "/api/v1/settings",
        json={"values": {"gateway_admin_url": "http://gateway:15000/gateway/"}},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["values"]["gateway_admin_url"] == "http://gateway:15000/gateway"
    assert _values(client)["gateway_admin_url"] == "http://gateway:15000/gateway"

    # 只改管理地址时，其它设置保持原值。
    assert _values(client)["gateway_base_url"] == ""

    cleared = client.put("/api/v1/settings", json={"values": {"gateway_admin_url": ""}})
    assert cleared.status_code == 200, cleared.text
    assert _values(client)["gateway_admin_url"] == ""


def test_management_address_accepts_a_path_prefix_but_refuses_version_segments(client):
    accepted = client.put(
        "/api/v1/settings",
        json={"values": {"gateway_admin_url": "https://ops.example/slipstream/gateway"}},
    )
    assert accepted.status_code == 200, accepted.text

    for bad in (
        "off",
        "gateway:15000",
        "ftp://gateway:15000",
        "http://user:pw@gateway:15000",
        "http://gateway:15000?x=1",
        "http://gateway:15000#top",
        "http://gateway:15000/v1",
        "http://gateway:15000/v1/",
        "http://gateway:15000/API",
        "http://gateway:15000/v1/chat/completions",
        "http://gateway:15000/v1/models",
        "http://gateway:15000/v1/embeddings",
        "http://gateway:15000/api/runtime",
        "http://gateway:15000/api/config/effective",
        "http://gateway:15000/prefix/api/runtime",
    ):
        rejected = client.put("/api/v1/settings", json={"values": {"gateway_admin_url": bad}})
        assert rejected.status_code == 422, (bad, rejected.text)
        assert _values(client)["gateway_admin_url"] == "https://ops.example/slipstream/gateway"


def test_an_invalid_management_address_does_not_commit_other_fields_in_the_same_save(client):
    before = _values(client)
    rejected = client.put(
        "/api/v1/settings",
        json={
            "values": {
                "gateway_admin_url": "http://gateway:15000/v1",
                "log_retention_days": "7",
            }
        },
    )
    assert rejected.status_code == 422, rejected.text
    after = _values(client)
    assert after["gateway_admin_url"] == before["gateway_admin_url"]
    assert after["log_retention_days"] == before["log_retention_days"]


def test_management_address_save_honours_the_ops_version_precondition(client):
    body = client.get("/api/v1/settings").json()
    stale = int(body["versions"]["ops"]) - 1
    conflict = client.put(
        "/api/v1/settings",
        json={"values": {"gateway_admin_url": "http://gateway:15000"}, "version": stale},
    )
    assert conflict.status_code == 409, conflict.text
    assert _values(client)["gateway_admin_url"] == ""


def test_a_customer_cannot_read_or_write_the_management_address(anon_client, login_cookies):
    cookies = login_cookies("customer")
    assert anon_client.get("/api/v1/settings", cookies=cookies).status_code == 403
    denied = anon_client.put(
        "/api/v1/settings",
        cookies=cookies,
        json={"values": {"gateway_admin_url": "http://gateway:15000"}},
    )
    assert denied.status_code == 403


def _revision_ids(factory) -> list[str]:
    with factory() as session:
        rows = session.scalars(
            select(ConfigRevisionORM).order_by(ConfigRevisionORM.created_at_ms)
        ).all()
        return [row.id for row in rows]


def test_changing_the_management_address_does_not_create_a_config_revision(
    client, engine_and_sessionmaker, tmp_path
):
    """地址只影响平台拨号，不进渲染配置：保存不新增版本，也不触发下发。"""
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = AgentgatewayAdapter(str(tmp_path / "ag"), ag_binary="")
    with factory() as session:
        first = Rollout(session, adapter).save_and_apply("tester", reason="baseline")
    assert first.revision is not None
    before = _revision_ids(factory)

    saved = client.put(
        "/api/v1/settings",
        json={"values": {"gateway_admin_url": "http://gateway:15000"}},
    )

    assert saved.status_code == 200, saved.text
    assert _revision_ids(factory) == before
    assert _values(client)["gateway_admin_url"] == "http://gateway:15000"


@contextmanager
def _management_server(payload: dict):
    """A scripted management API; /api/runtime answers, everything else is 404."""
    seen: list[str] = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802 - http.server naming
            seen.append(self.path)
            if self.path.endswith("/api/runtime"):
                raw = json.dumps(payload).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
                return
            self.send_response(404)
            self.end_headers()

        def log_message(self, *args) -> None:
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        host, port = server.server_address[:2]
        yield f"http://{host}:{port}", seen
    finally:
        server.shutdown()
        server.server_close()


def test_apply_confirmation_dials_the_saved_management_address(
    client, engine_and_sessionmaker, tmp_path
):
    """保存上游/模型后的下发确认走设置地址，不再拨部署绑定地址。"""
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = AgentgatewayAdapter(str(tmp_path / "ag"), ag_binary="")
    with factory() as session:
        baseline = Rollout(session, adapter).save_and_apply("tester", reason="baseline")
    assert baseline.revision is not None

    with _management_server({"version": "1.7.0", "synchronized": True}) as (base, seen):
        saved = client.put(
            "/api/v1/settings", json={"values": {"gateway_admin_url": base}}
        )
        assert saved.status_code == 200, saved.text

        with factory() as session:
            public = session.get(PublicModelORM, "pmdl_test")
            assert public is not None
            public.name = "flagship-after-address"
            outcome = Rollout(session, adapter).save_and_apply(
                "tester", reason="public-model-rename"
            )

        assert outcome.confirmed is True
        assert "/api/runtime" in seen
        # 配置比对也走同一基址；假接口没有 effective 端点时按旧网关回退。
        assert all(path.endswith(("/api/runtime", "/api/config/effective")) for path in seen)

def test_changing_the_management_address_does_not_change_customer_connection_info(client):
    """客户可见的连接信息（地址/端点/端口）不受管理接口地址影响。

    updated_at 是整行设置共用的时间戳（系统参数保存也会动它），不属于连接信息；
    这里只比较客户真正用来连接网关的字段。
    """
    before = client.get("/api/v1/connection").json()

    saved = client.put(
        "/api/v1/settings",
        json={"values": {"gateway_admin_url": "http://gateway:15000"}},
    )

    assert saved.status_code == 200, saved.text
    after = client.get("/api/v1/connection").json()
    for key in ("base_url", "configured", "default_port", "endpoints", "editable"):
        assert after[key] == before[key], key
