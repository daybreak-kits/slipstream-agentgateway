"""External API-key MCP consumption routes (HTTP JSON-RPC 2.0, not SSE/Streamable HTTP).

Mounted at ``/mcp/v1`` outside ``/api``, so the console session middleware never
runs here. Only ``Authorization: Bearer <sk-key>`` is honored; cookies, runtime
service headers, forged identity headers and query parameters are ignored. Tool
calls are free and unmetered (no balance deduction, no synthetic model usage and
no hard quota guarantee).
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, Response
from sqlalchemy.orm import Session

from l03_adapters.spi import McpRuntimePort
from l05_service import mcp_consumer
from l06_api.deps import session_of
from l06_api.mcp_runtime_factory import get_mcp_runtime

router = APIRouter(tags=["mcp"])

_HTTP_RPC_ERRORS: dict[int, tuple[int, str]] = {
    401: (-32001, "Unauthorized"),
    403: (-32003, "Forbidden"),
    503: (-32010, "Service unavailable"),
    504: (-32011, "Gateway timeout"),
}


async def _raw_request_body(request: Request) -> bytes:
    return await request.body()


def _rpc_http_error(status_code: int) -> JSONResponse:
    code, message = _HTTP_RPC_ERRORS.get(status_code, (-32000, "Request failed"))
    headers = {"WWW-Authenticate": "Bearer"} if status_code == 401 else None
    return JSONResponse(
        status_code=status_code,
        content={
            "jsonrpc": "2.0",
            "id": None,
            "error": {"code": code, "message": message},
        },
        headers=headers,
    )


@router.get("/mcp/v1/services")
def list_mcp_services(
    request: Request,
    session: Session = Depends(session_of),
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> Response:
    """List usable ready services/tools for the API-key owner (minimal projection)."""
    try:
        principal = mcp_consumer.authenticate_client_key(
            session, request.headers.getlist("authorization")
        )
        payload = mcp_consumer.list_services(session, runtime, principal)
    except mcp_consumer.McpConsumerError as exc:
        headers = {"WWW-Authenticate": "Bearer"} if exc.status_code == 401 else None
        return JSONResponse(
            status_code=exc.status_code,
            content={"error": exc.safe_message},
            headers=headers,
        )
    except Exception:
        return JSONResponse(status_code=503, content={"error": "service unavailable"})
    return JSONResponse(status_code=200, content=payload)


@router.post("/mcp/v1/services/{service_id}")
def post_mcp_service_rpc(
    service_id: str,
    request: Request,
    raw_body: bytes = Depends(_raw_request_body),
    session: Session = Depends(session_of),
    runtime: McpRuntimePort = Depends(get_mcp_runtime),
) -> Response:
    """Single-service HTTP JSON-RPC endpoint (initialize/ping/tools/list/tools/call)."""
    try:
        principal = mcp_consumer.authenticate_client_key(
            session, request.headers.getlist("authorization")
        )
    except mcp_consumer.McpConsumerError as exc:
        return _rpc_http_error(exc.status_code)
    except Exception:
        return _rpc_http_error(503)
    try:
        result = mcp_consumer.handle_jsonrpc(
            session,
            runtime,
            service_id=service_id,
            raw_body=raw_body,
            principal=principal,
        )
    except Exception:
        return _rpc_http_error(503)
    headers = {"WWW-Authenticate": "Bearer"} if result.status_code == 401 else None
    if result.payload is None:
        return Response(status_code=result.status_code, headers=headers)
    return JSONResponse(status_code=result.status_code, content=result.payload, headers=headers)
