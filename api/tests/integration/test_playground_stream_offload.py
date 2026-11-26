"""W10 ticket 35: the playground stream's sync preparation runs off the event loop.

The SSE relay itself was moved to async I/O in W9. What still ran on the single
event loop was everything *before* the relay opened: the registered output-cap
lookup, the operator's key/balance gate (ADR-036) and the AES-GCM decrypt of
that key. While those run, every other admin request -- including /api/v1/health
-- waits for the loop.

This test drives the real ASGI app through uvicorn on an OS-assigned loopback
port (never 3700/3600/8000) with a loopback SSE stub as the data plane, so the
concurrent health request is a genuine second connection. The slow preparation
is injected through the same function the route uses, so the test measures the
route's threading behaviour, not a mock of it.
"""

from __future__ import annotations

import contextlib
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer

import httpx
import pytest
from tests.conftest import give_funded_key, make_admin, new_session_token
from uvicorn import Config, Server

from l01_core.settings import reset_settings_cache
from l03_adapters.fake import FakeAdapter
from l03_adapters.spi import ClientContract, ClientEndpoint
from l06_api import routers_ops
from l06_api.adapter_factory import get_adapter
from l06_api.deps import SESSION_COOKIE
from server import create_app

FAKE_ADAPTER_ENV = "SLIPSTREAM_DATA_PLANE_ADAPTER"

#: Acceptance budget for a concurrent health check (ticket 35 / plan 乙-5).
HEALTH_BUDGET_SECONDS = 0.2


class _StubSSEHandler(BaseHTTPRequestHandler):
    """One-shot OpenAI-ish SSE responder on loopback."""

    sse_payload = b'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'

    def do_POST(self) -> None:  # noqa: N802 - http.server API
        length = int(self.headers.get("Content-Length", "0"))
        self.rfile.read(length)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(self.sse_payload)))
        self.end_headers()
        self.wfile.write(self.sse_payload)

    def log_message(self, *args: object) -> None:
        pass


@pytest.fixture()
def stub_upstream() -> Iterator[HTTPServer]:
    server = HTTPServer(("127.0.0.1", 0), _StubSSEHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()


def _contract_for(stub_server: HTTPServer) -> ClientContract:
    host, port = stub_server.server_address
    return ClientContract(
        default_port=port,
        scheme="http",
        base_url_hint=f"http://{host}:{port}",
        endpoints=(ClientEndpoint("/v1/chat/completions", ("POST",), "chat.completions"),),
    )


@contextlib.contextmanager
def _served(app) -> Iterator[tuple[str, int]]:
    """Run the ASGI app on 127.0.0.1 with an OS-assigned port; yield (URL, thread id)."""
    config = Config(
        app,
        host="127.0.0.1",
        port=0,
        lifespan="off",
        log_level="error",
        access_log=False,
    )
    server = Server(config)
    thread = threading.Thread(target=server.run, name="w10-t35-uvicorn", daemon=True)
    thread.start()
    deadline = time.monotonic() + 15
    while not server.started:
        if not thread.is_alive() or time.monotonic() > deadline:
            raise RuntimeError("control-plane server did not start")
        time.sleep(0.01)
    sockets = server.servers[0].sockets
    port = sockets[0].getsockname()[1]
    try:
        yield f"http://127.0.0.1:{port}", thread.ident or -1
    finally:
        server.should_exit = True
        thread.join(timeout=15)


@pytest.fixture()
def threaded_dataplane(engine_and_sessionmaker, monkeypatch, stub_upstream):
    """The real app, the fake adapter pointed at a loopback SSE stub, one admin."""
    _engine, factory = engine_and_sessionmaker
    monkeypatch.setenv(FAKE_ADAPTER_ENV, "fake")
    monkeypatch.setenv("SLIPSTREAM_JOBS_ENABLED", "0")
    reset_settings_cache()
    app = create_app(session_factory=factory, init_tables=False, jobs=False)
    app.dependency_overrides[get_adapter] = lambda: FakeAdapter(
        contract=_contract_for(stub_upstream)
    )
    admin_id = make_admin(factory, username="w10-t35-owner")
    # ADR-036: the Playground relays with the operator's own key, so the owner
    # needs a funded balance and one active connection key.
    give_funded_key(factory, admin_id)
    token = new_session_token(factory, admin_id)
    try:
        yield app, token
    finally:
        app.dependency_overrides.clear()
        reset_settings_cache()


def _stream_thread(
    base_url: str, token: str, result: dict, errors: list[BaseException]
) -> threading.Thread:
    def run() -> None:
        try:
            with httpx.Client(base_url=base_url, timeout=20) as client:
                client.cookies.set(SESSION_COOKIE, token)
                result["response"] = client.post(
                    "/api/v1/playground/stream",
                    json={
                        "model": "flagship",
                        "messages": [{"role": "user", "content": "hello"}],
                    },
                )
        except BaseException as exc:  # noqa: BLE001 - relayed to the test thread
            errors.append(exc)

    return threading.Thread(target=run, name="w10-t35-stream", daemon=True)


def test_health_answers_within_200ms_while_stream_preparation_runs(threaded_dataplane, monkeypatch):
    """A health check must not wait behind the stream's sync DB preparation."""
    app, token = threaded_dataplane
    original = routers_ops.operator_test_credentials
    preparation_entered = threading.Event()
    release_preparation = threading.Event()
    preparation_threads: list[int] = []

    def slow_preparation(session, user_id):
        preparation_threads.append(threading.get_ident())
        preparation_entered.set()
        # Hold the preparation until the health check has been answered. If the
        # route still runs this on the event loop, the health request cannot be
        # served at all until the wait expires, so its latency exceeds the budget.
        release_preparation.wait(5)
        return original(session, user_id)

    monkeypatch.setattr(routers_ops, "operator_test_credentials", slow_preparation)

    result: dict = {}
    errors: list[BaseException] = []
    with _served(app) as (base_url, loop_thread_id):
        stream = _stream_thread(base_url, token, result, errors)
        stream.start()
        assert preparation_entered.wait(5), "the stream request never reached preparation"
        try:
            started = time.perf_counter()
            with httpx.Client(base_url=base_url, timeout=10) as health_client:
                health = health_client.get("/api/v1/health")
            elapsed = time.perf_counter() - started
        finally:
            release_preparation.set()
            stream.join(timeout=20)

    assert not errors, errors
    assert health.status_code == 200, health.text
    assert elapsed < HEALTH_BUDGET_SECONDS, (
        f"health check took {elapsed:.2f}s while the stream prepared; "
        f"budget is {HEALTH_BUDGET_SECONDS:.2f}s"
    )
    response = result.get("response")
    assert response is not None
    assert response.status_code == 200, response.text
    assert b"ok" in response.content
    # Structural counterpart of the timing assertion: the sync preparation must
    # never execute on the server's event-loop thread.
    assert preparation_threads and preparation_threads[0] != loop_thread_id


def test_stream_still_relays_and_validates(threaded_dataplane):
    """The threading move must not change relay or validation semantics."""
    app, token = threaded_dataplane
    with _served(app) as (base_url, _thread_id):
        with httpx.Client(base_url=base_url, timeout=20) as client:
            client.cookies.set(SESSION_COOKIE, token)
            ok = client.post(
                "/api/v1/playground/stream",
                json={"model": "flagship", "messages": [{"role": "user", "content": "hi"}]},
            )
            assert ok.status_code == 200, ok.text
            assert b"[DONE]" in ok.content

            rejected = client.post(
                "/api/v1/playground/stream",
                json={
                    "model": "flagship",
                    "messages": [{"role": "user", "content": "hi"}],
                    "max_tokens": 100_000_001,
                },
            )
            assert rejected.status_code == 422, rejected.text
