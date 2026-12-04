"""agentgateway telemetry intake (ADR-028, W5-W1.7).

AG 1.7 can only push per-attempt facts over OTLP/HTTP, so this module owns that
transport entirely: the resident receiver, the protobuf decode, and the mapping
to the control-plane RequestAttempt fact. The system never sees OTLP/trace/span
concepts; the composition root only injects an AttemptSink and starts this
adapter service on the app lifespan.

Export is enabled only while this receiver is running. The renderer asks
export_enabled() before adding frontendPolicies.tracing, so an API process that
does not host the receiver (e.g. a test or a worker) never points AG at a dead
endpoint. The bind address and the shared bearer token are deployment facts
(SLIPSTREAM_AG_TRACE_BIND / SLIPSTREAM_AG_TRACE_TOKEN, W10 ticket 37): the
native default stays loopback, and a non-loopback bind is refused at startup
unless a token is configured. With an empty token only loopback callers are
accepted; that keeps a bare install on the minimum possible surface. The
receiver accepts only the fixed trace path, a protobuf content type and an
8 MB body.
"""

from __future__ import annotations

import hmac
import ipaddress
import logging
import os
import socket
import threading
import time
from collections.abc import Callable, Iterable, Sequence
from urllib.parse import urlsplit

import uvicorn
from fastapi import FastAPI, Request, Response

from l01_core.settings import get_settings
from l01_core.timeutil import now_ms
from l02_domain.models import AttemptSink, RequestAttempt
from l03_adapters.agentgateway.otel import DecodedSpan, OtlpDecodeError, decode_trace_export

from .correlation import attempt_key

logger = logging.getLogger("slipstream.agentgateway.telemetry")

#: Historical loopback constant; the effective bind address now comes from
#: SLIPSTREAM_AG_TRACE_BIND (W10 ticket 37).
TRACE_HOST = "127.0.0.1"
TRACE_PATH = "/v1/traces"
DEFAULT_TRACE_PORT = 4318
MAX_OTLP_BODY_BYTES = 8 * 1024 * 1024
_START_TIMEOUT_S = 3.0

_export_enabled = False
_export_lock = threading.Lock()
_path_map: tuple[tuple[str, str], ...] = ()
_path_lock = threading.Lock()


class TelemetryConfigError(RuntimeError):
    """Unsafe receiver deployment (non-loopback bind without a shared token)."""


def trace_bind() -> str:
    """Receiver bind address (SLIPSTREAM_AG_TRACE_BIND); loopback by default."""
    return get_settings().trace_bind.strip() or TRACE_HOST


def trace_token() -> str:
    """Shared bearer token for OTLP pushes (SLIPSTREAM_AG_TRACE_TOKEN)."""
    return get_settings().trace_token


def trace_host() -> str:
    """Target the data plane pushes to (SLIPSTREAM_AG_TRACE_HOST)."""
    return get_settings().trace_host.strip() or f"{TRACE_HOST}:{DEFAULT_TRACE_PORT}"


#: Starlette's TestClient reports client.host == "testclient"; it is the
#: in-process equivalent of a loopback caller (existing tests post directly).
_LOOPBACK_SENTINELS = frozenset({"testclient", "localhost"})


def is_loopback_host(host: str) -> bool:
    """True for loopback IPs (127.0.0.0/8, ::1) and the local host names."""
    raw = (host or "").strip()
    if raw.startswith("[") and raw.endswith("]"):
        raw = raw[1:-1]
    if not raw:
        return False
    if raw.lower() in _LOOPBACK_SENTINELS:
        return True
    try:
        return ipaddress.ip_address(raw).is_loopback
    except ValueError:
        return False


def validate_receiver_binding(host: str, token: str) -> None:
    """Refuse a LAN-visible OTLP intake that nobody has to authenticate to."""
    if token:
        return
    if is_loopback_host(host):
        return
    raise TelemetryConfigError(
        f"遥测接收端绑定在非回环地址 {host} 上，却没有配置共享令牌"
        "（SLIPSTREAM_AG_TRACE_TOKEN 为空）。这样局域网内任何人都能伪造请求尝试数据；"
        "请设置一个随机令牌后重启，或把 SLIPSTREAM_AG_TRACE_BIND 改回 127.0.0.1。"
    )


def trace_port() -> int:
    """Adapter-internal OTLP listener port; not a control-plane setting."""
    raw = os.environ.get("SLIPSTREAM_AG_TRACE_PORT", "")
    if not raw:
        return DEFAULT_TRACE_PORT
    try:
        port = int(raw)
    except ValueError:
        logger.warning("SLIPSTREAM_AG_TRACE_PORT 不是整数，回退到 %d", DEFAULT_TRACE_PORT)
        return DEFAULT_TRACE_PORT
    return port if 1 <= port <= 65535 else DEFAULT_TRACE_PORT


def export_enabled() -> bool:
    """True only while the adapter receiver is running in this process."""
    with _export_lock:
        return _export_enabled


def set_export_enabled(enabled: bool) -> None:
    """Lifecycle hook and test seam; renderer reads export_enabled()."""
    global _export_enabled
    with _export_lock:
        _export_enabled = bool(enabled)


def register_upstream_paths(entries: Iterable[tuple[str, str]]) -> None:
    """Remember rendered provider base URLs so a client span path maps to a provider.

    upstream_ref stored in request_attempts is the provider name (upstream id),
    which the console resolves to a display name. The adapter owns this mapping;
    the control plane never guesses from base_url prefixes.
    """
    items: list[tuple[str, str]] = []
    for ref, base_url in entries:
        path = urlsplit(base_url).path.rstrip("/")
        items.append((path or "/", ref))
    global _path_map
    with _path_lock:
        _path_map = tuple(items)


def resolve_upstream(http_path: str) -> str:
    """Longest rendered provider path prefix -> upstream ref, or empty on ambiguity."""
    normalized = (http_path or "").split("?", 1)[0]
    with _path_lock:
        candidates = tuple(_path_map)
    matches: list[tuple[int, str]] = []
    for prefix, ref in candidates:
        if prefix == "/" or normalized == prefix or normalized.startswith(prefix + "/"):
            matches.append((len(prefix), ref))
    if not matches:
        return ""
    matches.sort(key=lambda item: item[0], reverse=True)
    longest = matches[0][0]
    refs = {ref for length, ref in matches if length == longest}
    return refs.pop() if len(refs) == 1 else ""


#: AG's fixed outbound category for a real upstream model call (E19). Guardrail
#: callbacks and internal round-trips are client spans with another kind/path.
def _owning_root(
    span: DecodedSpan,
    servers_by_trace: dict[str, dict[str, DecodedSpan]],
    by_id: dict[tuple[str, str], DecodedSpan],
) -> DecodedSpan | None:
    """Walk parent links up to the server span that owns this client call.

    One trace can carry several server roots when the client reuses its trace id
    (W3C trace context allows it), so the parent chain is the only reliable
    owner. A broken chain falls back to the trace's single root (old exporters)
    and otherwise to no root at all, which keeps the bare trace id as key.
    """
    parent = span.parent_span_id
    for _ in range(32):
        if not parent:
            break
        candidate = by_id.get((span.trace_id, parent))
        if candidate is None:
            break
        if candidate.kind == "server":
            return candidate
        parent = candidate.parent_span_id
    servers = servers_by_trace.get(span.trace_id, {})
    return next(iter(servers.values())) if len(servers) == 1 else None


PRIMARY_OUTBOUND_KIND = "Primary"
#: Paths of gateway-internal client spans that are not upstream attempts.
_INTERNAL_RESPONSE_PATHS = frozenset({"/response"})
_INTERNAL_RESPONSE_PREFIX = "/response/"


def _request_model(span: DecodedSpan | None) -> str:
    """Requested upstream model recorded on a span (root or per-attempt client)."""
    if span is None:
        return ""
    value = span.attributes.get("gen_ai.request.model")
    return value if isinstance(value, str) else ""


def _is_real_upstream_call(span: DecodedSpan) -> bool:
    """True only for a Primary client span that is a real upstream call.

    The category marker is the authoritative signal; the path guard catches the
    internal `/response` round-trip, which reuses the Primary kind. A span
    without the marker is not treated as an attempt: unknown categories must not
    inflate the chain.
    """
    if span.outbound_kind.casefold() != PRIMARY_OUTBOUND_KIND.casefold():
        return False
    path = (span.http_path or "").split("?", 1)[0].rstrip("/")
    if path in _INTERNAL_RESPONSE_PATHS:
        return False
    return not path.startswith(_INTERNAL_RESPONSE_PREFIX)


def _outcome(status_code: int | None) -> str:
    if status_code is None:
        return "unknown"
    return "ok" if 200 <= status_code < 400 else "error"


def decode_attempts(spans: Sequence[DecodedSpan]) -> tuple[RequestAttempt, ...]:
    """Map one AG span tree to normalized attempts (1 server root + N clients).

    AG 1.7 carries no explicit attempt ordinal (E19): real upstream client spans
    are sorted by start time, exactly matching the hit matrix. Only Primary
    outbound calls count (W10 ticket 40): guardrail callbacks and the internal
    `/response` round-trip are client spans too, but they are not attempts. The
    root span carries the request correlation id and the requested upstream
    model; each client span carries its own access point, requested model,
    status, error and duration. The response-reported model is never used here.
    """
    servers_by_trace: dict[str, dict[str, DecodedSpan]] = {}
    by_id: dict[tuple[str, str], DecodedSpan] = {}
    for span in spans:
        if not span.trace_id:
            continue
        by_id[(span.trace_id, span.span_id)] = span
        if span.kind == "server":
            servers_by_trace.setdefault(span.trace_id, {})[span.span_id] = span
    chains: dict[tuple[str, str], list[DecodedSpan]] = {}
    for span in spans:
        if span.kind != "client" or not span.trace_id:
            continue
        if not _is_real_upstream_call(span):
            continue
        root = _owning_root(span, servers_by_trace, by_id)
        root_span_id = root.span_id if root is not None else ""
        chains.setdefault((span.trace_id, root_span_id), []).append(span)
    attempts: list[RequestAttempt] = []
    for (trace_id, root_span_id), spans_for_request in chains.items():
        root = servers_by_trace.get(trace_id, {}).get(root_span_id) if root_span_id else None
        root_model = _request_model(root)
        ordered = sorted(
            spans_for_request,
            key=lambda span: (span.start_ms, span.span_id),
        )
        for index, span in enumerate(ordered, start=1):
            status_code = span.http_status
            attempts.append(
                RequestAttempt(
                    correlation_key=attempt_key(trace_id, root_span_id),
                    attempt_no=index,
                    upstream_ref=resolve_upstream(span.http_path) or span.http_path,
                    model=_request_model(span) or root_model,
                    status_code=status_code,
                    error_type=span.error_type,
                    error_message="",
                    started_at_ms=span.start_ms,
                    duration_ms=span.duration_ms,
                    outcome=_outcome(status_code),
                    adapter_id="agentgateway",
                )
            )
    return tuple(attempts)


class _BodyTooLarge(Exception):
    pass


async def _read_limited(request: Request, limit: int) -> bytes:
    declared = request.headers.get("content-length")
    if declared:
        try:
            if int(declared) > limit:
                raise _BodyTooLarge
        except ValueError:
            pass
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > limit:
            raise _BodyTooLarge
    return bytes(body)


def _authorize(request: Request, token: str) -> bool:
    """OTLP push auth: exact bearer token, or loopback-only when unset."""
    if token:
        expected = f"Bearer {token}"
        presented = request.headers.get("authorization", "")
        if hmac.compare_digest(presented, expected):
            return True
        logger.warning("遥测推送鉴权失败（Authorization 头与共享令牌不一致），返回 401")
        return False
    client = request.client
    host = client.host if client is not None else ""
    if is_loopback_host(host):
        return True
    logger.warning(
        "遥测接收端未配置共享令牌（SLIPSTREAM_AG_TRACE_TOKEN 为空），拒绝非回环来源 %s，返回 401",
        host or "<unknown>",
    )
    return False


def _record_push(app: FastAPI, on_push: Callable[[int], None] | None) -> None:
    """记下「上次收到尝试链的时间」：只在内存（app.state），不写库（票 55）。"""
    pushed_at = now_ms()
    app.state.last_attempt_push_at_ms = pushed_at
    if on_push is not None:
        on_push(pushed_at)


def create_telemetry_app(
    sink: AttemptSink,
    *,
    token: str | None = None,
    on_push: Callable[[int], None] | None = None,
) -> FastAPI:
    """The adapter-private OTLP app; no console auth or system middleware.

    Every accepted push (a decoded export, with or without attempt spans) stamps
    app.state.last_attempt_push_at_ms and calls on_push so the control plane can
    mirror it; rejected pushes (401/413/415/400/500) leave the stamp alone.
    """
    resolved_token = trace_token() if token is None else token
    app = FastAPI(
        title="slipstream-agentgateway-telemetry",
        version="0.1.0",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    # 从未收到推送时是 0；控制台把它渲染成空字符串（票 55）。
    app.state.last_attempt_push_at_ms = 0

    @app.post(TRACE_PATH)
    async def receive_traces(request: Request) -> Response:
        if not _authorize(request, resolved_token):
            return Response(status_code=401, content=b"invalid telemetry token")
        content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
        if content_type == "application/json":
            return Response(status_code=415, content=b"OTLP/JSON is not supported")
        try:
            body = await _read_limited(request, MAX_OTLP_BODY_BYTES)
        except _BodyTooLarge:
            return Response(status_code=413, content=b"OTLP request body too large")
        try:
            spans = decode_trace_export(body)
        except OtlpDecodeError as exc:
            logger.warning("丢弃非法 OTLP traces 请求：%s", exc)
            return Response(status_code=400, content=b"invalid OTLP trace payload")
        attempts = decode_attempts(spans)
        if attempts:
            try:
                sink(attempts)
            except Exception:
                logger.exception("请求尝试入库失败（本次导出丢弃，接收器继续服务）")
                return Response(status_code=500, content=b"attempt ingestion failed")
        _record_push(app, on_push)
        logger.debug("OTLP traces 接收：decoded=%d attempts=%d", len(spans), len(attempts))
        return Response(status_code=200, media_type="application/x-protobuf", content=b"")

    return app


def port_available(host: str, port: int) -> bool:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.bind((host, int(port)))
        return True
    except OSError:
        return False


class TelemetryReceiver:
    """Runs the adapter OTLP app in a daemon thread; start/stop are failure-safe.

    host / token default to the deployment settings; an unsafe bind
    (non-loopback without a token) raises TelemetryConfigError from start(), so
    the same refusal is visible even when the composition root is bypassed.
    """

    def __init__(
        self,
        sink: AttemptSink,
        host: str | None = None,
        port: int | None = None,
        token: str | None = None,
        on_push: Callable[[int], None] | None = None,
    ) -> None:
        self.token = trace_token() if token is None else token
        self.app = create_telemetry_app(sink, token=self.token, on_push=on_push)
        self.host = trace_bind() if host is None else host
        self.port = trace_port() if port is None else int(port)
        self._server: uvicorn.Server | None = None
        self._thread: threading.Thread | None = None

    @property
    def running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def start(self) -> bool:
        if self.running:
            return True
        validate_receiver_binding(self.host, self.token)
        if not port_available(self.host, self.port):
            logger.warning(
                "agentgateway 遥测接收器 %s:%d 绑定失败（端口被占用？），请求尝试链降级：",
                self.host,
                self.port,
            )
            return False
        config = uvicorn.Config(
            self.app,
            host=self.host,
            port=self.port,
            log_level="warning",
            log_config=None,
            access_log=False,
        )
        server = uvicorn.Server(config)
        self._server = server
        thread = threading.Thread(target=self._serve, name="agentgateway-telemetry", daemon=True)
        self._thread = thread
        thread.start()
        deadline = time.monotonic() + _START_TIMEOUT_S
        while time.monotonic() < deadline and thread.is_alive():
            if server.started:
                logger.info(
                    "agentgateway 遥测接收器已启动：http://%s:%d%s",
                    self.host,
                    self.port,
                    TRACE_PATH,
                )
                return True
            time.sleep(0.01)
        logger.warning(
            "agentgateway 遥测接收器 %s:%d 未能启动，请求尝试链降级", self.host, self.port
        )
        self.stop()
        return False

    def _serve(self) -> None:
        server = self._server
        if server is None:
            return
        try:
            server.run()
        except BaseException:
            logger.warning("agentgateway 遥测接收器线程退出（尝试链降级）", exc_info=True)

    def stop(self) -> None:
        server = self._server
        thread = self._thread
        if server is not None:
            server.should_exit = True
        if thread is not None and thread.is_alive():
            thread.join(timeout=5.0)
            if thread.is_alive():
                logger.warning("agentgateway 遥测接收器停止超时，线程保持 daemon 状态")
        self._server = None
        self._thread = None


def wire_telemetry(app: FastAPI, sink: AttemptSink) -> TelemetryReceiver:
    """Attach the adapter telemetry lifecycle; returns it for tests."""

    def _on_push(pushed_at: int) -> None:
        # 接收端在适配层自己的进程/线程里；用户平台只记时间，不碰推送里的其它东西。
        app.state.telemetry_last_push_at_ms = pushed_at

    receiver = TelemetryReceiver(sink, on_push=_on_push)

    def _start() -> None:
        set_export_enabled(receiver.start())

    def _stop() -> None:
        set_export_enabled(False)
        receiver.stop()

    app.state.agentgateway_telemetry = receiver
    app.state.telemetry_last_push_at_ms = 0
    app.router.add_event_handler("startup", _start)
    app.router.add_event_handler("shutdown", _stop)
    return receiver


__all__ = [
    "DEFAULT_TRACE_PORT",
    "MAX_OTLP_BODY_BYTES",
    "TRACE_HOST",
    "TRACE_PATH",
    "TelemetryConfigError",
    "TelemetryReceiver",
    "create_telemetry_app",
    "decode_attempts",
    "export_enabled",
    "is_loopback_host",
    "port_available",
    "register_upstream_paths",
    "resolve_upstream",
    "set_export_enabled",
    "trace_bind",
    "trace_host",
    "trace_port",
    "trace_token",
    "validate_receiver_binding",
    "wire_telemetry",
]
