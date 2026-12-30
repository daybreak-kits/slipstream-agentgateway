"""Independent restricted Docker MCP broker application (no browser session/cookie).

Run inside the broker container (same image as the app, but the ONLY process that
mounts docker.sock):

    uvicorn l06_api.mcp_runtime_broker:create_app --factory --host 0.0.0.0 --port 3710

Every internal route requires `Authorization: Bearer <SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN>`
with the same >=32 printable-ASCII non-whitespace token rule as the app's
`require_mcp_runtime_service`. Missing config is 503; missing/wrong credential is
401. Only controlled catalog/ensure/recycle/observe/invoke semantics are exposed;
there is no generic Docker proxy, no cookie auth, and no request-controlled image,
command or env fields (those come only from the broker's trusted JSON manifest).
"""

from __future__ import annotations

import hashlib
import hmac
from collections.abc import Mapping
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from l03_adapters.broker_mcp_runtime import (
    BROKER_ROUTE_PREFIX,
    decode_instance_spec,
    decode_invoke_request,
    encode_catalog,
    encode_instance_receipt,
    encode_invoke_result,
    encode_observation,
    encode_recycle_receipt,
    strong_service_token,
)
from l03_adapters.docker_mcp_runtime import DockerMcpRuntime, McpToolInvocationRejected

_INTERNAL_ERROR = "受控运行时内部错误，请稍后重试。"


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=401,
        detail="缺少或无效的受控运行时服务凭据",
        headers={"WWW-Authenticate": "Bearer"},
    )


def _require_service_token(request: Request) -> None:
    authorization = request.headers.get("authorization")
    if not authorization:
        raise _unauthorized()
    scheme, separator, supplied = authorization.partition(" ")
    if scheme.lower() != "bearer" or not separator or not supplied:
        raise _unauthorized()
    if any(ch.isspace() for ch in supplied) or len(supplied) > 1024:
        raise _unauthorized()
    expected = getattr(request.app.state, "service_token", "")
    if not strong_service_token(expected):
        raise HTTPException(status_code=503, detail="受控运行时服务认证尚未配置")
    supplied_digest = hashlib.sha256(supplied.encode("utf-8")).digest()
    expected_digest = hashlib.sha256(expected.encode("utf-8")).digest()
    if not hmac.compare_digest(supplied_digest, expected_digest):
        raise _unauthorized()


async def _read_object(request: Request) -> dict[str, Any]:
    try:
        raw = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="请求体不是有效 JSON") from None
    if not isinstance(raw, Mapping):
        raise HTTPException(status_code=400, detail="请求体必须是 JSON 对象")
    return dict(raw)


def _single_string(raw: Mapping[str, Any], key: str, *, allow_empty: bool = False) -> str:
    value = raw.get(key, "")
    if not isinstance(value, str) or len(value) > 128 or (not allow_empty and value == ""):
        raise HTTPException(status_code=400, detail="请求字段无效")
    return value


def create_mcp_runtime_broker_app(
    *,
    runtime: Any | None = None,
    service_token: str | None = None,
) -> FastAPI:
    """Build one independent broker app. Tests inject runtime/token explicitly."""
    if runtime is None:
        runtime = DockerMcpRuntime()
    if service_token is None:
        try:
            from l01_core.settings import get_settings

            service_token = get_settings().mcp_runtime_service_token
        except Exception:
            service_token = ""
    app = FastAPI(
        title="slipstream-mcp-runtime-broker",
        version="0.1.0",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    app.state.mcp_runtime = runtime
    app.state.service_token = service_token or ""

    @app.get("/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    # Define routes directly on the app with the auth dependency to keep this module
    # independent from the admin app's routers/middleware/session code.
    @app.get(BROKER_ROUTE_PREFIX + "/catalog", dependencies=[Depends(_require_service_token)])
    async def catalog() -> JSONResponse:
        try:
            value = await run_in_threadpool(app.state.mcp_runtime.source_catalog)
            return JSONResponse(encode_catalog(value))
        except Exception:
            return JSONResponse({"detail": _INTERNAL_ERROR}, status_code=500)

    @app.post(BROKER_ROUTE_PREFIX + "/ensure", dependencies=[Depends(_require_service_token)])
    async def ensure(request: Request) -> JSONResponse:
        raw = await _read_object(request)
        allowed = {
            "service_id",
            "config_revision",
            "source_id",
            "source_version",
            "params",
            "secret_values",
            "ownership_token",
        }
        if not set(raw).issubset(allowed):
            raise HTTPException(status_code=400, detail="请求字段无效")
        try:
            spec = decode_instance_spec(raw)
        except Exception:
            # Never echo validation input: the body may contain secret_values.
            raise HTTPException(status_code=400, detail="实例准备请求无效") from None
        try:
            receipt = await run_in_threadpool(app.state.mcp_runtime.ensure_instance, spec)
            return JSONResponse(encode_instance_receipt(receipt))
        except Exception:
            return JSONResponse({"detail": _INTERNAL_ERROR}, status_code=500)

    @app.post(BROKER_ROUTE_PREFIX + "/recycle", dependencies=[Depends(_require_service_token)])
    async def recycle(request: Request) -> JSONResponse:
        raw = await _read_object(request)
        if not set(raw).issubset({"service_id", "ownership_token", "expected_instance_id"}):
            raise HTTPException(status_code=400, detail="请求字段无效")
        service_id = _single_string(raw, "service_id")
        token = _single_string(raw, "ownership_token", allow_empty=True)
        expected = _single_string(raw, "expected_instance_id", allow_empty=True)
        try:
            receipt = await run_in_threadpool(
                app.state.mcp_runtime.recycle_instance,
                service_id,
                ownership_token=token,
                expected_instance_id=expected,
            )
            return JSONResponse(encode_recycle_receipt(receipt))
        except Exception:
            return JSONResponse({"detail": _INTERNAL_ERROR}, status_code=500)

    @app.post(BROKER_ROUTE_PREFIX + "/observe", dependencies=[Depends(_require_service_token)])
    async def observe(request: Request) -> JSONResponse:
        raw = await _read_object(request)
        if not set(raw).issubset({"service_id"}):
            raise HTTPException(status_code=400, detail="请求字段无效")
        service_id = _single_string(raw, "service_id")
        try:
            observation = await run_in_threadpool(app.state.mcp_runtime.observe_service, service_id)
            return JSONResponse(encode_observation(observation))
        except Exception:
            return JSONResponse({"detail": _INTERNAL_ERROR}, status_code=500)

    @app.post(BROKER_ROUTE_PREFIX + "/invoke", dependencies=[Depends(_require_service_token)])
    async def invoke(request: Request) -> JSONResponse:
        raw = await _read_object(request)
        allowed = {
            "service_id",
            "tool_name",
            "arguments",
            "correlation_id",
            "expected_instance_id",
            "expected_config_revision",
            "expected_definition_fingerprint",
            "expected_generation",
            "timeout_seconds",
        }
        if not set(raw).issubset(allowed):
            raise HTTPException(status_code=400, detail="请求字段无效")
        try:
            invocation = decode_invoke_request(raw)
        except Exception:
            raise HTTPException(status_code=400, detail="工具调用请求无效") from None
        try:
            result = await run_in_threadpool(app.state.mcp_runtime.invoke_tool, invocation)
            return JSONResponse(encode_invoke_result(result))
        except McpToolInvocationRejected:
            raise HTTPException(status_code=409, detail="工具调用栅栏校验失败") from None
        except (ValueError, TypeError):
            raise HTTPException(status_code=400, detail="工具调用请求无效") from None
        except Exception:
            return JSONResponse({"detail": "MCP 工具调用失败"}, status_code=500)

    return app


# Uvicorn factory entry point: uvicorn l06_api.mcp_runtime_broker:create_app --factory ...
create_app = create_mcp_runtime_broker_app


__all__ = ["create_app", "create_mcp_runtime_broker_app"]
