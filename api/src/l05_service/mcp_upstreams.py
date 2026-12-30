"""Admin-configured external MCP upstreams: native HTTP or isolated stdio.

This is the familiar gateway->upstream registry. It is intentionally separate
from mcp_services (deployment-approved managed containers). Public clients only
see configured service names and tool metadata; upstream URLs, argv, env names,
credentials and raw errors never leave the admin/egress boundary.
"""

from __future__ import annotations

import json
import re
import secrets as pysecrets
import time
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from l01_core.crypto import AesGcmBox
from l01_core.errors import AppError
from l01_core.settings import get_settings
from l01_core.timeutil import now_ms
from l03_adapters.http_mcp_upstream import (
    HttpMcpUpstreamClient,
    UpstreamDiscovery,
    UpstreamMcpError,
    validate_https_url,
)
from l03_adapters.stdio_runner import StdioRunnerClient
from l04_repo.orm import McpUpstreamORM, UserORM
from l05_service import audit, mcp_consumer, mcp_use, rbac
from l05_service.concurrency import claim_version

_NAME = re.compile(r"^[a-z0-9][a-z0-9-]{1,47}$")
_RESERVED = frozenset({"services", "upstreams", "health", "healthz", "admin", "new"})
_ENV_KEY = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
_HEADER_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9-]{0,63}$")
_DENIED_ENV = frozenset(
    {
        "PATH",
        "PYTHONPATH",
        "PYTHONHOME",
        "LD_PRELOAD",
        "LD_LIBRARY_PATH",
        "HOME",
        "LANG",
        "PYTHONUNBUFFERED",
    }
)
_COMMANDS = frozenset({"python", "python3"})
_ENTITY = "mcp_upstream"


class UpstreamError(Exception):
    def __init__(self, message: str, status_code: int = 422) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def _box(row_id: str) -> AesGcmBox:
    settings = get_settings()
    return AesGcmBox(
        settings.secret_key + ":mcp-upstream-credentials:v1",
        associated_data=("mcp-upstream:" + row_id).encode("utf-8"),
    )


def _load_credentials(row: McpUpstreamORM) -> dict[str, Any]:
    if not row.credentials_enc:
        return {"env": {}} if row.transport == "stdio" else {}
    try:
        data = json.loads(_box(row.id).decrypt(row.credentials_enc))
    except Exception:
        raise UpstreamError("凭据无法读取，请重新保存认证信息。", 422) from None
    if not isinstance(data, dict):
        raise UpstreamError("凭据无法读取，请重新保存认证信息。", 422)
    return data


def _store_credentials(row: McpUpstreamORM, data: dict[str, Any]) -> None:
    if not data or (row.transport == "stdio" and not data.get("env")):
        row.credentials_enc = ""
        return
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    row.credentials_enc = _box(row.id).encrypt(raw)


def _config(row: McpUpstreamORM) -> dict[str, Any]:
    try:
        value = json.loads(row.config_json or "{}")
        return value if isinstance(value, dict) else {}
    except Exception:
        return {}


def _roles(row: McpUpstreamORM) -> list[str]:
    try:
        value = json.loads(row.audience_roles_json or "[]")
        return [str(item) for item in value] if isinstance(value, list) else []
    except Exception:
        return []


def _tools(row: McpUpstreamORM) -> list[dict[str, str]]:
    try:
        value = json.loads(row.tools_json or "[]")
        return value if isinstance(value, list) else []
    except Exception:
        return []


def _text(raw: Any, label: str, *, required: bool = False, max_len: int = 256) -> str:
    if raw is None:
        raw = ""
    if not isinstance(raw, str):
        raise UpstreamError(f"{label}格式无效")
    value = raw.strip()
    if required and not value:
        raise UpstreamError(f"请填写{label}")
    if len(value) > max_len or any(ord(ch) < 32 and ch not in "\n\t" for ch in value):
        raise UpstreamError(f"{label}超过长度限制或包含无效字符")
    return value


def _public_name(raw: Any) -> str:
    value = _text(raw, "服务名称", required=True, max_len=48)
    if not _NAME.fullmatch(value) or value in _RESERVED:
        raise UpstreamError(
            "服务名称需为 2–48 位小写字母、数字或连字符，以字母或数字开头且不能使用保留名称"
        )
    return value


def _argv(raw: Any) -> list[str]:
    if raw is None:
        return []
    if not isinstance(raw, list) or len(raw) > 32:
        raise UpstreamError("参数必须是最多 32 项的字符串列表")
    result: list[str] = []
    for item in raw:
        if not isinstance(item, str) or len(item) > 1024 or "\x00" in item:
            raise UpstreamError("参数格式无效或过长")
        result.append(item)
    if sum(len(item) for item in result) > 8192:
        raise UpstreamError("参数总长度超过限制")
    return result


def _env(raw: Any) -> dict[str, str]:
    if raw is None:
        return {}
    if not isinstance(raw, dict) or len(raw) > 32:
        raise UpstreamError("环境变量必须是最多 32 项的键值对象")
    result: dict[str, str] = {}
    for key, value in raw.items():
        if not isinstance(key, str) or not _ENV_KEY.fullmatch(key) or key in _DENIED_ENV:
            raise UpstreamError("环境变量名称无效或属于运行器保留变量")
        if not isinstance(value, str) or not value or len(value) > 4096 or "\x00" in value:
            raise UpstreamError("环境变量值必须为不超过 4096 字符的非空字符串")
        result[key] = value
    return result


def _auth(input_value: Any, old: dict[str, Any] | None, *, clear: bool) -> dict[str, Any]:
    if clear:
        return {}
    if input_value is None:
        return dict(old or {})
    if not isinstance(input_value, dict):
        raise UpstreamError("认证配置格式无效")
    kind = input_value.get("type")
    if kind == "none":
        return {}
    if kind == "bearer":
        token = input_value.get("token")
        if isinstance(token, str) and token.strip():
            if len(token) > 8192 or any(ord(ch) < 33 for ch in token):
                raise UpstreamError("Bearer 令牌格式无效")
            return {"type": "bearer", "value": token}
        if old and old.get("type") == "bearer" and isinstance(old.get("value"), str):
            return dict(old)
        raise UpstreamError("请填写 Bearer 令牌")
    if kind == "header":
        name = _text(input_value.get("header_name"), "请求头名称", required=True, max_len=64)
        if not _HEADER_NAME.fullmatch(name) or name.lower() in {
            "host",
            "content-length",
            "transfer-encoding",
            "connection",
            "upgrade",
        }:
            raise UpstreamError("请求头名称无效")
        value = input_value.get("header_value")
        if isinstance(value, str) and value:
            if (
                len(value) > 8192
                or any(ord(ch) < 32 and ch != "\t" or ord(ch) == 127 for ch in value)
                or "\r" in value
                or "\n" in value
            ):
                raise UpstreamError("请求头值格式无效")
            return {"type": "header", "name": name, "value": value}
        if (
            old
            and old.get("type") == "header"
            and old.get("name", "").lower() == name.lower()
            and isinstance(old.get("value"), str)
        ):
            return {"type": "header", "name": name, "value": old["value"]}
        raise UpstreamError("请填写请求头值")
    raise UpstreamError("认证方式必须是无认证、Bearer 令牌或自定义请求头")


def _audience(
    session: Session,
    mode_raw: Any,
    roles_raw: Any,
    *,
    previous_mode: str = "all_active_users",
    previous_roles: list[str] | None = None,
) -> tuple[str, list[str]]:
    mode = previous_mode if mode_raw is None else mode_raw
    if mode not in {"all_active_users", "restricted_roles"}:
        raise UpstreamError("访问范围必须为全部活跃用户或指定角色")
    raw = previous_roles or [] if roles_raw is None else roles_raw
    if (
        not isinstance(raw, list)
        or len(raw) > 64
        or any(not isinstance(item, str) or len(item) > 64 for item in raw)
    ):
        raise UpstreamError("角色列表格式无效")
    keys = sorted(set(raw))
    if mode == "restricted_roles":
        if not keys:
            raise UpstreamError("指定角色访问时至少选择一个角色")
        from l05_service import roles as role_service

        known = {str(item.get("key") or "") for item in role_service.list_roles(session)}
        if any(key not in known for key in keys):
            raise UpstreamError("角色列表包含不存在的角色")
    else:
        keys = []
    return mode, keys


def _public(row: McpUpstreamORM) -> dict[str, Any]:
    config = _config(row)
    creds = _load_credentials(row)
    tools = [
        {"name": t["name"], "description": t.get("description", "")}
        for t in _tools(row)
        if isinstance(t, dict) and isinstance(t.get("name"), str)
    ]
    is_http = row.transport == "http"
    env_names = (
        sorted(creds.get("env", {})) if not is_http and isinstance(creds.get("env"), dict) else []
    )
    configured = bool(creds.get("value")) if is_http else bool(env_names)
    return {
        "id": row.id,
        "service_name": row.service_name,
        "display_name": row.display_name,
        "description": row.description,
        "transport": row.transport,
        "enabled": bool(row.enabled),
        "endpoint_path": "/v1/mcp/" + row.service_name,
        "version": int(row.version),
        "audience_mode": row.audience_mode,
        "audience_roles": _roles(row),
        "configured_secret": configured,
        "env_names": env_names,
        "auth_type": str(creds.get("type") or "none") if is_http else "none",
        "header_name": str(creds.get("name") or "")
        if is_http and creds.get("type") == "header"
        else "",
        "url": str(config.get("url") or "") if is_http else "",
        "command": str(config.get("command") or "") if not is_http else "",
        "args": [str(v) for v in config.get("args", [])]
        if not is_http and isinstance(config.get("args"), list)
        else [],
        "tools": tools,
        "last_tested_at_ms": int(row.last_tested_at_ms or 0),
        "last_tested": int(row.last_tested_at_ms or 0),
        "last_error": row.last_error,
        "created_by": row.created_by,
        "updated_by": row.updated_by,
        "created_at_ms": int(row.created_at_ms or 0),
        "updated_at_ms": int(row.updated_at_ms or 0),
    }


def _get(session: Session, upstream_id: str) -> McpUpstreamORM:
    row = session.get(McpUpstreamORM, upstream_id)
    if row is None:
        raise UpstreamError("MCP 上游服务不存在", 404)
    return row


def list_upstreams(session: Session) -> dict[str, Any]:
    rows = session.scalars(
        select(McpUpstreamORM).order_by(McpUpstreamORM.created_at_ms, McpUpstreamORM.service_name)
    ).all()
    return {"items": [_public(row) for row in rows]}


def get_upstream(session: Session, upstream_id: str) -> dict[str, Any]:
    return _public(_get(session, upstream_id))


def get_options(session: Session) -> dict[str, Any]:
    from l05_service import roles as role_service

    return {
        "roles": [
            {"key": str(item.get("key") or ""), "name": str(item.get("name") or "")}
            for item in role_service.list_roles(session)
        ]
    }


_PUBLIC_CONFIG_ENV_NAMES = frozenset({"NINEROUTER_URL", "NINEROUTER_MODEL", "MINIMAX_API_HOST"})


def _public_env_names(creds: dict[str, Any]) -> tuple[str, ...]:
    env = creds.get("env")
    if not isinstance(env, dict):
        return ()
    return tuple(
        str(name)
        for name, value in env.items()
        if isinstance(value, str) and value and str(name) in _PUBLIC_CONFIG_ENV_NAMES
    )


def _secrets(creds: dict[str, Any]) -> tuple[str, ...]:
    if isinstance(creds.get("env"), dict):
        public = _PUBLIC_CONFIG_ENV_NAMES
        return tuple(
            dict.fromkeys(
                str(value)
                for name, value in creds["env"].items()
                if isinstance(value, str) and value and str(name) not in public
            )
        )
    value = creds.get("value")
    if not isinstance(value, str) or not value:
        return ()
    values = [value]
    scheme, separator, remainder = value.partition(" ")
    if separator and scheme.lower() in {"bearer", "basic"} and remainder.strip():
        values.append(remainder.strip())
    return tuple(dict.fromkeys(values))


def _http_headers(creds: dict[str, Any]) -> dict[str, str]:
    if creds.get("type") == "bearer" and isinstance(creds.get("value"), str):
        return {"Authorization": "Bearer " + creds["value"]}
    if (
        creds.get("type") == "header"
        and isinstance(creds.get("name"), str)
        and isinstance(creds.get("value"), str)
    ):
        return {creds["name"]: creds["value"]}
    return {}


def _runner() -> StdioRunnerClient:
    settings = get_settings()
    return StdioRunnerClient(
        settings.mcp_runner_url,
        settings.mcp_runner_service_token,
        timeout_seconds=settings.mcp_runner_timeout_seconds,
    )


def _discover_row(row: McpUpstreamORM, creds: dict[str, Any]) -> UpstreamDiscovery:
    config = _config(row)
    explicit = _secrets(creds)
    if row.transport == "http":
        try:
            with HttpMcpUpstreamClient(
                str(config.get("url") or ""), headers=_http_headers(creds), timeout=30.0
            ) as client:
                return client.discover(secrets=explicit)
        except (UpstreamMcpError, ValueError) as exc:
            raise UpstreamError(
                str(exc) if isinstance(exc, UpstreamMcpError) else "远程 MCP 地址无效"
            ) from None
        except Exception:
            raise UpstreamError("远程 MCP 连接测试失败") from None
    runner = _runner()
    if not runner.configured():
        raise UpstreamError("本地 MCP 运行器尚未配置")
    try:
        return runner.discover(
            command=str(config.get("command") or ""),
            args=[str(v) for v in config.get("args", [])],
            env=dict(creds.get("env", {})),
            secrets=explicit,
        )
    except UpstreamMcpError as exc:
        raise UpstreamError(str(exc)) from None
    except Exception:
        raise UpstreamError("本地 MCP 连接测试失败") from None
    finally:
        runner.close()


def _persist_tools(discovery: UpstreamDiscovery) -> tuple[str, int]:
    tools = [
        {
            "name": item["name"],
            "description": item["description"],
            "input_schema": item["input_schema"],
        }
        for item in discovery.tools
    ]
    return json.dumps(tools, ensure_ascii=False, separators=(",", ":")), now_ms()


def _audit(session: Session, actor: str, action: str, row: McpUpstreamORM) -> None:
    detail = {
        "service_name": row.service_name,
        "transport": row.transport,
        "enabled": bool(row.enabled),
        "version": int(row.version),
    }
    audit.write_audit(
        session,
        actor=actor,
        action=action,
        entity_type=_ENTITY,
        entity_id=row.id,
        detail_json=json.dumps(detail, ensure_ascii=False),
    )


def _commit(session: Session, *, conflict: bool = False) -> None:
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        raise UpstreamError(
            "服务名称已被使用，或配置发生了并发修改", 409 if conflict else 409
        ) from None


def create_upstream(session: Session, actor: str, payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise UpstreamError("配置格式无效")
    service_name = _public_name(payload.get("service_name"))
    if (
        session.scalars(
            select(McpUpstreamORM.id).where(McpUpstreamORM.service_name == service_name)
        ).first()
        is not None
    ):
        raise UpstreamError("该服务名称已被使用", 409)
    transport = payload.get("transport")
    if transport not in {"http", "stdio"}:
        raise UpstreamError("连接方式必须为远程 HTTP 或本地命令")
    display = _text(payload.get("display_name") or service_name, "显示名称", max_len=128)
    description = _text(payload.get("description"), "说明", max_len=1024)
    mode, role_keys = _audience(
        session, payload.get("audience_mode"), payload.get("audience_roles")
    )
    if transport == "http":
        try:
            url = validate_https_url(payload.get("url"))
        except ValueError as exc:
            raise UpstreamError(str(exc)) from None
        auth_value = payload.get("auth")
        if auth_value is None:
            auth_value = {"type": "none"}
        creds = _auth(auth_value, None, clear=False)
        config: dict[str, Any] = {
            "url": url,
            "auth_type": str(creds.get("type") or "none"),
            "header_name": str(creds.get("name") or ""),
        }
    else:
        command = payload.get("command")
        if command not in _COMMANDS:
            raise UpstreamError("启动命令只支持 python 或 python3")
        env = _env(payload.get("env"))
        creds = {"env": env}
        config = {"command": command, "args": _argv(payload.get("args")), "env_names": sorted(env)}
    stamp = now_ms()
    row = McpUpstreamORM(
        id="ups_" + pysecrets.token_hex(12),
        service_name=service_name,
        display_name=display,
        description=description,
        transport=transport,
        config_json=json.dumps(config, ensure_ascii=False, separators=(",", ":")),
        enabled=False,
        audience_mode=mode,
        audience_roles_json=json.dumps(role_keys),
        tools_json="[]",
        created_by=actor,
        updated_by=actor,
        created_at_ms=stamp,
        updated_at_ms=stamp,
        version=1,
    )
    _store_credentials(row, creds)
    session.add(row)
    _audit(session, actor, "create", row)
    _commit(session)
    session.refresh(row)
    return _public(row)


def update_upstream(
    session: Session, actor: str, upstream_id: str, payload: dict[str, Any]
) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise UpstreamError("配置格式无效")
    row = _get(session, upstream_id)
    expected = payload.get("version")
    if isinstance(expected, bool) or not isinstance(expected, int) or expected != int(row.version):
        raise UpstreamError("服务已被其他操作修改，请刷新后重试", 409)
    # Atomic database CAS before any business mutation or network probe. The row
    # lock serializes a concurrent PATCH/delete; the loser gets a 409, never a
    # lost update. Validation failures roll the session back on close.
    try:
        claim_version(session, row, expected, entity=_ENTITY)
    except AppError:
        session.rollback()
        raise UpstreamError("服务已被其他操作修改，请刷新后重试", 409) from None
    old_config = _config(row)
    old_creds = _load_credentials(row)
    new_creds = json.loads(json.dumps(old_creds))
    new_config = dict(old_config)
    config_changed = False
    if "display_name" in payload:
        row.display_name = _text(
            payload.get("display_name"), "显示名称", required=True, max_len=128
        )
    if "description" in payload:
        row.description = _text(payload.get("description"), "说明", max_len=1024)
    if "audience_mode" in payload or "audience_roles" in payload:
        old_roles = _roles(row)
        row.audience_mode, role_keys = _audience(
            session,
            payload.get("audience_mode"),
            payload.get("audience_roles"),
            previous_mode=row.audience_mode,
            previous_roles=old_roles,
        )
        row.audience_roles_json = json.dumps(role_keys)
    if row.transport == "http":
        if "url" in payload:
            try:
                new_url = validate_https_url(payload.get("url"))
            except ValueError as exc:
                raise UpstreamError(str(exc)) from None
            config_changed = config_changed or new_url != old_config.get("url")
            new_config["url"] = new_url
        if "auth" in payload or payload.get("clear_token") is True:
            clear = payload.get("clear_token") is True
            new_creds = _auth(
                payload.get("auth") if clear is False or payload.get("auth") is not None else None,
                old_creds,
                clear=clear,
            )
            config_changed = config_changed or new_creds != old_creds
            new_config["auth_type"] = str(new_creds.get("type") or "none")
            new_config["header_name"] = str(new_creds.get("name") or "")
    else:
        if "command" in payload:
            command = payload.get("command")
            if command not in _COMMANDS:
                raise UpstreamError("启动命令只支持 python、python3、node 或 uvx")
            config_changed = config_changed or command != old_config.get("command")
            new_config["command"] = command
        if "args" in payload:
            args = _argv(payload.get("args"))
            config_changed = config_changed or args != old_config.get("args", [])
            new_config["args"] = args
        env = dict(old_creds.get("env", {})) if isinstance(old_creds.get("env"), dict) else {}
        clear_raw = payload.get("clear_env")
        if clear_raw is not None:
            if (
                not isinstance(clear_raw, list)
                or len(clear_raw) > 32
                or any(not isinstance(item, str) for item in clear_raw)
            ):
                raise UpstreamError("待清除的环境变量名称格式无效")
            for key in clear_raw:
                if env.pop(key, None) is not None:
                    config_changed = True
        added = _env(payload.get("env"))
        for key, value in added.items():
            if env.get(key) != value:
                config_changed = True
                env[key] = value
        if len(env) > 32:
            raise UpstreamError("环境变量最多 32 个")
        new_creds = {"env": env}
        new_config["env_names"] = sorted(env)
        if new_config.get("env_names") != old_config.get("env_names"):
            config_changed = True
    wants_enabled = payload.get("enabled")
    if wants_enabled is not None and not isinstance(wants_enabled, bool):
        raise UpstreamError("启用状态必须为布尔值")
    new_config.pop("env_names", None)
    old_normalized = {k: v for k, v in old_config.items() if k != "env_names"}
    if new_config != old_normalized:
        config_changed = True
    row.config_json = json.dumps(new_config, ensure_ascii=False, separators=(",", ":"))
    _store_credentials(row, new_creds)
    row.updated_by = actor
    if config_changed:
        row.tools_json = "[]"
        row.last_tested_at_ms = 0
        row.last_error = ""
    if wants_enabled is True:
        if row.transport == "stdio" and not _runner().configured():
            row.enabled = False
            row.last_error = "配置已保存，但本地 MCP 运行器尚未配置。"
        else:
            try:
                discovery = _discover_row(row, new_creds)
                row.tools_json, row.last_tested_at_ms = _persist_tools(discovery)
                row.last_error = ""
                row.enabled = True
            except UpstreamError as exc:
                row.enabled = False
                row.tools_json = "[]"
                row.last_tested_at_ms = 0
                row.last_error = "配置已保存，但启用前的真实连接测试失败：" + exc.message[:300]
    elif wants_enabled is False:
        row.enabled = False
        row.last_error = ""
    elif config_changed and row.enabled:
        # Editing an enabled upstream is fail-closed until a fresh probe succeeds.
        row.enabled = False
        row.last_error = "配置已修改，请重新测试并启用。"
    _audit(session, actor, "update", row)
    _commit(session, conflict=True)
    session.refresh(row)
    return _public(row)


def test_upstream(session: Session, actor: str, upstream_id: str) -> dict[str, Any]:
    row = _get(session, upstream_id)
    started = time.monotonic()
    try:
        creds = _load_credentials(row)
        discovery = _discover_row(row, creds)
        tools_json, tested = _persist_tools(discovery)
        row.tools_json, row.last_tested_at_ms = tools_json, tested
        row.last_error = ""
        row.updated_by = actor
        row.updated_at_ms = now_ms()
        _audit(session, actor, "test_upstream", row)
        _commit(session)
        return {
            "ok": True,
            "server_name": discovery.server_name,
            "protocol_version": discovery.protocol_version,
            "tool_count": len(discovery.tools),
            "tools": [
                {"name": t["name"], "description": t["description"]} for t in discovery.tools
            ],
            "latency_ms": int((time.monotonic() - started) * 1000),
        }
    except UpstreamError as exc:
        session.rollback()
        row = _get(session, upstream_id)
        row.last_error = "连接测试失败：" + exc.message[:300]
        row.last_tested_at_ms = now_ms()
        row.tools_json = "[]"
        row.updated_by = actor
        row.updated_at_ms = now_ms()
        _audit(session, actor, "test_upstream", row)
        _commit(session)
        raise UpstreamError(row.last_error, 422) from None


def delete_upstream(session: Session, actor: str, upstream_id: str, version: int | None) -> None:
    row = _get(session, upstream_id)
    if row.enabled:
        raise UpstreamError("请先停用该 MCP 服务再删除", 409)
    if version is None or isinstance(version, bool) or version != int(row.version):
        raise UpstreamError("服务已被其他操作修改，请刷新后重试", 409)
    try:
        claim_version(session, row, version, entity=_ENTITY)
    except AppError:
        session.rollback()
        raise UpstreamError("服务已被其他操作修改，请刷新后重试", 409) from None
    _audit(session, actor, "delete", row)
    session.delete(row)
    _commit(session)


# ------------------------------------------------------------------ consumption


def _visible(session: Session, row: McpUpstreamORM, user_id: str) -> tuple[bool, int, str]:
    try:
        user, reason = mcp_use.resolve_consumer_subject(session, user_id)
    except Exception:
        return False, 503, "service unavailable"
    if reason == mcp_use.McpUseReasonCode.ACCOUNT_INACTIVE:
        return False, 401, "unauthorized"
    if reason is not None or not isinstance(user, UserORM):
        return False, 403, "forbidden"
    if not row.enabled:
        return False, 403, "forbidden"
    if row.audience_mode == "restricted_roles":
        role_key = user.role or rbac.BUILTIN_ROLE_CUSTOMER
        if role_key not in _roles(row):
            return False, 403, "forbidden"
    elif row.audience_mode != "all_active_users":
        return False, 403, "forbidden"
    return True, 200, ""


def _call_upstream(
    row: McpUpstreamORM,
    creds: dict[str, Any],
    method: str,
    name: str = "",
    arguments: dict[str, Any] | None = None,
) -> UpstreamDiscovery | dict[str, Any]:
    config = _config(row)
    explicit = _secrets(creds)
    if row.transport == "http":
        try:
            with HttpMcpUpstreamClient(
                str(config.get("url") or ""), headers=_http_headers(creds), timeout=45.0
            ) as client:
                if method == "discover":
                    return client.discover(secrets=explicit)
                return client.call_tool(name, arguments or {}, secrets=explicit)
        except UpstreamMcpError as exc:
            raise UpstreamError(str(exc), 503) from None
        except Exception:
            raise UpstreamError("上游 MCP 暂时不可用", 503) from None
    runner = _runner()
    if not runner.configured():
        raise UpstreamError("本地 MCP 运行器尚未配置", 503)
    try:
        if method == "discover":
            return runner.discover(
                command=str(config.get("command") or ""),
                args=[str(v) for v in config.get("args", [])],
                env=dict(creds.get("env", {})),
                secrets=explicit,
                non_sensitive_env=_public_env_names(creds),
            )
        return runner.call_tool(
            command=str(config.get("command") or ""),
            args=[str(v) for v in config.get("args", [])],
            env=dict(creds.get("env", {})),
            name=name,
            arguments=arguments or {},
            secrets=explicit,
            non_sensitive_env=_public_env_names(creds),
        )
    except UpstreamMcpError as exc:
        raise UpstreamError(str(exc), 503) from None
    except Exception:
        raise UpstreamError("本地 MCP 运行器暂时不可用", 503) from None
    finally:
        runner.close()


def _row_by_name(session: Session, service_name: str) -> McpUpstreamORM:
    row = session.scalars(
        select(McpUpstreamORM).where(McpUpstreamORM.service_name == service_name)
    ).first()
    if row is None or not row.enabled:
        raise UpstreamError("forbidden", 403)
    return row


def list_public(session: Session, principal: mcp_consumer.ClientKeyPrincipal) -> dict[str, Any]:
    items: list[dict[str, Any]] = []
    for row in session.scalars(
        select(McpUpstreamORM)
        .where(McpUpstreamORM.enabled.is_(True))
        .order_by(McpUpstreamORM.service_name)
    ).all():
        allowed, _, _ = _visible(session, row, principal.user_id)
        if not allowed:
            continue
        tools = [
            {"name": item["name"], "description": item.get("description", "")}
            for item in _tools(row)
            if isinstance(item, dict) and isinstance(item.get("name"), str)
        ]
        items.append(
            {
                "service_name": row.service_name,
                "display_name": row.display_name,
                "description": row.description,
                "transport": row.transport,
                "tools": tools,
            }
        )
    return {"items": items}


def authorize_call(
    session: Session, principal: mcp_consumer.ClientKeyPrincipal, service_name: str
) -> McpUpstreamORM:
    row = _row_by_name(session, service_name)
    allowed, status, message = _visible(session, row, principal.user_id)
    if not allowed:
        raise UpstreamError(message, status)
    return row


def discover_for_client(row: McpUpstreamORM) -> UpstreamDiscovery:
    creds = _load_credentials(row)
    return _call_upstream(row, creds, "discover")


def call_for_client(row: McpUpstreamORM, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    creds = _load_credentials(row)
    discovery = _call_upstream(row, creds, "discover")
    if not isinstance(discovery, UpstreamDiscovery) or name not in [
        tool["name"] for tool in discovery.tools
    ]:
        raise UpstreamError("forbidden", 403)
    result = _call_upstream(row, creds, "call", name=name, arguments=arguments)
    if not isinstance(result, dict):
        raise UpstreamError("上游 MCP 暂时不可用", 503)
    return result
