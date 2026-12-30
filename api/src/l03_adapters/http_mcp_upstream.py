"""Native Streamable HTTP MCP client for admin-configured upstream servers.

This module is egress-only. It never uses browser cookies or the platform
service token, refuses redirects/proxy environment, only permits globally
routable HTTPS destinations, bounds response sizes, and returns sanitized
errors. Authentication headers come from decrypted write-only upstream secrets
and are never returned or logged.
"""

from __future__ import annotations

import ipaddress
import json
import re
import socket
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

import httpx

PROTOCOL_VERSION = "2025-03-26"
_MAX_RESPONSE_BYTES = 2 * 1024 * 1024
_TOOL_NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}")


class UpstreamMcpError(RuntimeError):
    """Safe failure; the human-facing generic message never embeds upstream data."""


@dataclass(frozen=True, slots=True)
class UpstreamDiscovery:
    protocol_version: str
    server_name: str
    tools: tuple[dict[str, Any], ...]


def validate_https_url(raw: Any) -> str:
    if not isinstance(raw, str) or not raw or len(raw) > 1024 or raw.strip() != raw:
        raise ValueError("请输入有效的 HTTPS 地址")
    parsed = urlsplit(raw)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("远程 MCP 地址必须是 HTTPS，且不能包含用户名或密码")
    if parsed.fragment or parsed.query:
        raise ValueError("远程 MCP 地址不能包含查询参数或 # 片段")
    try:
        _ = parsed.port
    except ValueError:
        raise ValueError("远程 MCP 地址端口无效") from None
    return raw


def _assert_public_destination(url: str) -> None:
    parsed = urlsplit(url)
    try:
        infos = socket.getaddrinfo(parsed.hostname, parsed.port or 443, type=socket.SOCK_STREAM)
    except OSError:
        raise UpstreamMcpError("无法解析远程 MCP 地址") from None
    if not infos:
        raise UpstreamMcpError("无法解析远程 MCP 地址")
    for info in infos:
        address = ipaddress.ip_address(info[4][0].split("%", 1)[0])
        if not address.is_global:
            raise UpstreamMcpError("远程 MCP 地址指向非公网目标，已拒绝")


def _contains_secret(value: Any, secrets: tuple[str, ...]) -> bool:
    if not secrets:
        return False
    return any(secret and secret in value for secret in secrets)


def _clean_text(value: str, secrets: tuple[str, ...], limit: int) -> str:
    if _contains_secret(value, secrets):
        return "[内容已隐藏]"
    cleaned = "".join(" " if ord(ch) < 32 and ch not in "\n\t" else ch for ch in value)
    return cleaned[:limit]


def _clean_json(value: Any, secrets: tuple[str, ...], *, depth: int = 0) -> Any:
    if depth > 24:
        raise UpstreamMcpError("远程 MCP 返回内容嵌套过深")
    if isinstance(value, str):
        return _clean_text(value, secrets, 131072)
    if isinstance(value, (int, float, bool)) or value is None:
        if isinstance(value, float) and (value != value or value in (float("inf"), float("-inf"))):
            raise UpstreamMcpError("远程 MCP 返回了无效数字")
        return value
    if isinstance(value, list):
        if len(value) > 256:
            raise UpstreamMcpError("远程 MCP 返回内容过大")
        return [_clean_json(item, secrets, depth=depth + 1) for item in value]
    if isinstance(value, dict):
        if len(value) > 256:
            raise UpstreamMcpError("远程 MCP 返回内容过大")
        result: dict[str, Any] = {}
        for key, item in value.items():
            if not isinstance(key, str) or _contains_secret(key, secrets):
                raise UpstreamMcpError("远程 MCP 返回了不安全内容")
            result[key] = _clean_json(item, secrets, depth=depth + 1)
        return result
    raise UpstreamMcpError("远程 MCP 返回了不支持的内容")


def _parse_sse(text: str, request_id: int) -> dict[str, Any]:
    for event in re.split(r"\r?\n\r?\n", text):
        data = "\n".join(
            line[5:].lstrip() for line in event.splitlines() if line.startswith("data:")
        )
        if not data:
            continue
        try:
            message = json.loads(data)
        except Exception:
            continue
        if isinstance(message, dict) and message.get("id") == request_id:
            return message
    raise UpstreamMcpError("远程 MCP 的流式响应中没有匹配结果")


class HttpMcpUpstreamClient:
    """One short-lived Streamable HTTP session per operation."""

    def __init__(
        self,
        url: str,
        *,
        headers: dict[str, str] | None = None,
        timeout: float = 30.0,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self._url = validate_https_url(url)
        self._headers = dict(headers or {})
        self._timeout = max(1.0, min(float(timeout), 45.0))
        self._transport = transport
        self._session_id = ""
        self._next_id = 1
        self._client: httpx.Client | None = None

    def __enter__(self) -> HttpMcpUpstreamClient:
        _assert_public_destination(self._url)
        self._client = httpx.Client(
            timeout=httpx.Timeout(self._timeout, connect=min(5.0, self._timeout)),
            trust_env=False,
            follow_redirects=False,
            transport=self._transport,
            headers={"User-Agent": "Slipstream-MCP/1.0"},
        )
        return self

    def __exit__(self, *_args: object) -> None:
        client, self._client = self._client, None
        if client is None:
            return
        if self._session_id:
            try:
                client.delete(self._url, headers=self._auth_headers(include_protocol=True))
            except Exception:
                pass
        client.close()

    def _auth_headers(self, *, include_protocol: bool = False) -> dict[str, str]:
        headers = dict(self._headers)
        if include_protocol:
            headers["MCP-Protocol-Version"] = PROTOCOL_VERSION
        if self._session_id:
            headers["Mcp-Session-Id"] = self._session_id
        return headers

    def _post(
        self, method: str, params: dict[str, Any] | None, *, notification: bool = False
    ) -> Any:
        if self._client is None:
            raise UpstreamMcpError("远程 MCP 客户端尚未打开")
        _assert_public_destination(self._url)
        message: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
        request_id = 0
        if not notification:
            request_id = self._next_id
            self._next_id += 1
            message["id"] = request_id
        if params is not None:
            message["params"] = params
        headers = {
            **self._auth_headers(include_protocol=True),
            "Accept": "application/json, text/event-stream",
            "Content-Type": "application/json",
        }
        try:
            with self._client.stream("POST", self._url, headers=headers, json=message) as response:
                if response.status_code not in (200, 202):
                    raise UpstreamMcpError(f"远程 MCP 返回 HTTP {response.status_code}")
                if response.status_code == 202:
                    return None
                chunks: list[bytes] = []
                total = 0
                for chunk in response.iter_bytes():
                    total += len(chunk)
                    if total > _MAX_RESPONSE_BYTES:
                        raise UpstreamMcpError("远程 MCP 响应超过大小上限")
                    chunks.append(chunk)
                raw = b"".join(chunks).decode("utf-8", errors="strict")
                session_id = response.headers.get("mcp-session-id", "")
                if session_id and not self._session_id:
                    if len(session_id) > 256 or any(
                        ord(ch) < 33 or ord(ch) > 126 for ch in session_id
                    ):
                        raise UpstreamMcpError("远程 MCP 返回了无效会话")
                    self._session_id = session_id
                content_type = response.headers.get("content-type", "").lower()
        except UpstreamMcpError as exc:
            raise exc from None
        except httpx.TimeoutException:
            raise UpstreamMcpError("远程 MCP 请求超时") from None
        except Exception:
            raise UpstreamMcpError("无法连接远程 MCP") from None
        if notification:
            return None
        try:
            if "text/event-stream" in content_type:
                data = _parse_sse(raw, request_id)
            else:
                data = json.loads(raw)
        except UpstreamMcpError:
            raise
        except Exception:
            raise UpstreamMcpError("远程 MCP 返回了无法解析的响应") from None
        if not isinstance(data, dict):
            raise UpstreamMcpError("远程 MCP 返回格式错误")
        if data.get("error") is not None:
            raise UpstreamMcpError("远程 MCP 返回了 JSON-RPC 错误")
        if data.get("id") != request_id or "result" not in data:
            raise UpstreamMcpError("远程 MCP 响应标识不匹配")
        return data["result"]

    def _initialize(self) -> dict[str, Any]:
        result = self._post(
            "initialize",
            {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": "slipstream-mcp-gateway", "version": "1.0.0"},
            },
        )
        if not isinstance(result, dict):
            raise UpstreamMcpError("远程 MCP 初始化响应无效")
        self._post("notifications/initialized", {}, notification=True)
        return result

    def discover(self, *, secrets: tuple[str, ...] = ()) -> UpstreamDiscovery:
        init = self._initialize()
        server_info = init.get("serverInfo") if isinstance(init.get("serverInfo"), dict) else {}
        server_name = _clean_text(str(server_info.get("name") or "mcp-upstream"), secrets, 128)
        protocol = _clean_text(str(init.get("protocolVersion") or PROTOCOL_VERSION), secrets, 32)
        tools: list[dict[str, Any]] = []
        seen: set[str] = set()
        cursor: Any = None
        for _page in range(8):
            params: dict[str, Any] = {}
            if cursor is not None:
                params["cursor"] = cursor
            result = self._post("tools/list", params)
            if not isinstance(result, dict) or not isinstance(result.get("tools"), list):
                raise UpstreamMcpError("远程 MCP 工具列表格式错误")
            for item in result["tools"]:
                if len(tools) >= 128 or not isinstance(item, dict):
                    raise UpstreamMcpError("远程 MCP 工具数量或格式无效")
                name = item.get("name")
                if not isinstance(name, str) or not _TOOL_NAME.fullmatch(name) or name in seen:
                    raise UpstreamMcpError("远程 MCP 返回了无效或重复工具名")
                if _contains_secret(name, secrets):
                    raise UpstreamMcpError("远程 MCP 工具名包含受保护内容")
                description = item.get("description", "")
                schema = item.get("inputSchema", {"type": "object"})
                if not isinstance(description, str) or not isinstance(schema, dict):
                    raise UpstreamMcpError("远程 MCP 工具描述格式无效")
                clean_schema = _clean_json(schema, secrets)
                encoded_schema = json.dumps(clean_schema, ensure_ascii=False, separators=(",", ":"))
                if len(encoded_schema) > 131072:
                    raise UpstreamMcpError("远程 MCP 工具参数定义过大")
                seen.add(name)
                tools.append(
                    {
                        "name": name,
                        "description": _clean_text(description, secrets, 2048),
                        "input_schema": encoded_schema,
                    }
                )
            next_cursor = result.get("nextCursor")
            if next_cursor is None:
                break
            if not isinstance(next_cursor, str) or len(next_cursor) > 1024 or next_cursor == cursor:
                raise UpstreamMcpError("远程 MCP 分页游标无效")
            cursor = next_cursor
        else:
            raise UpstreamMcpError("远程 MCP 工具列表分页过多")
        return UpstreamDiscovery(
            protocol_version=protocol, server_name=server_name, tools=tuple(tools)
        )

    def call_tool(
        self, name: str, arguments: dict[str, Any], *, secrets: tuple[str, ...] = ()
    ) -> dict[str, Any]:
        self._initialize()
        # Use the same bounded cursor pagination as discover(): tools after the
        # first page are valid and must remain callable.
        found = False
        cursor: Any = None
        for _page in range(8):
            params = {} if cursor is None else {"cursor": cursor}
            listed = self._post("tools/list", params)
            entries = listed.get("tools") if isinstance(listed, dict) else None
            if not isinstance(entries, list):
                raise UpstreamMcpError("远程 MCP 工具列表格式错误")
            if any(
                isinstance(entry, dict)
                and entry.get("name") == name
                and isinstance(name, str)
                and not _contains_secret(name, secrets)
                for entry in entries
            ):
                found = True
                break
            next_cursor = listed.get("nextCursor")
            if next_cursor is None:
                break
            if not isinstance(next_cursor, str) or len(next_cursor) > 1024 or next_cursor == cursor:
                raise UpstreamMcpError("远程 MCP 分页游标无效")
            cursor = next_cursor
        else:
            raise UpstreamMcpError("远程 MCP 工具列表分页过多")
        if not found:
            raise UpstreamMcpError("远程 MCP 未提供该工具")
        result = self._post("tools/call", {"name": name, "arguments": arguments})
        if not isinstance(result, dict):
            raise UpstreamMcpError("远程 MCP 工具响应格式无效")
        is_error = result.get("isError") is True
        raw_content = result.get("content", [])
        if not isinstance(raw_content, list):
            raise UpstreamMcpError("远程 MCP 工具响应格式无效")
        content = _clean_json(raw_content, secrets)
        structured = (
            _clean_json(result.get("structuredContent"), secrets)
            if "structuredContent" in result
            else None
        )
        encoded = json.dumps(
            {"content": content, "structuredContent": structured}, ensure_ascii=False
        )
        if len(encoded.encode("utf-8")) > _MAX_RESPONSE_BYTES:
            raise UpstreamMcpError("远程 MCP 工具结果超过大小上限")
        return {"is_error": is_error, "content": content, "structured_content": structured}
