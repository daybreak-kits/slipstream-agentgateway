"""网关地址解析：把用户设置与部署事实合成为「实际可拨号」的基址。

W10 票 01 实现管理接口地址，票 02 实现内网接入地址；公开接入地址由票 03 的
前端展示逻辑消费，本模块只把已保存的公开地址当作内网回退的一环。管理接口
的**绑定地址**（SLIPSTREAM_AG_ADMIN_ADDR，0.0.0.0:15000）是部署事实，不能当
拨号目标；本模块只输出拨号基址，管理接口永远不回退公开接入地址。

解析顺序（管理接口）：

1. 设置行的 gateway_admin_url（显式设置）；
2. 部署提供的 SLIPSTREAM_AG_ADMIN_URL（容器网络里的服务名）；
3. 管理绑定地址是具体可拨号地址时使用它；
4. 本机 127.0.0.1:15000（绑定为通配地址或缺失时）。

绑定为 off 且没有显式/部署管理地址时是「未启用」：effective 为空，运行态
按无法确认处理，不发起任何请求。

解析顺序（内网接入）：

1. 设置行的 gateway_internal_url（显式设置）；
2. 设置行的 gateway_base_url（公开接入地址；已保存值才参与，空值不参与）；
3. 部署的 data_plane_base_url（容器网络里的网关地址）；
4. 适配器客户端契约声明的本机端口（scheme://127.0.0.1:default_port）。

内网地址允许回退公开地址，但公开地址为空时继续回退；端口为 0（适配器未启用）
时返回空 effective，绝不拼出 127.0.0.1:0 这种无效 URL。

来源字段供运营设置页显示设置值/公开回退/部署默认/本机默认；绑定地址本身不
出现在任何对外响应里。
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal, Protocol

from sqlalchemy.orm import Session

from l01_core.settings import Settings, get_settings
from l04_repo.repository import get_settings_row

#: 管理接口的本机默认端口；与部署默认的 admin_addr 保持一致。
ADMIN_DEFAULT_PORT = 15000

#: Where one resolved address came from (the operator-facing snapshot label).
AddressSource = Literal[
    "setting",
    "browser",
    "public",
    "deployment",
    "bind",
    "local",
    "disabled",
    "unavailable",
]

SOURCE_SETTING: AddressSource = "setting"
#: 公开地址留空时由前端按浏览器当前 host 推导；服务端不猜测请求来源。
SOURCE_BROWSER: AddressSource = "browser"
SOURCE_PUBLIC: AddressSource = "public"
SOURCE_DEPLOYMENT: AddressSource = "deployment"
SOURCE_BIND: AddressSource = "bind"
SOURCE_LOCAL: AddressSource = "local"
SOURCE_DISABLED: AddressSource = "disabled"
SOURCE_UNAVAILABLE: AddressSource = "unavailable"

#: 这些主机名只表示「监听所有网卡」，不能作为拨号目标。
_WILDCARD_HOSTS = frozenset({"0.0.0.0", "::", "0:0:0:0:0:0:0:0"})


class SettingsAddressRow(Protocol):
    """The settings-row surface this resolver needs (ORM row or test stand-in)."""

    gateway_admin_url: str
    gateway_base_url: str
    gateway_internal_url: str


class ClientAddressContract(Protocol):
    """The adapter-owned part of an internal address: scheme and local port.

    Read-only properties so the frozen ClientContract dataclass satisfies it
    structurally; mutability is not part of the address resolver's contract.
    """

    @property
    def default_port(self) -> int: ...

    @property
    def scheme(self) -> str: ...


@dataclass(frozen=True, slots=True)
class ResolvedAddress:
    """One operator-facing base address plus where it came from."""

    key: str
    setting: str
    effective: str
    source: AddressSource


def resolve_admin_address(
    row: SettingsAddressRow, deployment: Settings | None = None
) -> ResolvedAddress:
    """Resolve the management API base URL without ever dialing it."""
    deployment = deployment or get_settings()
    raw = (getattr(row, "gateway_admin_url", "") or "").strip()
    if raw:
        return _resolved("gateway_admin_url", raw, SOURCE_SETTING)

    deployed = (getattr(deployment, "admin_url", "") or "").strip()
    if deployed:
        if deployed.lower() == "off":
            return _disabled()
        return _resolved(
            "gateway_admin_url",
            "",
            SOURCE_DEPLOYMENT,
            effective=_normalize_base(deployed),
        )

    bind = (getattr(deployment, "admin_addr", "") or "").strip()
    if bind.lower() == "off":
        return _disabled()

    host, port = _split_bind(bind)
    if bind and host and not _is_wildcard(host) and port.isdigit():
        return _resolved(
            "gateway_admin_url",
            "",
            SOURCE_BIND,
            effective=f"http://{_format_host(host)}:{port}",
        )

    local_port = port if port.isdigit() else str(ADMIN_DEFAULT_PORT)
    return _resolved(
        "gateway_admin_url",
        "",
        SOURCE_LOCAL,
        effective=f"http://127.0.0.1:{local_port}",
    )


def resolve_internal_address(
    row: SettingsAddressRow,
    deployment: Settings | None = None,
    contract: ClientAddressContract | None = None,
) -> ResolvedAddress:
    """Resolve the base URL platform backends use for gateway /v1 calls.

    Unlike the management address, this one *does* fall back to the saved
    public access address. An empty public address keeps the chain moving;
    only a positive adapter port can produce a local URL.
    """
    deployment = deployment or get_settings()

    raw = (getattr(row, "gateway_internal_url", "") or "").strip()
    if raw:
        return _resolved("gateway_internal_url", raw, SOURCE_SETTING)

    public = (getattr(row, "gateway_base_url", "") or "").strip()
    if public:
        return _resolved(
            "gateway_internal_url",
            "",
            SOURCE_PUBLIC,
            effective=_normalize_base(public),
        )

    deployed = (getattr(deployment, "data_plane_base_url", "") or "").strip()
    if deployed:
        return _resolved(
            "gateway_internal_url",
            "",
            SOURCE_DEPLOYMENT,
            effective=_normalize_base(deployed),
        )

    port = int(getattr(contract, "default_port", 0) or 0)
    if port > 0:
        scheme = (getattr(contract, "scheme", "") or "http").strip() or "http"
        return _resolved(
            "gateway_internal_url",
            "",
            SOURCE_LOCAL,
            effective=f"{scheme}://127.0.0.1:{port}",
        )

    return _resolved("gateway_internal_url", "", SOURCE_UNAVAILABLE)


def resolve_public_address(row: SettingsAddressRow) -> ResolvedAddress:
    """Resolve the customer-facing public base URL.

    An empty setting stays empty: the browser computes the display fallback from
    its own host and the adapter default port. The server must not turn that
    client-side fallback into a server-side "effective" address.
    """
    raw = (getattr(row, "gateway_base_url", "") or "").strip()
    if raw:
        return _resolved("gateway_base_url", raw, SOURCE_SETTING)
    return _resolved("gateway_base_url", "", SOURCE_BROWSER)


def resolve_all_addresses(
    row: SettingsAddressRow,
    deployment: Settings | None = None,
    contract: ClientAddressContract | None = None,
) -> tuple[ResolvedAddress, ResolvedAddress, ResolvedAddress]:
    """The three operator-facing addresses in reading order.

    The management binding address is a deployment fact and never appears in
    this tuple. When the management dial target would be the concrete bind
    address, keep the source visible but blank the effective URL: operators may
    know a deployment bind is in use without seeing the listener address.
    """
    deployment = deployment or get_settings()
    admin = resolve_admin_address(row, deployment)
    if admin.source == SOURCE_BIND:
        admin = _resolved(admin.key, admin.setting, SOURCE_BIND)
    return (
        resolve_public_address(row),
        resolve_internal_address(row, deployment, contract),
        admin,
    )


def internal_base_url(
    session: Session,
    contract: ClientAddressContract,
    deployment: Settings | None = None,
) -> str:
    """The effective internal base URL for one request/session."""
    return resolve_internal_address(get_settings_row(session), deployment, contract).effective


def admin_base_url(session: Session, deployment: Settings | None = None) -> str:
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
    gateway_base_url = ""
    gateway_internal_url = ""


def _resolved(
    key: str,
    setting: str,
    source: AddressSource,
    effective: str | None = None,
) -> ResolvedAddress:
    """Build one resolution result.

    A resolved setting is normalized here; deployment/bind/local targets pass
    their already-shaped URL explicitly. An empty effective string means the
    caller must not dial anything.
    """
    return ResolvedAddress(
        key=key,
        setting=setting,
        effective=_normalize_base(setting) if effective is None else effective,
        source=source,
    )


def _disabled() -> ResolvedAddress:
    return _resolved("gateway_admin_url", "", SOURCE_DISABLED)


def _normalize_base(value: str) -> str:
    """Keep a base URL; deployments may omit the scheme (gateway:15000).

    Deliberately duplicated in `l03_adapters.agentgateway.adapter._dial_base`:
    this copy normalizes operator settings at the system boundary; the adapter
    copy normalizes caller-supplied dial targets at its own boundary, because
    the system layer must not import the adapter. Keep the two in step —
    `tests/unit/test_gateway_addresses.py` asserts they agree.
    """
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
