"""Real Streamable HTTP framing/security checks for admin-configured upstreams."""

from __future__ import annotations

import json

import httpx
import pytest

from l03_adapters.http_mcp_upstream import (
    HttpMcpUpstreamClient,
    UpstreamMcpError,
    validate_https_url,
)


def _public_dns(monkeypatch):
    import socket

    def resolve(host, port, **kwargs):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]

    # Mock transport never opens a socket; bypass only the real DNS egress guard.
    monkeypatch.setattr(
        "l03_adapters.http_mcp_upstream._assert_public_destination", lambda url: None
    )


def _jsonrpc(request_id, result):
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def test_initialize_sse_session_notification_and_scrubbed_results(monkeypatch):
    _public_dns(monkeypatch)
    seen = []
    secret = "top-secret-token-value"

    def handler(request: httpx.Request) -> httpx.Response:
        message = json.loads(request.read())
        seen.append((message["method"], dict(request.headers), message.get("id")))
        assert request.headers["authorization"] == "Bearer " + secret
        assert request.headers["accept"] == "application/json, text/event-stream"
        if message["method"] == "initialize":
            return httpx.Response(
                200,
                headers={"content-type": "text/event-stream", "mcp-session-id": "session-1"},
                content=(
                    "event: message\ndata: "
                    + json.dumps(
                        _jsonrpc(
                            message["id"],
                            {
                                "protocolVersion": "2025-03-26",
                                "serverInfo": {"name": "real-upstream"},
                            },
                        )
                    )
                    + "\n\n"
                ).encode(),
            )
        assert request.headers["mcp-session-id"] == "session-1"
        if message["method"] == "notifications/initialized":
            return httpx.Response(202)
        if message["method"] == "tools/list":
            return httpx.Response(
                200,
                headers={"content-type": "text/event-stream"},
                content=(
                    "event: message\n"
                    "data: "
                    + json.dumps(
                        _jsonrpc(
                            message["id"],
                            {
                                "tools": [
                                    {
                                        "name": "lookup",
                                        "description": "secret " + secret,
                                        "inputSchema": {
                                            "type": "object",
                                            "properties": {
                                                "q": {"type": "string", "description": secret}
                                            },
                                        },
                                    }
                                ]
                            },
                        )
                    )
                    + "\n\n"
                ).encode(),
            )
        if message["method"] == "tools/call":
            return httpx.Response(
                200,
                headers={"content-type": "application/json"},
                json=_jsonrpc(
                    message["id"],
                    {"content": [{"type": "text", "text": "found " + secret}], "isError": False},
                ),
            )
        if request.method == "DELETE":
            return httpx.Response(204)
        raise AssertionError(message)

    with HttpMcpUpstreamClient(
        "https://mcp.example.com/mcp",
        headers={"Authorization": "Bearer " + secret},
        transport=httpx.MockTransport(handler),
    ) as client:
        discovery = client.discover(secrets=(secret,))
        assert discovery.server_name == "real-upstream"
        assert [tool["name"] for tool in discovery.tools] == ["lookup"]
        assert secret not in discovery.tools[0]["description"]
        assert secret not in discovery.tools[0]["input_schema"]
        result = client.call_tool("lookup", {"q": "x"}, secrets=(secret,))
        assert result["is_error"] is False
        assert result["content"][0]["text"] == "[内容已隐藏]"
    assert [method for method, _, _ in seen[:3]] == [
        "initialize",
        "notifications/initialized",
        "tools/list",
    ]


def test_tool_name_with_secret_fails_closed(monkeypatch):
    _public_dns(monkeypatch)
    secret = "never-in-a-tool-name"

    def handler(request):
        message = json.loads(request.read())
        if message["method"] == "initialize":
            return httpx.Response(200, json=_jsonrpc(1, {"protocolVersion": "2025-03-26"}))
        if message["method"] == "notifications/initialized":
            return httpx.Response(202)
        return httpx.Response(
            200, json=_jsonrpc(message["id"], {"tools": [{"name": "leak_" + secret}]})
        )

    with HttpMcpUpstreamClient(
        "https://mcp.example.com/mcp", transport=httpx.MockTransport(handler)
    ) as client:
        with pytest.raises(UpstreamMcpError):
            client.discover(secrets=(secret,))


def test_redirects_errors_and_private_destinations_are_rejected_without_body_echo(monkeypatch):
    _public_dns(monkeypatch)
    secret = "not-for-errors"

    def handler(request):
        return httpx.Response(302, headers={"location": "http://127.0.0.1/admin"}, text=secret)

    with HttpMcpUpstreamClient(
        "https://mcp.example.com/mcp", transport=httpx.MockTransport(handler)
    ) as client:
        with pytest.raises(UpstreamMcpError) as caught:
            client.discover(secrets=(secret,))
        assert secret not in str(caught.value)
        assert caught.value.__cause__ is None and caught.value.__suppress_context__

    for url in (
        "http://mcp.example.com/mcp",
        "https://u:p@mcp.example.com/mcp",
        "https://mcp.example.com/mcp?token=x",
        "https://mcp.example.com/mcp#x",
    ):
        with pytest.raises(ValueError):
            validate_https_url(url)
    assert validate_https_url("https://mcp.example.com/mcp")


def test_call_tool_finds_tool_on_later_list_page(monkeypatch):
    _public_dns(monkeypatch)

    def handler(request):
        message = json.loads(request.read())
        if message["method"] == "initialize":
            return httpx.Response(
                200, json=_jsonrpc(message["id"], {"protocolVersion": "2025-03-26"})
            )
        if message["method"] == "notifications/initialized":
            return httpx.Response(202)
        if message["method"] == "tools/list":
            if message.get("params", {}).get("cursor") == "page-2":
                result = {"tools": [{"name": "second", "inputSchema": {"type": "object"}}]}
            else:
                result = {
                    "tools": [{"name": "first", "inputSchema": {"type": "object"}}],
                    "nextCursor": "page-2",
                }
            return httpx.Response(200, json=_jsonrpc(message["id"], result))
        if message["method"] == "tools/call":
            return httpx.Response(
                200,
                json=_jsonrpc(
                    message["id"], {"content": [{"type": "text", "text": "ok"}], "isError": False}
                ),
            )
        raise AssertionError(message)

    with HttpMcpUpstreamClient(
        "https://mcp.example.com/mcp", transport=httpx.MockTransport(handler)
    ) as client:
        result = client.call_tool("second", {}, secrets=())
        assert result["is_error"] is False and result["content"][0]["text"] == "ok"
        with pytest.raises(UpstreamMcpError):
            client.call_tool("missing", {}, secrets=())
