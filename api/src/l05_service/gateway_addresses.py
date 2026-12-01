"""网关地址解析：把用户设置与部署事实合成为「实际可拨号」的基址。

W10 票 01 先只实现管理接口地址；公开接入与内网接入由后续票补上。管理接口
的**绑定地址**（SLIPSTREAM_AG_ADMIN_ADDR，0.0.0.0:15000）是部署事实，不能当
拨号目标；本模块只输出拨号基址，永远不回退公开接入地址。

解析顺序（管理接口）：

1. 设置行的 gateway_admin_url（显式设置）；
2. 部署提供的 SLIPSTREAM_AG_ADMIN_URL（容器网络里的服务名）；
3. 管理绑定地址是具体可拨号地址时使用它；
4. 本机 127.0.0.1:15000（绑定为通配地址或缺失时）。

绑定为 off 且没有显式/部署管理地址时是「未启用」：effective 为空，运行态
按无法确认处理，不发起任何请求。来源字段供运营设置页显示设置值/部署默认/
本机默认；绑定地址本身不出现在任何对外响应里。
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol

from sqlalchemy.orm import Session

from l01_core.settings import Settings, get_settings
from l04_repo.repository import get_settings_row

#: 管理接口的本机默认端口；与部署默认的 admin_addr 保持一致。
ADMIN_DEFAULT_PORT = 15000

SOURCE_SETTING = "setting"
SOURCE_DEPLOYMENT = "deployment"
SOURCE_BIND = "bind"
SOURCE_LOCAL = "local"
SOURCE_DISABLED = "disabled"

#: 这些主机名只表示「监听所有网卡」，不能作为拨号目标。
_WILDCARD_HOSTS = frozenset({"0.0.0.0", "::", "0:0:0:0:0:0:0:0"})


class SettingsAddressRow(Protocol):
    """The settings-row surface this resolver needs (ORM row or test stand-in)."""

    gateway_admin_url: str


@dataclass(frozen=True, slots=True)
class ResolvedAddress:
    """One operator-facing base address plus where it came from."""

    key: str
    setting: str
    effective: str
    source: str


def resolve_admin_address(
    row: SettingsAddressRow, deployment: Settings | None = None
) -> ResolvedAddress:
    """Resolve the management API base URL without ever dialing it."""
    deployment = deployment or get_settings()
    raw = (getattr(row, "gateway_admin_url", "") or "").strip()
    if raw:
        return ResolvedAddress(
            key="gateway_admin_url",
            setting=raw,
            effective=_normalize_base(raw),
            source=SOURCE_SETTING,
        )

    deployed = (getattr(deployment, "admin_url", "") or "").strip()
    if deployed:
        if deployed.lower() == "off":
            return _disabled()
        return ResolvedAddress(
            key="gateway_admin_url",
            setting="",
            effective=_normalize_base(deployed),
            source=SOURCE_DEPLOYMENT,
        )

    bind = (getattr(deployment, "admin_addr", "") or "").strip()
    if bind.lower() == "off":
        return _disabled()

    host, port = _split_bind(bind)
    if bind and host and not _is_wildcard(host) and port.isdigit():
        return ResolvedAddress(
            key="gateway_admin_url",
            setting="",
            effective=f"http://{_format_host(host)}:{port}",
            source=SOURCE_BIND,
        )

    local_port = port if port.isdigit() else str(ADMIN_DEFAULT_PORT)
    return ResolvedAddress(
        key="gateway_admin_url",
        setting="",
        effective=f"http://127.0.0.1:{local_port}",
        source=SOURCE_LOCAL,
    )


def admin_base_url(
    session: Session, deployment: Settings | None = None
) -> str:
    """The effective management base URL for one request/session.

    Empty string means the management interface is disabled: callers must not
    probe anything (off is an explicit deployment choice, not a local fallback).
    """
    return resolve_admin_address(get_settings_row(session), deployment).effective


def admin_base_url_from_deployment(deployment: Settings | None = None) -> str:
    """Deployment-only resolution (startup checks without a settings row)."""
    return resolve_admin_address(_EmptyRow(), deployment).effective


def admin_base_url_provider(
    session_factory: Callable[[], Any], deployment: Settings | None = None
) -> Callable[[], str]:
    """A zero-arg resolver for the background probe loop.

    The loop runs outside any request session, so each probe opens a short
    session and re-reads the current setting (a saved address takes effect on
    the next tick without restarting the app).
    """

    def resolve() -> str:
        with session_factory() as session:
            return admin_base_url(session, deployment)

    return resolve


class _EmptyRow:
    """Settings row stand-in when only the deployment side is known."""

    gateway_admin_url = ""


def _disabled() -> ResolvedAddress:
    return ResolvedAddress(
        key="gateway_admin_url",
        setting="",
        effective="",
        source=SOURCE_DISABLED,
    )


def _normalize_base(value: str) -> str:
    """Keep a base URL; deployments may omit the scheme (gateway:15000)."""
    text = value.strip()
    if not text:
        return ""
    if "://" not in text:
        text = "http://" + text
    return text.rstrip("/")


def _split_bind(value: str) -> tuple[str, str]:
    """Split a bind setting (host:port, [v6]:port or off)."""
    text = value.strip()
    if not text:
        return "", ""
    if text.startswith("["):
        end = text.find("]")
        if end < 0:
            return text, ""
        host = text[1:end]
        rest = text[end + 1 :]
        return host, rest[1:] if rest.startswith(":") else ""
    if text.count(":") == 1:
        host, port = text.rsplit(":", 1)
        return host, port
    return text, ""


def _is_wildcard(host: str) -> bool:
    return host.strip().lower() in _WILDCARD_HOSTS


def _format_host(host: str) -> str:
    if ":" in host and not host.startswith("["):
        return f"[{host}]"
    return host
