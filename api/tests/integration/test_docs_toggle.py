"""W10 ticket 34: interactive API docs are opt-in (SLIPSTREAM_DOCS_ENABLED=1)."""

from __future__ import annotations

from fastapi.testclient import TestClient

from l01_core.settings import reset_settings_cache
from l06_api.app import create_app


def test_docs_and_openapi_are_not_served_by_default(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    browser = TestClient(create_app(session_factory=factory, init_tables=False))
    for path in ("/docs", "/redoc", "/openapi.json"):
        response = browser.get(path)
        assert response.status_code == 404, path
        assert response.headers["content-type"].startswith("application/json")


def test_docs_switch_exposes_docs_and_openapi(monkeypatch, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    monkeypatch.setenv("SLIPSTREAM_DOCS_ENABLED", "1")
    reset_settings_cache()
    try:
        browser = TestClient(create_app(session_factory=factory, init_tables=False))
        spec = browser.get("/openapi.json")
        assert spec.status_code == 200
        assert spec.json()["info"]["title"] == "slipstream-control-plane"
        docs = browser.get("/docs")
        assert docs.status_code == 200
        assert "swagger" in docs.text.lower()
        assert browser.get("/redoc").status_code == 200
    finally:
        monkeypatch.delenv("SLIPSTREAM_DOCS_ENABLED", raising=False)
        reset_settings_cache()
