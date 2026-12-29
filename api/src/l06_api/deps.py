"""Request-scoped dependencies: authenticated principal, RBAC gate, session scope."""

from __future__ import annotations

import hashlib
import hmac
from collections.abc import Callable, Iterator
from dataclasses import dataclass

from fastapi import Depends, Request
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.settings import get_settings
from l05_service import auth, rbac
from l05_service.rollout import apply_queue_turn as _apply_queue_turn
from l06_api.adapter_factory import get_adapter as get_adapter  # re-exported request dependency

# httpOnly cookie carrying the opaque session token (server-side row in admin_sessions).
SESSION_COOKIE = "slipstream_admin_session"
#: Internal controlled-runtime service credential header (ticket 06). This is
#: deliberately separate from the browser session cookie and is only honored on
#: the dedicated runtime authorization query path.
MCP_RUNTIME_SERVICE_TOKEN_HEADER = "X-Slipstream-Mcp-Runtime-Token"
MCP_RUNTIME_SERVICE_TOKEN_MIN_LENGTH = 32
UNAUTHENTICATED_MESSAGE = "未登录或会话已失效"
ALLOWED_PAGE_SIZES = (25, 50, 100, 200)
DEFAULT_PAGE_SIZE = 50

# W6 ticket 16: the custom report window cap, defined once. api/scripts/gen_ts.py
# exports it into web/src/generated/contract.ts and the UI picker derives its
# calendar bounds from that export, so the selector and the backend cannot drift.
MAX_CUSTOM_SPAN_MS = 366 * 86_400_000
MAX_CUSTOM_SPAN_DAYS = MAX_CUSTOM_SPAN_MS // 86_400_000


def raise_span_over_cap(from_ms: int, to_ms: int) -> None:
    """422 when an explicit positive epoch-ms pair spans more than the shared cap."""
    if to_ms - from_ms > MAX_CUSTOM_SPAN_MS:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"报表时间跨度不能超过 {MAX_CUSTOM_SPAN_DAYS} 天：请缩小起止时间后重试",
            details={
                "from_ms": from_ms,
                "to_ms": to_ms,
                "max_span_ms": MAX_CUSTOM_SPAN_MS,
                "max_span_days": MAX_CUSTOM_SPAN_DAYS,
            },
        )


def validate_window_pair(from_ms: int, to_ms: int) -> None:
    """Shared guard for overview/margin windows (W6 ticket 16).

    These routes treat from_ms <= 0 / to_ms <= 0 as "since the beginning / up
    to now" -- a documented default, not an explicit custom window. Only a
    fully explicit positive pair is validated, and then with the same rules as
    the latency/timeseries/heatmap/flow guard: ordered, and within the cap.
    """
    if from_ms <= 0 or to_ms <= 0:
        return
    if from_ms >= to_ms:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "开始时间必须早于结束时间",
            details={"from_ms": from_ms, "to_ms": to_ms},
        )
    raise_span_over_cap(from_ms, to_ms)


#: One wording for a half window on every report route (spec 93).
WINDOW_PAIR_MESSAGE = "报表时间窗必须同时给 from_ms 与 to_ms，只给一半无法确定范围"

#: "auto" bucket threshold shared by custom-window routes (timeseries/my-spend).
AUTO_HOUR_SPAN_MS = 48 * 3_600_000


def ensure_window_pair(from_ms: int, to_ms: int) -> None:
    """overview/margin guard: 0/0 keeps the documented default window.

    Exactly one positive side is a half window and answers 422; a full positive
    pair is then validated like every custom window (ordered, within the cap).
    """
    if (int(from_ms) > 0) != (int(to_ms) > 0):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            WINDOW_PAIR_MESSAGE,
            details={"from_ms": from_ms, "to_ms": to_ms},
        )
    validate_window_pair(from_ms, to_ms)


def window_override(from_ms: int | None, to_ms: int | None) -> tuple[int, int] | None:
    """Explicit from_ms/to_ms pair for the report routes (spec 93).

    Both given -> a validated (from_ms, to_ms) pair that overrides the range
    enum (payload "range" reads "custom"); neither given -> None so the range
    enum keeps control and legacy behaviour stays byte-identical; exactly one
    -> 422 because a half window is ambiguous. Non-integer input is rejected by
    FastAPI into the shared 422 envelope. A negative timestamp, from_ms >=
    to_ms, or a span over the shared cap are 422 too.
    """
    if from_ms is None and to_ms is None:
        return None
    if from_ms is None or to_ms is None:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            WINDOW_PAIR_MESSAGE,
            details={"from_ms": from_ms, "to_ms": to_ms},
        )
    if from_ms < 0 or to_ms < 0:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "开始时间与结束时间必须是非负的毫秒时间戳",
            details={"from_ms": from_ms, "to_ms": to_ms},
        )
    if from_ms >= to_ms:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "开始时间必须早于结束时间",
            details={"from_ms": from_ms, "to_ms": to_ms},
        )
    raise_span_over_cap(from_ms, to_ms)
    return from_ms, to_ms


def auto_bucket(from_ms: int, to_ms: int) -> str:
    """<=48h reads as hour buckets, longer as day buckets (auto mode)."""
    return "hour" if to_ms - from_ms <= AUTO_HOUR_SPAN_MS else "day"


def current_principal(request: Request) -> auth.Principal:
    """Identity resolved by AdminSessionMiddleware; 401 when the gate let a request through."""
    principal = getattr(request.state, "principal", None)
    if principal is None:
        raise AppError(ErrorCode.UNAUTHORIZED, UNAUTHENTICATED_MESSAGE)
    return principal


def require(permission: str) -> Callable[[], auth.Principal]:
    """Dependency factory enforcing one registered permission key (`resource:action`)."""

    def _dep(  # noqa: B008
        principal: auth.Principal = Depends(current_principal),  # noqa: B008
    ) -> auth.Principal:
        rbac.require_permission(principal.permissions, permission)
        return principal

    return _dep


@dataclass(frozen=True, slots=True)
class McpRuntimeServiceCaller:
    """Authenticated controlled-runtime service identity; never a final user."""

    service: str = "mcp-runtime"


def _runtime_service_token_configured(value: object) -> bool:
    """A high-strength deployment secret is required; weak/empty stays disabled."""
    if not isinstance(value, str) or len(value) < MCP_RUNTIME_SERVICE_TOKEN_MIN_LENGTH:
        return False
    # Header-safe printable ASCII without whitespace, so no trimming ambiguity.
    return all(0x21 <= ord(ch) <= 0x7E for ch in value)


def require_mcp_runtime_service(request: Request) -> McpRuntimeServiceCaller:
    """Authenticate the internal runtime service credential in constant time.

    Missing credentials are always 401. A missing/weak deployment secret disables
    the capability with a controlled 503, never falling back to a browser session
    or any self-asserted header. Supplied values are never echoed or logged.
    """
    supplied = request.headers.get(MCP_RUNTIME_SERVICE_TOKEN_HEADER)
    if not supplied:
        raise AppError(ErrorCode.UNAUTHORIZED, "缺少受控运行时服务凭据")
    if len(supplied) > 1024:
        raise AppError(ErrorCode.UNAUTHORIZED, "受控运行时服务凭据无效")
    expected = get_settings().mcp_runtime_service_token
    if not _runtime_service_token_configured(expected):
        raise AppError(
            ErrorCode.DATA_PLANE_UNAVAILABLE,
            "受控运行时服务认证尚未配置，MCP 实时授权查询能力未启用",
        )
    supplied_digest = hashlib.sha256(supplied.encode("utf-8")).digest()
    expected_digest = hashlib.sha256(expected.encode("utf-8")).digest()
    if not hmac.compare_digest(supplied_digest, expected_digest):
        raise AppError(ErrorCode.UNAUTHORIZED, "受控运行时服务凭据无效")
    return McpRuntimeServiceCaller()


def session_of(request: Request) -> Iterator[Session]:
    """One session per request, closed on exit; the factory is injectable for tests."""
    factory = request.app.state.session_factory
    with factory() as session:
        yield session


def apply_queue_turn(
    session: Session = Depends(session_of),  # noqa: B008
) -> Iterator[None]:
    """Take the rollout turn before the handler body runs (W10 ticket 56).

    Declared on every save route that pushes the data plane: the request queues
    before its first database write, so a save never waits for another save's
    confirmation while holding the SQLite write lock. The Session (shared by the
    dependency and the endpoint) carries the ownership marker, so the entry in
    l05_service.rollout does not queue again.
    """
    with _apply_queue_turn(session):
        yield


def page_params(page_size: int = DEFAULT_PAGE_SIZE, offset: int = 0) -> tuple[int, int]:
    """Tiered page sizes only: 25/50/100/200, default 50 (lead decision 6)."""
    if page_size not in ALLOWED_PAGE_SIZES:
        tiers = "、".join(str(size) for size in ALLOWED_PAGE_SIZES)
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"page_size: 只接受 {tiers}",
            details={"page_size": page_size},
        )
    if offset < 0:
        raise AppError(ErrorCode.VALIDATION_ERROR, "offset 不能小于 0", details={"offset": offset})
    return page_size, offset
