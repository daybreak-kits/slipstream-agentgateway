"""Pure unit coverage for the API-key MCP consumer boundary helpers."""

from __future__ import annotations

import json

import pytest

from l03_adapters.spi import McpToolInvocationResult
from l05_service import mcp_consumer


def test_parse_bearer_key_accepts_one_strict_sk_bearer_only():
    token = "sk-" + "A" * 64
    assert mcp_consumer._parse_bearer_key(["Bearer " + token]) == token
    assert mcp_consumer._parse_bearer_key(["bearer " + token]) == token
    assert mcp_consumer._parse_bearer_key(["  Bearer\t" + token + "  "]) == token
    # Missing/multiple/wrong scheme/wrong prefix/whitespace/control/oversized.
    for values in (
        [],
        ["Bearer " + token, "Bearer " + token],
        ["Basic " + token],
        ["Bearer"],
        ["Bearer "],
        ["Bearer not-prefixed"],
        ["Bearer sk-"],
        ["Bearer sk-bad!char"],
        ["Bearer sk-with space"],
        ["Bearer sk-" + "A" * (mcp_consumer.MAX_API_KEY_LENGTH)],
        ["Bearer sk-" + "A" * 5000],
        ["Bearer " + token + "\r\nX-Injected: 1"],
        [""],
    ):
        assert mcp_consumer._parse_bearer_key(values) is None, values
    assert mcp_consumer._parse_bearer_key(["Bearer sk-abcd"]) == "sk-abcd"


def test_parse_json_body_is_strict_finite_and_unique_keyed():
    assert mcp_consumer._parse_json_body(b'{"a":1,"b":[true,null,1.5]}') == {
        "a": 1,
        "b": [True, None, 1.5],
    }
    for raw in (
        b"",
        b"{",
        b"{} extra",
        b'{"a":1,"a":2}',
        b'{"x":NaN}',
        b'{"x":Infinity}',
        b'{"x":-Infinity}',
        b"\xff",
        None,
        "text",
    ):
        with pytest.raises((TypeError, ValueError, UnicodeDecodeError, RecursionError)):
            mcp_consumer._parse_json_body(raw)  # type: ignore[arg-type]


def test_coerce_json_data_accepts_only_pure_finite_json():
    value = {"a": [1, 1.5, True, None, "x"], "b": {"c": -2}}
    coerced = mcp_consumer._coerce_json_data(value)
    assert coerced == value
    assert coerced is not value
    assert mcp_consumer._coerce_json_data({"x": (1, 2)}, allow_mapping=True) == {"x": [1, 2]}
    for bad in (
        float("nan"),
        float("inf"),
        float("-inf"),
        {1: "non-text-key"},
        {"x": {1, 2}},
        {"x": object()},
        (1, 2),
        {"x": b"bytes"},
    ):
        with pytest.raises((TypeError, ValueError)):
            mcp_consumer._coerce_json_data(bad)
    # Mapping-conversion mode still rejects non-JSON leaf types and non-finite numbers.
    with pytest.raises((TypeError, ValueError)):
        mcp_consumer._coerce_json_data({"x": object()}, allow_mapping=True)
    with pytest.raises((TypeError, ValueError)):
        mcp_consumer._coerce_json_data(float("nan"), allow_mapping=True)
    # Nesting beyond the explicit bound is rejected instead of recursing forever.
    deepest: list = []
    cursor = deepest
    for _ in range(mcp_consumer.MAX_JSON_DEPTH + 2):
        child: list = []
        cursor.append(child)
        cursor = child
    with pytest.raises((TypeError, ValueError)):
        mcp_consumer._coerce_json_data(deepest)


def test_normalize_tool_result_accepts_only_complete_invocation_results():
    result = McpToolInvocationResult(
        is_error=True,
        content=({"type": "text", "text": "bad input"}, {"type": "json", "value": {"k": 1}}),
        structured_content={"error": "safe-tool-error"},
    )
    normalized = mcp_consumer._normalize_tool_result(result)
    assert normalized == {
        "content": [
            {"type": "text", "text": "bad input"},
            {"type": "json", "value": {"k": 1}},
        ],
        "structuredContent": {"error": "safe-tool-error"},
        "isError": True,
    }
    # Defaults are preserved as explicit protocol fields.
    assert mcp_consumer._normalize_tool_result(McpToolInvocationResult()) == {
        "content": [],
        "structuredContent": None,
        "isError": False,
    }
    # Wrong type or malformed fields are rejected (generic 503 callers), never echoed.
    for bad in (
        {"content": [], "isError": False},
        None,
        "text",
        McpToolInvocationResult(is_error="yes"),  # type: ignore[arg-type]
        McpToolInvocationResult(content=("not-a-mapping",)),  # type: ignore[arg-type]
        McpToolInvocationResult(content=([],)),  # type: ignore[arg-type]
        McpToolInvocationResult(structured_content=float("nan")),
        McpToolInvocationResult(content=({"x": object()},)),
    ):
        with pytest.raises((TypeError, ValueError)):
            mcp_consumer._normalize_tool_result(bad)


def test_initialize_result_negotiates_supported_or_falls_back():
    for requested, expected in (
        ("2025-03-26", "2025-03-26"),
        ("2024-11-05", "2024-11-05"),
        ("2099-01-01", mcp_consumer.PROTOCOL_VERSION),
        (None, mcp_consumer.PROTOCOL_VERSION),
    ):
        params = {} if requested is None else {"protocolVersion": requested}
        result = mcp_consumer._initialize_result(params)
        assert result["protocolVersion"] == expected
        assert "tools" in result["capabilities"]
        assert result["serverInfo"] == {
            "name": mcp_consumer.SERVER_NAME,
            "version": mcp_consumer.SERVER_VERSION,
        }


def test_handle_jsonrpc_parse_and_envelope_errors_without_touching_dependencies():
    principal = mcp_consumer.ClientKeyPrincipal(key_id="key_unit", user_id="user_unit", actor="u")

    def call(payload=None, *, raw: bytes | None = None):
        body = raw if raw is not None else json.dumps(payload).encode("utf-8")
        return mcp_consumer.handle_jsonrpc(
            None,  # type: ignore[arg-type]
            None,  # type: ignore[arg-type]
            service_id="mcp_unit",
            raw_body=body,
            principal=principal,
        )

    parsed = call(raw=b"{")
    assert parsed.status_code == 200 and parsed.payload["error"]["code"] == -32700
    assert parsed.payload["id"] is None
    for payload in (
        [],
        "x",
        1,
        {},
        {"jsonrpc": "1.0", "id": 1, "method": "ping"},
        {"jsonrpc": "2.0", "id": 1},
        {"jsonrpc": "2.0", "id": True, "method": "ping"},
    ):
        result = call(payload)
        assert result.status_code == 200
        assert result.payload["error"]["code"] == -32600
    # Params validation happens before any DB/runtime authorization call.
    for payload in (
        {"jsonrpc": "2.0", "id": 1, "method": "ping", "params": []},
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": 1}},
        {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {"cursor": 1}},
        {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {}},
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "x", "arguments": []},
        },
        {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "x" * 129}},
    ):
        result = call(payload)
        assert result.status_code == 200
        assert result.payload["error"]["code"] == -32602
        assert result.payload["id"] == 1


def test_denial_status_and_http_error_codes_are_generic_and_mapped():
    assert mcp_consumer._denial_status("unauthenticated") == 401
    assert mcp_consumer._denial_status("account_inactive") == 401
    assert mcp_consumer._denial_status("use_permission_missing") == 403
    assert mcp_consumer._denial_status("service_not_found") == 403
    assert mcp_consumer._denial_status("service_disabled") == 403
    assert mcp_consumer._denial_status("not_in_audience") == 403
    assert mcp_consumer._denial_status("tool_not_found") == 403
    assert mcp_consumer._denial_status("runtime_unavailable") == 503
    assert mcp_consumer._denial_status("service_not_ready") == 503
    assert mcp_consumer._denial_status("source_unavailable") == 503
    assert mcp_consumer._denial_status("authorization_unavailable") == 503
    for status, code, message in (
        (401, -32001, "Unauthorized"),
        (403, -32003, "Forbidden"),
        (503, -32010, "Service unavailable"),
        (504, -32011, "Gateway timeout"),
    ):
        response = mcp_consumer._http_rpc_error(status, 9)
        assert response.status_code == status
        assert response.payload == {
            "jsonrpc": "2.0",
            "id": 9,
            "error": {"code": code, "message": message},
        }
    assert mcp_consumer._valid_rpc_id(None) is True
    assert mcp_consumer._valid_rpc_id("id") is True
    assert mcp_consumer._valid_rpc_id(1) is True
    assert mcp_consumer._valid_rpc_id(True) is False
    assert mcp_consumer._valid_rpc_id({"id": 1}) is False
    assert mcp_consumer._valid_rpc_id([1]) is False
