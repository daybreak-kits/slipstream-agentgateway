"""FastAPI application factory (docs/PLAN.md §3: control plane on 3700)."""

from __future__ import annotations

import logging
import uuid

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from l01_core.cors import cors_origins
from l01_core.crypto import AesGcmBox, SecretBox
from l01_core.errors import AppError, ErrorCode
from l01_core.settings import DEV_ADMIN_PASSWORD, DEV_SECRET_KEY, get_settings
from l04_repo.base import init_db, make_engine, make_sessionmaker
from l04_repo.orm import ApiKeyORM, UpstreamKeyORM
from l05_service import auth, auto_public, availability, roles, user_tree
from l05_service.playground_identity import ensure_playground_identity, ensure_test_identity
from l06_api.auth_middleware import AdminSessionMiddleware
from l06_api.money_filter import MoneyVisibilityMiddleware
from l06_api.routers_apikeys import router as apikeys_router
from l06_api.routers_auth import router as auth_router
from l06_api.routers_availability import router as availability_router
from l06_api.routers_billing import router as billing_router
from l06_api.routers_bills import router as bills_router
from l06_api.routers_config import router as config_router
from l06_api.routers_health import router as health_router
from l06_api.routers_log_payload import router as log_payload_router
from l06_api.routers_meta import router as meta_router
from l06_api.routers_models import router as models_router
from l06_api.routers_my_models import router as my_models_router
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
    upstreams_router,
    models_router,
    my_models_router,
    apikeys_router,
    availability_router,
    usage_router,
    billing_router,
    pricing_io_router,
    bills_router,
    reports_router,
    roles_router,
    ops_router,
    policies_router,
    config_router,
    meta_router,
    log_payload_router,
)


logger = logging.getLogger("slipstream.startup")

#: W10 ticket 34: a client may propose a correlation id, but it is echoed only
#: when it is a bounded token that can never pollute logs or response headers.
#: Anything else is replaced by a freshly minted id instead of being rejected --
#: a broken tracing header must not break the request itself.
REQUEST_ID_MAX_LENGTH = 64
_REQUEST_ID_ALPHABET = frozenset(
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-"
)


def _accept_request_id(raw: str | None) -> str:
    """Echo one well-formed client request id; mint a new one otherwise."""
    if raw and len(raw) <= REQUEST_ID_MAX_LENGTH and all(c in _REQUEST_ID_ALPHABET for c in raw):
        return raw
    return uuid.uuid4().hex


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
            ("上游密钥", upstream_key, _first_ciphertext(session, UpstreamKeyORM)),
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
    # Middleware added last is outermost: money visibility runs after the auth
    # gate (principal in scope state) but inside CORS; auth responses still carry
    # CORS headers because CORS is outermost.
    app.add_middleware(MoneyVisibilityMiddleware)
    app.add_middleware(AdminSessionMiddleware)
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
        roles.ensure_builtin_roles(seed_session)
        # Root user D (ticket 04): every consumer account hangs under it.
        user_tree.ensure_root_user(seed_session)
        # ADR-019 bootstrap: create the initial admin from .env only while no
        # admin-role user with a password exists; afterwards env never applies.
        auth.ensure_bootstrap_admin(seed_session)
        # W9: the server-side Playground and 测试专用 keys must exist before the
        # first render/apply; otherwise the data plane 401s until the next save.
        ensure_playground_identity(seed_session)
        ensure_test_identity(seed_session)
        # ADR-004: adopt any pre-existing row deadline into its managed rule so
        # availability_rules is the only write authority (idempotent, additive).
        availability.migrate_legacy_cooldowns(seed_session)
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
    # 单端口部署：构建后的管理台（web/dist）由控制面在 3700 同源托管。
    # dist 不存在时静默跳过（pytest / 纯 API 模式），不阻塞控制面启动。
    mount_web_console(app)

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
        request_id = _resolve_request_id(request)
        error = AppError(
            ErrorCode.VALIDATION_ERROR,
            "request validation failed",
            details={"errors": exc.errors()[:10]},
            status_code=422,
        )
        return JSONResponse(
            status_code=422,
            content=error.to_payload(request_id),
            headers={"X-Request-Id": request_id},
        )

    @app.exception_handler(Exception)
    async def _unhandled_error_handler(request: Request, exc: Exception) -> JSONResponse:
        """Last-resort 500: uncaught bugs still answer the unified JSON shape.

        Plain-text 500s were the W6 recon root pain (500s.md B1: no code, no
        request id, no content type). The body pins exactly the three contract
        fields -- internals stay out of the payload; the traceback still reaches
        uvicorn's log because ServerErrorMiddleware re-raises after the response.
        """
        request_id = _resolve_request_id(request)
        return JSONResponse(
            status_code=500,
            content={
                "code": ErrorCode.INTERNAL_ERROR.value,
                "message": "internal server error",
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

    return app
