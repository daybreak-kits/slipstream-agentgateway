"""W10 ticket 34: capped request bodies, with an explicit bulk-import exception."""

from __future__ import annotations

import asyncio
import json

from fastapi.responses import JSONResponse

from l06_api.app import (
    MAX_REQUEST_BODY_BYTES,
    REQUEST_BODY_LIMITS,
    RequestBodyLimitMiddleware,
)


def _scope(path: str, *, content_length: int | None = None, request_id: str = "rid-test") -> dict:
    headers = []
    if content_length is not None:
        headers.append((b"content-length", str(content_length).encode()))
    return {"type": "http", "path": path, "headers": headers, "state": {"request_id": request_id}}


def _run(middleware: RequestBodyLimitMiddleware, scope: dict, messages: list[dict]) -> list[dict]:
    sent: list[dict] = []

    async def receive() -> dict:
        if messages:
            return messages.pop(0)
        return {"type": "http.disconnect"}

    async def send(message: dict) -> None:
        sent.append(message)

    asyncio.run(middleware(scope, receive, send))
    return sent


def _rejected_body(sent: list[dict]) -> dict:
    start = sent[0]
    assert start["type"] == "http.response.start"
    assert start["status"] == 413
    return json.loads(sent[1]["body"])


def test_oversized_body_is_rejected_before_reading(anon_client):
    response = anon_client.post(
        "/api/v1/auth/login",
        content=b"x" * (MAX_REQUEST_BODY_BYTES + 1),
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 413
    body = response.json()
    assert body["code"] == "PAYLOAD_TOO_LARGE"
    assert "请求体" in body["message"]
    assert "2 MB" in body["message"]
    assert body["details"] == {"limit_bytes": MAX_REQUEST_BODY_BYTES}
    assert body["request_id"] == response.headers["x-request-id"]
    assert body["request_id"]


def test_declared_content_length_is_rejected_without_reading_body():
    read_calls: list[str] = []

    async def receive() -> dict:
        read_calls.append("read")
        raise AssertionError("an oversized declared body must not be read")

    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    middleware = RequestBodyLimitMiddleware(lambda scope, receive, send: None)
    asyncio.run(
        middleware(
            _scope("/api/v1/auth/login", content_length=MAX_REQUEST_BODY_BYTES + 1),
            receive,
            send,
        )
    )

    assert read_calls == []
    body = _rejected_body(sent)
    assert body["request_id"] == "rid-test"
    assert body["code"] == "PAYLOAD_TOO_LARGE"


def test_chunked_body_is_counted_even_without_content_length():
    half = MAX_REQUEST_BODY_BYTES // 2
    messages = [
        {"type": "http.request", "body": b"a" * (half + 1), "more_body": True},
        {"type": "http.request", "body": b"b" * (half + 1), "more_body": False},
    ]
    called: list[str] = []

    async def app(scope, receive, send):
        called.append("app")

    middleware = RequestBodyLimitMiddleware(app)
    sent = _run(middleware, _scope("/api/v1/auth/login"), messages)

    assert called == []
    assert _rejected_body(sent)["code"] == "PAYLOAD_TOO_LARGE"


def test_under_limit_chunked_body_is_buffered_and_replayed():
    payload = b'{"username": "nobody"}'
    messages = [
        {"type": "http.request", "body": payload[:5], "more_body": True},
        {"type": "http.request", "body": payload[5:], "more_body": False},
    ]
    seen: list[dict] = []

    async def app(scope, receive, send):
        message = await receive()
        seen.append(message)
        await JSONResponse({"ok": True})(scope, receive, send)

    sent = _run(RequestBodyLimitMiddleware(app), _scope("/api/v1/auth/login"), messages)

    assert seen == [{"type": "http.request", "body": payload, "more_body": False}]
    assert sent[0]["status"] == 200


def test_bulk_price_import_uses_the_wider_limit(anon_client):
    assert REQUEST_BODY_LIMITS["/api/v1/prices/import"] > MAX_REQUEST_BODY_BYTES
    padding = b" " * (MAX_REQUEST_BODY_BYTES + 1)
    response = anon_client.post(
        "/api/v1/prices/import",
        content=b'{"schema_version": 1, "upstream_models": []}' + padding,
        headers={"Content-Type": "application/json"},
    )
    # The point is the body-limit seam: this body is over the default ceiling
    # and must reach the endpoint (auth/validation answer instead of 413).
    assert response.status_code != 413
    assert response.status_code in (401, 422)


def test_bulk_price_import_still_has_a_ceiling(anon_client):
    response = anon_client.post(
        "/api/v1/prices/import",
        content=b"x" * (REQUEST_BODY_LIMITS["/api/v1/prices/import"] + 1),
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 413
    assert "8 MB" in response.json()["message"]
