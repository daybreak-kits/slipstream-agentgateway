"""OIDC 运营设置、授权码登录回调与 Personal bindings 路由（ADR-073）。"""

from __future__ import annotations

import logging
import re
from urllib.parse import quote

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.settings import get_settings
from l01_core.timeutil import now_ms
from l04_repo.orm import OidcConfigORM, OidcIdentityORM, UserORM
from l05_service import auth, oidc
from l06_api.deps import SESSION_COOKIE, current_principal, require, session_of
from l06_api.responses.oidc import (
    OidcBindingsOut,
    OidcBindStartOut,
    OidcSettingsOut,
    OidcStatusOut,
    OidcTestOut,
)

logger = logging.getLogger("slipstream.oidc")
router = APIRouter(tags=["oidc"])
_SAFE_CODE = re.compile(r"^[a-z][a-z0-9_]{0,48}$")


class OidcSettingsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    issuer: str = Field(default="", max_length=512)
    client_id: str = Field(default="", max_length=255)
    client_secret: str | None = Field(default=None, max_length=512)
    scopes: str = Field(default=oidc.DEFAULT_SCOPES, max_length=255)


class OidcTestIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    issuer: str = Field(default="", max_length=512)
    client_id: str = Field(default="", max_length=255)
    client_secret: str | None = Field(default=None, max_length=512)
    scopes: str = Field(default=oidc.DEFAULT_SCOPES, max_length=255)


def _redirect_uri(request: Request) -> str:
    return str(request.base_url).rstrip("/") + "/api/v1/auth/oidc/callback"


def _error_redirect(mode: str, code: str) -> RedirectResponse:
    safe = code if _SAFE_CODE.match(code) else "oidc_failed"
    target = "/settings/profile" if mode == "bind" else "/login"
    response = RedirectResponse(f"{target}?oidc_error={quote(safe)}", status_code=302)
    response.delete_cookie(oidc.OIDC_TX_COOKIE, path="/api/v1/auth/oidc")
    return response


def _set_tx_cookie(response: Response, state: str) -> None:
    settings = get_settings()
    response.set_cookie(
        oidc.OIDC_TX_COOKIE,
        state,
        max_age=oidc.FLOW_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        path="/api/v1/auth/oidc",
    )


def _client_ip(request: Request) -> str:
    return request.client.host if request.client is not None else ""


@router.get("/api/v1/auth/oidc/status", response_model=OidcStatusOut)
def oidc_status(session: Session = Depends(session_of)) -> dict:
    """登录页用：只暴露是否启用，不泄露 Issuer/Client ID 等运营配置。"""
    row = session.get(OidcConfigORM, 1)
    return {"enabled": bool(row is not None and row.enabled)}


@router.get("/api/v1/settings/oidc", response_model=OidcSettingsOut)
def get_oidc_settings(
    request: Request,
    session: Session = Depends(session_of),
    _principal: auth.Principal = Depends(require("settings:read")),
) -> dict:
    """运营设置·单点登录：返回生效配置与上次测试结果；客户端密钥永不回显。"""
    row = oidc.ensure_config(session)
    return oidc.config_payload(row, redirect_uri=_redirect_uri(request))


@router.put("/api/v1/settings/oidc", response_model=OidcSettingsOut)
def put_oidc_settings(
    payload: OidcSettingsIn,
    request: Request,
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("settings:write")),
) -> dict:
    """保存配置；client_secret 留空 = 沿用已存密文，填写 = 替换；启用前必须测试通过。"""
    row = oidc.save_config(
        session,
        enabled=payload.enabled,
        issuer=payload.issuer,
        client_id=payload.client_id,
        client_secret=payload.client_secret,
        scopes=payload.scopes,
        actor=principal.username,
    )
    session.commit()
    return oidc.config_payload(row, redirect_uri=_redirect_uri(request))


@router.post("/api/v1/settings/oidc/test", response_model=OidcTestOut)
def test_oidc_settings(
    payload: OidcTestIn,
    session: Session = Depends(session_of),
    _principal: auth.Principal = Depends(require("settings:write")),
) -> dict:
    """按草稿配置拉取 Discovery 并验证 JWKS；成功/失败均记录为最后一次测试结果。"""
    result = oidc.test_config(
        session,
        issuer=payload.issuer,
        client_id=payload.client_id,
        client_secret=payload.client_secret,
        scopes=payload.scopes,
    )
    session.commit()
    return result


@router.get("/api/v1/auth/oidc/login")
def oidc_login(request: Request, session: Session = Depends(session_of)) -> Response:
    """浏览器顶层跳转起点：创建 state/nonce/PKCE 状态并 302 到 IdP 授权端点。"""
    try:
        url, state, _flow = oidc.begin_flow(
            session,
            mode="login",
            user_id=None,
            redirect_uri=_redirect_uri(request),
        )
    except oidc.OidcError as exc:
        session.rollback()
        return _error_redirect("login", exc.code)
    session.commit()
    response = RedirectResponse(url, status_code=302)
    _set_tx_cookie(response, state)
    return response


@router.post("/api/v1/auth/oidc/bind/start", response_model=OidcBindStartOut)
def oidc_bind_start(
    request: Request,
    response: Response,
    principal: auth.Principal = Depends(current_principal),
    session: Session = Depends(session_of),
) -> dict:
    """已登录用户本人发起绑定：state 行记录发起人，回调必须同一登录会话。"""
    try:
        url, state, _flow = oidc.begin_flow(
            session,
            mode="bind",
            user_id=principal.admin_id,
            redirect_uri=_redirect_uri(request),
        )
    except oidc.OidcError as exc:
        session.rollback()
        raise AppError(ErrorCode.CONFLICT, f"无法发起绑定：{exc.message}") from exc
    session.commit()
    _set_tx_cookie(response, state)
    return {"authorize_url": url}


@router.get("/api/v1/auth/oidc/bindings", response_model=OidcBindingsOut)
def list_oidc_bindings(
    principal: auth.Principal = Depends(current_principal),
    session: Session = Depends(session_of),
) -> dict:
    """当前登录者自己的外部身份绑定列表；不返回其他用户。"""
    config = session.get(OidcConfigORM, 1)
    rows = session.scalars(
        select(OidcIdentityORM)
        .where(OidcIdentityORM.user_id == principal.admin_id)
        .order_by(OidcIdentityORM.created_at_ms)
    ).all()
    return {
        "provider_enabled": bool(config is not None and config.enabled),
        "bindings": [
            {
                "id": row.id,
                "issuer": row.issuer,
                "subject": row.subject,
                "created_at_ms": row.created_at_ms,
                "last_login_at_ms": row.last_login_at_ms,
            }
            for row in rows
        ],
    }


@router.get("/api/v1/auth/oidc/callback")
def oidc_callback(
    request: Request,
    state: str | None = None,
    code: str | None = None,
    error: str | None = None,
    session: Session = Depends(session_of),
) -> Response:
    """授权码回调：校验 state+浏览器事务 cookie，换令牌、验 ID Token，再走登录或绑定。"""
    mode = "login"
    try:
        flow = oidc.consume_flow(
            session,
            state=state,
            tx_state=request.cookies.get(oidc.OIDC_TX_COOKIE),
        )
        mode = flow.mode
        if error:
            code_name = "access_denied" if error == "access_denied" else "provider_error"
            raise oidc.OidcError(code_name, "身份提供方未授权本次请求", mode=mode)
        if not code:
            raise oidc.OidcError("missing_code", "回调缺少授权码", mode=mode)
        config = oidc.ensure_config(session)
        if not config.enabled:
            raise oidc.OidcError("disabled", "单点登录未启用", mode=mode)
        metadata = oidc.flow_metadata(flow)
        if config.issuer != flow.issuer or metadata.issuer_key != config.issuer:
            raise oidc.OidcError("config_changed", "单点登录配置已变化，请重新发起", mode=mode)
        try:
            secret = oidc.decrypt_secret(config.client_secret_enc)
        except oidc.OidcError as exc:
            raise oidc.OidcError("not_configured", exc.message, mode=mode) from exc
        tokens = oidc.exchange_code(
            token_endpoint=metadata.token_endpoint,
            code=code,
            redirect_uri=flow.redirect_uri,
            code_verifier=flow.code_verifier,
            client_id=config.client_id,
            client_secret=secret,
            auth_methods=metadata.token_endpoint_auth_methods_supported,
        )
        claims = oidc.verify_id_token(
            str(tokens["id_token"]),
            jwks_uri=metadata.jwks_uri,
            issuer=metadata.issuer,
            client_id=config.client_id,
            nonce=flow.nonce,
        )
        subject = str(claims["sub"])
        if mode == "bind":
            principal = auth.resolve_session(session, request.cookies.get(SESSION_COOKIE))
            if principal is None or flow.user_id is None or principal.admin_id != flow.user_id:
                raise oidc.OidcError(
                    "session_mismatch", "绑定请求与当前登录账号不匹配", mode="bind"
                )
            user = session.get(UserORM, principal.admin_id)
            if user is None or user.status != "active":
                raise oidc.OidcError("account_unavailable", "当前驭流账号不可用", mode="bind")
            oidc.bind_identity(session, issuer=config.issuer, subject=subject, user_id=user.id)
            session.commit()
            response = RedirectResponse("/settings/profile?oidc=bound", status_code=302)
            response.delete_cookie(oidc.OIDC_TX_COOKIE, path="/api/v1/auth/oidc")
            return response
        if mode != "login":
            raise oidc.OidcError("state_invalid", "未知的登录流程类型", mode="login")
        identity = oidc.find_identity(session, issuer=config.issuer, subject=subject)
        if identity is None:
            raise oidc.OidcError(
                "not_bound",
                "该 Casdoor 账号尚未绑定驭流用户，请先用本地账号登录并在个人设置中绑定",
                mode="login",
            )
        user = session.get(UserORM, identity.user_id)
        if user is None or user.status != "active":
            raise oidc.OidcError(
                "account_unavailable",
                "绑定的驭流账号不存在或已停用，请联系管理员",
                mode="login",
            )
        identity.last_login_at_ms = now_ms()
        token, _row = auth.create_session(
            session,
            admin_id=user.id,
            user_agent=request.headers.get("user-agent", ""),
            client_ip=_client_ip(request),
        )
        session.commit()
        settings = get_settings()
        response = RedirectResponse("/", status_code=302)
        response.set_cookie(
            SESSION_COOKIE,
            token,
            max_age=settings.session_ttl_seconds,
            httponly=True,
            samesite="lax",
            secure=settings.cookie_secure,
            path="/",
        )
        response.delete_cookie(oidc.OIDC_TX_COOKIE, path="/api/v1/auth/oidc")
        return response
    except oidc.OidcError as exc:
        session.rollback()
        logger.info("OIDC callback rejected: mode=%s code=%s", mode, exc.code)
        # 进入 bind 流程后的任何失败都回个人资料页；状态阶段仍按 flow 记录的模式兜底。
        target_mode = "bind" if mode == "bind" or exc.mode == "bind" else "login"
        return _error_redirect(target_mode, exc.code)
