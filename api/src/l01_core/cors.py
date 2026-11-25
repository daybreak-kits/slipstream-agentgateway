"""CORS origin resolution (kept out of app.py to avoid router circular imports)."""

from __future__ import annotations

import os

#: W10 ticket 34: "*" cannot ride together with the session cookie. The admin API
#: sets allow_credentials=True, and CORS forbids Access-Control-Allow-Origin: *
#: with credentials, so a wildcard deployment would silently break every request.
WILDCARD_CORS_ERROR = (
    "跨域配置不支持通配符 *：管理接口需要携带登录 Cookie（allow_credentials=True），"
    "浏览器规范禁止 Access-Control-Allow-Origin: * 与凭据同时使用。"
    "请把 SLIPSTREAM_CORS_ORIGINS 改为明确的前端来源，例如 http://localhost:5173。"
)


def cors_origins() -> list[str]:
    """Browser origins allowed to call the admin API (dev Vite + env additions).

    A configured "*" is a startup error, never a wildcard response (ticket 34).
    """

    origins = ["http://localhost:5173", "http://127.0.0.1:5173"]
    for item in os.environ.get("SLIPSTREAM_CORS_ORIGINS", "").split(","):
        item = item.strip()
        if item and item not in origins:
            origins.append(item)
    if "*" in origins:
        raise ValueError(WILDCARD_CORS_ERROR)
    return origins
