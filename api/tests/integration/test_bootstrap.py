"""票 66 丙-3：启动接口（GET /api/v1/bootstrap）。

Seam: HTTP admin API。一次读取给全首屏事实，且每一条都与它原来的单一来源
完全一致——聚合不能变成第二套判定：

* user == GET /api/v1/auth/me（同一次会话，逐字段相等）；
* preferences == GET /api/v1/auth/preferences；
* gateway == GET /api/v1/gateway/runtime（运行态与配置判定同源）；
* config.latest_revision == 最新一条 config revision（无 config:read 时是 null）；
* backend.version == GET /api/v1/system-status 的 backend_version。

只读：不写库、不新增会话行。
"""

from __future__ import annotations

from sqlalchemy import func, select

from l04_repo.orm import AdminSessionORM, ConfigRevisionORM


def _seed_revision(
    factory, *, revision_id: str, created_at_ms: int, status: str = "active"
) -> None:
    with factory() as session:
        session.add(
            ConfigRevisionORM(
                id=revision_id,
                artifact="active: yes\n",
                artifact_hash="hash_" + revision_id,
                adapter_id="stub",
                operator="seed",
                reason="seed",
                status=status,
                created_at_ms=created_at_ms,
            )
        )
        session.commit()


def test_bootstrap_requires_a_session(anon_client):
    assert anon_client.get("/api/v1/bootstrap").status_code == 401


def test_bootstrap_identity_is_the_same_read_as_auth_me(client):
    me = client.get("/api/v1/auth/me")
    assert me.status_code == 200, me.text

    body = client.get("/api/v1/bootstrap").json()
    assert body["user"] == me.json()
    assert body["user"]["permissions"]  # 权限清单非空，凭据才是「可以进界面」
    assert body["backend"]["version"]


def test_bootstrap_preferences_follow_the_saved_theme(client):
    assert client.get("/api/v1/bootstrap").json()["preferences"] == {"theme": "system"}

    saved = client.put("/api/v1/auth/preferences", json={"theme": "dark"})
    assert saved.status_code == 200, saved.text

    body = client.get("/api/v1/bootstrap").json()
    assert body["preferences"] == {"theme": "dark"}
    # 被启动接口取代的读取端点已经删掉（票 66），写入口仍是 PUT。API-only 部署下
    # GET 命中同路径 PUT 路由得到 405；挂载构建产物时 SPA 兜底回 404；两者都证明
    # 没有 GET 处理器。
    assert client.get("/api/v1/auth/preferences").status_code in (404, 405)


#: 票 74 起 /api/v1/gateway/runtime 额外带三个部署细节（原免登录 health 的字段）；
#: bootstrap 的 gateway 块仍只带基础探测字段，两者在去掉这三个键后逐字相等。
RUNTIME_DETAIL_KEYS = {"adapter", "ir_version", "data_plane_port"}


def test_bootstrap_gateway_block_is_the_runtime_payload(client):
    runtime = client.get("/api/v1/gateway/runtime")
    assert runtime.status_code == 200, runtime.text

    body = client.get("/api/v1/bootstrap").json()
    base_block = {k: v for k, v in runtime.json().items() if k not in RUNTIME_DETAIL_KEYS}
    assert body["gateway"] == base_block
    assert RUNTIME_DETAIL_KEYS.isdisjoint(body["gateway"])
    # 配置判定跟运行态同一份字段（右上角与系统状态页都读它）
    assert body["gateway"]["config_state"] in {"ok", "abnormal", "unknown"}
    assert body["gateway"]["config_state_label"]


def test_bootstrap_latest_revision_is_the_newest_row(engine_and_sessionmaker, client):
    _, factory = engine_and_sessionmaker
    _seed_revision(factory, revision_id="rev_old", created_at_ms=1_000)
    _seed_revision(factory, revision_id="rev_new", created_at_ms=2_000)

    latest = client.get("/api/v1/bootstrap").json()["config"]["latest_revision"]
    assert latest is not None
    assert latest["id"] == "rev_new"
    assert latest["created_at_ms"] == 2_000
    # 编号与时间都在，界面右上角的配置版本徽标只读这两个字段
    assert latest["status"] == "active"


def test_bootstrap_has_no_revision_before_the_first_apply(client):
    """还没下发过不是错误：最新版本是 null（而不是 404 让首屏整页失败）。"""
    response = client.get("/api/v1/bootstrap")
    assert response.status_code == 200, response.text
    assert response.json()["config"]["latest_revision"] is None


def test_bootstrap_hides_the_revision_from_a_customer(
    engine_and_sessionmaker, anon_client, login_cookies
):
    """配置版本不是客户的面：没有 config:read 时是 null，其余事实照给。"""
    _, factory = engine_and_sessionmaker
    _seed_revision(factory, revision_id="rev_secret", created_at_ms=5_000)

    cookies = login_cookies("customer")
    response = anon_client.get("/api/v1/bootstrap", cookies=cookies)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["config"]["latest_revision"] is None
    assert body["user"]["role"] == "customer"
    assert "config:read" not in body["user"]["permissions"]
    assert body["gateway"]["config_state"] in {"ok", "abnormal", "unknown"}


def test_bootstrap_backend_version_is_the_system_status_one(client):
    status = client.get("/api/v1/system-status")
    assert status.status_code == 200, status.text

    body = client.get("/api/v1/bootstrap").json()
    assert body["backend"]["version"] == status.json()["backend_version"]


def test_bootstrap_does_not_write(engine_and_sessionmaker, client):
    """只读聚合：版本表与会话表在请求前后一行不多。"""
    _, factory = engine_and_sessionmaker
    _seed_revision(factory, revision_id="rev_ro", created_at_ms=7_000)

    def counts() -> tuple[int, int]:
        with factory() as session:
            revisions = session.execute(
                select(func.count()).select_from(ConfigRevisionORM)
            ).scalar_one()
            sessions = session.execute(
                select(func.count()).select_from(AdminSessionORM)
            ).scalar_one()
        return int(revisions), int(sessions)

    before = counts()
    assert client.get("/api/v1/bootstrap").status_code == 200
    assert counts() == before


def test_bootstrap_is_in_the_contract(client):
    schema = client.app.openapi()
    assert "/api/v1/bootstrap" in schema["paths"]
    component = schema["components"]["schemas"]["BootstrapOut"]
    assert set(component["required"]) == {"user", "preferences", "gateway", "config", "backend"}
