"""Canonical external MCP API and admin-configured upstream management.

Public entry is one path shape only: POST /v1/mcp/{service_name}. An
administrator with mcp:manage chooses the lowercase service name (it may start
with a digit). There is no /services intermediate segment, internal id address,
redirect or former-prefix alias.
"""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from l02_domain.mcp import MCP_MANAGE_PERMISSION
from l05_service import audit, auth, mcp_consumer, mcp_upstreams
from l06_api.deps import require, session_of

router = APIRouter(tags=["mcp"])


async def _raw_request_body(request: Request) -> bytes:
    return await request.body()


_PUBLIC_PROTOCOL = "2025-03-26"
_PUBLIC_PROTOCOLS = frozenset({"2025-03-26", "2024-11-05"})


def _raise(exc: mcp_upstreams.UpstreamError) -> None:
    raise HTTPException(status_code=exc.status_code, detail=exc.message) from None


def _call(fn, *args):
    try:
        return fn(*args)
    except mcp_upstreams.UpstreamError as exc:
        _raise(exc)


@router.get("/api/v1/mcp/upstreams", dependencies=[Depends(require(MCP_MANAGE_PERMISSION))])
def list_upstreams(session: Session = Depends(session_of)) -> dict[str, Any]:
    return mcp_upstreams.list_upstreams(session)


@router.get("/api/v1/mcp/upstreams/options", dependencies=[Depends(require(MCP_MANAGE_PERMISSION))])
def upstream_options(session: Session = Depends(session_of)) -> dict[str, Any]:
    return mcp_upstreams.get_options(session)


@router.get(
    "/api/v1/mcp/upstreams/{upstream_id}", dependencies=[Depends(require(MCP_MANAGE_PERMISSION))]
)
def get_upstream(upstream_id: str, session: Session = Depends(session_of)) -> dict[str, Any]:
    return _call(mcp_upstreams.get_upstream, session, upstream_id)


@router.post(
    "/api/v1/mcp/upstreams", status_code=201, dependencies=[Depends(require(MCP_MANAGE_PERMISSION))]
)
def create_upstream(
    payload: dict[str, Any] = Body(...),
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
) -> dict[str, Any]:
    return _call(mcp_upstreams.create_upstream, session, principal.username, payload)


@router.patch(
    "/api/v1/mcp/upstreams/{upstream_id}", dependencies=[Depends(require(MCP_MANAGE_PERMISSION))]
)
def update_upstream(
    upstream_id: str,
    payload: dict[str, Any] = Body(...),
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
) -> dict[str, Any]:
    return _call(mcp_upstreams.update_upstream, session, principal.username, upstream_id, payload)


@router.delete(
    "/api/v1/mcp/upstreams/{upstream_id}",
    status_code=204,
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION))],
)
def delete_upstream(
    upstream_id: str,
    version: int | None = Query(default=None),
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
) -> Response:
    _call(mcp_upstreams.delete_upstream, session, principal.username, upstream_id, version)
    return Response(status_code=204)


@router.post(
    "/api/v1/mcp/upstreams/{upstream_id}/test",
    dependencies=[Depends(require(MCP_MANAGE_PERMISSION))],
)
def test_upstream(
    upstream_id: str,
    principal: auth.Principal = Depends(require(MCP_MANAGE_PERMISSION)),
    session: Session = Depends(session_of),
) -> dict[str, Any]:
    return _call(mcp_upstreams.test_upstream, session, principal.username, upstream_id)


def _client_authenticate(
    session: Session, request: Request
) -> tuple[mcp_consumer.ClientKeyPrincipal | None, JSONResponse | None]:
    try:
        principal = mcp_consumer.authenticate_client_key(
            session, request.headers.getlist("authorization")
        )
        return principal, None
    except mcp_consumer.McpConsumerError as exc:
        headers = {"WWW-Authenticate": "Bearer"} if exc.status_code == 401 else None
        return None, JSONResponse(
            status_code=exc.status_code, content={"error": exc.safe_message}, headers=headers
        )
    except Exception:
        return None, JSONResponse(status_code=503, content={"error": "service unavailable"})


@router.get("/v1/mcp")
def list_visible_upstreams(request: Request, session: Session = Depends(session_of)) -> Response:
    principal, error = _client_authenticate(session, request)
    if error is not None or principal is None:
        return error or JSONResponse(status_code=401, content={"error": "unauthorized"})
    try:
        mcp_consumer.require_use_permission(session, principal)
        payload = mcp_upstreams.list_public(session, principal)
    except mcp_consumer.McpConsumerError as exc:
        headers = {"WWW-Authenticate": "Bearer"} if exc.status_code == 401 else None
        return JSONResponse(
            status_code=exc.status_code, content={"error": exc.safe_message}, headers=headers
        )
    except Exception:
        return JSONResponse(status_code=503, content={"error": "service unavailable"})
    return JSONResponse(status_code=200, content=payload)


_RETIRED_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]


@router.api_route("/mcp/v1", methods=_RETIRED_METHODS, include_in_schema=False)
@router.api_route("/mcp/v1/{rest:path}", methods=_RETIRED_METHODS, include_in_schema=False)
@router.api_route("/v1/mcp/services", methods=_RETIRED_METHODS, include_in_schema=False)
@router.api_route("/v1/mcp/services/{rest:path}", methods=_RETIRED_METHODS, include_in_schema=False)
def retired_implementation_paths() -> Response:
    """Retired prefixes: explicit JSON 404 for every method, never an alias."""
    return JSONResponse(status_code=404, content={"error": "not found"})


def _rpc_result(rpc_id: Any, result: Any) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": rpc_id, "result": result}


def _rpc_error(rpc_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": rpc_id, "error": {"code": code, "message": message}}


def _invalid_request() -> JSONResponse:
    return JSONResponse(status_code=400, content=_rpc_error(None, -32600, "Invalid Request"))


def _invocation_audit(
    session: Session,
    principal: mcp_consumer.ClientKeyPrincipal,
    row: Any,
    name: str,
    is_error: bool,
) -> None:
    # Only metadata: no arguments, result content, upstream headers or credentials.
    detail = json.dumps(
        {"service_name": row.service_name, "tool": name[:128], "is_error": bool(is_error)},
        ensure_ascii=False,
    )
    audit.write_audit(
        session,
        actor=principal.actor,
        action="invoke_tool",
        entity_type="mcp_tool_invocation",
        entity_id=row.id,
        detail_json=detail,
    )
    session.commit()


@router.post("/v1/mcp/{service_name}")
def post_upstream_rpc(
    service_name: str,
    request: Request,
    raw_body: bytes = Depends(_raw_request_body),
    session: Session = Depends(session_of),
) -> Response:
    principal, error = _client_authenticate(session, request)
    if error is not None or principal is None:
        return error or JSONResponse(status_code=401, content={"error": "unauthorized"})
    try:
        row = mcp_upstreams.authorize_call(session, principal, service_name)
    except mcp_upstreams.UpstreamError as exc:
        if exc.status_code == 401:
            return JSONResponse(
                status_code=401,
                content=_rpc_error(None, -32001, "Unauthorized"),
                headers={"WWW-Authenticate": "Bearer"},
            )
        return JSONResponse(
            status_code=exc.status_code if exc.status_code in (403, 503) else 403,
            content=_rpc_error(
                None,
                -32003 if exc.status_code == 403 else -32000,
                "Forbidden" if exc.status_code == 403 else "Service unavailable",
            ),
        )
    except Exception:
        return JSONResponse(
            status_code=503, content=_rpc_error(None, -32000, "Service unavailable")
        )
    try:
        body = mcp_consumer._parse_json_body(raw_body)
    except Exception:
        return JSONResponse(status_code=400, content=_rpc_error(None, -32700, "Parse error"))
    if (
        not isinstance(body, dict)
        or body.get("jsonrpc") != "2.0"
        or not isinstance(body.get("method"), str)
    ):
        return _invalid_request()
    rpc_id = body.get("id")
    is_notification = "id" not in body
    if not is_notification and not mcp_consumer._valid_rpc_id(rpc_id):
        return _invalid_request()
    method = body["method"]
    params = body.get("params", {})
    if params is None:
        params = {}
    if not isinstance(params, dict):
        return JSONResponse(status_code=200, content=_rpc_error(rpc_id, -32602, "Invalid params"))
    if method == "notifications/initialized":
        return (
            Response(status_code=202)
            if is_notification
            else JSONResponse(
                status_code=200, content=_rpc_error(rpc_id, -32600, "Invalid Request")
            )
        )
    if is_notification:
        return Response(status_code=202)
    if method == "initialize":
        requested = params.get("protocolVersion")
        version = requested if requested in _PUBLIC_PROTOCOLS else _PUBLIC_PROTOCOL
        result = {
            "protocolVersion": version,
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": "slipstream/" + row.service_name, "version": "1.0.0"},
        }
        return JSONResponse(status_code=200, content=_rpc_result(rpc_id, result))
    if method == "ping":
        return JSONResponse(status_code=200, content=_rpc_result(rpc_id, {}))
    if method == "tools/list":
        try:
            discovery = mcp_upstreams.discover_for_client(row)
            tools = []
            for tool in discovery.tools:
                tools.append(
                    {
                        "name": tool["name"],
                        "description": tool["description"],
                        "inputSchema": json.loads(tool["input_schema"]),
                    }
                )
            return JSONResponse(status_code=200, content=_rpc_result(rpc_id, {"tools": tools}))
        except mcp_upstreams.UpstreamError as exc:
            status = 403 if exc.status_code == 403 else 503
            return JSONResponse(
                status_code=status,
                content=_rpc_error(
                    rpc_id,
                    -32003 if status == 403 else -32000,
                    "Forbidden" if status == 403 else "Service unavailable",
                ),
            )
        except Exception:
            return JSONResponse(
                status_code=503, content=_rpc_error(rpc_id, -32000, "Service unavailable")
            )
    if method == "tools/call":
        name = params.get("name")
        arguments = params.get("arguments", {})
        if not isinstance(name, str) or not name or not isinstance(arguments, dict):
            return JSONResponse(
                status_code=200, content=_rpc_error(rpc_id, -32602, "Invalid params")
            )
        try:
            raw_result = mcp_upstreams.call_for_client(row, name, arguments)
            content = (
                raw_result.get("content") if isinstance(raw_result.get("content"), list) else []
            )
            result_out: dict[str, Any] = {
                "content": content,
                "isError": bool(raw_result.get("is_error", False)),
            }
            if raw_result.get("structured_content") is not None:
                result_out["structuredContent"] = raw_result["structured_content"]
            try:
                _invocation_audit(session, principal, row, name, bool(result_out["isError"]))
            except Exception:
                session.rollback()
                return JSONResponse(
                    status_code=503, content=_rpc_error(rpc_id, -32000, "Service unavailable")
                )
            return JSONResponse(status_code=200, content=_rpc_result(rpc_id, result_out))
        except mcp_upstreams.UpstreamError as exc:
            status = 403 if exc.status_code == 403 else 503
            return JSONResponse(
                status_code=status,
                content=_rpc_error(
                    rpc_id,
                    -32003 if status == 403 else -32000,
                    "Forbidden" if status == 403 else "Service unavailable",
                ),
            )
        except Exception:
            return JSONResponse(
                status_code=503, content=_rpc_error(rpc_id, -32000, "Service unavailable")
            )
    return JSONResponse(status_code=200, content=_rpc_error(rpc_id, -32601, "Method not found"))
