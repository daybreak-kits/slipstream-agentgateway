"""FastAPI application factory (docs/archive/PLAN.md §3: control plane on 3700)."""

from __future__ import annotations

import json
import logging
import uuid

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker
from starlette.datastructures import MutableHeaders
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.gzip import GZipMiddleware

from l01_core.cors import cors_origins
from l01_core.crypto import AesGcmBox, SecretBox
from l01_core.errors import AppError, ErrorCode
from l01_core.settings import DEV_ADMIN_PASSWORD, DEV_SECRET_KEY, get_settings
from l04_repo.base import init_db, make_engine, make_sessionmaker
from l04_repo.orm import ApiKeyORM, UpstreamORM
from l04_repo.repository import ensure_settings_row
from l05_service import auth, auto_public, gateway_addresses, roles, runtime_status, user_tree
from l05_service.concurrency import unique_conflict
from l06_api.adapter_factory import get_adapter
from l06_api.auth_middleware import AdminSessionMiddleware
from l06_api.error_text import validation_error_lines
from l06_api.mcp_runtime_factory import make_mcp_runtime
from l06_api.money_filter import MoneyVisibilityMiddleware
from l06_api.routers_apikeys import router as apikeys_router
from l06_api.routers_auth import router as auth_router
from l06_api.routers_availability import router as availability_router
from l06_api.routers_billing import router as billing_router
from l06_api.routers_bills import router as bills_router
from l06_api.routers_bootstrap import router as bootstrap_router
from l06_api.routers_config import router as config_router
from l06_api.routers_health import router as health_router
from l06_api.routers_ledger import router as ledger_router
from l06_api.routers_log_payload import router as log_payload_router
from l06_api.routers_mcp import router as mcp_router
from l06_api.routers_mcp_upstreams import router as mcp_upstreams_router
from l06_api.routers_mcp_use import router as mcp_use_router
from l06_api.routers_meta import router as meta_router
from l06_api.routers_models import router as models_router
from l06_api.routers_my_models import router as my_models_router
from l06_api.routers_notifications import router as notifications_router
from l06_api.routers_oidc import router as oidc_router
from l06_api.routers_onboarding import router as onboarding_router
from l06_api.routers_ops import router as ops_router
from l06_api.routers_policies import router as policies_router
from l06_api.routers_pricing_io import router as pricing_io_router
from l06_api.routers_reports import router as reports_router
from l06_api.routers_roles import router as roles_router
from l06_api.routers_upstreams import router as upstreams_router
from l06_api.routers_usage import router as usage_router
from l06_api.spa import mount_web_console

ALL_ROUTERS = (
    health_router,
    auth_router,
    bootstrap_router,
    upstreams_router,
    models_router,
    my_models_router,
    apikeys_router,
    ledger_router,
    availability_router,
    usage_router,
    billing_router,
    pricing_io_router,
    bills_router,
    reports_router,
    roles_router,
    ops_router,
    policies_router,
    mcp_router,
    mcp_use_router,
    mcp_upstreams_router,
    config_router,
    meta_router,
    notifications_router,
    onboarding_router,
    log_payload_router,
    oidc_router,
)


logger = logging.getLogger("slipstream.startup")

#: W10 ticket 34: a client may propose a correlation id, but it is echoed only
#: when it is a bounded token that can never pollute logs or response headers.
#: Anything else is replaced by a freshly minted id instead of being rejected --
#: a broken tracing header must not break the request itself.
REQUEST_ID_MAX_LENGTH = 64
_REQUEST_ID_ALPHABET = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")


def _accept_request_id(raw: str | None) -> str:
    """Echo one well-formed client request id; mint a new one otherwise."""
    if raw and len(raw) <= REQUEST_ID_MAX_LENGTH and all(c in _REQUEST_ID_ALPHABET for c in raw):
        return raw
    return uuid.uuid4().hex


#: W10 ticket 34: every request body is capped. Content-Length is only a hint
#: (chunked requests omit it and clients can lie), so the cap is enforced on the
#: bytes actually read from the ASGI channel.
MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024

#: Bulk price import is the ONE admin endpoint that legitimately receives a
#: large body (a full exported price book); it gets an explicit wider ceiling
#: instead of the global default. Do not add entries without a real use case.
REQUEST_BODY_LIMITS: dict[str, int] = {
    "/api/v1/prices/import": 8 * 1024 * 1024,
}

_BODY_LIMIT_MESSAGE = "请求体超过大小上限（{limit}）：请减少提交的数据量后重试。"

#: W10 ticket 34: SHA-256 of the inline theme bootstrap in web/index.html (the
#: exact text between <script> and </script>). Vite copies that block into
#: dist/index.html; a Windows checkout/build may use CRLF for those lines, so
#: the CRLF digest is allowed as well (same script, different line endings).
THEME_SCRIPT_SHA256 = "sha256-bxWw4ejQAFAFeODAhNbspldyKKuSD/LpsNA+NXhmk9c="
THEME_SCRIPT_SHA256_CRLF = "sha256-KQUH2zqrBXJh16j/tSOHjImV3Fo0YD/b/HwDuKv28oY="


def _content_security_policy(*, docs: bool = False) -> str:
    """One CSP for the console; the docs pages get a CDN allowance when enabled.

    FastAPI's Swagger UI / ReDoc HTML loads its JS and CSS from a CDN, so an
    operator who opts into /docs would otherwise get an empty page. That branch
    is only reachable with SLIPSTREAM_DOCS_ENABLED=1.
    """
    style_sources = ["'self'", "'unsafe-inline'"]
    img_sources = ["'self'", "data:"]
    font_sources = ["'self'", "data:"]
    connect_sources = ["'self'"]
    if docs:
        # FastAPI's docs HTML initializes Swagger UI with an inline script and
        # loads the rest from a CDN; hashes and 'unsafe-inline' cannot coexist
        # (CSP3 ignores the latter when a hash is present), so this branch uses
        # 'unsafe-inline' and is only reachable when docs were explicitly turned on.
        script_sources = ["'self'", "'unsafe-inline'", "https:"]
        style_sources.append("https:")
        img_sources.append("https:")
        font_sources.append("https:")
        connect_sources.append("https:")
    else:
        # CSP hash-sources are quoted exactly like 'self'/'unsafe-inline'.
        script_sources = [
            "'self'",
            f"'{THEME_SCRIPT_SHA256}'",
            f"'{THEME_SCRIPT_SHA256_CRLF}'",
        ]
    directives = [
        "default-src 'self'",
        f"script-src {' '.join(script_sources)}",
        f"style-src {' '.join(style_sources)}",
        f"img-src {' '.join(img_sources)}",
        f"font-src {' '.join(font_sources)}",
        f"connect-src {' '.join(connect_sources)}",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'none'",
        "form-action 'self'",
    ]
    return "; ".join(directives)


#: Paths that need the CDN-friendly CSP (FastAPI's own documentation pages).
_DOCS_CSP_PATHS = frozenset({"/docs", "/redoc", "/docs/oauth2-redirect"})


class SecurityHeadersMiddleware:
    """Baseline browser protections on every HTTP response (W10 ticket 34).

    Also strips a server header if the app (or an ASGI component inside it)
    added one. Uvicorn's own banner is disabled at the launch command with
    --no-server-header: the ASGI layer cannot remove headers the protocol
    implementation prepends.
    """

    def __init__(self, app, *, docs_enabled: bool = False) -> None:
        self.app = app
        self.docs_enabled = docs_enabled

    async def __call__(self, scope: dict, receive, send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope["path"].rstrip("/") or "/"
        csp = _content_security_policy(docs=self.docs_enabled and path in _DOCS_CSP_PATHS)

        async def _send(message: dict) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers["X-Content-Type-Options"] = "nosniff"
                headers["X-Frame-Options"] = "DENY"
                headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
                headers["Content-Security-Policy"] = csp
                if "server" in headers:
                    del headers["server"]
            await send(message)

        await self.app(scope, receive, _send)


def _format_body_limit(limit: int) -> str:
    if limit % (1024 * 1024) == 0:
        return f"{limit // (1024 * 1024)} MB"
    if limit % 1024 == 0:
        return f"{limit // 1024} KB"
    return f"{limit} 字节"


def _declared_content_length(scope: dict) -> int | None:
    """Read a usable Content-Length without trusting it as the final authority."""
    for name, value in scope.get("headers", ()):
        if name.lower() != b"content-length":
            continue
        try:
            declared = int(value)
        except ValueError:
            return None
        return declared if declared >= 0 else None
    return None


def _too_large_payload(limit: int) -> dict:
    return {
        "code": ErrorCode.PAYLOAD_TOO_LARGE.value,
        "message": _BODY_LIMIT_MESSAGE.format(limit=_format_body_limit(limit)),
        "details": {"limit_bytes": limit},
    }


class RequestBodyLimitMiddleware:
    """Reject oversized request bodies before routing, auth or handlers run.

    Content-Length is checked first for a cheap early 413; then the body is
    counted while it is read, so a chunked or lying request cannot sneak past.
    Bodies under the limit are buffered and replayed once to the real app -- the
    admin control plane has no streaming uploads, so one capped buffer per
    request is the whole memory cost.
    """

    def __init__(
        self,
        app,
        *,
        default_limit: int = MAX_REQUEST_BODY_BYTES,
        path_limits: dict[str, int] | None = None,
    ) -> None:
        self.app = app
        self.default_limit = default_limit
        self.path_limits = dict(path_limits or REQUEST_BODY_LIMITS)

    def _limit_for(self, path: str) -> int:
        return self.path_limits.get(path.rstrip("/") or "/", self.default_limit)

    async def __call__(self, scope: dict, receive, send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit = self._limit_for(scope["path"])
        declared = _declared_content_length(scope)
        if declared is not None and declared > limit:
            await self._reject(scope, receive, send, limit)
            return
        buffered = bytearray()
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunk = message.get("body", b"")
            if len(buffered) + len(chunk) > limit:
                await self._reject(scope, receive, send, limit)
                return
            buffered.extend(chunk)
            if not message.get("more_body", False):
                break
        replayed = False

        async def _replay_receive():
            nonlocal replayed
            if not replayed:
                replayed = True
                return {
                    "type": "http.request",
                    "body": bytes(buffered),
                    "more_body": False,
                }
            # After the body, hand the real channel back: StreamingResponse's
            # disconnect watcher must still observe the actual disconnect.
            return await receive()

        await self.app(scope, _replay_receive, send)

    async def _reject(self, scope: dict, receive, send, limit: int) -> None:
        state = scope.get("state") or {}
        payload = _too_large_payload(limit)
        payload["request_id"] = state.get("request_id", "")
        await JSONResponse(status_code=413, content=payload)(scope, receive, send)


_DEFAULT_SECRET_KEY_WARNING = (
    "安全告警：主密钥仍是开发默认值 dev-only-change-me。库里的上游密钥与连接密钥"
    "实际上没有加密，任何拿到数据库文件的人都能读出明文。请设置环境变量 "
    "SLIPSTREAM_SECRET_KEY 为足够长的随机字符串并重启；更换主密钥前先备份数据，"
    "否则已加密的密钥将无法解密。"
)

_DEFAULT_ADMIN_PASSWORD_WARNING = (
    "安全告警：初始管理员口令仍是默认值 admin。任何能访问本服务的人都能直接登录后台。"
    "请设置环境变量 SLIPSTREAM_ADMIN_PASSWORD 为强口令并重启；账号已初始化过的，"
    "请在「账号」页面立即修改口令。"
)


def _warn_on_default_credentials(settings) -> None:
    """W10 ticket 33: warn (but still start) while a development default is live."""
    if settings.secret_key == DEV_SECRET_KEY:
        logger.warning(_DEFAULT_SECRET_KEY_WARNING)
    if settings.admin_password == DEV_ADMIN_PASSWORD:
        logger.warning(_DEFAULT_ADMIN_PASSWORD_WARNING)


def _first_ciphertext(session, orm_class) -> str:
    """One non-empty key_enc value from a credential table, or "" when empty."""
    column = orm_class.key_enc
    return session.scalars(select(column).where(column != "").limit(1)).first() or ""


def _first_upstream_key_ciphertext(session) -> str:
    """One non-empty ciphertext from upstreams.keys_json, or "" when empty."""
    for keys_json in session.scalars(select(UpstreamORM.keys_json)).all():
        try:
            keys = json.loads(keys_json or "[]")
        except ValueError:
            continue
        for key in keys if isinstance(keys, list) else ():
            if isinstance(key, dict) and key.get("key_enc"):
                return str(key["key_enc"])
    return ""


def _check_master_key(settings, session_factory) -> None:
    """Refuse startup when existing ciphertext cannot be decrypted (W10 ticket 33).

    A wrong SLIPSTREAM_SECRET_KEY used to surface only later, as an unexplained
    "upstream key decryption failed" while using the console. Probing one
    upstream key and one client key at startup pins the cause to the master key.
    No ciphertext at all means a fresh database: nothing to compare, so skip.
    """
    upstream_key = SecretBox(settings.secret_key)
    client_key = AesGcmBox(settings.secret_key)
    # W2 note: upstream keys move into the upstream row in the schema rework;
    # this probe must follow the new ciphertext column at that point.
    with session_factory() as session:
        probes = (
            ("上游密钥", upstream_key, _first_upstream_key_ciphertext(session)),
            ("连接密钥", client_key, _first_ciphertext(session, ApiKeyORM)),
        )
    broken: list[str] = []
    for label, box, token in probes:
        if not token:
            continue
        try:
            box.decrypt(token)
        except AppError:
            broken.append(label)
    if broken:
        raise RuntimeError(
            "主密钥与库里的数据对不上：用当前的 SLIPSTREAM_SECRET_KEY 无法解密已有的"
            + "、".join(broken)
            + "密文。请把 SLIPSTREAM_SECRET_KEY 改回原来的值后重启；"
            "确实要更换主密钥，请先备份数据并重新录入这些密钥。"
        )


def create_app(
    session_factory: sessionmaker | None = None,
    *,
    init_tables: bool = True,
) -> FastAPI:
    """Build the app; tests inject their own sessionmaker (tables already created)."""
    settings = get_settings()
    # W10 ticket 34: docs are off unless the operator opted in; the schema route
    # is part of the same switch so /openapi.json cannot enumerate internals while
    # the UI stays hidden.
    docs_enabled = settings.docs_enabled
    app = FastAPI(
        title="slipstream-control-plane",
        version="0.1.0",
        docs_url="/docs" if docs_enabled else None,
        redoc_url="/redoc" if docs_enabled else None,
        openapi_url="/openapi.json" if docs_enabled else None,
    )
    # One controlled MCP runtime per app. Its in-memory instances and fences are
    # request-spanning state; request dependencies only read this attribute.
    app.state.mcp_runtime = make_mcp_runtime(settings)
    # Middleware added last is outermost. The final order is:
    # security headers (outermost) -> request-id -> CORS -> body limit -> auth
    # gate (principal in scope state) -> gzip -> money filter -> router. A huge
    # body is rejected before auth; auth 401s and 413s still carry CORS headers
    # because CORS is outside.
    #
    # W10 ticket 35: gzip is added right after the money filter so it sits
    # immediately outside it. That placement matters twice:
    #  - the money filter is a pure-ASGI response rewriter that must see plain
    #    JSON (it buffers /api/ JSON and re-emits one finished body), so gzip
    #    must not compress before it;
    #  - the filter re-emits a single body message, so gzip's 1000-byte floor
    #    still applies. (BaseHTTPMiddleware layers elsewhere turn responses into
    #    streaming bodies, which gzip always compresses regardless of size.)
    # SSE is excluded by the middleware's default content-type list, and
    # precompressed console files already carry a Content-Encoding so they are
    # never compressed twice.
    app.add_middleware(MoneyVisibilityMiddleware)
    app.add_middleware(GZipMiddleware, minimum_size=1000)
    app.add_middleware(AdminSessionMiddleware)
    app.add_middleware(RequestBodyLimitMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins(),
        allow_methods=["*"],
        allow_headers=["*"],
        allow_credentials=True,  # session cookie must ride along from the Vite origin
        expose_headers=["x-request-id"],
    )
    if session_factory is None:
        engine = make_engine(settings.database_url)
        if init_tables:
            init_db(engine)
        session_factory = make_sessionmaker(engine)
    app.state.session_factory = session_factory
    # W10 ticket 33: both startup checks are centralized here, before any seeding
    # or router work. Warnings never block startup; a master-key mismatch does.
    _warn_on_default_credentials(settings)
    _check_master_key(settings, session_factory)
    # Built-in roles are data: seed missing rows once per app start (idempotent).
    with session_factory() as seed_session:
        ensure_settings_row(seed_session)
        roles.ensure_builtin_roles(seed_session)
        # Root user D (ticket 04): every consumer account hangs under it.
        user_tree.ensure_root_user(seed_session)
        # ADR-019 bootstrap: create the initial admin from .env only while no
        # admin-role user with a password exists; afterwards env never applies.
        auth.ensure_bootstrap_admin(seed_session)
        # W9: existing databases get the direct-call <upstream>/<model> rows
        # backfilled once; new models are created by crud.create_upstream_model.
        try:
            auto_public.ensure_all(seed_session)
        except AppError:
            seed_session.rollback()
            raise
        seed_session.commit()
    for router in ALL_ROUTERS:
        app.include_router(router)
    # 单端口部署：构建后的管理台（web/dist）由用户平台在 3700 同源托管。
    # dist 不存在时静默跳过（pytest / 纯 API 模式），不阻塞用户平台启动。
    mount_web_console(app)
    # W10 票 55（甲-3）：运行态探测循环挂在应用生命周期上，每 15 秒问一次基座
    # 网关；答案只挂在 app.state 上，不写库。启动时也探测一次：不在线不阻止启动。
    # 传工厂而不是实例：探测时再解析适配器，避免建应用时冻结部署命名空间。
    runtime_status.start_runtime_probe(
        app,
        get_adapter,
        admin_base_url=gateway_addresses.admin_base_url_provider(app.state.session_factory),
    )

    def _resolve_request_id(request: Request) -> str:
        """One request id per request: minted by the outer middleware below.

        Exception handlers must reuse it (scope state is shared) so the
        X-Request-Id header and the JSON body never disagree (W6 ticket 07).
        """
        return getattr(request.state, "request_id", "") or uuid.uuid4().hex

    @app.exception_handler(AppError)
    async def _app_error_handler(request: Request, exc: AppError) -> JSONResponse:
        request_id = _resolve_request_id(request)
        return JSONResponse(
            status_code=exc.status_code,
            content=exc.to_payload(request_id),
            headers={"X-Request-Id": request_id},
        )

    @app.exception_handler(RequestValidationError)
    async def _validation_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
        """One line per field: 「字段：原因」, capped (spec 100 / w10-w3-api-contract 甲-4)."""
        request_id = _resolve_request_id(request)
        error = AppError(
            ErrorCode.VALIDATION_ERROR,
            "请求参数不合法：按下方字段原因修正后重试",
            details={"errors": validation_error_lines(exc.errors())},
            status_code=422,
        )
        return JSONResponse(
            status_code=422,
            content=error.to_payload(request_id),
            headers={"X-Request-Id": request_id},
        )

    @app.exception_handler(StarletteHTTPException)
    async def _http_error_handler(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        """Unmatched /api paths answer the same envelope, request id included (spec 101).

        Routing errors (404/405) are raised by Starlette before the route runs,
        so without this handler they leak `{"detail": "Not Found"}`.
        """
        request_id = _resolve_request_id(request)
        status_code = exc.status_code
        if status_code == 405 and request.url.path.startswith("/api/"):
            # The GET-only SPA fallback matches every path as a partial route, so
            # Starlette reports unknown API POST/PUT/DELETE paths as 405. Only a
            # path that exists in an API route for another method is a true 405;
            # an unknown API path is still 404 (e.g. a retired endpoint).
            path_parts = request.url.path.strip("/").split("/")
            known_api_path = False
            for template in request.app.openapi().get("paths", {}):
                if not template.startswith("/api/"):
                    continue
                template_parts = template.strip("/").split("/")
                if len(template_parts) != len(path_parts):
                    continue
                if all(
                    expected == actual or (expected.startswith("{") and expected.endswith("}"))
                    for expected, actual in zip(template_parts, path_parts, strict=True)
                ):
                    known_api_path = True
                    break
            if not known_api_path:
                status_code = 404
        if status_code == 405:
            code = ErrorCode.VALIDATION_ERROR
            message = "这个地址不接受这种请求方法"
        elif status_code == 404:
            code = ErrorCode.NOT_FOUND
            message = "请求的路径不存在"
        elif exc.status_code == 401:
            code = ErrorCode.UNAUTHORIZED
            message = "未登录或会话已过期"
        elif exc.status_code == 403:
            code = ErrorCode.FORBIDDEN
            message = "没有这个操作的权限"
        else:
            code = ErrorCode.INTERNAL_ERROR
            message = str(exc.detail or "request failed")
        payload = AppError(code, message, details={"path": request.url.path}).to_payload(request_id)
        return JSONResponse(
            status_code=status_code,
            content=payload,
            headers={**dict(exc.headers or {}), "X-Request-Id": request_id},
        )

    @app.exception_handler(IntegrityError)
    async def _integrity_error_handler(request: Request, exc: IntegrityError) -> JSONResponse:
        """A unique constraint is the second 409: name the field and the clash (spec 102)."""
        request_id = _resolve_request_id(request)
        error = unique_conflict(exc)
        return JSONResponse(
            status_code=409,
            content=error.to_payload(request_id),
            headers={"X-Request-Id": request_id},
        )

    @app.exception_handler(Exception)
    async def _unhandled_error_handler(request: Request, exc: Exception) -> JSONResponse:
        """Last-resort 500: uncaught bugs still answer the unified JSON shape.

        Plain-text 500s were the W6 recon root pain (500s.md B1: no code, no
        request id, no content type). The body pins the four contract fields
        with an empty details object -- internals stay out of the payload; the
        traceback still reaches uvicorn's log because ServerErrorMiddleware
        re-raises after the response.
        """
        request_id = _resolve_request_id(request)
        return JSONResponse(
            status_code=500,
            content={
                "code": ErrorCode.INTERNAL_ERROR.value,
                "message": "internal server error",
                "details": {},
                "request_id": request_id,
            },
            headers={"X-Request-Id": request_id},
        )

    @app.middleware("http")
    async def _request_id_middleware(request: Request, call_next):
        request_id = _accept_request_id(request.headers.get("X-Request-Id"))
        # scope state is shared with the exception handlers: header and body
        # carry the SAME id.
        request.state.request_id = request_id
        response = await call_next(request)
        response.headers["X-Request-Id"] = request_id
        return response

    # Added after every other middleware, so this is the outermost layer: even
    # errors raised by the request-id/auth layers leave with security headers.
    app.add_middleware(SecurityHeadersMiddleware, docs_enabled=docs_enabled)
    return app
