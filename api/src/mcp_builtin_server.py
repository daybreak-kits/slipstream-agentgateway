#!/usr/bin/env python3
"""Trusted, read-only built-in MCP server over newline-delimited stdio JSON-RPC."""

from __future__ import annotations

import json
import logging
import math
import sys
from datetime import datetime
from typing import BinaryIO
from zoneinfo import ZoneInfo

SERVER_NAME = "slipstream-builtin-mcp"
SERVER_VERSION = "1.0.0"
PROTOCOL_VERSION = "2025-03-26"
MAX_LINE_BYTES = 64 * 1024
MAX_MESSAGE_CHARS = 4096
MAX_TIMEZONE_CHARS = 255

PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603

LOGGER = logging.getLogger("mcp_builtin_server")

_EOF = object()
_OVERSIZED = object()

_TOOLS: tuple[dict[str, object], ...] = (
    {
        "name": "get_current_time",
        "description": (
            "Return the current date and time as an ISO 8601 timestamp with its UTC offset. "
            "The timezone is an optional IANA name and defaults to UTC."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "timezone": {
                    "type": "string",
                    "description": "Optional IANA zone (e.g. Asia/Shanghai); defaults to UTC.",
                    "minLength": 1,
                    "maxLength": MAX_TIMEZONE_CHARS,
                    "default": "UTC",
                }
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "echo_message",
        "description": "Return the provided message unchanged as text.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "message": {
                    "type": "string",
                    "description": "Message to return verbatim, from 1 to 4096 characters.",
                    "minLength": 1,
                    "maxLength": MAX_MESSAGE_CHARS,
                }
            },
            "required": ["message"],
            "additionalProperties": False,
        },
    },
)

_INVALID_TIMEZONE = (
    "Invalid timezone. Provide a valid IANA timezone name, such as UTC or Asia/Shanghai."
)


def _tool_result(text: str, *, is_error: bool = False) -> dict[str, object]:
    return {"content": [{"type": "text", "text": text}], "isError": is_error}


def _tool_error(text: str) -> dict[str, object]:
    return _tool_result(text, is_error=True)


def _get_current_time(arguments: dict[str, object]) -> dict[str, object]:
    if any(key != "timezone" for key in arguments):
        return _tool_error("Invalid arguments: unexpected argument for get_current_time.")
    timezone_name = arguments.get("timezone", "UTC")
    if not isinstance(timezone_name, str) or not 1 <= len(timezone_name) <= MAX_TIMEZONE_CHARS:
        return _tool_error(_INVALID_TIMEZONE)
    try:
        now = datetime.now(ZoneInfo(timezone_name))
    except Exception:
        return _tool_error(_INVALID_TIMEZONE)
    return _tool_result(now.isoformat())


def _echo_message(arguments: dict[str, object]) -> dict[str, object]:
    if any(key != "message" for key in arguments):
        return _tool_error("Invalid arguments: unexpected argument for echo_message.")
    if "message" not in arguments:
        return _tool_error("Invalid arguments: message is required.")
    message = arguments["message"]
    if not isinstance(message, str):
        return _tool_error("Invalid arguments: message must be a string.")
    if not 1 <= len(message) <= MAX_MESSAGE_CHARS:
        return _tool_error("Invalid arguments: message must contain from 1 to 4096 characters.")
    return _tool_result(message)


def _call_tool(name: str, arguments: dict[str, object]) -> dict[str, object]:
    if name == "get_current_time":
        return _get_current_time(arguments)
    if name == "echo_message":
        return _echo_message(arguments)
    return _tool_error("Unknown tool. Available tools: get_current_time, echo_message.")


def _response(request_id: object, result: object) -> dict[str, object]:
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def _error_response(request_id: object, code: int, message: str) -> dict[str, object]:
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}


def _is_valid_id(value: object) -> bool:
    if value is None or isinstance(value, str):
        return True
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return True
    return isinstance(value, float) and math.isfinite(value)


def _request_id_or_null(message: object) -> object:
    if isinstance(message, dict):
        candidate = message.get("id")
        if _is_valid_id(candidate):
            return candidate
    return None


def _handle_message(message: object) -> dict[str, object] | None:
    if not isinstance(message, dict):
        return _error_response(None, INVALID_REQUEST, "Invalid Request")

    has_id = "id" in message
    request_id = message.get("id")
    if has_id and not _is_valid_id(request_id):
        return _error_response(None, INVALID_REQUEST, "Invalid Request")
    if message.get("jsonrpc") != "2.0":
        return _error_response(request_id if has_id else None, INVALID_REQUEST, "Invalid Request")

    method = message.get("method")
    if not isinstance(method, str):
        return _error_response(request_id if has_id else None, INVALID_REQUEST, "Invalid Request")
    if not has_id or method == "notifications/initialized":
        return None

    if method == "initialize":
        params = message.get("params", {})
        if not isinstance(params, dict):
            return _error_response(request_id, INVALID_PARAMS, "Invalid params")
        return _response(
            request_id,
            {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            },
        )

    if method == "ping":
        if "params" in message and not isinstance(message["params"], dict):
            return _error_response(request_id, INVALID_PARAMS, "Invalid params")
        return _response(request_id, {})

    if method == "tools/list":
        if "params" in message and not isinstance(message["params"], dict):
            return _error_response(request_id, INVALID_PARAMS, "Invalid params")
        return _response(request_id, {"tools": list(_TOOLS)})

    if method == "tools/call":
        params = message.get("params")
        if not isinstance(params, dict):
            return _error_response(request_id, INVALID_PARAMS, "Invalid params")
        name = params.get("name")
        if not isinstance(name, str):
            return _error_response(request_id, INVALID_PARAMS, "Invalid params")
        arguments = params.get("arguments", {})
        if not isinstance(arguments, dict):
            return _error_response(request_id, INVALID_PARAMS, "Invalid params")
        return _response(request_id, _call_tool(name, arguments))

    return _error_response(request_id, METHOD_NOT_FOUND, "Method not found")


def _reject_json_constant(value: str) -> object:
    raise ValueError(f"non-standard JSON constant: {value}")


def _parse_message(raw: bytes) -> object:
    return json.loads(raw.decode("utf-8"), parse_constant=_reject_json_constant)


def _read_bounded_line(stream: BinaryIO) -> bytes | object:
    chunk = stream.readline(MAX_LINE_BYTES + 1)
    if not chunk:
        return _EOF
    if len(chunk) <= MAX_LINE_BYTES:
        return chunk
    while not chunk.endswith(b"\n"):
        chunk = stream.readline(MAX_LINE_BYTES + 1)
        if not chunk:
            break
    return _OVERSIZED


def _write_response(stream: BinaryIO, response: dict[str, object]) -> None:
    encoded = json.dumps(
        response, ensure_ascii=True, allow_nan=False, separators=(",", ":")
    ).encode("utf-8")
    stream.write(encoded + b"\n")
    stream.flush()


def serve(stdin: BinaryIO, stdout: BinaryIO) -> int:
    """Serve newline-delimited JSON-RPC until EOF; stdout carries responses only."""
    while True:
        raw = _read_bounded_line(stdin)
        if raw is _EOF:
            return 0
        if raw is _OVERSIZED:
            response: dict[str, object] | None = _error_response(
                None, PARSE_ERROR, "Parse error: message exceeds size limit"
            )
        else:
            assert isinstance(raw, bytes)
            try:
                message = _parse_message(raw)
            except (UnicodeDecodeError, ValueError, RecursionError):
                response = _error_response(None, PARSE_ERROR, "Parse error")
            else:
                try:
                    response = _handle_message(message)
                except Exception:
                    LOGGER.error("Unexpected error while handling an MCP message")
                    response = _error_response(
                        _request_id_or_null(message), INTERNAL_ERROR, "Internal error"
                    )
        if response is None:
            continue
        try:
            _write_response(stdout, response)
        except BrokenPipeError:
            return 0
        except OSError:
            return 0
        except Exception:
            LOGGER.error("Unable to serialize or write an MCP response")
            return 1


def _configure_logging() -> None:
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(logging.Formatter("%(levelname)s:%(name)s:%(message)s"))
    LOGGER.handlers.clear()
    LOGGER.addHandler(handler)
    LOGGER.setLevel(logging.WARNING)
    LOGGER.propagate = False


def main() -> int:
    _configure_logging()
    return serve(sys.stdin.buffer, sys.stdout.buffer)


if __name__ == "__main__":
    raise SystemExit(main())
