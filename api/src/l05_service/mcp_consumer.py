"""API-key protected managed MCP tool consumption (HTTP JSON-RPC 2.0).

This is an explicit HTTP JSON-RPC surface mounted at ``/mcp/v1``; it is not a
complete MCP Streamable HTTP/SSE transport. Every request is authenticated solely
from ``Authorization: Bearer <sk-key>``: the key is hashed with the shared
``hash_client_key`` helper and looked up by ``ApiKeyORM.key_hash`` (active rows
only). The owning account must exist and be active; the shared
``suspension.is_key_entitled`` predicate (including the prepaid-balance line)
decides access. Missing/invalid/disabled keys and missing/inactive owners all get
the same generic 401; valid-but-not-entitled keys get a generic 403. Cookies,
runtime service headers, identity headers, query parameters and the request path
never choose a user: the final user is always the key owner.

Tools/list and tools/call share ``mcp_use.evaluate_service_use`` /
``mcp_use.authorize_use_with_readiness`` so subject, audience, source and
readiness rules are evaluated live once per call. Tools/call hands the fence
captured from that same single readiness observation to
``McpToolInvocationPort.invoke_tool``; there is no second observation between
authorization and invocation. Simulated, unconfigured and non-invocation runtimes
are rejected with a generic 503 without executing anything.

Calls are free and unmetered: neither successful nor failed calls deduct balance
or fabricate model token usage. This is not a hard quota guarantee and no usage
record is created here. Audit rows carry safe metadata only (correlation id,
service, tool name, outcome, duration, API key id); tool arguments and results
are never written to audit rows or logs. Upstream exceptions/timeouts are reduced
to generic 503/504 responses without echoing exception text, targets or secrets.
"""

from __future__ import annotations

import json
import math
import string
import time
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l02_domain.mcp import MCP_MAX_TOOL_NAME_LENGTH, McpUseReasonCode
from l03_adapters.spi import (
    McpRuntimePort,
    McpToolInvocationPort,
    McpToolInvocationRequest,
    McpToolInvocationResult,
)
from l04_repo.orm import ApiKeyORM, UserORM
from l05_service import mcp_use, suspension
from l05_service.audit import write_audit
from l05_service.client_keys import hash_client_key

PROTOCOL_VERSION = "2025-03-26"
SUPPORTED_PROTOCOL_VERSIONS = frozenset({"2025-03-26", "2024-11-05"})
SERVER_NAME = "slipstream-mcp"
SERVER_VERSION = "0.1.0"
DEFAULT_TOOL_TIMEOUT_SECONDS = 30.0
MAX_AUTHORIZATION_HEADER_LENGTH = 1024
MAX_API_KEY_LENGTH = 256
MIN_API_KEY_LENGTH = 4
MAX_JSON_DEPTH = 128

_BEARER_SCHEME = "bearer"
_KEY_PREFIX = "sk-"
_KEY_ALPHABET = frozenset(string.ascii_letters + string.digits + "._-")

_UNAUTHORIZED = "unauthorized"
_FORBIDDEN = "forbidden"
_UNAVAILABLE = "service unavailable"
_TIMEOUT = "gateway timeout"

_HTTP_RPC_ERRORS: dict[int, tuple[int, str]] = {
    401: (-32001, "Unauthorized"),
    403: (-32003, "Forbidden"),
    503: (-32010, "Service unavailable"),
    504: (-32011, "Gateway timeout"),
}


class _InvalidJsonData(ValueError):
    """A value is not pure finite JSON data."""


class _MalformedToolResult(ValueError):
    """The runtime returned something other than a complete McpToolInvocationResult."""


class McpConsumerError(Exception):
    """Safe transport-level consumer error; never carries secrets or exception text."""

    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = int(status_code)
        self.safe_message = message


@dataclass(frozen=True, slots=True)
class ClientKeyPrincipal:
    """Authenticated API-key owner; never stores plaintext or the key hash."""

    key_id: str
    user_id: str
    actor: str


@dataclass(frozen=True, slots=True)
class ConsumerResponse:
    """HTTP status plus optional JSON body (None for a bodyless 202)."""

    status_code: int
    payload: dict[str, Any] | None = None


# ------------------------------------------------------------------ API key auth


def _parse_bearer_key(values: Sequence[str]) -> str | None:
    """Extract one sk- key from exactly one Authorization: Bearer header."""
    if len(values) != 1:
        return None
    raw = values[0]
    if not isinstance(raw, str) or not raw or len(raw) > MAX_AUTHORIZATION_HEADER_LENGTH:
        return None
    if "\r" in raw or "\n" in raw:
        return None
    parts = raw.strip(" \t").split()
    if len(parts) != 2 or parts[0].lower() != _BEARER_SCHEME:
        return None
    token = parts[1]
    if not (MIN_API_KEY_LENGTH <= len(token) <= MAX_API_KEY_LENGTH):
        return None
    if not token.startswith(_KEY_PREFIX):
        return None
    if any(ch not in _KEY_ALPHABET for ch in token):
        return None
    return token


def authenticate_client_key(
    session: Session, authorization_values: Sequence[str]
) -> ClientKeyPrincipal:
    """Authenticate an active sk- key whose owner exists, is active and is entitled.

    The plaintext and its hash are never logged, echoed or stored on the principal.
    Missing/bad/disabled keys and missing/inactive owners are one generic 401;
    an active owner below the shared entitlement line is one generic 403.
    """
    token = _parse_bearer_key(authorization_values)
    if token is None:
        raise McpConsumerError(401, _UNAUTHORIZED)
    key_hash = hash_client_key(token)
    key_row = session.scalars(select(ApiKeyORM).where(ApiKeyORM.key_hash == key_hash)).first()
    if key_row is None or key_row.status != "active":
        raise McpConsumerError(401, _UNAUTHORIZED)
    owner = session.get(UserORM, key_row.user_id)
    if owner is None or owner.status != "active":
        raise McpConsumerError(401, _UNAUTHORIZED)
    if not suspension.is_key_entitled(
        key_status=key_row.status,
        user_status=owner.status,
        balance_micro=owner.balance_micro,
    ):
        # Statuses above already passed; the remaining shared entitlement gate is
        # the balance line. Valid credential without entitlement stays generic 403.
        raise McpConsumerError(403, _FORBIDDEN)
    actor = (owner.username or owner.name or owner.id or key_row.user_id)[:128]
    return ClientKeyPrincipal(key_id=key_row.id, user_id=key_row.user_id, actor=actor)


def require_use_permission(session: Session, principal: ClientKeyPrincipal) -> None:
    """Reuse the shared subject predicate for non-tool methods (no rule copy)."""
    user, reason = mcp_use.resolve_consumer_subject(session, principal.user_id)
    if reason in (McpUseReasonCode.UNAUTHENTICATED, McpUseReasonCode.ACCOUNT_INACTIVE):
        raise McpConsumerError(401, _UNAUTHORIZED)
    if reason is not None or user is None:
        raise McpConsumerError(403, _FORBIDDEN)


def list_services(
    session: Session, runtime: McpRuntimePort, principal: ClientKeyPrincipal
) -> dict[str, Any]:
    """Minimal usable-services projection for the authenticated key owner."""
    try:
        return mcp_use.list_available_services(session, runtime, user_id=principal.user_id)
    except AppError as exc:
        if exc.code is ErrorCode.UNAUTHORIZED:
            raise McpConsumerError(401, _UNAUTHORIZED) from None
        if exc.code is ErrorCode.FORBIDDEN:
            raise McpConsumerError(403, _FORBIDDEN) from None
        raise McpConsumerError(503, _UNAVAILABLE) from None
    except Exception:
        raise McpConsumerError(503, _UNAVAILABLE) from None


# ------------------------------------------------------------- JSON-RPC parsing


def _reject_json_constant(value: str) -> Any:
    raise ValueError("non-finite JSON constant")


def _unique_json_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON object member")
        result[key] = value
    return result


def _parse_json_body(raw_body: bytes) -> Any:
    if not isinstance(raw_body, (bytes, bytearray)) or not raw_body:
        raise ValueError("empty body")
    text = bytes(raw_body).decode("utf-8")
    return json.loads(
        text,
        parse_constant=_reject_json_constant,
        object_pairs_hook=_unique_json_object,
    )


def _coerce_json_data(value: Any, *, depth: int = 0, allow_mapping: bool = False) -> Any:
    """Validate/normalize pure finite JSON data (bounded nesting depth)."""
    if depth > MAX_JSON_DEPTH:
        raise _InvalidJsonData("json nesting too deep")
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise _InvalidJsonData("non-finite number")
        return value
    if isinstance(value, (list, tuple)):
        if isinstance(value, tuple) and not allow_mapping:
            raise _InvalidJsonData("tuple is not a JSON array")
        return [
            _coerce_json_data(item, depth=depth + 1, allow_mapping=allow_mapping) for item in value
        ]
    if isinstance(value, Mapping):
        if not isinstance(value, dict) and not allow_mapping:
            raise _InvalidJsonData("mapping is not a plain JSON object")
        normalized: dict[str, Any] = {}
        for key, item in value.items():
            if not isinstance(key, str):
                raise _InvalidJsonData("JSON object key is not text")
            normalized[key] = _coerce_json_data(item, depth=depth + 1, allow_mapping=allow_mapping)
        return normalized
    raise _InvalidJsonData("not JSON data")


def _valid_rpc_id(value: Any) -> bool:
    if value is None or isinstance(value, str):
        return True
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return True
    if isinstance(value, float):
        return math.isfinite(value)
    return False


def _rpc_result(rpc_id: Any, result: Any) -> ConsumerResponse:
    return ConsumerResponse(200, {"jsonrpc": "2.0", "id": rpc_id, "result": result})


def _rpc_error(rpc_id: Any, code: int, message: str, *, status_code: int = 200) -> ConsumerResponse:
    return ConsumerResponse(
        status_code,
        {"jsonrpc": "2.0", "id": rpc_id, "error": {"code": code, "message": message}},
    )


def _http_rpc_error(status_code: int, rpc_id: Any = None) -> ConsumerResponse:
    code, message = _HTTP_RPC_ERRORS.get(status_code, (-32000, "Request failed"))
    return _rpc_error(rpc_id, code, message, status_code=status_code)


def _denial_status(reason_code: str) -> int:
    if reason_code in (
        McpUseReasonCode.UNAUTHENTICATED.value,
        McpUseReasonCode.ACCOUNT_INACTIVE.value,
    ):
        return 401
    if reason_code in (
        McpUseReasonCode.RUNTIME_UNAVAILABLE.value,
        McpUseReasonCode.SERVICE_NOT_READY.value,
        McpUseReasonCode.SOURCE_UNAVAILABLE.value,
        McpUseReasonCode.AUTHORIZATION_UNAVAILABLE.value,
    ):
        return 503
    return 403


# ------------------------------------------------------------ invocation audit


def _write_invocation_audit(
    session: Session,
    *,
    principal: ClientKeyPrincipal,
    service_id: str,
    tool_name: str,
    correlation_id: str,
    outcome: str,
    duration_ms: int,
) -> bool:
    """Append safe invocation metadata only; never arguments/results/credentials."""
    detail = {
        "api_key_id": principal.key_id,
        "correlation_id": correlation_id,
        "duration_ms": int(duration_ms),
        "outcome": outcome,
        "service_id": service_id,
        "tool_name": tool_name,
    }
    try:
        write_audit(
            session,
            actor=principal.actor,
            action="invoke_tool",
            entity_type="mcp_tool_invocation",
            entity_id=service_id,
            detail_json=json.dumps(
                detail, ensure_ascii=False, sort_keys=True, separators=(",", ":")
            ),
        )
        session.commit()
        return True
    except Exception:
        try:
            session.rollback()
        except Exception:
            pass
        return False


def _normalize_tool_result(result: Any) -> dict[str, Any]:
    if not isinstance(result, McpToolInvocationResult):
        raise _MalformedToolResult("not an invocation result")
    is_error = result.is_error
    if not isinstance(is_error, bool):
        raise _MalformedToolResult("is_error is not boolean")
    raw_content = result.content
    if not isinstance(raw_content, (tuple, list)):
        raise _MalformedToolResult("content is not a sequence")
    content: list[Any] = []
    for item in raw_content:
        if not isinstance(item, Mapping):
            raise _MalformedToolResult("content item is not an object")
        content.append(_coerce_json_data(item, allow_mapping=True))
    structured = _coerce_json_data(result.structured_content, allow_mapping=True)
    return {
        "content": content,
        "structuredContent": structured,
        "isError": is_error,
    }


# ----------------------------------------------------------------- RPC methods


def _initialize_result(params: Mapping[str, Any]) -> dict[str, Any]:
    requested = params.get("protocolVersion")
    if isinstance(requested, str) and requested in SUPPORTED_PROTOCOL_VERSIONS:
        negotiated = requested
    else:
        negotiated = PROTOCOL_VERSION
    return {
        "protocolVersion": negotiated,
        "capabilities": {"tools": {"listChanged": False}},
        "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
    }


def _handle_tools_list(
    session: Session,
    runtime: McpRuntimePort,
    principal: ClientKeyPrincipal,
    service_id: str,
    rpc_id: Any,
) -> ConsumerResponse:
    evaluation = mcp_use.evaluate_service_use(
        session,
        runtime,
        final_user_id=principal.user_id,
        service_id=service_id,
    )
    if not evaluation.decision["allowed"]:
        return _http_rpc_error(_denial_status(evaluation.decision["reason_code"]), rpc_id)
    readiness = evaluation.readiness
    if readiness is None or not readiness.usable or readiness.observation.get("ready") is not True:
        return _http_rpc_error(503, rpc_id)
    tools: list[dict[str, Any]] = []
    raw_tools = readiness.observation.get("tools") or []
    for item in raw_tools if isinstance(raw_tools, list) else []:
        if not isinstance(item, dict):
            continue
        name = item.get("name")
        description = item.get("description")
        schema_text = item.get("input_schema")
        if (
            not isinstance(name, str)
            or not name
            or not isinstance(description, str)
            or not isinstance(schema_text, str)
        ):
            continue
        try:
            schema = json.loads(
                schema_text,
                parse_constant=_reject_json_constant,
                object_pairs_hook=_unique_json_object,
            )
        except (TypeError, ValueError, RecursionError):
            continue
        if not isinstance(schema, dict):
            continue
        tools.append({"name": name, "description": description, "inputSchema": schema})
    return _rpc_result(rpc_id, {"tools": tools})


def _handle_tools_call(
    session: Session,
    runtime: McpRuntimePort,
    principal: ClientKeyPrincipal,
    service_id: str,
    rpc_id: Any,
    params: Mapping[str, Any],
) -> ConsumerResponse:
    name = params.get("name")
    if not isinstance(name, str) or not name or len(name) > MCP_MAX_TOOL_NAME_LENGTH:
        return _rpc_error(rpc_id, -32602, "Invalid params")
    if "arguments" in params:
        raw_arguments = params["arguments"]
        if not isinstance(raw_arguments, dict):
            return _rpc_error(rpc_id, -32602, "Invalid params")
    else:
        raw_arguments = {}
    try:
        arguments = _coerce_json_data(raw_arguments)
    except (TypeError, ValueError, RecursionError):
        return _rpc_error(rpc_id, -32602, "Invalid params")
    if not isinstance(arguments, dict):
        return _rpc_error(rpc_id, -32602, "Invalid params")

    correlation_id = str(uuid.uuid4())
    evaluation = mcp_use.authorize_use_with_readiness(
        session,
        runtime,
        final_user_id=principal.user_id,
        service_id=service_id,
        tool_name=name,
        correlation_id=correlation_id,
    )
    decision = evaluation.decision
    if not decision["allowed"]:
        return _http_rpc_error(_denial_status(decision["reason_code"]), rpc_id)

    fence = evaluation.fence
    catalog = evaluation.catalog
    invoke = getattr(runtime, "invoke_tool", None)
    available = (
        fence is not None
        and catalog is not None
        and catalog.state.capability_enabled is True
        and catalog.state.available is True
        and catalog.state.simulated is False
        and callable(invoke)
        and isinstance(runtime, McpToolInvocationPort)
    )
    started = time.monotonic()
    if not available:
        duration_ms = max(0, int((time.monotonic() - started) * 1000))
        _write_invocation_audit(
            session,
            principal=principal,
            service_id=service_id,
            tool_name=name,
            correlation_id=correlation_id,
            outcome="unavailable",
            duration_ms=duration_ms,
        )
        return _http_rpc_error(503, rpc_id)

    assert fence is not None
    request = McpToolInvocationRequest(
        service_id=service_id,
        tool_name=name,
        arguments=arguments,
        correlation_id=correlation_id,
        expected_instance_id=fence.instance_id,
        expected_config_revision=fence.config_revision,
        expected_definition_fingerprint=fence.definition_fingerprint,
        expected_generation=fence.generation,
        timeout_seconds=DEFAULT_TOOL_TIMEOUT_SECONDS,
    )
    normalized: dict[str, Any] | None = None
    outcome: str
    status_code: int
    try:
        raw_result = runtime.invoke_tool(request)  # type: ignore[attr-defined]
    except TimeoutError:
        outcome = "timeout"
        status_code = 504
    except Exception:
        outcome = "runtime_error"
        status_code = 503
    else:
        try:
            normalized = _normalize_tool_result(raw_result)
        except (TypeError, ValueError, AttributeError, RecursionError):
            outcome = "invalid_result"
            status_code = 503
        else:
            outcome = "tool_error" if normalized["isError"] else "success"
            status_code = 200
    duration_ms = max(0, int((time.monotonic() - started) * 1000))
    audited = _write_invocation_audit(
        session,
        principal=principal,
        service_id=service_id,
        tool_name=name,
        correlation_id=correlation_id,
        outcome=outcome,
        duration_ms=duration_ms,
    )
    if status_code == 200 and normalized is not None:
        if not audited:
            # Never report an invocation as successful when its result audit
            # could not be recorded; fail closed with a generic response.
            return _http_rpc_error(503, rpc_id)
        return _rpc_result(rpc_id, normalized)
    return _http_rpc_error(504 if status_code == 504 else 503, rpc_id)


def handle_jsonrpc(
    session: Session,
    runtime: McpRuntimePort,
    *,
    service_id: str,
    raw_body: bytes,
    principal: ClientKeyPrincipal,
) -> ConsumerResponse:
    """Handle one HTTP JSON-RPC request body for a single service path."""
    try:
        parsed = _parse_json_body(raw_body)
    except (TypeError, ValueError, UnicodeDecodeError, RecursionError):
        return _rpc_error(None, -32700, "Parse error")
    if not isinstance(parsed, dict):
        return _rpc_error(None, -32600, "Invalid Request")
    rpc_id_marker = "id" in parsed
    raw_id = parsed.get("id")
    if rpc_id_marker and not _valid_rpc_id(raw_id):
        return _rpc_error(None, -32600, "Invalid Request")
    rpc_id = raw_id if rpc_id_marker else None
    if parsed.get("jsonrpc") != "2.0":
        return _rpc_error(rpc_id if rpc_id_marker else None, -32600, "Invalid Request")
    method = parsed.get("method")
    if not isinstance(method, str) or not method:
        return _rpc_error(rpc_id if rpc_id_marker else None, -32600, "Invalid Request")
    params_raw = parsed.get("params")
    if params_raw is None:
        params: dict[str, Any] = {}
    elif isinstance(params_raw, dict):
        params = params_raw
    else:
        return _rpc_error(rpc_id, -32602, "Invalid params")
    is_notification = not rpc_id_marker
    try:
        if is_notification:
            require_use_permission(session, principal)
            # JSON-RPC notifications never execute tools and produce no body.
            return ConsumerResponse(202, None)
        if method == "initialize":
            if "protocolVersion" in params and not isinstance(params.get("protocolVersion"), str):
                return _rpc_error(rpc_id, -32602, "Invalid params")
            require_use_permission(session, principal)
            return _rpc_result(rpc_id, _initialize_result(params))
        if method == "ping":
            require_use_permission(session, principal)
            return _rpc_result(rpc_id, {})
        if method == "notifications/initialized":
            require_use_permission(session, principal)
            return _rpc_result(rpc_id, {})
        if method == "tools/list":
            cursor = params.get("cursor")
            if cursor is not None and not isinstance(cursor, str):
                return _rpc_error(rpc_id, -32602, "Invalid params")
            return _handle_tools_list(session, runtime, principal, service_id, rpc_id)
        if method == "tools/call":
            return _handle_tools_call(session, runtime, principal, service_id, rpc_id, params)
        require_use_permission(session, principal)
        return _rpc_error(rpc_id, -32601, "Method not found")
    except McpConsumerError as exc:
        return _http_rpc_error(exc.status_code, rpc_id)
    except Exception:
        return _http_rpc_error(503, rpc_id)
