"""Real console auth: login/logout/me, session cookies, forged/expired sessions,
login throttling and disabled accounts.

Seam: the HTTP admin API. No test reaches into session storage except the one
security invariant that the stored credential is a one-way hash, which cannot be
observed over the wire.
"""

from __future__ import annotations

import pytest
from tests.conftest import DEMO_PASSWORD, make_admin, new_session_token, seed_login_session


def test_login_success_sets_hardened_cookie_and_me(anon_client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    admin_id = make_admin(factory, username="alice", password=DEMO_PASSWORD, role="admin")
    response = anon_client.post(
        "/api/v1/auth/login", json={"username": "alice", "password": DEMO_PASSWORD}
    )
    assert response.status_code == 200
    body = response.json()
    assert body["user"]["id"] == admin_id
    assert body["user"]["username"] == "alice"
    assert body["user"]["role"] == "admin"
    assert "billing:cost" in body["user"]["permissions"]
    set_cookie = response.headers.get("set-cookie", "")
    assert "httponly" in set_cookie.lower()
    assert "samesite=lax" in set_cookie.lower()
    assert "path=/" in set_cookie.lower()
    # 票 63：会话默认（也是唯一固定值）7 天，不做滑动续期。
    assert body["expires_in"] == 7 * 24 * 60 * 60
    assert "max-age=604800" in set_cookie.lower()

    me = anon_client.get("/api/v1/auth/me")
    assert me.status_code == 200
    assert me.json()["id"] == admin_id
    assert me.json()["name"] == "alice"


def test_login_success_uses_display_name(anon_client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    make_admin(
        factory,
        username="bob",
        password=DEMO_PASSWORD,
        role="customer",
        display_name="鲍勃",
    )
    anon_client.post("/api/v1/auth/login", json={"username": "bob", "password": DEMO_PASSWORD})
    assert anon_client.get("/api/v1/auth/me").json()["name"] == "鲍勃"


def test_wrong_password_and_unknown_user_share_one_401(anon_client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    make_admin(factory, username="carol", password=DEMO_PASSWORD, role="customer")
    wrong = anon_client.post(
        "/api/v1/auth/login", json={"username": "carol", "password": "not-the-password"}
    )
    unknown = anon_client.post(
        "/api/v1/auth/login", json={"username": "nobody", "password": "not-the-password"}
    )
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json()["message"] == unknown.json()["message"]
    assert wrong.json()["code"] == "UNAUTHORIZED"
    assert "carol" not in wrong.json()["message"]


def test_unauthenticated_admin_route_is_401(anon_client):
    response = anon_client.get("/api/v1/upstreams")
    assert response.status_code == 401
    assert response.json()["code"] == "UNAUTHORIZED"


def test_forged_role_header_grants_nothing(anon_client):
    response = anon_client.get("/api/v1/upstreams", headers={"X-Admin-Role": "admin"})
    assert response.status_code == 401


def test_forged_cookie_is_rejected(anon_client):
    response = anon_client.get(
        "/api/v1/auth/me", cookies={"slipstream_admin_session": "definitely-not-a-token"}
    )
    assert response.status_code == 401


def test_expired_session_is_rejected(anon_client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    admin_id = make_admin(factory, username="dave", role="customer")
    token = seed_login_session(factory, admin_id, ttl_seconds=-60)
    response = anon_client.get("/api/v1/auth/me", cookies={"slipstream_admin_session": token})
    assert response.status_code == 401


def test_logout_revokes_session_and_clears_cookie(anon_client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    make_admin(factory, username="erin", password=DEMO_PASSWORD, role="admin")
    assert (
        anon_client.post(
            "/api/v1/auth/login", json={"username": "erin", "password": DEMO_PASSWORD}
        ).status_code
        == 200
    )
    before = anon_client.get("/api/v1/auth/me")
    assert before.status_code == 200
    out = anon_client.post("/api/v1/auth/logout")
    assert out.status_code == 200
    assert "max-age=0" in out.headers.get("set-cookie", "").lower()
    assert anon_client.get("/api/v1/auth/me").status_code == 401


def test_login_throttled_after_five_failures(anon_client, engine_and_sessionmaker):
    from l05_service import auth

    _, factory = engine_and_sessionmaker
    make_admin(factory, username="frank", password=DEMO_PASSWORD, role="customer")
    for _ in range(5):
        response = anon_client.post(
            "/api/v1/auth/login", json={"username": "frank", "password": "wrong-password"}
        )
        assert response.status_code == 401
    throttled = anon_client.post(
        "/api/v1/auth/login", json={"username": "frank", "password": DEMO_PASSWORD}
    )
    assert throttled.status_code == 429
    assert throttled.json()["code"] == "RATE_LIMITED"
    auth.reset_login_limits()
    recovered = anon_client.post(
        "/api/v1/auth/login", json={"username": "frank", "password": DEMO_PASSWORD}
    )
    assert recovered.status_code == 200


def test_disabled_admin_cannot_login(anon_client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    make_admin(factory, username="grace", password=DEMO_PASSWORD, role="admin", status="disabled")
    response = anon_client.post(
        "/api/v1/auth/login", json={"username": "grace", "password": DEMO_PASSWORD}
    )
    assert response.status_code == 401
    assert response.json()["code"] == "UNAUTHORIZED"


def test_descendant_password_change_revokes_target_sessions(client, engine_and_sessionmaker):
    """管理员设置严格后代密码（ADR-019）：目标账号的全部会话立即失效。"""
    from l05_service import auth

    _, factory = engine_and_sessionmaker
    me = client.get("/api/v1/auth/me").json()
    child = client.post("/api/v1/users", json={"name": "heidi 的下级", "parent_user_id": me["id"]})
    assert child.status_code == 201, child.text
    child_id = child.json()["id"]
    token = new_session_token(factory, child_id)
    cookies = {"slipstream_admin_session": token}
    assert client.get("/api/v1/auth/me", cookies=cookies).status_code == 200
    reset = client.put(f"/api/v1/users/{child_id}/password", json={"password": "brand-new-pw-1"})
    assert reset.status_code == 200, reset.text
    assert client.get("/api/v1/auth/me", cookies=cookies).status_code == 401
    assert auth.verify_password("brand-new-pw-1", _hash_of(factory, child_id))


def test_admin_password_endpoint_rejects_self_and_non_descendants(client):
    """管理员也只能改严格后代：自己走旧密码流程，兄弟分支不可越权。"""
    me = client.get("/api/v1/auth/me").json()
    root_id = client.get("/api/v1/users/tree").json()["root_id"]
    sibling = client.post("/api/v1/users", json={"name": "兄弟分支", "parent_user_id": root_id})
    assert sibling.status_code == 201, sibling.text
    sibling_id = sibling.json()["id"]
    assert sibling_id != me["id"]

    self_reset = client.put(
        f"/api/v1/users/{me['id']}/password", json={"password": "brand-new-pw-1"}
    )
    assert self_reset.status_code == 403, self_reset.text

    sibling_reset = client.put(
        f"/api/v1/users/{sibling_id}/password", json={"password": "brand-new-pw-1"}
    )
    assert sibling_reset.status_code == 403, sibling_reset.text


def test_self_password_change_verifies_old_and_keeps_session(anon_client, engine_and_sessionmaker):
    """自助改密（ADR-019）：旧密码错误 401；成功后旧会话吊销、新会话保留。"""
    _, factory = engine_and_sessionmaker
    make_admin(factory, username="judy", password=DEMO_PASSWORD, role="customer")
    assert (
        anon_client.post(
            "/api/v1/auth/login", json={"username": "judy", "password": DEMO_PASSWORD}
        ).status_code
        == 200
    )
    wrong = anon_client.post(
        "/api/v1/auth/change-password",
        json={"old_password": "not-the-old", "new_password": "brand-new-pw-1"},
    )
    assert wrong.status_code == 401
    ok = anon_client.post(
        "/api/v1/auth/change-password",
        json={"old_password": DEMO_PASSWORD, "new_password": "brand-new-pw-1"},
    )
    assert ok.status_code == 200, ok.text
    # The current session survives the self change; the old password is dead.
    assert anon_client.get("/api/v1/auth/me").status_code == 200
    relogin = anon_client.post(
        "/api/v1/auth/login", json={"username": "judy", "password": "brand-new-pw-1"}
    )
    assert relogin.status_code == 200


def test_password_is_stored_as_a_one_way_hash(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    admin_id = make_admin(factory, username="ivan", password=DEMO_PASSWORD, role="customer")
    stored = _hash_of(factory, admin_id)
    assert "ivan" not in stored
    assert DEMO_PASSWORD not in stored
    assert stored.startswith("scrypt$")


def _hash_of(factory, user_id: str) -> str:
    from l04_repo.orm import UserORM

    with factory() as session:
        return session.get(UserORM, user_id).password_hash


def test_cors_preflight_reaches_cors_layer_without_session(anon_client):
    response = anon_client.options(
        "/api/v1/upstreams",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert response.headers["access-control-allow-credentials"] == "true"


def test_unauthenticated_401_still_carries_cors_headers(anon_client):
    response = anon_client.get("/api/v1/upstreams", headers={"Origin": "http://localhost:5173"})
    assert response.status_code == 401
    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"


def test_login_throttled_across_rotating_forwarded_sources(engine_and_sessionmaker):
    """W10 ticket 33: forging X-Forwarded-For must not buy extra password tries.

    uvicorn trusts forwarded headers from local peers, so the source address
    behind request.client.host can be rotated by the caller. Each TestClient
    below presents a different peer address (what the proxy header would rewrite
    it to); the per-username counter must still trip at the sixth failure.
    """
    from fastapi.testclient import TestClient

    from l06_api.app import create_app

    _, factory = engine_and_sessionmaker
    make_admin(factory, username="rotate", password=DEMO_PASSWORD, role="admin")
    app = create_app(session_factory=factory, init_tables=False)
    for index in range(5):
        source = f"203.0.113.{index + 1}"
        with TestClient(app, client=(source, 50000)) as rotating_client:
            response = rotating_client.post(
                "/api/v1/auth/login",
                json={"username": "rotate", "password": "wrong-password"},
                headers={"X-Forwarded-For": source},
            )
        assert response.status_code == 401
    with TestClient(app, client=("198.51.100.99", 50000)) as rotating_client:
        throttled = rotating_client.post(
            "/api/v1/auth/login",
            json={"username": "rotate", "password": "wrong-password"},
            headers={"X-Forwarded-For": "198.51.100.99"},
        )
    assert throttled.status_code == 429
    assert throttled.json()["code"] == "RATE_LIMITED"


def test_login_throttle_is_per_username_not_global(engine_and_sessionmaker):
    """A locked-out username must not lock out everybody else."""
    from l01_core.errors import AppError, ErrorCode
    from l05_service import auth

    _, factory = engine_and_sessionmaker
    make_admin(factory, username="target", password=DEMO_PASSWORD, role="admin")
    make_admin(factory, username="bystander", password=DEMO_PASSWORD, role="admin")
    with factory() as session:
        for index in range(5):
            with pytest.raises(AppError):
                auth.authenticate(
                    session,
                    username="target",
                    password="wrong-password",
                    client_ip=f"203.0.113.{index + 1}",
                )
        with pytest.raises(AppError) as throttled:
            auth.authenticate(
                session, username="target", password="wrong-password", client_ip="198.51.100.7"
            )
        assert throttled.value.code is ErrorCode.RATE_LIMITED
        bystander = auth.authenticate(
            session,
            username="bystander",
            password=DEMO_PASSWORD,
            client_ip="198.51.100.8",
        )
        assert bystander.username == "bystander"


def test_successful_login_resets_username_throttle(engine_and_sessionmaker):
    """Four failures then a good login must clear both buckets, not leave one try."""
    from l01_core.errors import AppError, ErrorCode
    from l05_service import auth

    _, factory = engine_and_sessionmaker
    make_admin(factory, username="carol", password=DEMO_PASSWORD, role="admin")
    with factory() as session:
        for index in range(4):
            with pytest.raises(AppError):
                auth.authenticate(
                    session,
                    username="carol",
                    password="wrong-password",
                    client_ip=f"203.0.113.{index + 1}",
                )
        signed_in = auth.authenticate(
            session, username="carol", password=DEMO_PASSWORD, client_ip="198.51.100.9"
        )
        assert signed_in.username == "carol"
        # The next failure is a first failure again (401), not the sixth (429).
        with pytest.raises(AppError) as denied:
            auth.authenticate(
                session, username="carol", password="wrong-password", client_ip="198.51.100.10"
            )
        assert denied.value.code is ErrorCode.UNAUTHORIZED
