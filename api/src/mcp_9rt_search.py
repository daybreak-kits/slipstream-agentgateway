#!/usr/bin/env python3
"""Slipstream's stdio MCP bridge for the local 9Router search service.

Same contract as the DSH 9rt_search wrapper: stdio newline JSON-RPC in front,
POST {NINEROUTER_URL}/search behind. Runs only in the unprivileged stdio runner;
credentials arrive in the process environment and are never emitted.
"""

from __future__ import annotations

import json
import os
import sys
from typing import Any

import httpx

PROTOCOL = "2025-03-26"
SERVER = {"name": "9rt-search", "version": "1.2.0"}


def _reply(identifier: Any, result: dict[str, Any]) -> None:
    print(
        json.dumps(
            {"jsonrpc": "2.0", "id": identifier, "result": result},
            ensure_ascii=False,
            separators=(",", ":"),
        ),
        flush=True,
    )


def _error(identifier: Any, code: int, message: str) -> None:
    print(
        json.dumps(
            {"jsonrpc": "2.0", "id": identifier, "error": {"code": code, "message": message}},
            ensure_ascii=False,
        ),
        flush=True,
    )


def _tool() -> dict[str, Any]:
    return {
        "name": "web_search",
        "description": (
            "Search the web through the local 9Router search service. "
            "Returns the provider, ranked result titles, URLs and snippets."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "minLength": 1, "description": "Search query"},
                "max_results": {"type": "integer", "minimum": 1, "maximum": 10, "default": 5},
            },
            "required": ["query"],
            "additionalProperties": False,
        },
    }


def _search(arguments: dict[str, Any]) -> dict[str, Any]:
    query = arguments.get("query")
    if not isinstance(query, str) or not query.strip() or len(query) > 2048:
        return {
            "isError": True,
            "content": [{"type": "text", "text": "搜索内容不能为空，且不能超过 2048 个字符。"}],
        }
    maximum = arguments.get("max_results", 5)
    if isinstance(maximum, bool) or not isinstance(maximum, int) or not 1 <= maximum <= 10:
        return {
            "isError": True,
            "content": [{"type": "text", "text": "结果数量必须是 1 到 10 的整数。"}],
        }
    base = (os.environ.get("NINEROUTER_URL") or "").rstrip("/")
    key = os.environ.get("NINEROUTER_KEY") or ""
    model = os.environ.get("NINEROUTER_MODEL") or "default"
    if not base or not key:
        return {
            "isError": True,
            "content": [{"type": "text", "text": "本地搜索服务尚未配置连接地址或凭据。"}],
        }
    limit = 1024 * 1024
    try:
        with httpx.Client(
            timeout=httpx.Timeout(22.0, connect=5.0), trust_env=False, follow_redirects=False
        ) as client:
            with client.stream(
                "POST",
                base + "/search",
                headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
                json={"model": model, "query": query.strip(), "max_results": maximum},
            ) as response:
                if response.status_code != 200:
                    return {
                        "isError": True,
                        "content": [
                            {
                                "type": "text",
                                "text": f"搜索服务暂时不可用（HTTP {response.status_code}）。",
                            }
                        ],
                    }
                declared = response.headers.get("content-length")
                if declared is not None:
                    try:
                        if int(declared) > limit:
                            return {
                                "isError": True,
                                "content": [
                                    {"type": "text", "text": "搜索服务返回内容超过大小上限。"}
                                ],
                            }
                    except ValueError:
                        pass
                chunks: list[bytes] = []
                total = 0
                for chunk in response.iter_bytes():
                    total += len(chunk)
                    if total > limit:
                        return {
                            "isError": True,
                            "content": [{"type": "text", "text": "搜索服务返回内容超过大小上限。"}],
                        }
                    chunks.append(chunk)
                raw = b"".join(chunks)
    except httpx.TimeoutException:
        return {"isError": True, "content": [{"type": "text", "text": "搜索服务请求超时。"}]}
    except Exception:
        return {"isError": True, "content": [{"type": "text", "text": "无法连接本地搜索服务。"}]}
    try:
        data = json.loads(raw.decode("utf-8", errors="strict"))
    except Exception:
        return {
            "isError": True,
            "content": [{"type": "text", "text": "搜索服务返回了无法解析的结果。"}],
        }
    if (
        not isinstance(data, dict)
        or data.get("error") is not None
        or not isinstance(data.get("results", []), list)
    ):
        return {
            "isError": True,
            "content": [{"type": "text", "text": "搜索服务返回了错误或无效结果。"}],
        }
    results = data.get("results", [])
    safe = []
    for position, item in enumerate(results[:maximum], 1):
        if not isinstance(item, dict):
            continue
        safe.append(
            {
                "position": item.get("position", position),
                "url": str(item.get("url") or ""),
                "title": str(item.get("title") or "")[:300],
                "snippet": str(item.get("snippet") or "")[:400],
            }
        )
    usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
    payload = {
        "provider": str(data.get("provider") or model),
        "query": query.strip(),
        "result_count": len(safe),
        "results": safe,
    }
    if usage.get("search_cost_usd") is not None:
        payload["cost_usd"] = usage.get("search_cost_usd")
    return {
        "content": [
            {"type": "text", "text": json.dumps(payload, ensure_ascii=False, separators=(",", ":"))}
        ]
    }


def main() -> None:
    for raw in sys.stdin.buffer:
        if len(raw) > 1024 * 1024:
            _error(None, -32600, "request too large")
            continue
        try:
            message = json.loads(raw)
        except Exception:
            _error(None, -32700, "invalid JSON")
            continue
        if (
            not isinstance(message, dict)
            or message.get("jsonrpc") != "2.0"
            or not isinstance(message.get("method"), str)
        ):
            _error(
                message.get("id") if isinstance(message, dict) else None, -32600, "invalid request"
            )
            continue
        method, identifier = message["method"], message.get("id")
        if "id" not in message:
            continue
        params = message.get("params") if isinstance(message.get("params"), dict) else {}
        if method == "initialize":
            requested = params.get("protocolVersion")
            _reply(
                identifier,
                {
                    "protocolVersion": requested
                    if requested in ("2025-03-26", "2024-11-05")
                    else PROTOCOL,
                    "capabilities": {"tools": {"listChanged": False}},
                    "serverInfo": SERVER,
                },
            )
        elif method == "ping":
            _reply(identifier, {})
        elif method == "tools/list":
            _reply(identifier, {"tools": [_tool()]})
        elif method == "tools/call":
            if params.get("name") != "web_search":
                _error(identifier, -32602, "unknown tool")
            elif not isinstance(params.get("arguments", {}), dict):
                _error(identifier, -32602, "invalid arguments")
            else:
                _reply(identifier, _search(params.get("arguments", {})))
        else:
            _error(identifier, -32601, "method not found")


if __name__ == "__main__":
    main()
