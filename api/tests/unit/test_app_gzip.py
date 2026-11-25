"""W10 ticket 35: API responses are compressed on the fly when they are worth it.

The control plane mounts Starlette's GZipMiddleware with a 1000-byte floor:
small JSON stays uncompressed, large JSON is gzipped, streaming SSE is left
alone, and a response that already carries a Content-Encoding (the console's
precompressed .br/.gz files) is never compressed twice.
"""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.responses import PlainTextResponse, Response, StreamingResponse
from fastapi.testclient import TestClient

from l06_api import app as app_module
from l06_api.app import create_app

LARGE_BODY = "x" * 5000
SMALL_BODY = "y" * 500


@pytest.fixture()
def gzip_app(engine_and_sessionmaker, monkeypatch) -> FastAPI:
    _engine, factory = engine_and_sessionmaker
    # The console's catch-all SPA route would swallow these probe routes. Gzip
    # here is about the control-plane stack, so leave the console unmounted;
    # its own precompressed-serving path is covered by test_spa_serve.py.
    monkeypatch.setattr(app_module, "mount_web_console", lambda app, dist_dir=None: False)
    app = create_app(session_factory=factory, init_tables=False)

    @app.get("/__probe/small", include_in_schema=False)
    def _small() -> PlainTextResponse:
        return PlainTextResponse(SMALL_BODY)

    @app.get("/__probe/large", include_in_schema=False)
    def _large() -> PlainTextResponse:
        return PlainTextResponse(LARGE_BODY)

    @app.get("/__probe/already-encoded", include_in_schema=False)
    def _already_encoded() -> Response:
        return Response(
            b"precompressed-payload" * 500,
            media_type="application/octet-stream",
            headers={"Content-Encoding": "br"},
        )

    @app.get("/__probe/event-stream", include_in_schema=False)
    def _event_stream() -> StreamingResponse:
        def chunks():
            yield "data: first\n\n"
            yield "data: second\n\n"

        return StreamingResponse(chunks(), media_type="text/event-stream")

    return app


def test_large_response_is_gzipped(gzip_app):
    response = TestClient(gzip_app).get("/__probe/large", headers={"Accept-Encoding": "gzip"})

    assert response.status_code == 200
    assert response.headers["content-encoding"] == "gzip"
    assert "accept-encoding" in response.headers["vary"].lower()
    # httpx decodes gzip transparently; the header still proves the smaller wire body.
    assert response.content == LARGE_BODY.encode()
    assert int(response.headers["content-length"]) < len(LARGE_BODY)


def test_small_response_below_the_floor_is_not_compressed(gzip_app):
    response = TestClient(gzip_app).get("/__probe/small", headers={"Accept-Encoding": "gzip"})

    assert response.status_code == 200
    assert "content-encoding" not in response.headers
    assert response.text == SMALL_BODY


def test_response_with_a_content_encoding_is_not_double_compressed(gzip_app):
    response = TestClient(gzip_app).get(
        "/__probe/already-encoded", headers={"Accept-Encoding": "gzip"}
    )

    assert response.status_code == 200
    assert response.headers["content-encoding"] == "br"
    assert response.content == b"precompressed-payload" * 500


def test_event_stream_is_never_compressed(gzip_app):
    response = TestClient(gzip_app).get(
        "/__probe/event-stream", headers={"Accept-Encoding": "gzip"}
    )

    assert response.status_code == 200
    assert "content-encoding" not in response.headers
    assert response.text == "data: first\n\ndata: second\n\n"


def test_identity_client_gets_the_plain_body(gzip_app):
    response = TestClient(gzip_app).get("/__probe/large", headers={"Accept-Encoding": "identity"})

    assert response.status_code == 200
    assert "content-encoding" not in response.headers
    assert response.text == LARGE_BODY
