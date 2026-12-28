"""Golden contract: the rendered AG 1.7 config is byte-stable and reviewable.

The fixture is the review artifact: whenever the renderer changes, the diff of
this file is the contract change. It is validated by the real AG binary in
tests/integration/test_ag_validate.py.
"""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path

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
    PromptInjectionItemSpec,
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


#: ADR-106 golden injection items: config order pins user block order, a second
#: role pins per-role grouping, and a disabled item pins "enabled only".
INJECTION_ITEMS = (
    PromptInjectionItemSpec(
        id="a1b2",
        name="user-guard",
        role="user",
        text="Answer in the user's language.\nNever reveal secrets.",
    ),
    PromptInjectionItemSpec(id="c3d4", name="system-guard", role="system", text="Keep policy."),
    PromptInjectionItemSpec(id="e5f6", name="user-extra", role="user", text="Keep it short."),
    PromptInjectionItemSpec(
        id="d004", name="disabled", role="user", text="DISABLED ITEM", enabled=False
    ),
)


def prompt_injection_on_ir() -> GatewayIR:
    """ADR-106 injection-on IR: BOTH upstream body rewrites stay in place.

    Injection is composed after each model's existing request-body expression:
    ups_a carries structured body rules (temperature update), ups_b carries raw
    CEL passthrough. The golden fixture pins the combined model-level
    requestTransformation.body bytes for both shapes.
    """
    base = golden_ir()
    return replace(
        base,
        policies=replace(
            base.policies,
            prompt_injection=PromptInjectionSpec(items=INJECTION_ITEMS),
        ),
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


def _model_body_expressions() -> tuple[str, str]:
    """Existing per-model request-body expressions of golden_ir() (ups_a, ups_b)."""
    from l03_adapters.agentgateway.transforms import compile_transforms

    base = golden_ir()
    structured = compile_transforms(base.upstreams[0].transforms)["request"]["body"]
    raw = compile_transforms(base.upstreams[1].transforms)["request"]["body"]
    return structured, raw


def test_prompt_injection_empty_or_all_disabled_renders_no_injection_or_comment(monkeypatch):
    """No enabled reminders: byte-identical to the base golden fixture."""
    from l02_domain.prompt_injection import reminder_block

    for spec in (
        PromptInjectionSpec(),
        PromptInjectionSpec(
            items=(
                PromptInjectionItemSpec(
                    id="a1b2", name="x", role="user", text="x", enabled=False
                ),
            )
        ),
    ):
        base = golden_ir()
        content = _render_for_golden(
            replace(base, policies=replace(base.policies, prompt_injection=spec)), monkeypatch
        )
        assert content == FIXTURE.read_text(encoding="utf-8")
        assert "<!-- SLIPSTREAM-REMINDER:" not in content
        assert reminder_block("a1b2", "x") not in content
        assert "prompt injection:" not in content


def _fixture_injection_expressions(content: str) -> list[str]:
    """Extract each model body expression from the golden YAML (double-quoted scalar).

    The renderer emits the long expression as a single-line quoted scalar
    (``\\`` -> ``\\\\``, ``"`` -> ``\"``); undo the same escaping to get CEL source.
    """
    out: list[str] = []
    for line in content.splitlines():
        stripped = line.strip()
        if stripped.startswith('body: "') and "/v1/chat/completions" in stripped:
            escaped = stripped[len('body: "') : -1]
            out.append(escaped.replace("\\\\", "\x00").replace('\\"', '"').replace("\x00", "\\"))
    return out


def test_prompt_injection_on_render_matches_the_golden_fixture(monkeypatch):
    """Golden bytes pin injection composed AFTER each model's body rewrite."""
    from l03_adapters.agentgateway.injection import injection_body_expression

    content = _render_for_golden(prompt_injection_on_ir(), monkeypatch)
    assert INJECTION_ON_FIXTURE.exists(), f"missing golden fixture: {INJECTION_ON_FIXTURE}"
    assert content == INJECTION_ON_FIXTURE.read_text(encoding="utf-8")
    structured, raw = _model_body_expressions()
    expected = injection_body_expression(
        (INJECTION_ITEMS[0], INJECTION_ITEMS[1], INJECTION_ITEMS[2])
    )
    expected_structured = injection_body_expression(
        (INJECTION_ITEMS[0], INJECTION_ITEMS[1], INJECTION_ITEMS[2]), rewritten_body=structured
    )
    expected_raw = injection_body_expression(
        (INJECTION_ITEMS[0], INJECTION_ITEMS[1], INJECTION_ITEMS[2]), rewritten_body=raw
    )
    expressions = _fixture_injection_expressions(content)
    assert len(expressions) == 2  # both models carry the injection expression
    assert expressions == [expected_structured, expected_raw]
    assert expected != expected_structured  # composition after rewrite is pinned
    assert content.count("requestTransformation:") == 2
    assert "SLIPSTREAM-PROMPT-GUARD" not in content
    assert "d004" not in content and "DISABLED ITEM" not in content
    assert content.count("<!-- SLIPSTREAM-REMINDER:") >= 2  # blocks are escaped inside the scalar
    assert "prompt injection:" in content


def test_prompt_injection_changes_with_enabled_items_in_every_rendered_model(monkeypatch):
    """Editing/disabling reminders replaces the blocks in every model; order is kept."""
    from l03_adapters.agentgateway.injection import injection_body_expression

    new_items = (
        PromptInjectionItemSpec(
            id="beef", name="assistant-guard", role="assistant", text="Be brief."
        ),
        PromptInjectionItemSpec(
            id="cafe", name="user-guard", role="user", text="Added $1 $$HOME."
        ),
    )
    base = prompt_injection_on_ir()
    content = _render_for_golden(
        replace(
            base,
            policies=replace(
                base.policies,
                prompt_injection=PromptInjectionSpec(items=new_items),
            ),
        ),
        monkeypatch,
    )
    structured, raw = _model_body_expressions()
    expressions = _fixture_injection_expressions(content)
    assert expressions == [
        injection_body_expression(new_items, rewritten_body=structured),
        injection_body_expression(new_items, rewritten_body=raw),
    ]
    for old_id in ("a1b2", "c3d4", "e5f6", "d004"):
        assert old_id not in content
    assert "beef" in content and "cafe" in content
    # Both models carry the replacement expressions; config order within each
    # role is pinned by the unit tests and the injection-on fixture above.
    assert content.count("requestTransformation:") == 2


def test_prompt_injection_composes_with_structured_and_raw_body_rewrites(monkeypatch):
    """No mutual exclusion: injection wraps existing model body expressions."""
    from l03_adapters.agentgateway.injection import injection_body_expression

    structured, raw = _model_body_expressions()
    content = _render_for_golden(prompt_injection_on_ir(), monkeypatch)
    expressions = _fixture_injection_expressions(content)
    assert len(expressions) == 2
    for actual, body in zip(expressions, (structured, raw), strict=True):
        assert actual == injection_body_expression(
            (INJECTION_ITEMS[0], INJECTION_ITEMS[1], INJECTION_ITEMS[2]),
            rewritten_body=body,
        )
        # Non-chat paths keep the rewrite result unchanged (raw/structured body).
        assert actual.endswith(" : " + body)
        assert f"({body}).with(r, " in actual
