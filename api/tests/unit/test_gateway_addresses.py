"""W10 票 01/02：网关管理接口与内网接入地址的解析与来源。

Seam：gateway_addresses.resolve_admin_address / resolve_internal_address 的纯
策略矩阵。输入是设置行、部署环境与适配器客户端契约，输出是实际拨号基址和
来源；本模块不发起任何请求。
"""

from __future__ import annotations

from types import SimpleNamespace

from l01_core.settings import Settings
from l05_service.gateway_addresses import (
    resolve_admin_address,
    resolve_all_addresses,
    resolve_internal_address,
    resolve_public_address,
)


def _row(**overrides) -> SimpleNamespace:
    values = {
        "gateway_admin_url": "",
        "gateway_base_url": "",
        "gateway_internal_url": "",
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def _deployment(**overrides) -> Settings:
    values = {
        "admin_addr": "127.0.0.1:15000",
        "admin_url": "",
        "data_plane_base_url": "",
    }
    values.update(overrides)
    return Settings(_env_file=None, **values)


def _contract(**overrides) -> SimpleNamespace:
    values = {"default_port": 3600, "scheme": "http"}
    values.update(overrides)
    return SimpleNamespace(**values)


def test_explicit_setting_wins_over_deployment_and_bind():
    resolved = resolve_admin_address(
        _row(gateway_admin_url="https://ops.example/gateway"),
        _deployment(admin_url="http://deploy:15000", admin_addr="0.0.0.0:15000"),
    )

    assert resolved.effective == "https://ops.example/gateway"
    assert resolved.source == "setting"


def test_deployment_admin_url_is_used_when_the_setting_is_empty():
    resolved = resolve_admin_address(
        _row(),
        _deployment(admin_addr="0.0.0.0:15000", admin_url="http://gateway:15000/"),
    )

    assert resolved.effective == "http://gateway:15000"
    assert resolved.source == "deployment"


def test_specific_bind_address_is_dialable_when_no_setting_or_deployment_url():
    resolved = resolve_admin_address(
        _row(),
        _deployment(admin_addr="127.0.0.1:15000"),
    )

    assert resolved.effective == "http://127.0.0.1:15000"
    assert resolved.source == "bind"


def test_ipv6_specific_bind_is_wrapped_for_dialing():
    resolved = resolve_admin_address(_row(), _deployment(admin_addr="[::1]:15001"))

    assert resolved.effective == "http://[::1]:15001"
    assert resolved.source == "bind"


def test_wildcard_ipv4_bind_is_never_a_dial_target():
    resolved = resolve_admin_address(_row(), _deployment(admin_addr="0.0.0.0:15000"))

    assert resolved.effective == "http://127.0.0.1:15000"
    assert resolved.source == "local"


def test_wildcard_ipv6_bind_is_never_a_dial_target():
    resolved = resolve_admin_address(_row(), _deployment(admin_addr="[::]:15000"))

    assert resolved.effective == "http://127.0.0.1:15000"
    assert resolved.source == "local"


def test_off_bind_without_an_address_is_disabled_not_local():
    resolved = resolve_admin_address(_row(), _deployment(admin_addr="off"))

    assert resolved.effective == ""
    assert resolved.source == "disabled"


def test_empty_deployment_falls_back_to_the_local_management_address():
    resolved = resolve_admin_address(_row(), _deployment(admin_addr=""))

    assert resolved.effective == "http://127.0.0.1:15000"
    assert resolved.source == "local"


def test_the_public_access_address_never_backs_the_management_address():
    resolved = resolve_admin_address(
        _row(gateway_base_url="https://public.example"),
        _deployment(admin_addr="off"),
    )

    assert resolved.effective == ""
    assert resolved.source == "disabled"


def test_explicit_setting_wins_even_when_the_deployment_turns_probing_off():
    resolved = resolve_admin_address(
        _row(gateway_admin_url="http://ops.example/prefix"),
        _deployment(admin_addr="off"),
    )

    assert resolved.effective == "http://ops.example/prefix"
    assert resolved.source == "setting"


def test_internal_setting_wins_and_keeps_its_path_prefix():
    resolved = resolve_internal_address(
        _row(gateway_internal_url="http://gateway.lan:3600/gw/"),
        _deployment(data_plane_base_url="http://deploy:3600"),
        _contract(default_port=4000),
    )

    assert resolved.effective == "http://gateway.lan:3600/gw"
    assert resolved.source == "setting"


def test_empty_internal_setting_falls_back_to_the_public_access_address():
    resolved = resolve_internal_address(
        _row(gateway_base_url="https://api.example.com/"),
        _deployment(data_plane_base_url="http://deploy:3600"),
        _contract(default_port=4000),
    )

    assert resolved.effective == "https://api.example.com"
    assert resolved.source == "public"


def test_empty_public_setting_falls_back_to_the_deployment_data_plane():
    resolved = resolve_internal_address(
        _row(),
        _deployment(data_plane_base_url="gateway.data-plane:3600/"),
        _contract(default_port=4000),
    )

    assert resolved.effective == "http://gateway.data-plane:3600"
    assert resolved.source == "deployment"


def test_local_adapter_port_is_the_last_resort():
    resolved = resolve_internal_address(
        _row(),
        _deployment(data_plane_base_url=""),
        _contract(default_port=3600, scheme="http"),
    )

    assert resolved.effective == "http://127.0.0.1:3600"
    assert resolved.source == "local"


def test_local_adapter_fallback_keeps_the_contract_scheme():
    resolved = resolve_internal_address(
        _row(), _deployment(data_plane_base_url=""), _contract(default_port=3601, scheme="https")
    )

    assert resolved.effective == "https://127.0.0.1:3601"
    assert resolved.source == "local"


def test_no_adapter_port_means_no_internal_url_at_all():
    resolved = resolve_internal_address(
        _row(), _deployment(data_plane_base_url=""), _contract(default_port=0)
    )

    assert resolved.effective == ""
    assert resolved.source == "unavailable"


# --- W10 票 03：公开接入地址与三项地址快照 ---------------------------------


def test_public_setting_is_normalized_and_sourced_from_the_setting():
    resolved = resolve_public_address(_row(gateway_base_url="https://api.example.com/gw/"))

    assert resolved.key == "gateway_base_url"
    assert resolved.setting == "https://api.example.com/gw/"
    assert resolved.effective == "https://api.example.com/gw"
    assert resolved.source == "setting"


def test_empty_public_setting_is_left_to_the_browser():
    """服务端不根据请求 host 猜测公开地址：生效值保持空，来源交给前端。"""
    resolved = resolve_public_address(_row())

    assert resolved.effective == ""
    assert resolved.source == "browser"


def test_all_addresses_are_returned_in_operator_reading_order():
    resolved = resolve_all_addresses(
        _row(
            gateway_base_url="https://api.example.com/gw/",
            gateway_admin_url="",
            gateway_internal_url="",
        ),
        _deployment(admin_addr="off", data_plane_base_url="http://deploy:3600"),
        _contract(default_port=3600),
    )

    assert [item.key for item in resolved] == [
        "gateway_base_url",
        "gateway_internal_url",
        "gateway_admin_url",
    ]
    assert [item.source for item in resolved] == ["setting", "public", "disabled"]
    assert resolved[1].effective == "https://api.example.com/gw"
    # 管理接口即使公开地址有值也不会回退到公开地址。
    assert resolved[2].effective == ""


def test_operator_snapshot_hides_a_concrete_management_bind_address():
    resolved = resolve_all_addresses(
        _row(),
        _deployment(admin_addr="10.1.2.3:15999"),
        _contract(default_port=3600),
    )

    admin = resolved[2]
    assert admin.source == "bind"
    # 绑定地址是部署事实：可以告知“用了部署绑定”，但不返回监听地址。
    assert admin.effective == ""
    assert "10.1.2.3" not in repr(resolved)
    assert "15999" not in repr(resolved)


def test_normalize_base_stays_in_step_with_the_adapter_dial_base():
    """系统层与适配器层各留一份基址归一化；两份必须保持同形。"""
    from l03_adapters.agentgateway.adapter import _dial_base
    from l05_service.gateway_addresses import _normalize_base

    for raw in (
        "",
        "   ",
        "gateway:15000",
        "  gateway:15000  ",
        "http://gateway:15000/",
        "https://gw.example.com/base//",
    ):
        assert _normalize_base(raw) == _dial_base(raw), raw
