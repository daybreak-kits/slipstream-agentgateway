"""OIDC 后端集成：配置测试门禁/密钥不回显、授权码+PKCE 登录、本人绑定与重放防护。"""

from __future__ import annotations

from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import pytest
from sqlalchemy import select
from tests.conftest import DEMO_PASSWORD, _app_client, make_admin, new_session_token

from l01_core.timeutil import now_ms
from l04_repo.orm import OidcConfigORM, OidcIdentityORM
from l05_service import oidc
from l06_api.deps import SESSION_COOKIE

ISSUER = "https://idp.example.com"
CLIENT_ID = "slipstream-console"
CLIENT_SECRET = "S3cret-idp-client-value"


def _metadata() -> oidc.OidcMetadata:
    return oidc.validate_metadata(
        {
            "issuer": ISSUER,
            "authorization_endpoint": ISSUER + "/authorize",
            "token_endpoint": ISSUER + "/token",
            "userinfo_endpoint": ISSUER + "/userinfo",
            "jwks_uri": ISSUER + "/jwks",
            "response_types_supported": ["code"],
            "code_challenge_methods_supported": ["S256"],
            "token_endpoint_auth_methods_supported": ["client_secret_basic"],
            "id_token_signing_alg_values_supported": ["RS256", "ES256"],
        },
        expected_issuer=ISSUER,
    )


def _draft(**overrides) -> dict:
    base = {
        "issuer": ISSUER + "/",
        "client_id": CLIENT_ID,
        "client_secret": CLIENT_SECRET,
        "scopes": "openid profile email",
    }
    base.update(overrides)
    return base


def _probe(monkeypatch) -> None:
    metadata = _metadata()

    def fake_probe(issuer: str, *, client=None):
        if oidc.normalize_issuer(issuer) != ISSUER:
            raise oidc.OidcError(
                "discovery_invalid", "发现文档的 issuer 与填写的 Issuer URL 不一致"
            )
        return metadata

    monkeypatch.setattr(oidc, "probe_provider", fake_probe)
    return metadata


def _enable_oidc(client, monkeypatch) -> None:
    metadata = _probe(monkeypatch)
    monkeypatch.setattr(oidc, "discover_metadata", lambda issuer, client=None: metadata)
    tested = client.post("/api/v1/settings/oidc/test", json=_draft())
    assert tested.status_code == 200, tested.text
    assert tested.json()["ok"] is True
    saved = client.put("/api/v1/settings/oidc", json={**_draft(), "enabled": True})
    assert saved.status_code == 200, saved.text
    assert saved.json()["enabled"] is True


def _bound_user(factory, *, subject: str, role: str = "customer") -> str:
    user_id = make_admin(
        factory, username="oidc-user-" + uuid4().hex[:8], role=role, password=DEMO_PASSWORD
    )
    with factory() as session:
        session.add(
            OidcIdentityORM(
                id="oid_" + uuid4().hex,
                issuer=ISSUER,
                subject=subject,
                user_id=user_id,
                created_at_ms=now_ms(),
                last_login_at_ms=None,
            )
        )
        session.commit()
    return user_id


def _fake_tokens(monkeypatch, *, subject: str, captured: dict | None = None) -> None:
    def exchange(**kwargs):
        if captured is not None:
            captured.update(kwargs)
        return {"id_token": "fake.id.token", "access_token": "not-used"}

    monkeypatch.setattr(oidc, "exchange_code", exchange)
    monkeypatch.setattr(
        oidc,
        "verify_id_token",
        lambda token, **kwargs: {"sub": subject, "iss": ISSUER, "aud": CLIENT_ID},
    )


def _state_from(location: str) -> str:
    return parse_qs(urlsplit(location).query)["state"][0]


def test_oidc_settings_test_gate_secret_write_only_and_permissions(
    client, engine_and_sessionmaker, monkeypatch
):
    _, factory = engine_and_sessionmaker
    initial = client.get("/api/v1/settings/oidc")
    assert initial.status_code == 200, initial.text
    body = initial.json()
    assert body["enabled"] is False and body["has_client_secret"] is False
    assert body["redirect_uri"] == "http://testserver/api/v1/auth/oidc/callback"
    assert _app_client(factory).get("/api/v1/auth/oidc/status").json() == {"enabled": False}

    # 未测试不能启用；失败测试也不能启用。
    refused = client.put("/api/v1/settings/oidc", json={**_draft(), "enabled": True})
    assert refused.status_code == 409, refused.text
    _probe(monkeypatch)
    failed_probe = client.post(
        "/api/v1/settings/oidc/test", json=_draft(issuer="https://wrong.example.com")
    )
    assert failed_probe.status_code == 200, failed_probe.text
    assert failed_probe.json()["ok"] is False
    assert "issuer" in failed_probe.json()["message"]
    assert (
        client.put("/api/v1/settings/oidc", json={**_draft(), "enabled": True}).status_code == 409
    )

    tested = client.post("/api/v1/settings/oidc/test", json=_draft())
    assert tested.json()["ok"] is True, tested.text
    assert tested.json()["metadata"]["token_endpoint"] == ISSUER + "/token"
    # 测试通过后改任意影响配置的字段都必须重新测试。
    changed = client.put(
        "/api/v1/settings/oidc", json={**_draft(scopes="openid email"), "enabled": True}
    )
    assert changed.status_code == 409, changed.text
    wrong_secret = client.put(
        "/api/v1/settings/oidc",
        json={**_draft(client_secret="another-secret"), "enabled": True},
    )
    assert wrong_secret.status_code == 409, wrong_secret.text

    # 以禁用状态保存一份已偏离测试指纹的配置：GET 必须如实标记失效，不能展示旧成功。
    stale = client.put(
        "/api/v1/settings/oidc",
        json={**_draft(scopes="openid email"), "enabled": False},
    )
    assert stale.status_code == 200, stale.text
    stale_body = stale.json()
    assert stale_body["enabled"] is False
    assert stale_body["tested"] is False and stale_body["test_ok"] is False
    assert stale_body["metadata"] is None and stale_body["test_error"]

    saved = client.put("/api/v1/settings/oidc", json={**_draft(), "enabled": True})
    assert saved.status_code == 200, saved.text
    safe = saved.json()
    assert safe["enabled"] is True and safe["tested"] is True
    assert safe["has_client_secret"] is True
    assert safe["metadata"]["jwks_uri"] == ISSUER + "/jwks"
    assert CLIENT_SECRET not in saved.text
    got = client.get("/api/v1/settings/oidc")
    assert CLIENT_SECRET not in got.text and '"client_secret"' not in got.text
    with factory() as session:
        row = session.get(OidcConfigORM, 1)
        assert row is not None and row.enabled is True
        assert row.client_secret_enc and CLIENT_SECRET not in row.client_secret_enc
        assert oidc.decrypt_secret(row.client_secret_enc) == CLIENT_SECRET
    assert _app_client(factory).get("/api/v1/auth/oidc/status").json() == {"enabled": True}

    # 默认分销商没有 settings:read/write；OIDC 运营配置与测试都进不去。
    reseller_id = make_admin(factory, username="oidc-reseller-" + uuid4().hex[:6], role="reseller")
    reseller = _app_client(factory)
    reseller.cookies.set(SESSION_COOKIE, new_session_token(factory, reseller_id))
    assert reseller.get("/api/v1/settings/oidc").status_code == 403
    assert (
        reseller.put("/api/v1/settings/oidc", json={**_draft(), "enabled": True}).status_code == 403
    )
    assert reseller.post("/api/v1/settings/oidc/test", json=_draft()).status_code == 403
    # 未登录者不能读运营配置；登录页只能看到公开的 enabled 布尔。
    anonymous = _app_client(factory)
    assert anonymous.get("/api/v1/settings/oidc").status_code == 401
    assert anonymous.post("/api/v1/settings/oidc/test", json=_draft()).status_code == 401


def test_login_authorization_code_pkce_mints_existing_session_and_is_one_time(
    client, anon_client, engine_and_sessionmaker, monkeypatch
):
    _, factory = engine_and_sessionmaker
    _enable_oidc(client, monkeypatch)
    user_id = _bound_user(factory, subject="idp-sub-login")
    captured: dict = {}
    _fake_tokens(monkeypatch, subject="idp-sub-login", captured=captured)
    previous_browser = _app_client(factory)
    previous_browser.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    assert previous_browser.get("/api/v1/auth/me").status_code == 200

    started = anon_client.get("/api/v1/auth/oidc/login", follow_redirects=False)
    assert started.status_code == 302, started.text
    location = started.headers["location"]
    assert location.startswith(ISSUER + "/authorize?")
    query = parse_qs(urlsplit(location).query)
    assert query["response_type"] == ["code"]
    assert query["client_id"] == [CLIENT_ID]
    assert query["scope"] == ["openid profile email"]
    assert query["redirect_uri"] == ["http://testserver/api/v1/auth/oidc/callback"]
    assert query["code_challenge_method"] == ["S256"]
    assert len(query["state"][0]) >= 32 and len(query["nonce"][0]) >= 32
    assert len(query["code_challenge"][0]) >= 43
    state = query["state"][0]
    tx_cookie = anon_client.cookies.get(oidc.OIDC_TX_COOKIE)
    assert tx_cookie == state
    assert anon_client.get("/api/v1/auth/me").status_code == 401

    callback = anon_client.get(
        "/api/v1/auth/oidc/callback",
        params={"state": state, "code": "idp-code-1"},
        follow_redirects=False,
    )
    assert callback.status_code == 302, callback.text
    assert callback.headers["location"] == "/"
    assert captured["code"] == "idp-code-1"
    assert captured["client_id"] == CLIENT_ID
    assert captured["client_secret"] == CLIENT_SECRET
    assert captured["redirect_uri"] == "http://testserver/api/v1/auth/oidc/callback"
    assert captured["code_verifier"] and captured["code_verifier"] != query["code_challenge"][0]
    assert oidc.pkce_challenge(captured["code_verifier"]) == query["code_challenge"][0]
    assert captured["auth_methods"] == ("client_secret_basic",)
    me = anon_client.get("/api/v1/auth/me")
    assert me.status_code == 200, me.text
    assert me.json()["id"] == user_id and me.json()["role"] == "customer"
    # OIDC 登录与本地登录共用 create_session：同账号旧浏览器会话必须被吊销。
    assert previous_browser.get("/api/v1/auth/me").status_code == 401
    with factory() as session:
        identity = session.scalars(
            select(OidcIdentityORM).where(OidcIdentityORM.subject == "idp-sub-login")
        ).one()
        assert identity.last_login_at_ms is not None

    # 同一 state 不能重放（即使把旧的事务 cookie 塞回来）。
    anon_client.cookies.set(oidc.OIDC_TX_COOKIE, tx_cookie, path="/api/v1/auth/oidc")
    replay = anon_client.get(
        "/api/v1/auth/oidc/callback",
        params={"state": state, "code": "idp-code-1"},
        follow_redirects=False,
    )
    assert replay.status_code == 302
    assert replay.headers["location"] == "/login?oidc_error=state_used"


def test_callback_rejects_tampered_state_and_unbound_login_without_session(
    client, anon_client, engine_and_sessionmaker, monkeypatch
):
    _, factory = engine_and_sessionmaker
    _enable_oidc(client, monkeypatch)
    _fake_tokens(monkeypatch, subject="idp-sub-unbound")
    started = anon_client.get("/api/v1/auth/oidc/login", follow_redirects=False)
    state = _state_from(started.headers["location"])
    mismatched = anon_client.get(
        "/api/v1/auth/oidc/callback",
        params={"state": state + "tampered", "code": "x"},
        follow_redirects=False,
    )
    assert mismatched.status_code == 302
    assert mismatched.headers["location"] == "/login?oidc_error=state_mismatch"
    assert anon_client.get("/api/v1/auth/me").status_code == 401

    # 未绑定的外部账号默认拒绝（JIT 关闭），不建用户、不发会话。
    restarted = anon_client.get("/api/v1/auth/oidc/login", follow_redirects=False)
    state = _state_from(restarted.headers["location"])
    with factory() as session:
        before_users = len(session.scalars(select(OidcIdentityORM)).all())
    unbound = anon_client.get(
        "/api/v1/auth/oidc/callback",
        params={"state": state, "code": "valid-code"},
        follow_redirects=False,
    )
    assert unbound.status_code == 302
    assert unbound.headers["location"] == "/login?oidc_error=not_bound"
    assert anon_client.get("/api/v1/auth/me").status_code == 401
    with factory() as session:
        assert len(session.scalars(select(OidcIdentityORM)).all()) == before_users


def test_bind_is_self_service_session_bound_and_enables_later_oidc_login(
    client, anon_client, engine_and_sessionmaker, monkeypatch
):
    _, factory = engine_and_sessionmaker
    _enable_oidc(client, monkeypatch)
    me = client.get("/api/v1/auth/me").json()
    assert client.get("/api/v1/auth/oidc/bindings").json()["bindings"] == []

    started = client.post("/api/v1/auth/oidc/bind/start")
    assert started.status_code == 200, started.text
    state = _state_from(started.json()["authorize_url"])
    assert client.cookies.get(oidc.OIDC_TX_COOKIE) == state
    _fake_tokens(monkeypatch, subject="idp-sub-admin")
    bound = client.get(
        "/api/v1/auth/oidc/callback",
        params={"state": state, "code": "bind-code"},
        follow_redirects=False,
    )
    assert bound.status_code == 302, bound.text
    assert bound.headers["location"] == "/settings/profile?oidc=bound"
    bindings = client.get("/api/v1/auth/oidc/bindings").json()
    assert bindings["provider_enabled"] is True
    assert len(bindings["bindings"]) == 1
    assert bindings["bindings"][0]["subject"] == "idp-sub-admin"
    assert bindings["bindings"][0]["issuer"] == ISSUER
    with factory() as session:
        binding = session.scalars(select(OidcIdentityORM)).one()
        assert binding.user_id == me["id"] and binding.last_login_at_ms is None

    # 之后未登录浏览器可用该身份提供方账号登录成同一驭流用户（角色仍由本地决定）。
    started_login = anon_client.get("/api/v1/auth/oidc/login", follow_redirects=False)
    login_state = _state_from(started_login.headers["location"])
    logged_in = anon_client.get(
        "/api/v1/auth/oidc/callback",
        params={"state": login_state, "code": "login-code"},
        follow_redirects=False,
    )
    assert logged_in.status_code == 302 and logged_in.headers["location"] == "/"
    assert anon_client.get("/api/v1/auth/me").json()["id"] == me["id"]


def test_bind_rejects_identity_already_bound_to_another_user(
    client, engine_and_sessionmaker, monkeypatch
):
    _, factory = engine_and_sessionmaker
    _enable_oidc(client, monkeypatch)
    other_id = _bound_user(factory, subject="idp-sub-other", role="reseller")
    started = client.post("/api/v1/auth/oidc/bind/start")
    state = _state_from(started.json()["authorize_url"])
    _fake_tokens(monkeypatch, subject="idp-sub-other")
    refused = client.get(
        "/api/v1/auth/oidc/callback",
        params={"state": state, "code": "bind-code"},
        follow_redirects=False,
    )
    assert refused.status_code == 302
    assert refused.headers["location"] == "/settings/profile?oidc_error=already_bound"
    with factory() as session:
        binding = session.scalars(
            select(OidcIdentityORM).where(OidcIdentityORM.subject == "idp-sub-other")
        ).one()
        assert binding.user_id == other_id
    assert client.get("/api/v1/auth/oidc/bindings").json()["bindings"] == []
    me = client.get("/api/v1/auth/me").json()
    with factory() as session:
        with pytest.raises(oidc.OidcError) as excinfo:
            oidc.bind_identity(
                session, issuer=ISSUER, subject="idp-sub-other", user_id=me["id"]
            )
    assert excinfo.value.code == "already_bound"
    assert "身份提供方" in excinfo.value.message
    assert "casdoor" not in excinfo.value.message.lower()
