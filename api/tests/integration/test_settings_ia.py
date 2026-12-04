"""Ticket 16: 设置信息架构拆分 — 连接地址与用户设置偏好。

Seam: HTTP admin API. 运营设置连接地址所有登录用户可读（不要求 settings:read），
只有 settings:write 能改；URL 校验拒绝非 http(s)、账号密码、query / fragment。
用户设置（显示名、主题）按账号隔离，默认值可读；旧的通知/简介字段已删除。
"""

from __future__ import annotations


def test_connection_defaults_to_browser_host_contract(client):
    """未配置时用户平台返回空 base_url + 端口约定，前端回退浏览器 host。"""
    response = client.get("/api/v1/connection")
    assert response.status_code == 200
    body = response.json()
    assert body["base_url"] == ""
    assert body["configured"] is False
    assert body["default_port"] == 3600
    assert body["editable"] is True
    # E14 实测有依据的端点清单，服务端下发（F2a 前端消费）
    assert body["endpoints"] == [
        "/v1/chat/completions",
        "/v1/models",
        "/v1/embeddings",
        "/v1/rerank",
    ]


def test_connection_is_shared_and_readable_without_settings_permission(anon_client, login_cookies):
    """客户能读统一连接地址，但不能改设置。"""
    cookies = login_cookies("customer")
    got = anon_client.get("/api/v1/connection", cookies=cookies)
    assert got.status_code == 200
    assert got.json()["default_port"] == 3600
    assert got.json()["editable"] is False

    denied = anon_client.put(
        "/api/v1/settings",
        cookies=cookies,
        json={"values": {"gateway_base_url": "https://x.example"}},
    )
    assert denied.status_code == 403


def test_connection_update_validates_and_persists(client):
    saved = client.put(
        "/api/v1/settings", json={"values": {"gateway_base_url": "https://api.example.com/"}}
    )
    assert saved.status_code == 200, saved.text
    info = client.get("/api/v1/connection").json()
    assert info["base_url"] == "https://api.example.com"
    assert info["configured"] is True

    for bad in (
        "ftp://api.example.com",
        "api.example.com",
        "https://user:pw@api.example.com",
        "https://api.example.com?x=1",
        "https://api.example.com#top",
    ):
        rejected = client.put("/api/v1/settings", json={"values": {"gateway_base_url": bad}})
        assert rejected.status_code == 422, (bad, rejected.text)
    # 校验失败不覆盖旧值
    assert client.get("/api/v1/connection").json()["base_url"] == "https://api.example.com"

    cleared = client.put("/api/v1/settings", json={"values": {"gateway_base_url": ""}})
    assert cleared.status_code == 200
    assert client.get("/api/v1/connection").json()["configured"] is False


def test_preferences_roundtrip_and_defaults(client):
    """票 63：偏好只剩主题；旧的通知/简介字段不再接受、也不再返回。

    票 66：读走启动接口（GET /auth/preferences 已删），写仍走 PUT。
    """
    defaults = client.get("/api/v1/bootstrap").json()["preferences"]
    assert defaults == {"theme": "system"}
    # 被启动接口取代的读取端点已经删掉，不是「还在但没人调」。API-only 部署下
    # 同路径只剩 PUT，GET 得到 405；挂载构建产物时 SPA 兜底对 /api/ 路径回 404。
    # 两种结果都证明没有 GET 处理器。
    assert client.get("/api/v1/auth/preferences").status_code in (404, 405)

    saved = client.put("/api/v1/auth/preferences", json={"theme": "dark"})
    assert saved.status_code == 200, saved.text
    assert saved.json() == {"theme": "dark"}
    assert client.get("/api/v1/bootstrap").json()["preferences"] == {"theme": "dark"}

    rejected = client.put("/api/v1/auth/preferences", json={"theme": "neon"})
    assert rejected.status_code == 422

    for legacy in (
        {"notify_email": False},
        {"notify_browser": True},
        {"notify_weekly": False},
        {"bio": "夜间运营"},
    ):
        response = client.put("/api/v1/auth/preferences", json={"theme": "dark", **legacy})
        assert response.status_code == 422, (legacy, response.text)
    assert client.get("/api/v1/bootstrap").json()["preferences"] == {"theme": "dark"}


def test_profile_display_name_update(client):
    updated = client.patch("/api/v1/auth/me", json={"name": "运营甲"})
    assert updated.status_code == 200, updated.text
    assert updated.json()["name"] == "运营甲"
    assert client.get("/api/v1/auth/me").json()["name"] == "运营甲"

    blank = client.patch("/api/v1/auth/me", json={"name": "   "})
    assert blank.status_code == 422


def test_connection_requires_authentication(anon_client):
    assert anon_client.get("/api/v1/connection").status_code == 401
    assert anon_client.get("/api/v1/bootstrap").status_code == 401
