"""W10 ticket 34: baseline security headers, CSP hash for the theme script."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import re
from pathlib import Path

from fastapi.testclient import TestClient

from l01_core.settings import reset_settings_cache
from l06_api.app import (
    THEME_SCRIPT_SHA256,
    THEME_SCRIPT_SHA256_CRLF,
    SecurityHeadersMiddleware,
    create_app,
)

_REPO_ROOT = Path(__file__).resolve().parents[3]


def _inline_theme_script() -> str:
    html = (_REPO_ROOT / "web" / "index.html").read_text(encoding="utf-8")
    match = re.search(r"<script>(.*?)</script>", html, re.S)
    assert match is not None
    return match.group(1)


def _sha256(text: str) -> str:
    return "sha256-" + base64.b64encode(hashlib.sha256(text.encode("utf-8")).digest()).decode()


def test_console_responses_carry_security_headers(anon_client):
    response = anon_client.get("/api/v1/health")
    assert response.status_code == 200
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["x-frame-options"] == "DENY"
    assert response.headers["referrer-policy"] == "strict-origin-when-cross-origin"
    csp = response.headers["content-security-policy"]
    assert "default-src 'self'" in csp
    assert "script-src 'self'" in csp
    assert f"'{THEME_SCRIPT_SHA256}'" in csp
    assert f"'{THEME_SCRIPT_SHA256_CRLF}'" in csp
    assert "script-src 'self' '" in csp
    assert "object-src 'none'" in csp
    assert "frame-ancestors 'none'" in csp
    assert "server" not in response.headers


def test_auth_rejection_still_carries_security_headers(anon_client):
    response = anon_client.get("/api/v1/auth/me")
    assert response.status_code == 401
    assert response.headers["x-content-type-options"] == "nosniff"
    assert "content-security-policy" in response.headers
    assert "server" not in response.headers


def test_committed_theme_script_hashes_match_the_csp_constants():
    script = _inline_theme_script()
    assert _sha256(script) == THEME_SCRIPT_SHA256
    # Windows checkouts/builds keep the same script with CRLF line endings.
    assert _sha256(script.replace("\n", "\r\n")) == THEME_SCRIPT_SHA256_CRLF


def test_server_header_set_by_the_app_is_removed():
    async def app(scope, receive, send):
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [(b"server", b"leaky/1.0"), (b"content-type", b"text/plain")],
            }
        )
        await send({"type": "http.response.body", "body": b"ok"})

    sent: list[dict] = []

    async def send(message: dict) -> None:
        sent.append(message)

    scope = {"type": "http", "path": "/api/v1/health", "headers": []}
    asyncio.run(SecurityHeadersMiddleware(app)(scope, None, send))

    headers = dict(sent[0]["headers"])
    assert b"server" not in headers
    assert headers[b"x-content-type-options"] == b"nosniff"
    assert b"content-security-policy" in headers


def test_docs_pages_get_a_cdn_friendly_csp_only_when_enabled(monkeypatch, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    monkeypatch.setenv("SLIPSTREAM_DOCS_ENABLED", "1")
    reset_settings_cache()
    try:
        browser = TestClient(create_app(session_factory=factory, init_tables=False))
        response = browser.get("/docs")
        assert response.status_code == 200
        csp = response.headers["content-security-policy"]
        directives = {
            directive.split(" ", 1)[0]: directive.split(" ", 1)[1] for directive in csp.split("; ")
        }
        script_src = directives["script-src"].split()
        assert script_src == ["'self'", "'unsafe-inline'", "https:"]
        assert "https:" in directives["style-src"].split()
        # The console-only hashes are not needed on the docs pages.
        assert not any(token.startswith("sha256-") for token in script_src)
    finally:
        monkeypatch.delenv("SLIPSTREAM_DOCS_ENABLED", raising=False)
        reset_settings_cache()
