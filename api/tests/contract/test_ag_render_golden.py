"""Golden contract: the rendered AG 1.7 config is byte-stable and reviewable.

The fixture is the review artifact: whenever the renderer changes, the diff of
this file is the contract change. It is validated by the real AG binary in
tests/integration/test_ag_validate.py.
"""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import pytest

from l02_domain.ir import (
    AccessLogSpec,
    BodyRule,
    ClientKeySpec,
    CorsPolicySpec,
    GatewayIR,
    GuardSpec,
    HeaderRule,
    HealthPolicySpec,
    LimitsSpec,
    McpPolicySpec,
    McpSpec,
    McpTargetSpec,
    PoliciesSpec,
    PromptCachingSpec,
    PromptGuardSpec,
    PromptInjectionSpec,
    PublicModelSpec,
    RegexRuleSpec,
    RetryPolicySpec,
    RewriteCondition,
    TargetSpec,
    TimeoutPolicySpec,
    TransformsSpec,
    UpstreamModelSpec,
    UpstreamSpec,
)
from l03_adapters.agentgateway.render import render_artifact

FIXTURE = Path(__file__).parent / "fixtures" / "ag_1_7_full_config.yaml"
#: 票 217：全局级响应体直通不能和条件行同块（AG 1.8 的 untagged enum），所以独立
#: 一份金样钉住 llm.policies.transformations.response.body 与响应头规则共存的字节形状。
RESPONSE_RAW_FIXTURE = Path(__file__).parent / "fixtures" / "ag_1_8_global_response_body_raw.yaml"
RESPONSE_BODY_RAW_EXPRESSION = (
    'toJson(json(response.body).with(b, b.merge({"x-slipstream": "raw-applied"})))'
)
#: 票 214：注入开态的黄金夹具（关态就是上面的既有夹具：ir 不带注入）。
INJECTION_ON_FIXTURE = Path(__file__).parent / "fixtures" / "ag_1_8_prompt_injection_on.yaml"


def golden_ir() -> GatewayIR:
    return GatewayIR(
        revision="rev_golden",
        upstreams=(
            UpstreamSpec(
                id="ups_a",
                base_url="https://api.example.com/v1",
                api_style="openai_chat",
                key_file="keys/ups_a.key",
                transforms=TransformsSpec(
                    request_headers=(HeaderRule(op="update", name="x-trace", value="slipstream"),),
                    request_body=(BodyRule(op="update", path="temperature", value="0.2"),),
                    response_headers=(HeaderRule(op="delete", name="x-internal-debug"),),
                ),
                extra_headers=(("x-team", "slipstream"),),
            ),
            UpstreamSpec(
                id="ups_b",
                base_url="https://api.anthropic.com/v1",
                api_style="anthropic_messages",
                key_file="keys/ups_b.key",
                # 票 211（ADR-067）：请求体直通是段级二选一的第一个用例——黄金夹具
                # 钉住直通文本原样挂到 requestTransformation.body 的字节形状。
                transforms=TransformsSpec(
                    request_body_raw=(
                        'toJson(json(request.body).with(b, b.merge({"temperature": 0.0})))'
                    )
                ),
            ),
        ),
        models=(
            UpstreamModelSpec(
                id="umdl_a",
                upstream_id="ups_a",
                upstream_model_name="glm-5.3",
                model_type="chat",
                guardrails=PromptGuardSpec(
                    request=(
                        GuardSpec(
                            action="mask",
                            rules=(RegexRuleSpec(pattern="secret-[0-9]+"),),
                            scope=("messages",),
                        ),
                    )
                ),
                prompt_caching=PromptCachingSpec(cache_system=True, min_tokens=1024),
            ),
            UpstreamModelSpec(
                id="umdl_b",
                upstream_id="ups_b",
                upstream_model_name="claude-sonnet-4-5",
                model_type="chat",
            ),
        ),
        public_models=(
            PublicModelSpec(
                name="flagship",
                targets=(
                    TargetSpec(id="mt_a", upstream_model_id="umdl_a", priority=10),
                    TargetSpec(id="mt_b", upstream_model_id="umdl_b", priority=0),
                ),
            ),
            PublicModelSpec(
                name="test-model",
                routing_mode="weighted",
                targets=(
                    TargetSpec(id="mt_w1", upstream_model_id="umdl_a", priority=0, weight=3),
                    TargetSpec(id="mt_w2", upstream_model_id="umdl_b", priority=0, weight=1),
                ),
            ),
            PublicModelSpec(
                name="route-by-header",
                routing_mode="conditional",
                targets=(
                    TargetSpec(
                        id="mt_c1",
                        upstream_model_id="umdl_a",
                        priority=0,
                        when='request.headers["x-route"] == "a"',
                    ),
                    TargetSpec(id="mt_c2", upstream_model_id="umdl_b", priority=0),
                ),
            ),
        ),
        api_keys=(
            ClientKeySpec(
                id="key_a",
                key_hash="sha256:" + "a" * 64,
                user_id="usr_a",
                key_suffix="abcd",
            ),
        ),
        limits=LimitsSpec(requests_per_minute=120, tokens_per_minute=200000),
        policies=PoliciesSpec(
            data_plane_cors=CorsPolicySpec(
                allow_origins=("https://app.example.com",),
                allow_credentials=True,
                allow_methods=("POST", "OPTIONS"),
                allow_headers=("authorization", "content-type"),
                expose_headers=("x-request-id",),
                max_age=600,
            ),
            global_transformations=TransformsSpec(
                request_headers=(
                    HeaderRule(
                        op="update",
                        name="x-tenant",
                        value="golden",
                        conditions=(RewriteCondition(field="x-mode", mode="full", value="golden"),),
                    ),
                ),
            ),
            guardrails=PromptGuardSpec(
                request=(
                    GuardSpec(
                        action="mask",
                        rules=(RegexRuleSpec(pattern="secret-[0-9]+"),),
                        scope=("messages",),
                    ),
                ),
            ),
            timeout=TimeoutPolicySpec(request_timeout="60s", backend_request_timeout="30s"),
            # ADR-024 M2: retry is a route-level policy; 4xx codes require the
            # paired health expression + eviction (E16/E17 4xx triple).
            retry=RetryPolicySpec(
                attempts=2,
                codes=("429", "500", "502", "503"),
                backoff="100ms",
            ),
            health=HealthPolicySpec(
                unhealthy_expression="response.code >= 400",
                consecutive_failures=1,
            ),
            # ADR-021 full mode: the golden fixture pins the payload-logging
            # blocks so --validate-only keeps accepting them across upgrades.
            access_log=AccessLogSpec(database_url="ag-data.db", llm="full"),
        ),
        mcp=McpSpec(
            supported=True,
            targets=(
                McpTargetSpec(
                    name="files",
                    transport="sse",
                    host="https://mcp.example.com",
                ),
            ),
            policies=McpPolicySpec(
                cors=CorsPolicySpec(allow_origins=("https://app.example.com",)),
            ),
        ),
    )


def response_raw_golden_ir() -> GatewayIR:
    """票 217：全局响应体直通与同相位响应头规则共存的最小金样 IR。"""
    return GatewayIR(
        revision="rev_golden_response_raw",
        upstreams=(
            UpstreamSpec(
                id="ups_a",
                base_url="https://api.example.com/v1",
                api_style="openai_chat",
                key_file="keys/ups_a.key",
            ),
        ),
        models=(
            UpstreamModelSpec(
                id="umdl_a",
                upstream_id="ups_a",
                upstream_model_name="glm-5.3",
                model_type="chat",
            ),
        ),
        public_models=(
            PublicModelSpec(
                name="flagship",
                targets=(TargetSpec(id="mt_a", upstream_model_id="umdl_a", priority=0),),
            ),
        ),
        api_keys=(),
        policies=PoliciesSpec(
            global_transformations=TransformsSpec(
                response_headers=(HeaderRule(op="update", name="x-slipstream-raw", value="on"),),
                response_body_raw=RESPONSE_BODY_RAW_EXPRESSION,
            ),
        ),
    )


def _render_golden(ir: GatewayIR, monkeypatch) -> str:
    from l01_core.settings import reset_settings_cache
    from l03_adapters.agentgateway import telemetry

    # The config.session.key is derived from the deployment secret (ticket 56),
    # so pin it: the golden bytes must not depend on test execution order.
    monkeypatch.setenv("SLIPSTREAM_SECRET_KEY", "golden-secret")
    reset_settings_cache()
    telemetry.set_export_enabled(True)
    try:
        return render_artifact(ir, llm_port=3600).content
    finally:
        telemetry.set_export_enabled(False)
        reset_settings_cache()


def test_rendered_config_matches_the_golden_fixture(monkeypatch):
    content = _render_golden(golden_ir(), monkeypatch)
    assert FIXTURE.exists(), f"missing golden fixture: {FIXTURE}"
    assert content == FIXTURE.read_text(encoding="utf-8")


def test_global_response_body_raw_matches_the_golden_fixture(monkeypatch):
    """票 217：全局响应体直通 + 响应头规则同块的渲染形状按黄金夹具钉住。"""
    content = _render_golden(response_raw_golden_ir(), monkeypatch)
    assert RESPONSE_RAW_FIXTURE.exists(), f"missing golden fixture: {RESPONSE_RAW_FIXTURE}"
    assert content == RESPONSE_RAW_FIXTURE.read_text(encoding="utf-8")
    assert content.count("transformations:") >= 1
    for key in ("response:", "set:", "x-slipstream-raw", "body:"):
        assert key in content, key


def test_golden_contract_has_the_ag_1_7_sections():
    content = FIXTURE.read_text(encoding="utf-8")
    for key in (
        "gateways:",
        "default:",
        "port: 3600",
        "llm:",
        "gateways: default",
        "providers:",
        "models:",
        "virtualModels:",
        "policies:",
        "tls:",
        "hostname:",
        "health:",
        "unhealthyExpression:",
        "eviction:",
        "consecutiveFailures: 1",
        "retry:",
        "attempts: 2",
        "apiKey:",
        "localRateLimit:",
        "timeout:",
        "guardrails:",
        "transformations:",
        "mcp:",
        "targets:",
        "logging:",
        "frontendPolicies:",
        "accessLog:",
        "tracing:",
        'host: "127.0.0.1:4318"',
        "path: /v1/traces",
        'randomSampling: "true"',
        "visibility: internal",
        "priority: 0",
        "weight: 3",
        "when:",
    ):
        assert key in content, key


def prompt_injection_on_ir() -> GatewayIR:
    """票 214 开态 IR：注入开（full 挡）。

    请求体改写与注入共用模型级唯一的请求体挂载键（保存期互斥由编解码层拒），
    所以开态 IR 里移除两条上游的请求体改写，只保留头改写；这同时钉住渲染合并点
    「上游没有请求体改写规则时也要生成注入块」这一支。
    """
    base = golden_ir()
    ups_a = replace(
        base.upstreams[0],
        transforms=TransformsSpec(
            request_headers=(HeaderRule(op="update", name="x-trace", value="slipstream"),),
            response_headers=(HeaderRule(op="delete", name="x-internal-debug"),),
        ),
    )
    ups_b = replace(base.upstreams[1], transforms=None)
    return replace(
        base,
        upstreams=(ups_a, ups_b),
        policies=replace(base.policies, prompt_injection=PromptInjectionSpec(gear="full")),
    )


def _render_for_golden(ir: GatewayIR, monkeypatch) -> str:
    from l01_core.settings import reset_settings_cache
    from l03_adapters.agentgateway import telemetry

    monkeypatch.setenv("SLIPSTREAM_SECRET_KEY", "golden-secret")
    reset_settings_cache()
    telemetry.set_export_enabled(True)
    try:
        return render_artifact(ir, llm_port=3600).content
    finally:
        telemetry.set_export_enabled(False)
        reset_settings_cache()


def test_prompt_injection_off_renders_no_injection_block(monkeypatch):
    """关态（off，默认挡）：渲染产物不带注入块——字节级黄金夹具的关态。"""
    from l03_adapters.agentgateway.injection import (
        PROMPT_INJECTION_MARKER,
        injection_body_expression,
        prompt_injection_preset,
    )

    content = _render_for_golden(golden_ir(), monkeypatch)
    assert content == FIXTURE.read_text(encoding="utf-8")
    assert PROMPT_INJECTION_MARKER not in content
    assert injection_body_expression(prompt_injection_preset("lite")) not in content


def _fixture_injection_expressions(content: str) -> list[str]:
    """从黄金夹具里取每个模型条目 requestTransformation.body 的表达式原文（反转义）。

    渲染器把长表达式输出成单行带引号标量（``\\`` → ``\\\\``、``"`` → ``\\"``），
    这里按同一套转义还原成 CEL 原文，供逐字节比对。
    """
    out: list[str] = []
    for line in content.splitlines():
        stripped = line.strip()
        if stripped.startswith('body: "') and "/v1/chat/completions" in stripped:
            escaped = stripped[len('body: "') : -1]
            out.append(escaped.replace("\\\\", "\x00").replace('\\"', '"').replace("\x00", "\\"))
    return out


def test_prompt_injection_on_render_matches_the_golden_fixture(monkeypatch):
    """会失败的检查（二）落点：开态黄金夹具钉住注入表达式的字节形状。

    夹具里的表达式用 ``m.merge({"content": ...})`` 只替换带标记那条 system 的
    内容字段——带工具调用的请求注入后工具结构完整；改回整条重建消息对象则字节
    比对红。端点限定与字符串类型判据同夹具钉住（另两条会失败的检查）。
    """
    from l03_adapters.agentgateway.injection import (
        injection_body_expression,
        prompt_injection_preset,
    )

    content = _render_for_golden(prompt_injection_on_ir(), monkeypatch)
    assert INJECTION_ON_FIXTURE.exists(), f"missing golden fixture: {INJECTION_ON_FIXTURE}"
    assert content == INJECTION_ON_FIXTURE.read_text(encoding="utf-8")
    # 字节比对已覆盖；再把夹具里的表达式还原成 CEL 原文逐字节核对，评审与
    # 负向自证可直接定位三处护栏（端点限定 / 先判字符串 / 只换 content 字段）。
    expressions = _fixture_injection_expressions(content)
    assert len(expressions) == 2  # 两个模型条目都生成注入块
    expected = injection_body_expression(prompt_injection_preset("full"))
    for expression in expressions:
        assert expression == expected
    assert content.count("requestTransformation:") == 2  # 两个模型条目都生成注入块


def test_prompt_injection_override_replaces_the_preset_in_every_rendered_model(monkeypatch):
    """票 215：当前档有自定义覆盖时，渲染产物用覆盖全文而不是预设原文。"""
    from l03_adapters.agentgateway.injection import (
        PROMPT_INJECTION_MARKER,
        injection_body_expression,
        prompt_injection_preset,
    )

    override = PROMPT_INJECTION_MARKER + "\n自定义覆盖：只回答与订单相关的问题。"
    base = prompt_injection_on_ir()
    policies = replace(
        base.policies,
        prompt_injection=PromptInjectionSpec(gear="full", override=override),
    )
    content = _render_for_golden(replace(base, policies=policies), monkeypatch)
    expressions = _fixture_injection_expressions(content)
    assert len(expressions) == 2
    expected = injection_body_expression(override)
    for expression in expressions:
        assert expression == expected
    assert injection_body_expression(prompt_injection_preset("full")) not in content


def test_prompt_injection_gear_off_never_renders_injection_or_comment(monkeypatch):
    """票 214 / 215：gear=off 的 IR（默认挡或带残留覆盖）不渲染注入块，也不写注入注释。"""
    from l03_adapters.agentgateway.injection import (
        PROMPT_INJECTION_MARKER,
        injection_body_expression,
        prompt_injection_preset,
    )

    override = PROMPT_INJECTION_MARKER + "\n自定义覆盖：off 挡也不应渲染。"
    for spec in (
        PromptInjectionSpec(),
        PromptInjectionSpec(gear="off", override=override),
    ):
        base = golden_ir()
        policies = replace(base.policies, prompt_injection=spec)
        content = _render_for_golden(replace(base, policies=policies), monkeypatch)
        assert content == FIXTURE.read_text(encoding="utf-8")
        assert PROMPT_INJECTION_MARKER not in content
        assert injection_body_expression(prompt_injection_preset("lite")) not in content
        assert "prompt injection:" not in content


def test_prompt_injection_and_body_rewrite_cannot_render_together():
    """渲染层兜底（保存期互斥由编解码层拒）：直建 IR 同时带请求体改写与注入即拒绝。"""
    conflicting = golden_ir()
    policies = replace(conflicting.policies, prompt_injection=PromptInjectionSpec(gear="full"))
    conflicting = replace(conflicting, policies=policies)
    with pytest.raises(ValueError) as excinfo:
        render_artifact(conflicting, llm_port=3600)
    assert "请先移除其一" in str(excinfo.value)
