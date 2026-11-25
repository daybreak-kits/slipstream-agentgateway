"""W10 ticket 37: the 部署 (deployment) settings section.

All six knobs keep the historical SLIPSTREAM_AG_* names; native defaults stay
loopback-only so a bare install never listens on a LAN interface.
"""

from __future__ import annotations

import pytest

from l01_core.settings import get_settings, reset_settings_cache

DEPLOYMENT_VARS = (
    "SLIPSTREAM_AG_TRACE_HOST",
    "SLIPSTREAM_AG_TRACE_BIND",
    "SLIPSTREAM_AG_TRACE_TOKEN",
    "SLIPSTREAM_AG_ADMIN_ADDR",
    "SLIPSTREAM_AG_STATS_ADDR",
    "SLIPSTREAM_AG_READINESS_ADDR",
)


@pytest.fixture(autouse=True)
def _clean_deployment_env(monkeypatch):
    for name in DEPLOYMENT_VARS:
        monkeypatch.delenv(name, raising=False)
    reset_settings_cache()
    yield
    reset_settings_cache()


def test_deployment_defaults_are_loopback_only():
    settings = get_settings()
    assert settings.trace_host == "http://127.0.0.1:4318"
    assert settings.trace_bind == "127.0.0.1"
    assert settings.trace_token == ""
    assert settings.admin_addr == "127.0.0.1:15000"
    assert settings.stats_addr == "127.0.0.1:15020"
    assert settings.readiness_addr == "127.0.0.1:15021"


def test_deployment_env_names_follow_the_ag_namespace(monkeypatch):
    monkeypatch.setenv("SLIPSTREAM_AG_TRACE_HOST", "http://app:4318")
    monkeypatch.setenv("SLIPSTREAM_AG_TRACE_BIND", "0.0.0.0")
    monkeypatch.setenv("SLIPSTREAM_AG_TRACE_TOKEN", "shared-secret")
    monkeypatch.setenv("SLIPSTREAM_AG_ADMIN_ADDR", "0.0.0.0:15000")
    monkeypatch.setenv("SLIPSTREAM_AG_STATS_ADDR", "off")
    monkeypatch.setenv("SLIPSTREAM_AG_READINESS_ADDR", "off")
    reset_settings_cache()

    settings = get_settings()
    assert settings.trace_host == "http://app:4318"
    assert settings.trace_bind == "0.0.0.0"
    assert settings.trace_token == "shared-secret"
    assert settings.admin_addr == "0.0.0.0:15000"
    assert settings.stats_addr == "off"
    assert settings.readiness_addr == "off"
