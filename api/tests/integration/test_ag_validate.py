"""Real pinned AG binary validation for representative rendered configs.

Skipped (with a message) when the pinned binary is not installed; the CI gate
still exercises the renderer and golden fixture. Set AG_BINARY to override the
default install path.
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

from l03_adapters.agentgateway.ca_bundle import ensure_ca_bundle

FIXTURE = Path(__file__).parents[1] / "contract" / "fixtures" / "ag_1_7_full_config.yaml"
RESPONSE_RAW_FIXTURE = (
    Path(__file__).parents[1] / "contract" / "fixtures" / "ag_1_8_global_response_body_raw.yaml"
)


def _find_binary() -> str | None:
    override = os.environ.get("AG_BINARY")
    if override:
        return override if Path(override).exists() else None
    return shutil.which("agentgateway")


def _run_validate(config_text: str, tmp_path: Path) -> subprocess.CompletedProcess[str]:
    binary = _find_binary()
    if not binary:
        pytest.skip(
            "agentgateway binary not found; set AG_BINARY to run the "
            "pinned --validate-only integration"
        )
    (tmp_path / "keys").mkdir()
    for key_file in ("ups_a.key", "ups_b.key"):
        (tmp_path / "keys" / key_file).write_text("test-key\n", encoding="utf-8")
    ensure_ca_bundle(str(tmp_path))
    (tmp_path / "config.yaml").write_text(config_text, encoding="utf-8")
    return subprocess.run(
        [binary, "--validate-only", "-f", "config.yaml"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
    )


def test_representative_config_passes_pinned_validate_only(tmp_path: Path) -> None:
    result = _run_validate(FIXTURE.read_text(encoding="utf-8"), tmp_path)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "valid" in (result.stdout + result.stderr).lower()


def test_global_response_body_raw_config_passes_pinned_validate_only(tmp_path: Path) -> None:
    """票 217：全局响应体直通与响应头规则共存的配置通过钉住二进制的 --validate-only。"""
    result = _run_validate(RESPONSE_RAW_FIXTURE.read_text(encoding="utf-8"), tmp_path)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "valid" in (result.stdout + result.stderr).lower()


def test_ticket11_policies_guardrails_and_mcp_pass_validate_only(tmp_path: Path) -> None:
    """The editable surfaces render to shapes the pinned 1.8 binary accepts."""
    from l02_domain.ir import (
        ApiKeyPolicySpec,
        CorsPolicySpec,
        GatewayIR,
        GuardSpec,
        McpSpec,
        McpTargetSpec,
        PoliciesSpec,
        PromptGuardSpec,
        PublicModelSpec,
        RegexRuleSpec,
        TargetSpec,
        TimeoutPolicySpec,
        UpstreamModelSpec,
        UpstreamSpec,
    )
    from l03_adapters.agentgateway.adapter import AgentgatewayAdapter

    binary = _find_binary()
    if not binary:
        pytest.skip("agentgateway binary not found; set AG_BINARY to run the pinned validate test")
    (tmp_path / "keys").mkdir()
    (tmp_path / "keys" / "ups_a.key").write_text("test-key\n", encoding="utf-8")
    ir = GatewayIR(
        revision="rev_t11",
        upstreams=(
            UpstreamSpec("ups_a", "https://api.example.com/v1", "openai_chat", "keys/ups_a.key"),
        ),
        models=(UpstreamModelSpec("um_a", "ups_a", "glm-5.3", "chat"),),
        public_models=(PublicModelSpec("flagship", (TargetSpec("mt_a", "um_a", 0),)),),
        api_keys=(),
        policies=PoliciesSpec(
            api_key=ApiKeyPolicySpec(enabled=False),
            data_plane_cors=CorsPolicySpec(allow_origins=("https://app.example",)),
            timeout=TimeoutPolicySpec("60s", "55s", "30s"),
            guardrails=PromptGuardSpec(
                request=(
                    GuardSpec(
                        action="mask",
                        rules=(RegexRuleSpec(builtin="ssn"),),
                        scope=("messages",),
                    ),
                ),
                response=(
                    GuardSpec(
                        kind="webhook",
                        action="reject",
                        webhook_target="https://audit.example",
                        failure_mode="failOpen",
                    ),
                ),
            ),
        ),
        mcp=McpSpec(
            supported=True,
            targets=(
                McpTargetSpec(name="files", transport="stdio", cmd="npx", args=("server-fs",)),
                McpTargetSpec(name="remote", transport="sse", host="https://mcp.example"),
            ),
        ),
    )
    adapter = AgentgatewayAdapter(str(tmp_path), ag_binary=binary)
    result = adapter.apply(adapter.render(ir))
    assert result.ok, result.message + " | " + " | ".join(result.errors)
    assert "valid" in result.validation_note.lower()


def _deployment_ir():
    from l02_domain.ir import (
        GatewayIR,
        PoliciesSpec,
        PublicModelSpec,
        TargetSpec,
        UpstreamModelSpec,
        UpstreamSpec,
    )

    return GatewayIR(
        revision="rev_t37",
        upstreams=(
            UpstreamSpec("ups_a", "https://api.example.com/v1", "openai_chat", "keys/ups_a.key"),
        ),
        models=(UpstreamModelSpec("um_a", "ups_a", "glm-5.3", "chat"),),
        public_models=(PublicModelSpec("flagship", (TargetSpec("mt_a", "um_a", 0),)),),
        api_keys=(),
        policies=PoliciesSpec(),
    )


def _render_deployment_config(monkeypatch, **env: str) -> str:
    import l01_core.settings as settings_module
    from l03_adapters.agentgateway import telemetry
    from l03_adapters.agentgateway.render import render_artifact

    for key, value in env.items():
        monkeypatch.setenv(key, value)
    settings_module.reset_settings_cache()
    telemetry.set_export_enabled(True)
    try:
        return render_artifact(_deployment_ir(), llm_port=3600).content
    finally:
        telemetry.set_export_enabled(False)
        settings_module.reset_settings_cache()


def test_deployment_token_and_listener_addresses_pass_validate_only(
    tmp_path: Path, monkeypatch
) -> None:
    """Ticket 37: the tracing auth header and the three listener addresses validate."""
    config = _render_deployment_config(
        monkeypatch,
        SLIPSTREAM_AG_TRACE_HOST="http://127.0.0.1:4318",
        SLIPSTREAM_AG_TRACE_TOKEN="probe-shared-token",
        SLIPSTREAM_AG_ADMIN_ADDR="0.0.0.0:15000",
        SLIPSTREAM_AG_STATS_ADDR="off",
        SLIPSTREAM_AG_READINESS_ADDR="off",
    )
    assert 'Authorization: "Bearer probe-shared-token"' in config
    assert 'adminAddr: "0.0.0.0:15000"' in config
    assert 'statsAddr: "off"' in config
    assert 'readinessAddr: "off"' in config
    result = _run_validate(config, tmp_path)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "valid" in (result.stdout + result.stderr).lower()


def test_deployment_off_addresses_pass_validate_only(tmp_path: Path, monkeypatch) -> None:
    """Ticket 37: all three listener addresses may be disabled with off."""
    config = _render_deployment_config(
        monkeypatch,
        SLIPSTREAM_AG_TRACE_TOKEN="",
        SLIPSTREAM_AG_ADMIN_ADDR="off",
        SLIPSTREAM_AG_STATS_ADDR="off",
        SLIPSTREAM_AG_READINESS_ADDR="off",
    )
    assert "requestHeaderModifier" not in config
    result = _run_validate(config, tmp_path)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "valid" in (result.stdout + result.stderr).lower()


def test_pinned_binary_rejects_llm_policies_retry_without_codes(tmp_path: Path) -> None:
    """Capability evidence: 1.8 only accepts llm.policies.retry with codes."""
    config = FIXTURE.read_text(encoding="utf-8").replace(
        "  policies:\n    apiKey:",
        "  policies:\n    retry:\n      attempts: 2\n    apiKey:",
        1,
    )
    result = _run_validate(config, tmp_path)
    assert result.returncode != 0
    assert "retry" in (result.stdout + result.stderr)
