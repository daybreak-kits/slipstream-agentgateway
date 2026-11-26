"""W10 ticket 37: render the deployment contract into config.yaml.

Three listen addresses live in the top-level config block; the tracing target
and its bearer header come from the deployment settings. The pinned binary is
what ultimately accepts these shapes (see the ticket receipt for the command).
"""

from __future__ import annotations

import hashlib

import pytest

from l01_core.settings import get_settings, reset_settings_cache
from l02_domain.ir import GatewayIR, PoliciesSpec
from l03_adapters.agentgateway import telemetry
from l03_adapters.agentgateway.render import render_config

DEPLOYMENT_VARS = (
    "SLIPSTREAM_AG_TRACE_HOST",
    "SLIPSTREAM_AG_TRACE_BIND",
    "SLIPSTREAM_AG_TRACE_TOKEN",
    "SLIPSTREAM_AG_ADMIN_ADDR",
    "SLIPSTREAM_AG_STATS_ADDR",
    "SLIPSTREAM_AG_READINESS_ADDR",
)


def _ir() -> GatewayIR:
    return GatewayIR(
        revision="rev_deploy",
        upstreams=(),
        models=(),
        public_models=(),
        api_keys=(),
        policies=PoliciesSpec(),
    )


@pytest.fixture(autouse=True)
def _clean_deployment_env(monkeypatch):
    for name in DEPLOYMENT_VARS:
        monkeypatch.delenv(name, raising=False)
    reset_settings_cache()
    telemetry.set_export_enabled(False)
    yield
    telemetry.set_export_enabled(False)
    reset_settings_cache()


def _expected_session_key() -> str:
    return hashlib.sha256(
        ("agentgateway-session:" + get_settings().secret_key).encode("utf-8")
    ).hexdigest()


def test_config_block_renders_the_three_default_listen_addresses():
    block = dict(render_config(_ir(), 3600)["config"])
    assert block.pop("session") == {"key": _expected_session_key()}
    assert block == {
        "adminAddr": "127.0.0.1:15000",
        "statsAddr": "127.0.0.1:15020",
        "readinessAddr": "127.0.0.1:15021",
    }


def test_config_block_passes_through_docker_values_and_off(monkeypatch):
    monkeypatch.setenv("SLIPSTREAM_AG_ADMIN_ADDR", "0.0.0.0:15000")
    monkeypatch.setenv("SLIPSTREAM_AG_STATS_ADDR", "off")
    monkeypatch.setenv("SLIPSTREAM_AG_READINESS_ADDR", "off")
    reset_settings_cache()

    block = dict(render_config(_ir(), 3600)["config"])
    assert block.pop("session") == {"key": _expected_session_key()}
    assert block == {
        "adminAddr": "0.0.0.0:15000",
        "statsAddr": "off",
        "readinessAddr": "off",
    }


def test_tracing_uses_the_configured_target_and_bearer_header(monkeypatch):
    monkeypatch.setenv("SLIPSTREAM_AG_TRACE_HOST", "http://app:4318")
    monkeypatch.setenv("SLIPSTREAM_AG_TRACE_TOKEN", "shared-secret")
    reset_settings_cache()
    telemetry.set_export_enabled(True)

    tracing = render_config(_ir(), 3600)["frontendPolicies"]["tracing"]
    assert tracing["host"] == "app:4318"
    assert tracing["protocol"] == "http"
    assert tracing["path"] == telemetry.TRACE_PATH
    assert tracing["randomSampling"] == "true"
    assert tracing["policies"]["requestHeaderModifier"]["set"] == {
        "Authorization": "Bearer shared-secret"
    }


def test_tracing_accepts_a_bare_host_port_target(monkeypatch):
    monkeypatch.setenv("SLIPSTREAM_AG_TRACE_HOST", "collector.internal:4318")
    reset_settings_cache()
    telemetry.set_export_enabled(True)

    assert render_config(_ir(), 3600)["frontendPolicies"]["tracing"]["host"] == (
        "collector.internal:4318"
    )


def test_tracing_has_no_auth_header_when_the_token_is_empty():
    telemetry.set_export_enabled(True)
    tracing = render_config(_ir(), 3600)["frontendPolicies"]["tracing"]
    assert "policies" not in tracing
