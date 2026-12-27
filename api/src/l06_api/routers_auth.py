"""Console session routes: login, logout, current identity (ticket 02).

Cookie policy: httpOnly (no JS access), SameSite=Lax (blocks cross-site POST
CSRF while keeping top-level navigation), Path=/, absolute Max-Age from
settings.session_ttl_seconds, Secure when SLIPSTREAM_COOKIE_SECURE=1 (required
behind TLS in production; left off for the local http:// dev server).
"""

from __future__ import annotations

import json
import uuid

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.settings import get_settings
from l01_core.timeutil import ms_to_iso, now_ms
from l04_repo.orm import UserORM
from l05_service import auth, rbac, roles
from l05_service.settings_schema import THEMES
from l06_api.deps import (
    SESSION_COOKIE,
    UNAUTHENTICATED_MESSAGE,
    current_principal,
    session_of,
)
from l06_api.responses.apikeys import (
    AuthMeOut,
    AuthUserOut,
    ChangePasswordOut,
    LoginNoticeOut,
    LoginOut,
    LogoutOut,
    UserPreferencesOut,
)
from l06_api.schemas import SelfPasswordChange

router = APIRouter(tags=["auth"])


class LoginIn(BaseModel):
    """Console credentials; length caps keep the hash cost bounded."""

    username: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=1, max_length=256)


class ProfileIn(BaseModel):
    """个人资料：目前只开放显示名，登录名/角色由管理员维护。"""

    name: str = Field(min_length=1, max_length=255)


class PreferencesIn(BaseModel):
    """用户设置（票 63：只保留主题），按账号存进 users.preferences_json。

    旧的通知/简介字段只存不投递，已随票 63 删除；extra="forbid" 让旧客户端
    显式收到 422，而不是以为保存成功。
    """

    model_config = ConfigDict(extra="forbid")

    theme: str = Field(default="system", max_length=16)


def _client_ip(request: Request) -> str:
    return request.client.host if request.client is not None else ""


def _throttled_login_response(request: Request, exc: AppError) -> JSONResponse:
    """429 for a login budget with Retry-After; same JSON envelope as AppError."""
    retry_after = max(1, int(exc.details.get("retry_after_seconds") or 1))
    request_id = getattr(request.state, "request_id", "") or uuid.uuid4().hex
    return JSONResponse(
        status_code=exc.status_code,
        content=exc.to_payload(request_id),
        headers={"Retry-After": str(retry_after), "X-Request-Id": request_id},
    )


@router.get("/api/v1/auth/login-notice", response_model=LoginNoticeOut)
def login_notice(session: Session = Depends(session_of)) -> dict:
    """Let the login page warn about a shipped default password before anyone logs in.

    Readable without a session on purpose (the warning has to precede the form),
    which is why the answer is one boolean: see EXEMPT_PATHS in auth_middleware.
    """
    return {"default_password": auth.any_admin_uses_default_password(session)}


@router.post("/api/v1/auth/login", response_model=LoginOut)
def login(
    payload: LoginIn,
    request: Request,
    response: Response,
    session: Session = Depends(session_of),
) -> dict:
    """Verify credentials (users table, ADR-019), mint a DB session, set the cookie."""
    try:
        user = auth.authenticate(
            session,
            username=payload.username.strip(),
            password=payload.password,
            client_ip=_client_ip(request),
        )
    except AppError as exc:
        if exc.code is ErrorCode.RATE_LIMITED:
            return _throttled_login_response(request, exc)
        raise
    settings = get_settings()
    token, _row = auth.create_session(
        session,
        admin_id=user.id,
        user_agent=request.headers.get("user-agent", ""),
        client_ip=_client_ip(request),
    )
    session.commit()
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=settings.session_ttl_seconds,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        path="/",
    )
    permissions = roles.permissions_for(session, user.role or rbac.BUILTIN_ROLE_CUSTOMER)
    return {
        "user": auth.to_public(user, permissions),
        "expires_in": settings.session_ttl_seconds,
    }


@router.post("/api/v1/auth/logout", response_model=LogoutOut)
def logout(request: Request, response: Response, session: Session = Depends(session_of)) -> dict:
    """Idempotent: revoke the presented session (if any) and clear the cookie."""
    auth.revoke_session(session, request.cookies.get(SESSION_COOKIE))
    session.commit()
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"ok": True}


@router.get("/api/v1/auth/me", response_model=AuthMeOut)
def me(
    principal: auth.Principal = Depends(current_principal),
    session: Session = Depends(session_of),
) -> dict:
    """Identity + live permission list; the SPA gates navigation on it."""
    user = session.get(UserORM, principal.admin_id)
    if user is None or user.status != "active":
        raise AppError(ErrorCode.UNAUTHORIZED, UNAUTHENTICATED_MESSAGE)
    payload = auth.to_public(user, principal.permissions)
    payload["expires_at"] = ms_to_iso(principal.expires_at_ms)
    payload["auth_disabled"] = False
    return payload


@router.patch("/api/v1/auth/me", response_model=AuthUserOut)
def update_me(
    payload: ProfileIn,
    principal: auth.Principal = Depends(current_principal),
    session: Session = Depends(session_of),
) -> dict:
    """用户设置·个人资料：登录者可改自己的显示名，登录名与角色由管理员维护。"""
    user = session.get(UserORM, principal.admin_id)
    if user is None or user.status != "active":
        raise AppError(ErrorCode.UNAUTHORIZED, UNAUTHENTICATED_MESSAGE)
    name = payload.name.strip()
    if not name:
        raise AppError(ErrorCode.VALIDATION_ERROR, "显示名不能为空")
    user.name = name
    user.updated_at_ms = now_ms()
    session.commit()
    return auth.to_public(user, principal.permissions)


@router.post("/api/v1/auth/change-password", response_model=ChangePasswordOut)
def change_password(
    payload: SelfPasswordChange,
    principal: auth.Principal = Depends(current_principal),
    session: Session = Depends(session_of),
) -> dict:
    """自助改密（ADR-019）：验证旧密码后设置新密码。

    其他已登录会话全部吊销，当前会话保留（改密请求本身正在使用它）；旧密码
    错误返回 401，与登录共用同一句文案，不区分账号是否存在。
    """
    user = session.get(UserORM, principal.admin_id)
    if user is None or user.status != "active":
        raise AppError(ErrorCode.UNAUTHORIZED, UNAUTHENTICATED_MESSAGE)
    if not auth.verify_password(payload.old_password, user.password_hash):
        raise AppError(ErrorCode.UNAUTHORIZED, "旧密码不正确")
    user.password_hash = auth.hash_password(payload.new_password)
    user.updated_at_ms = now_ms()
    revoked = auth.revoke_other_sessions(session, principal.session_id, principal.admin_id)
    session.commit()
    return {"ok": True, "revoked_sessions": revoked}


# ── 用户设置：主题（ticket 16；票 63 删去通知/简介）──────────────────────────
# 存在 users.preferences_json 里（W2 表结构）；运营设置只遍历 SETTING_FIELDS，
# 所以个人设置不会混进运营设置列表。
DEFAULT_PREFERENCES: dict[str, object] = {
    "theme": "system",
}


def _read_preferences(session: Session, admin_id: str) -> dict:
    """Stored preferences merged onto defaults; unknown/invalid stored keys are dropped."""
    merged = dict(DEFAULT_PREFERENCES)
    user = session.get(UserORM, admin_id)
    if user is None:
        return merged
    try:
        stored = json.loads(user.preferences_json or "{}")
    except json.JSONDecodeError:
        return merged
    if not isinstance(stored, dict):
        return merged
    theme = stored.get("theme")
    if theme in THEMES:
        merged["theme"] = theme
    return merged


@router.put("/api/v1/auth/preferences", response_model=UserPreferencesOut)
def put_preferences(
    payload: PreferencesIn,
    principal: auth.Principal = Depends(current_principal),
    session: Session = Depends(session_of),
) -> dict:
    """保存主题；theme 只接受 light/dark/system。"""
    theme = payload.theme.strip().lower()
    if theme not in THEMES:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"主题只能选 {THEMES}",
            details={"theme": payload.theme},
        )
    values: dict[str, object] = {"theme": theme}
    user = session.get(UserORM, principal.admin_id)
    if user is None:
        raise AppError(ErrorCode.NOT_FOUND, "当前账号不存在")
    user.preferences_json = json.dumps(values, ensure_ascii=False)
    user.updated_at_ms = now_ms()
    session.commit()
    return values
