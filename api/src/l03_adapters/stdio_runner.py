"""HTTP client for the local low-privilege stdio MCP runner sidecar.

Only admin-configured argv/env specifications cross the internal boundary; explicit
secret values stay client-side for output scrubbing and are never sent as a separate
field. One request maps to one fresh child process owned by the runner.
"""

from __future__ import annotations

import json
import math
from typing import Any
from urllib.parse import urlsplit

import httpx

from l03_adapters.http_mcp_upstream import (
    _MAX_RESPONSE_BYTES,
    _TOOL_NAME,
    UpstreamDiscovery,
    UpstreamMcpError,
    _clean_json,
    _clean_text,
    _contains_secret,
)

RUNNER_ROUTE_PREFIX = "/internal/mcp-runner"
_TOKEN_MIN_LENGTH = 32
_DEFAULT_TIMEOUT_SECONDS = 45.0
_MAX_TOOLS = 128
_MAX_TOOL_DESCRIPTION_CHARS = 2048
_MAX_TOOL_SCHEMA_BYTES = 131072
_GENERIC_TOOL_ERROR_TEXT = "MCP 工具调用失败"
_NOT_CONFIGURED_MESSAGE = "本地 MCP stdio 运行器尚未配置"
_GENERIC_FAILURE_MESSAGE = "本地 MCP stdio 运行器调用失败"


def _strong_service_token(value: object) -> bool:
    if not isinstance(value, str) or len(value) < _TOKEN_MIN_LENGTH:
        return False
    return all(0x21 <= ord(ch) <= 0x7E for ch in value)


def _reject_constant(_value: str) -> Any:
    raise ValueError("non-finite JSON number")


def _strict_json_loads(raw: str) -> Any:
    return json.loads(raw, parse_constant=_reject_constant)


def _generic_tool_error() -> dict[str, Any]:
    return {
        "is_error": True,
        "content": [{"type": "text", "text": _GENERIC_TOOL_ERROR_TEXT}],
        "structured_content": None,
    }


def _normalise_secrets(secrets: object) -> tuple[str, ...]:
    try:
        return tuple(
            dict.fromkeys(
                secret
                for secret in secrets  # type: ignore[union-attr]
                if isinstance(secret, str) and secret
            )
        )
    except Exception:
        raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE) from None


class StdioRunnerClient:
    """Bounded HTTP client; disabled unless a valid runner URL and strong token exist."""

    def __init__(
        self,
        base_url: str = "",
        service_token: str = "",
        timeout_seconds: float = _DEFAULT_TIMEOUT_SECONDS,
        client: httpx.Client | None = None,
    ) -> None:
        self._base_url = ""
        self._service_token = ""
        self._client = client
        self._owns_client = False
        raw_url = base_url.strip() if isinstance(base_url, str) else ""
        if raw_url and not any(ch.isspace() or ord(ch) < 32 for ch in raw_url):
            try:
                parsed = urlsplit(raw_url)
                _ = parsed.port
                if (
                    parsed.scheme in {"http", "https"}
                    and parsed.netloc
                    and parsed.hostname
                    and parsed.username is None
                    and parsed.password is None
                    and not parsed.query
                    and not parsed.fragment
                ):
                    self._base_url = raw_url.rstrip("/")
            except Exception:
                self._base_url = ""
        if self._base_url and _strong_service_token(service_token):
            self._service_token = str(service_token)
        try:
            if isinstance(timeout_seconds, bool):
                raise ValueError
            parsed_timeout = float(timeout_seconds)
            if not math.isfinite(parsed_timeout) or parsed_timeout <= 0:
                raise ValueError
        except Exception:
            parsed_timeout = _DEFAULT_TIMEOUT_SECONDS
        self._timeout_seconds = parsed_timeout

    def configured(self) -> bool:
        return bool(self._base_url and self._service_token)

    def close(self) -> None:
        client, owns = self._client, self._owns_client
        self._client = None
        self._owns_client = False
        if client is not None and owns:
            try:
                client.close()
            except Exception:
                pass

    def _get_client(self) -> httpx.Client:
        if self._client is None:
            self._client = httpx.Client(
                timeout=self._timeout_seconds,
                trust_env=False,
                follow_redirects=False,
            )
            self._owns_client = True
        return self._client

    def _request_json(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        if not self.configured():
            raise UpstreamMcpError(_NOT_CONFIGURED_MESSAGE)
        try:
            body = json.dumps(
                payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False
            ).encode("utf-8", errors="strict")
        except Exception:
            raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE) from None
        headers = {
            "Authorization": "Bearer " + self._service_token,
            "Accept": "application/json",
            "Content-Type": "application/json",
        }
        try:
            client = self._get_client()
            with client.stream(
                "POST",
                self._base_url + RUNNER_ROUTE_PREFIX + path,
                content=body,
                headers=headers,
                timeout=self._timeout_seconds,
                follow_redirects=False,
            ) as response:
                if response.status_code != 200:
                    raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE)
                declared = response.headers.get("content-length")
                if declared is not None:
                    try:
                        declared_size = int(declared)
                    except ValueError:
                        raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE) from None
                    if declared_size < 0 or declared_size > _MAX_RESPONSE_BYTES:
                        raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE)
                chunks: list[bytes] = []
                total = 0
                for chunk in response.iter_bytes():
                    total += len(chunk)
                    if total > _MAX_RESPONSE_BYTES:
                        raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE)
                    chunks.append(chunk)
        except UpstreamMcpError:
            raise
        except Exception:
            raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE) from None
        try:
            data = _strict_json_loads(b"".join(chunks).decode("utf-8", errors="strict"))
        except Exception:
            raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE) from None
        if not isinstance(data, dict):
            raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE)
        return data

    def discover(
        self,
        *,
        command: str,
        args: list[str],
        env: dict[str, str],
        secrets: tuple[str, ...] = (),
        non_sensitive_env: tuple[str, ...] = (),
    ) -> UpstreamDiscovery:
        if not self.configured():
            raise UpstreamMcpError(_NOT_CONFIGURED_MESSAGE)
        explicit = _normalise_secrets(secrets)
        payload: dict[str, Any] = {"command": command, "args": args, "env": env}
        public = [key for key in non_sensitive_env if isinstance(key, str) and key in env]
        if public:
            payload["non_sensitive_env"] = public
        raw = self._request_json("/discover", payload)
        return self._decode_discovery(raw, explicit)

    def _decode_discovery(self, raw: dict[str, Any], secrets: tuple[str, ...]) -> UpstreamDiscovery:
        if set(raw) != {"protocol_version", "server_name", "tools"}:
            raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE)
        protocol = raw["protocol_version"]
        server_name = raw["server_name"]
        raw_tools = raw["tools"]
        if (
            not isinstance(protocol, str)
            or not isinstance(server_name, str)
            or not isinstance(raw_tools, list)
            or len(raw_tools) > _MAX_TOOLS
        ):
            raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE)
        tools: list[dict[str, Any]] = []
        seen: set[str] = set()
        for item in raw_tools:
            if not isinstance(item, dict) or set(item) != {
                "name",
                "description",
                "input_schema",
            }:
                raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE)
            name = item["name"]
            description = item["description"]
            schema_text = item["input_schema"]
            if (
                not isinstance(name, str)
                or _TOOL_NAME.fullmatch(name) is None
                or name in seen
                or _contains_secret(name, secrets)
            ):
                raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE)
            if not isinstance(description, str) or not isinstance(schema_text, str):
                raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE)
            try:
                schema = _strict_json_loads(schema_text)
                if not isinstance(schema, dict):
                    raise ValueError
                clean_schema = _clean_json(schema, secrets)
                encoded_schema = json.dumps(
                    clean_schema, ensure_ascii=False, separators=(",", ":"), allow_nan=False
                )
                schema_size = len(encoded_schema.encode("utf-8", errors="strict"))
            except Exception:
                raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE) from None
            if schema_size > _MAX_TOOL_SCHEMA_BYTES:
                raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE)
            seen.add(name)
            tools.append(
                {
                    "name": name,
                    "description": _clean_text(description, secrets, _MAX_TOOL_DESCRIPTION_CHARS),
                    "input_schema": encoded_schema,
                }
            )
        return UpstreamDiscovery(
            protocol_version=_clean_text(protocol, secrets, 32),
            server_name=_clean_text(server_name, secrets, 128),
            tools=tuple(tools),
        )

    def call_tool(
        self,
        *,
        command: str,
        args: list[str],
        env: dict[str, str],
        name: str,
        arguments: dict[str, Any],
        secrets: tuple[str, ...] = (),
        non_sensitive_env: tuple[str, ...] = (),
    ) -> dict[str, Any]:
        if not self.configured():
            raise UpstreamMcpError(_NOT_CONFIGURED_MESSAGE)
        explicit = _normalise_secrets(secrets)
        if not isinstance(name, str) or _TOOL_NAME.fullmatch(name) is None:
            raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE)
        if _contains_secret(name, explicit) or not isinstance(arguments, dict):
            raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE)
        payload: dict[str, Any] = {
            "command": command,
            "args": args,
            "env": env,
            "name": name,
            "arguments": arguments,
        }
        public = [key for key in non_sensitive_env if isinstance(key, str) and key in env]
        if public:
            payload["non_sensitive_env"] = public
        raw = self._request_json(
            "/invoke",
            payload,
        )
        return self._decode_invoke(raw, explicit)

    def _decode_invoke(self, raw: dict[str, Any], secrets: tuple[str, ...]) -> dict[str, Any]:
        if set(raw) != {"is_error", "content", "structured_content"}:
            raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE)
        is_error = raw["is_error"]
        if not isinstance(is_error, bool):
            raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE)
        if is_error:
            return _generic_tool_error()
        raw_content = raw["content"]
        if not isinstance(raw_content, list):
            raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE)
        try:
            content = _clean_json(raw_content, secrets)
            structured = _clean_json(raw["structured_content"], secrets)
            checked = json.dumps(
                {"content": content, "structuredContent": structured},
                ensure_ascii=False,
                separators=(",", ":"),
                allow_nan=False,
            ).encode("utf-8", errors="strict")
        except Exception:
            raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE) from None
        if len(checked) > _MAX_RESPONSE_BYTES:
            raise UpstreamMcpError(_GENERIC_FAILURE_MESSAGE)
        return {"is_error": False, "content": content, "structured_content": structured}


__all__ = ["RUNNER_ROUTE_PREFIX", "StdioRunnerClient"]
