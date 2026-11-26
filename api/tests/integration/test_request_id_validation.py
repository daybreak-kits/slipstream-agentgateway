"""W10 ticket 34: client-supplied X-Request-Id is bounded and charset-checked."""

from __future__ import annotations

import re

HEX_ID = re.compile(r"[0-9a-f]{32}")


def _request_id_via_401(browser, raw: str) -> str:
    response = browser.get("/api/v1/auth/me", headers={"X-Request-Id": raw})
    assert response.status_code == 401
    echoed = response.headers["x-request-id"]
    assert response.json()["request_id"] == echoed
    return echoed


def test_valid_client_request_id_is_echoed(anon_client):
    assert _request_id_via_401(anon_client, "web-7F3a_9Z") == "web-7F3a_9Z"


def test_request_id_at_the_length_limit_is_echoed(anon_client):
    raw = "a" * 64
    assert _request_id_via_401(anon_client, raw) == raw


def test_overlong_request_id_is_replaced(anon_client):
    echoed = _request_id_via_401(anon_client, "b" * 65)
    assert echoed != "b" * 65
    assert HEX_ID.fullmatch(echoed)


def test_request_id_with_illegal_characters_is_replaced(anon_client):
    for raw in ("id with space", "id<script>", "id/../etc", "id|pipe"):
        echoed = _request_id_via_401(anon_client, raw)
        assert echoed != raw
        assert HEX_ID.fullmatch(echoed)
