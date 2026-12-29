"""Global console auth gate: every /api/ route except login, logout, the login
notice, and health needs a session.

Runs inside CORS so a 401 still carries CORS headers for the browser. The
principal is resolved once here and consumed by the route dependencies; no
request header (X-Admin-Role included) can choose an identity.
"""

from __future__ import annotations

import uuid

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse

from l05_service import auth
from l06_api.deps import SESSION_COOKIE, UNAUTHENTICATED_MESSAGE

# Exact paths that must work without a session.
#: The login notice is here because it must render on the login page itself; its
#: answer is a single boolean (W16 票 150).
EXEMPT_PATHS = frozenset(
    {
        "/api/v1/auth/login",
        "/api/v1/auth/login-notice",
        "/api/v1/auth/logout",
        # OIDC 登录前：状态只暴露启用与否；授权起点与回调由 state+事务 cookie 保护，
        # 绑定起点/绑定列表仍需登录（不在豁免表）。
        "/api/v1/auth/oidc/status",
        "/api/v1/auth/oidc/login",
        "/api/v1/auth/oidc/callback",
        "/api/v1/health",
    }
)

# Exact internal paths authenticated by a separate controlled-runtime service
# credential instead of a browser session (ticket 06). They never receive a
# principal from cookies; their route-level dependency rejects missing/wrong
# credentials with 401 (or 503 when the deployment secret is disabled).
SERVICE_AUTH_PATHS = frozenset(
    {
        "/api/v1/mcp/runtime/use-authorizations",
    }
)


class AdminSessionMiddleware(BaseHTTPMiddleware):
    """Resolve the session cookie to a principal; reject unauthenticated admin calls."""

    async def dispatch(self, request: Request, call_next):
        # CORS preflights carry no cookie and no payload; let the CORS layer
        # answer them (it is installed inside this middleware), otherwise the
        # browser never sees Access-Control-Allow-Origin on protected routes.
        if request.method == "OPTIONS":
            return await call_next(request)
        path = request.url.path.rstrip("/") or "/"
        if not path.startswith("/api/") or path in EXEMPT_PATHS or path in SERVICE_AUTH_PATHS:
            return await call_next(request)

        principal = None
        token = request.cookies.get(SESSION_COOKIE)
        if token:
            factory = request.app.state.session_factory
            with factory() as session:
                principal = auth.resolve_session(session, token)
        if principal is None:
            # The outer request-id middleware already bounded/validated the id
            # (ticket 34); the body must repeat the same value as the header.
            request_id = getattr(request.state, "request_id", "") or uuid.uuid4().hex
            return JSONResponse(
                status_code=401,
                content={
                    "code": "UNAUTHORIZED",
                    "message": UNAUTHENTICATED_MESSAGE,
                    "details": {},
                    "request_id": request_id,
                },
                headers={"X-Request-Id": request_id},
            )
        request.state.principal = principal
        return await call_next(request)
