"""W10 ticket 34: CORS wildcard is illegal together with credentialed sessions."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from l06_api.app import create_app


def test_wildcard_cors_origin_is_a_startup_error(monkeypatch, engine_and_sessionmaker):
    """A configured * would be sent with credentials, which the browser forbids."""
    _, factory = engine_and_sessionmaker
    monkeypatch.setenv("SLIPSTREAM_CORS_ORIGINS", "https://console.example.com,*")
    with pytest.raises(ValueError) as excinfo:
        create_app(session_factory=factory, init_tables=False)
    message = str(excinfo.value)
    assert "通配符" in message
    assert "*" in message


def test_configured_origins_still_get_cors_headers(monkeypatch, engine_and_sessionmaker):
    """Explicit origins keep working; an unlisted origin is never allowed."""
    _, factory = engine_and_sessionmaker
    monkeypatch.setenv("SLIPSTREAM_CORS_ORIGINS", "https://console.example.com")
    app = create_app(session_factory=factory, init_tables=False)
    browser = TestClient(app)

    preflight = browser.options(
        "/api/v1/upstreams",
        headers={
            "Origin": "https://console.example.com",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert preflight.status_code == 200
    assert preflight.headers["access-control-allow-origin"] == "https://console.example.com"
    assert preflight.headers["access-control-allow-credentials"] == "true"

    denied = browser.get("/api/v1/upstreams", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in denied.headers
