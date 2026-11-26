"""Upstream address validation (W10 ticket 33 乙-4): only the protocol is checked.

An upstream base_url must be an absolute http(s) URL with a hostname. Private
IPs, intranet names and localhost stay legal because self-hosted gateways point
at them; nothing here may become an SSRF-style host allowlist.
"""

from __future__ import annotations

import pytest

UPSTREAMS_URL = "/api/v1/upstreams"


def _payload(base_url: str) -> dict:
    return {"base_url": base_url, "api_style": "openai_chat", "api_key": "sk-url-check"}


@pytest.mark.parametrize(
    "bad_url",
    [
        "not-a-url",
        "ftp://example.com/v1",
        "example.com/v1",
        "https://",
    ],
)
def test_create_upstream_rejects_non_absolute_http_url(client, bad_url):
    response = client.post(UPSTREAMS_URL, json=_payload(bad_url))
    assert response.status_code == 422
    # The field-level explanation is Chinese (the top-level message is the
    # shared "request validation failed" envelope).
    assert "上游地址" in response.text


@pytest.mark.parametrize(
    "good_url",
    [
        "http://10.0.0.5:8080/v1",
        "https://example.com/v1",
        "http://localhost:8000/v1",
        "http://127.0.0.1:9000/v1",
    ],
)
def test_create_upstream_accepts_private_and_public_urls(client, good_url):
    response = client.post(UPSTREAMS_URL, json=_payload(good_url))
    assert response.status_code == 201
    assert response.json()["base_url"] == good_url


def test_patch_upstream_rejects_non_absolute_http_url(client):
    created = client.post(UPSTREAMS_URL, json=_payload("https://example.com/v1"))
    assert created.status_code == 201
    upstream_id = created.json()["id"]
    response = client.patch(f"{UPSTREAMS_URL}/{upstream_id}", json={"base_url": "not-a-url"})
    assert response.status_code == 422
    assert "上游地址" in response.text
    # The stored address is untouched.
    assert (
        client.get(f"{UPSTREAMS_URL}/{upstream_id}").json()["base_url"] == "https://example.com/v1"
    )
