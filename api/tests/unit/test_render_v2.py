"""AG 1.7 renderer v2: array shapes, priority groups, policies, MCP, capability errors."""

from __future__ import annotations

import pytest

from l02_domain.ir import (
    ApiKeyPolicySpec,
    BodyRule,
    ClientKeySpec,
    CorsPolicySpec,
    GatewayIR,
    GuardSpec,
    HealthPolicySpec,
    LimitsSpec,
    McpPolicySpec,
    McpSpec,
    McpTargetSpec,
    ModelAliasSpec,
    PoliciesSpec,
    PromptCachingSpec,
    PromptGuardSpec,
    PublicModelSpec,
    RegexRuleSpec,
    RemoteRateLimitPolicySpec,
    RetryPolicySpec,
    TargetSpec,
    TimeoutPolicySpec,
    TransformsSpec,
    UpstreamModelSpec,
    UpstreamSpec,
)
from l02_domain.validation import validate_gateway_ir
from l03_adapters.agentgateway.adapter import AgentgatewayAdapter
from l03_adapters.agentgateway.render import render_config


def _ir(**kwargs) -> GatewayIR:
    base = dict(
        revision="r1",
        upstreams=(
            UpstreamSpec(
                id="ups_a",
                base_url="https://api.example.com/v1",
                api_style="openai_chat",
                key_file="keys/ups_a.key",
                extra_headers=(("x-team", "slip"),),
            ),
        ),
        models=(
            UpstreamModelSpec(
                id="m1", upstream_id="ups_a", upstream_model_name="glm-5.3", model_type="chat"
            ),
            UpstreamModelSpec(
                id="m2", upstream_id="ups_a", upstream_model_name="glm-4.6", model_type="chat"
            ),
        ),
        public_models=(
            PublicModelSpec(
                name="flagship",
                targets=(
                    TargetSpec(id="t1", upstream_model_id="m1", priority=10),
                    TargetSpec(id="t2", upstream_model_id="m2", priority=0),
                    TargetSpec(id="t3", upstream_model_id="m1", priority=10),
                ),
            ),
        ),
        api_keys=(ClientKeySpec(id="key_a", key_hash="sha256:" + "a" * 64, user_id="usr_a"),),
        limits=LimitsSpec(requests_per_minute=60, tokens_per_minute=5000),
    )
    base.update(kwargs)
    return GatewayIR(**base)


def test_providers_and_models_are_yaml_arrays_with_ag_names():
    cfg = render_config(_ir(), 3600)
    llm = cfg["llm"]
    # ADR-024 M2: the deprecated llm.port moves to the full-form gateway shape.
    assert cfg["gateways"] == {"default": {"port": 3600}}
    assert llm["gateways"] == "default"
    assert "port" not in llm
    assert isinstance(llm["providers"], list) and llm["providers"][0]["name"] == "ups_a"
    provider = llm["providers"][0]
    assert provider["provider"] == "openai"
    assert provider["params"] == {
        "baseUrl": "https://api.example.com/v1",
        "apiKey": {"file": "keys/ups_a.key"},
    }
    assert provider["defaults"]["requestHeaders"]["set"] == {"x-team": "slip"}
    assert "maxBufferSize" not in provider
    names = [m["name"] for m in llm["models"]]
    assert names == ["m1", "m2"]
    first = llm["models"][0]
    assert first["provider"] == {"reference": "ups_a"}
    assert first["visibility"] == "internal"
    assert first["params"] == {"model": "glm-5.3"}


def test_failover_priority_is_small_first_and_stable_in_group():
    cfg = render_config(_ir(), 3600)
    routing = cfg["llm"]["virtualModels"][0]["routing"]["failover"]
    assert routing["targets"] == [
        {"model": "m2", "priority": 0},
        {"model": "m1", "priority": 10},
        {"model": "m1", "priority": 10},
    ]


def test_weighted_keeps_ir_order_and_only_weight():
    ir = _ir(
        public_models=(
            PublicModelSpec(
                name="flagship",
                routing_mode="weighted",
                targets=(
                    TargetSpec(id="t1", upstream_model_id="m1", priority=0, weight=3),
                    TargetSpec(id="t2", upstream_model_id="m2", priority=0, weight=1),
                ),
            ),
        )
    )
    routing = render_config(ir, 3600)["llm"]["virtualModels"][0]["routing"]["weighted"]
    assert routing["targets"] == [{"model": "m1", "weight": 3}, {"model": "m2", "weight": 1}]
    assert all("priority" not in t for t in routing["targets"])


def test_conditional_keeps_order_and_omits_empty_last_when():
    ir = _ir(
        public_models=(
            PublicModelSpec(
                name="flagship",
                routing_mode="conditional",
                targets=(
                    TargetSpec(
                        id="t1",
                        upstream_model_id="m1",
                        priority=0,
                        when='request.model == "glm-5.3"',
                    ),
                    TargetSpec(id="t2", upstream_model_id="m2", priority=0),
                ),
            ),
        )
    )
    routing = render_config(ir, 3600)["llm"]["virtualModels"][0]["routing"]["conditional"]
    assert routing["targets"] == [
        {"model": "m1", "when": 'request.model == "glm-5.3"'},
        {"model": "m2"},
    ]


def test_validation_rejects_multiple_no_when_conditional_targets():
    """E20 收紧：无 when 兜底至多 1 条（AG: conditional fallback target must be
    last）——旧不变量「连续末段」比 AG 真实约束宽，多密钥兜底展开会被拒收。"""
    ir = _ir(
        public_models=(
            PublicModelSpec(
                name="flagship",
                routing_mode="conditional",
                targets=(
                    TargetSpec(
                        id="t1", upstream_model_id="m1", priority=0, when='request.model == "m"'
                    ),
                    TargetSpec(id="t2", upstream_model_id="m2", priority=1),
                    TargetSpec(id="t3", upstream_model_id="m1", priority=2),
                ),
            ),
        )
    )
    result = validate_gateway_ir(ir)
    assert not result.ok
    joined = " | ".join(result.errors)
    assert "至多 1 条" in joined
    assert "conditional fallback target must be last" in joined


def test_validation_rejects_no_when_conditional_target_not_last():
    """E20 T1-neg-tail：无 when 在前、when 在后——AG 硬校验兜底必须末位。"""
    ir = _ir(
        public_models=(
            PublicModelSpec(
                name="flagship",
                routing_mode="conditional",
                targets=(
                    TargetSpec(id="t1", upstream_model_id="m1", priority=0),
                    TargetSpec(id="t2", upstream_model_id="m2", priority=1, when="true"),
                ),
            ),
        )
    )
    result = validate_gateway_ir(ir)
    assert not result.ok
    joined = " | ".join(result.errors)
    assert "必须位于末位" in joined
    assert "conditional fallback target must be last" in joined


def test_conditional_single_no_when_last_target_is_still_valid():
    ir = _ir(
        public_models=(
            PublicModelSpec(
                name="flagship",
                routing_mode="conditional",
                targets=(
                    TargetSpec(
                        id="t1", upstream_model_id="m1", priority=0, when='request.model == "m"'
                    ),
                    TargetSpec(id="t2", upstream_model_id="m2", priority=1),
                ),
            ),
        )
    )
    result = validate_gateway_ir(ir)
    assert result.ok, result.errors


def test_validation_warns_conditional_with_multikey_upstream():
    """E20 T1-when2 形状：同谓词两条 #kN validate 合法但运行时首条独占
    （40:0）——不 422，warning 提示密钥平权失效；failover 不给该 warning。"""
    multikey = _ir(
        upstreams=(
            UpstreamSpec(
                id="ups_a#1",
                base_url="https://api.example.com/v1",
                api_style="openai_chat",
                key_file="keys/ups_a#1.key",
            ),
            UpstreamSpec(
                id="ups_a#2",
                base_url="https://api.example.com/v1",
                api_style="openai_chat",
                key_file="keys/ups_a#2.key",
            ),
        ),
        models=(
            UpstreamModelSpec(
                id="m1#k1", upstream_id="ups_a#1", upstream_model_name="glm-5.3", model_type="chat"
            ),
            UpstreamModelSpec(
                id="m1#k2", upstream_id="ups_a#2", upstream_model_name="glm-5.3", model_type="chat"
            ),
        ),
        public_models=(
            PublicModelSpec(
                name="flagship",
                routing_mode="conditional",
                targets=(
                    TargetSpec(
                        id="t1",
                        upstream_model_id="m1#k1",
                        priority=0,
                        when='request.headers["x-route"] == "a"',
                    ),
                    TargetSpec(id="t2", upstream_model_id="m1#k2", priority=1),
                ),
            ),
        ),
    )
    result = validate_gateway_ir(multikey)
    assert result.ok, result.errors
    assert any(
        "密钥平权不生效" in warning and "failover/weighted" in warning
        for warning in result.warnings
    ), result.warnings

    failover = _ir(
        upstreams=multikey.upstreams,
        models=multikey.models,
        public_models=(
            PublicModelSpec(
                name="flagship",
                routing_mode="failover",
                targets=(
                    TargetSpec(id="t1", upstream_model_id="m1#k1", priority=0),
                    TargetSpec(id="t2", upstream_model_id="m1#k2", priority=0),
                ),
            ),
        ),
    )
    failover_result = validate_gateway_ir(failover)
    assert failover_result.ok and failover_result.warnings == ()


def test_api_keys_are_hashed_with_strict_mode():
    cfg = render_config(_ir(), 3600)
    policy = cfg["llm"]["policies"]["apiKey"]
    assert policy["mode"] == "strict"
    assert policy["keys"] == [
        {
            "keyHash": "sha256:" + "a" * 64,
            "metadata": {"name": "key_a", "key_id": "key_a", "user_id": "usr_a"},
        }
    ]
    assert "key_a" not in cfg["llm"]["policies"]["apiKey"]["keys"][0]


def test_limits_render_as_rate_limit_array_with_fill_interval():
    entries = render_config(_ir(), 3600)["llm"]["policies"]["localRateLimit"]
    assert isinstance(entries, list)
    requests = [e for e in entries if e["type"] == "requests"]
    tokens = [e for e in entries if e["type"] == "tokens"]
    assert requests[0]["maxTokens"] == 60 and requests[0]["fillInterval"] == "1m"
    assert tokens[0]["maxTokens"] == 5000
    assert all(e["key"] == "apiKey.metadata.user_id" for e in entries)


def test_no_per_user_balance_bucket_is_rendered():
    cfg = render_config(_ir(limits=None), 3600)
    assert "localRateLimit" not in cfg["llm"]["policies"]


def test_guardrails_render_at_policy_and_model_scope():
    guard = PromptGuardSpec(
        streaming="Disabled",
        request=(
            GuardSpec(
                action="mask", rules=(RegexRuleSpec(pattern="secret-[0-9]+"),), scope=("messages",)
            ),
        ),
        response=(
            GuardSpec(
                action="reject",
                rules=(RegexRuleSpec(builtin="email"),),
                scope=("toolOutput",),
                rejection_status=451,
                rejection_body="blocked",
            ),
        ),
    )
    model_guard = PromptGuardSpec(
        request=(
            GuardSpec(action="audit", rules=(RegexRuleSpec(pattern="x"),), scope=("messages",)),
        )
    )
    ir = _ir(
        policies=PoliciesSpec(guardrails=guard),
        models=(
            UpstreamModelSpec(
                id="m1",
                upstream_id="ups_a",
                upstream_model_name="glm-5.3",
                model_type="chat",
                guardrails=model_guard,
            ),
            UpstreamModelSpec(
                id="m2", upstream_id="ups_a", upstream_model_name="glm-4.6", model_type="chat"
            ),
        ),
    )
    cfg = render_config(ir, 3600)
    assert cfg["llm"]["policies"]["guardrails"]["request"][0] == {
        "regex": {"action": "mask", "rules": [{"pattern": "secret-[0-9]+"}]},
        "scope": ["messages"],
    }
    assert cfg["llm"]["policies"]["guardrails"]["response"][0]["rejection"] == {
        "body": "blocked",
        "status": 451,
    }
    assert cfg["llm"]["models"][0]["guardrails"]["request"][0]["regex"]["action"] == "audit"


def test_timeout_cors_and_prompt_caching_render():
    ir = _ir(
        policies=PoliciesSpec(
            timeout=TimeoutPolicySpec(request_timeout="60s", backend_request_timeout="30s"),
            data_plane_cors=CorsPolicySpec(
                allow_origins=("https://app.example.com",),
                allow_credentials=True,
                allow_methods=("POST",),
                allow_headers=("authorization",),
                expose_headers=("x-request-id",),
                max_age=600,
            ),
        ),
        models=(
            UpstreamModelSpec(
                id="m1",
                upstream_id="ups_a",
                upstream_model_name="glm-5.3",
                model_type="chat",
                prompt_caching=PromptCachingSpec(
                    cache_system=True, cache_messages=True, min_tokens=1024
                ),
            ),
            UpstreamModelSpec(
                id="m2", upstream_id="ups_a", upstream_model_name="glm-4.6", model_type="chat"
            ),
        ),
    )
    cfg = render_config(ir, 3600)
    assert cfg["llm"]["policies"]["timeout"] == {
        "requestTimeout": "60s",
        "backendRequestTimeout": "30s",
    }
    assert cfg["llm"]["policies"]["cors"] == {
        "allowOrigins": ["https://app.example.com"],
        "allowCredentials": True,
        "allowMethods": ["POST"],
        "allowHeaders": ["authorization"],
        "exposeHeaders": ["x-request-id"],
        "maxAge": "600s",
    }
    assert cfg["llm"]["models"][0]["promptCaching"] == {
        "cacheSystem": True,
        "cacheMessages": True,
        "minTokens": 1024,
    }
    assert "promptCaching" not in cfg["llm"]["models"][1]


def test_mcp_targets_render_top_level_and_policies():
    ir = _ir(
        mcp=McpSpec(
            supported=True,
            targets=(McpTargetSpec(name="files", transport="sse", host="https://mcp.example.com"),),
            policies=McpPolicySpec(cors=CorsPolicySpec(allow_origins=("https://app.example.com",))),
        )
    )
    cfg = render_config(ir, 3600)
    assert cfg["mcp"]["targets"] == [{"name": "files", "sse": {"host": "https://mcp.example.com"}}]
    assert cfg["mcp"]["policies"]["cors"]["allowOrigins"] == ["https://app.example.com"]
    assert "mcp" not in cfg["llm"]


def test_mcp_without_declared_support_is_an_explicit_error_and_not_rendered():
    ir = _ir(
        mcp=McpSpec(
            targets=(McpTargetSpec(name="files", transport="sse", host="https://mcp.example.com"),)
        )
    )
    with pytest.raises(ValueError, match="MCP"):
        render_config(ir, 3600)


def test_global_transformations_can_carry_conditional_rows():
    from l02_domain.ir import HeaderRule, RewriteCondition

    spec = TransformsSpec(
        request_headers=(
            HeaderRule(
                op="update",
                name="x-a",
                value="1",
                conditions=(RewriteCondition(field="x-b", mode="full", value="on"),),
            ),
        )
    )
    cfg = render_config(_ir(policies=PoliciesSpec(global_transformations=spec)), 3600)
    transformations = cfg["llm"]["policies"]["transformations"]
    # AG 1.8 只认 condition 作为条件策略的门控键（predicate 被静默忽略，票 124 实测）。
    assert transformations["conditional"][0]["condition"] == 'request.headers["x-b"] == "on"'
    assert "response" not in transformations
    assert cfg["llm"]["models"][0]["responseHeaders"]["remove"] == ["server", "x-powered-by"]


@pytest.mark.parametrize(
    "policy_kwargs, message",
    [
        (
            {"remote_rate_limit": RemoteRateLimitPolicySpec(domain="limits.example.com")},
            "remoteRateLimit",
        ),
    ],
)
def test_unsupported_policy_fields_raise_instead_of_being_dropped(policy_kwargs, message):
    with pytest.raises(ValueError, match=message):
        render_config(_ir(policies=PoliciesSpec(**policy_kwargs)), 3600)


def test_route_retry_renders_as_top_level_route_policy():
    """ADR-024 M2: llm.policies rejects retry; it renders on internal/llm:request."""
    ir = _ir(
        policies=PoliciesSpec(
            retry=RetryPolicySpec(
                attempts=2, codes=("401", "429", "500", "502", "503"), backoff="200ms"
            )
        )
    )
    cfg = render_config(ir, 3600)
    assert "retry" not in cfg["llm"].get("policies", {})
    assert cfg["policies"] == [
        {
            "name": {"name": "gateway-retry", "namespace": "default"},
            "target": {"route": {"name": "llm:request", "namespace": "internal"}},
            "phase": "route",
            "policy": {
                "retry": {
                    "attempts": 2,
                    "codes": [401, 429, 500, 502, 503],
                    "backoff": "200ms",
                }
            },
        }
    ]


def test_retry_code_ranges_expand_to_ag_u16_codes():
    """E21: AG only accepts u16 codes; admin range tokens expand at render time."""
    ir = _ir(
        policies=PoliciesSpec(
            retry=RetryPolicySpec(attempts=2, codes=("429", "500-504"), backoff="200ms"),
            health=HealthPolicySpec(
                unhealthy_expression="response.code == 429 || response.code >= 500",
                consecutive_failures=1,
            ),
        )
    )
    cfg = render_config(ir, 3600)
    assert cfg["policies"][0]["policy"]["retry"]["codes"] == [429, 500, 501, 502, 503, 504]


def test_https_models_render_tls_hostname_and_policy_health():
    """E17: https upstreams need models[].tls.hostname; health marks ride per model."""
    ir = _ir(
        policies=PoliciesSpec(
            health=HealthPolicySpec(
                unhealthy_expression="response.code >= 400", consecutive_failures=1
            )
        )
    )
    cfg = render_config(ir, 3600)
    for model in cfg["llm"]["models"]:
        assert model["tls"] == {
            "hostname": "api.example.com",
            "root": "ca/certifi-ca.pem",
        }
        assert model["health"] == {
            "unhealthyExpression": "response.code >= 400",
            "eviction": {"consecutiveFailures": 1},
        }
    # http upstreams must not render a TLS block.
    http_ir = _ir(
        upstreams=(
            UpstreamSpec("ups_a", "http://api.example.com/v1", "openai_chat", "keys/ups_a.key"),
        )
    )
    assert "tls" not in render_config(http_ir, 3600)["llm"]["models"][0]


def test_e17_triple_retry_health_fragment_matches_the_pinned_evidence():
    """M3 pin: the hybrid fragment measured by E17-T3-s2 stays stable.

    Evidence: the E17-T3-s2 ag-lab probe config (removed with ops/; route-level
    retry codes 401/429/500/502/503, attempts 2, backoff 50ms) and
    E17-T3-s2.json.md (llm.models[].health expression + eviction=1), where the
    real NVIDIA 401 primary failed over to the backup on stream and non-stream.
    """
    ir = _ir(
        policies=PoliciesSpec(
            retry=RetryPolicySpec(
                attempts=2, codes=("401", "429", "500", "502", "503"), backoff="50ms"
            ),
            health=HealthPolicySpec(
                unhealthy_expression="response.code >= 400",
                consecutive_failures=1,
                duration="60s",
                restore_health=2,
            ),
        )
    )
    cfg = render_config(ir, 3600)
    policy = cfg["policies"][0]
    assert policy["target"] == {"route": {"name": "llm:request", "namespace": "internal"}}
    assert policy["phase"] == "route"
    assert policy["policy"]["retry"] == {
        "attempts": 2,
        "codes": [401, 429, 500, 502, 503],
        "backoff": "50ms",
    }
    assert "retry" not in cfg["llm"]["policies"]
    for model in cfg["llm"]["models"]:
        assert model["health"] == {
            "unhealthyExpression": "response.code >= 400",
            "eviction": {
                "consecutiveFailures": 1,
                "duration": "60s",
                "restoreHealth": 2,
            },
        }


def test_validation_requires_key_file_and_absolute_base_url():
    ir = _ir(upstreams=(UpstreamSpec("ups_a", "https://api.example.com/v1", "openai_chat", ""),))
    result = validate_gateway_ir(ir)
    assert not result.ok and any("key_file" in e for e in result.errors)
    bad = _ir(
        upstreams=(UpstreamSpec("ups_a", "api.example.com/v1", "openai_chat", "keys/ups_a.key"),)
    )
    result = validate_gateway_ir(bad)
    assert not result.ok and any("http(s) URL" in e for e in result.errors)


def test_validation_rejects_4xx_retry_without_health_pairing():
    ir = _ir(policies=PoliciesSpec(retry=RetryPolicySpec(attempts=2, codes=("401", "500"))))
    result = validate_gateway_ir(ir)
    assert not result.ok and any("4xx" in e and "health" in e for e in result.errors)
    ok = _ir(
        policies=PoliciesSpec(
            retry=RetryPolicySpec(attempts=2, codes=("401", "500")),
            health=HealthPolicySpec(
                unhealthy_expression="response.code >= 400", consecutive_failures=1
            ),
        )
    )
    assert validate_gateway_ir(ok).ok


def test_validation_rejects_health_expression_without_eviction():
    """E16/E17: expression-only health breaks eviction (the 4xx triple)."""
    ir = _ir(
        policies=PoliciesSpec(
            retry=RetryPolicySpec(attempts=2, codes=("500",)),
            health=HealthPolicySpec(unhealthy_expression="", consecutive_failures=0),
        )
    )
    result = validate_gateway_ir(ir)
    assert not result.ok
    assert any("unhealthyExpression" in e for e in result.errors)
    assert any("consecutiveFailures" in e for e in result.errors)


def test_validation_rejects_illegal_retry_bounds():
    """M3 bounds: attempts 1-10, non-empty 400-599 codes, humantime backoff."""
    empty_codes = _ir(policies=PoliciesSpec(retry=RetryPolicySpec(attempts=2, codes=())))
    result = validate_gateway_ir(empty_codes)
    assert not result.ok and any("codes" in error for error in result.errors)
    bad_attempts = _ir(policies=PoliciesSpec(retry=RetryPolicySpec(attempts=0, codes=("500",))))
    result = validate_gateway_ir(bad_attempts)
    assert not result.ok and any("attempts" in error for error in result.errors)
    bad_backoff = _ir(
        policies=PoliciesSpec(retry=RetryPolicySpec(attempts=2, codes=("500",), backoff="soon"))
    )
    result = validate_gateway_ir(bad_backoff)
    assert not result.ok and any("backoff" in error for error in result.errors)


def test_validation_accepts_retry_code_ranges_and_rejects_bad_tokens():
    good = _ir(
        policies=PoliciesSpec(
            retry=RetryPolicySpec(attempts=2, codes=("429", "500-504")),
            health=HealthPolicySpec(
                unhealthy_expression="response.code == 429 || response.code >= 500",
                consecutive_failures=1,
            ),
        )
    )
    assert validate_gateway_ir(good).ok
    for bad in (("399",), ("600",), ("504-500",), ("500-",), ("5xx",)):
        ir = _ir(policies=PoliciesSpec(retry=RetryPolicySpec(attempts=2, codes=bad)))
        result = validate_gateway_ir(ir)
        assert not result.ok, bad
        assert any("codes" in error for error in result.errors), (bad, result.errors)


def test_model_aliases_raise_instead_of_being_dropped():
    with pytest.raises(ValueError, match="modelAliases"):
        render_config(
            _ir(model_aliases=(ModelAliasSpec(alias="legacy", target_model_id="m1"),)), 3600
        )


def test_model_level_conditional_or_response_body_transform_raises():
    from l02_domain.ir import HeaderRule, RewriteCondition

    conditional = TransformsSpec(
        request_headers=(
            HeaderRule(
                op="update",
                name="x-a",
                value="1",
                conditions=(RewriteCondition(field="x-b", mode="full", value="on"),),
            ),
        )
    )
    ir = _ir(
        upstreams=(
            UpstreamSpec(
                id="ups_a",
                base_url="https://api.example.com/v1",
                api_style="openai_chat",
                key_file="keys/ups_a.key",
                transforms=conditional,
            ),
        )
    )
    with pytest.raises(ValueError, match="conditional"):
        render_config(ir, 3600)
    body = TransformsSpec(response_body=(BodyRule(op="delete", path="error"),))
    ir = _ir(
        upstreams=(
            UpstreamSpec(
                id="ups_a",
                base_url="https://api.example.com/v1",
                api_style="openai_chat",
                key_file="keys/ups_a.key",
                transforms=body,
            ),
        )
    )
    with pytest.raises(ValueError, match="response_body"):
        render_config(ir, 3600)


RAW_REQUEST_EXPRESSION = (
    'json(request.body).with(b, b.merge({"temperature": 0.0})) == null '
    '? request.body : toJson(json(request.body).with(b, b.merge({"temperature": 0.0})))'
)


def test_request_body_raw_mounts_verbatim_on_request_transformation():
    """票 211：上游级请求体直通原样挂到 llm.models[].requestTransformation.body。"""
    ir = _ir(
        upstreams=(
            UpstreamSpec(
                id="ups_a",
                base_url="https://api.example.com/v1",
                api_style="openai_chat",
                key_file="keys/ups_a.key",
                transforms=TransformsSpec(request_body_raw=RAW_REQUEST_EXPRESSION),
            ),
        )
    )
    cfg = render_config(ir, 3600)
    for model in cfg["llm"]["models"]:
        assert model["requestTransformation"] == {"body": RAW_REQUEST_EXPRESSION}


def test_upstream_response_body_raw_is_rejected_at_render_time():
    """上游级响应体直通无处挂载（responseHeaders 没有 body）：渲染层大声拒绝。"""
    ir = _ir(
        upstreams=(
            UpstreamSpec(
                id="ups_a",
                base_url="https://api.example.com/v1",
                api_style="openai_chat",
                key_file="keys/ups_a.key",
                transforms=TransformsSpec(response_body_raw="response.body"),
            ),
        )
    )
    with pytest.raises(ValueError, match="response_body"):
        render_config(ir, 3600)


def test_global_request_body_raw_mounts_on_the_policy_transformations_block():
    """全局级请求体直通挂到 llm.policies.transformations.request.body（同一条通路）。"""
    ir = _ir(
        policies=PoliciesSpec(
            global_transformations=TransformsSpec(request_body_raw=RAW_REQUEST_EXPRESSION)
        )
    )
    cfg = render_config(ir, 3600)
    transformations = cfg["llm"]["policies"]["transformations"]
    assert transformations["request"] == {"body": RAW_REQUEST_EXPRESSION}
    assert "conditional" not in transformations


def test_global_response_body_raw_render_is_pinned_for_ticket_217():
    """票 217 复用同一条通路：全局响应体直通挂 response.body，与响应头规则同相位共存。"""
    from l02_domain.ir import HeaderRule

    ir = _ir(
        policies=PoliciesSpec(
            global_transformations=TransformsSpec(
                response_headers=(HeaderRule(op="update", name="x-slipstream-raw", value="on"),),
                response_body_raw="response.body",
            )
        )
    )
    cfg = render_config(ir, 3600)
    transformations = cfg["llm"]["policies"]["transformations"]
    assert transformations["response"] == {
        "set": {"x-slipstream-raw": '"on"'},
        "body": "response.body",
    }
    assert "conditional" not in transformations


def test_adapter_validate_accepts_global_response_body_raw():
    """票 217：保存期副本（adapter.validate）接受全局响应体直通，不报错。"""
    adapter = AgentgatewayAdapter(config_dir="unused")
    ir = _ir(
        policies=PoliciesSpec(
            global_transformations=TransformsSpec(response_body_raw="response.body")
        )
    )
    result = adapter.validate(ir)
    assert result.ok, result.errors


def test_global_raw_body_with_conditional_rows_hits_the_existing_mix_gate():
    """全局级配了请求体直通后同块里就不能再有条件行：沿用混用判据（渲染层）。"""
    from l02_domain.ir import HeaderRule, RewriteCondition
    from l03_adapters.agentgateway.transforms import GLOBAL_MIX_MESSAGE

    ir = _ir(
        policies=PoliciesSpec(
            global_transformations=TransformsSpec(
                request_body_raw=RAW_REQUEST_EXPRESSION,
                request_headers=(
                    HeaderRule(
                        op="update",
                        name="x-tenant",
                        value="t",
                        conditions=(RewriteCondition(field="x-mode", mode="full", value="g"),),
                    ),
                ),
            )
        )
    )
    with pytest.raises(ValueError) as excinfo:
        render_config(ir, 3600)
    assert GLOBAL_MIX_MESSAGE in str(excinfo.value)


def test_adapter_validate_reports_the_global_raw_body_mix():
    """保存期副本（adapter.validate）：直通文本算「无条件行」，混用即报。"""
    from l02_domain.ir import HeaderRule, RewriteCondition

    adapter = AgentgatewayAdapter(config_dir="unused")
    ir = _ir(
        policies=PoliciesSpec(
            global_transformations=TransformsSpec(
                request_body_raw=RAW_REQUEST_EXPRESSION,
                request_headers=(
                    HeaderRule(
                        op="update",
                        name="x-tenant",
                        value="t",
                        conditions=(RewriteCondition(field="x-mode", mode="full", value="g"),),
                    ),
                ),
            )
        )
    )
    result = adapter.validate(ir)
    assert not result.ok
    assert any("二选一" in error for error in result.errors)


def test_adapter_validate_accepts_route_retry_and_warns_max_buffer():
    """M3: route-level retry/health are supported; attempts=1 gets an E16 warning."""
    adapter = AgentgatewayAdapter(config_dir="unused")
    ir = _ir(
        policies=PoliciesSpec(
            retry=RetryPolicySpec(attempts=2, codes=("500",)),
            health=HealthPolicySpec(
                unhealthy_expression="response.code >= 400", consecutive_failures=1
            ),
        )
    )
    accepted = adapter.validate(ir)
    assert accepted.ok, accepted.errors
    # E16: inter-group failover only happens after the eviction mark, i.e. on the
    # attempt after the first retry - attempts=1 cannot switch layers.
    sparse = _ir(policies=PoliciesSpec(retry=RetryPolicySpec(attempts=1, codes=("500",))))
    warned = adapter.validate(sparse)
    assert warned.ok, warned.errors
    assert any("attempts" in warning for warning in warned.warnings)
    big = _ir(
        upstreams=(
            UpstreamSpec(
                id="ups_a",
                base_url="https://api.example.com/v1",
                api_style="openai_chat",
                key_file="keys/ups_a.key",
                max_buffer_bytes=9999999,
            ),
        )
    )
    result = adapter.validate(big)
    assert result.ok and any("maxBufferSize" in w for w in result.warnings)


def test_webhook_guard_renders_host_action_and_failure_mode():
    guard = GuardSpec(
        kind="webhook",
        action="audit",
        webhook_target="https://audit.example",
        failure_mode="failOpen",
        rejection_status=403,
        rejection_body="blocked",
    )
    ir = _ir(
        policies=PoliciesSpec(guardrails=PromptGuardSpec(request=(guard,))),
    )
    entry = render_config(ir, 3600)["llm"]["policies"]["guardrails"]["request"][0]
    assert entry == {
        "webhook": {
            "target": {"host": "https://audit.example"},
            "action": "audit",
            "failureMode": "failOpen",
        },
        "rejection": {"status": 403, "body": "blocked"},
    }


def test_stdio_mcp_target_renders_cmd_args_and_env():
    ir = _ir(
        mcp=McpSpec(
            supported=True,
            targets=(
                McpTargetSpec(
                    name="fs",
                    transport="stdio",
                    cmd="npx",
                    args=("a", "b"),
                    env=(("FOO", "bar"),),
                ),
            ),
        )
    )
    assert render_config(ir, 3600)["mcp"]["targets"] == [
        {"name": "fs", "stdio": {"cmd": "npx", "args": ["a", "b"], "env": {"FOO": "bar"}}}
    ]


def test_http_mcp_target_is_an_explicit_error():
    ir = _ir(
        mcp=McpSpec(
            supported=True,
            targets=(McpTargetSpec(name="web", transport="http", host="https://mcp.example"),),
        )
    )
    with pytest.raises(ValueError, match="http"):
        render_config(ir, 3600)


def test_api_key_toggle_omits_the_policy_block():
    ir = _ir(policies=PoliciesSpec(api_key=ApiKeyPolicySpec(enabled=False)))
    cfg = render_config(ir, 3600)
    assert "apiKey" not in cfg["llm"].get("policies", {})


# ── ADR-021 正文日志开关：config.logging.database.url + frontendPolicies ──────


def test_access_log_unset_renders_no_logging_or_frontend_block():
    cfg = render_config(_ir(), 3600)
    # 部署段恒存在（票 37 的三项监听地址），日志段仍未渲染。
    assert cfg["config"]["adminAddr"] == "127.0.0.1:15000"
    assert "logging" not in cfg["config"]
    assert "frontendPolicies" not in cfg


def test_access_log_metadata_renders_llm_mode_explicitly():
    """metadata 也显式产出 llm：AG 缺省（legacy）行为会保存 CEL 捕获的正文。"""
    from l02_domain.ir import AccessLogSpec

    ir = _ir(policies=PoliciesSpec(access_log=AccessLogSpec(database_url="ag-data.db")))
    cfg = render_config(ir, 3600)
    assert cfg["config"]["logging"]["database"]["url"] == "ag-data.db"
    assert cfg["frontendPolicies"]["accessLog"]["database"]["llm"] == "metadata"


def test_access_log_full_renders_payload_capture():
    from l02_domain.ir import AccessLogSpec

    ir = _ir(
        policies=PoliciesSpec(
            access_log=AccessLogSpec(database_url="./.data_store/ag-data.db", llm="full")
        )
    )
    cfg = render_config(ir, 3600)
    assert cfg["config"]["logging"]["database"]["url"] == "./.data_store/ag-data.db"
    assert cfg["frontendPolicies"]["accessLog"]["database"]["llm"] == "full"


def test_access_log_observes_each_attempts_model_and_outcome():
    from l02_domain.ir import AccessLogSpec

    ir = _ir(policies=PoliciesSpec(access_log=AccessLogSpec(database_url="ag-data.db")))
    cfg = render_config(ir, 3600)
    add = cfg["frontendPolicies"]["accessLog"]["add"]
    from l03_adapters.agentgateway.render import UPSTREAM_ERROR_BODY_EXPRESSION

    assert add == {
        "attempt_models": 'upstreamCalls.map(c, c.request.headers["x-slipstream-model"])',
        "attempt_status": "upstreamCalls.map(c, string(c.response.code))",
        "attempt_targets": "upstreamCalls.map(c, c.target)",
        "attempt_errors": "upstreamCalls.map(c, string(c.error))",
        # 票 175：只在上游返回 4xx/5xx 时取响应体前缀，成功响应不落正文。
        "upstream_error_body": UPSTREAM_ERROR_BODY_EXPRESSION,
    }
    # 票 175 复核 A5：截断与脱敏不能只在控制面成立。基座网关把整条正文
    # （缓冲上限 32 MiB，base64 再放大 1.33 倍）写进它自己的日志库，所以
    # 表达式本身必须先截断、再遮凭据形状，网关侧落库的就是有界内容。
    expression = add["upstream_error_body"]
    assert "string(response.bodyPrefix).substring(0, 8192)" in expression, (
        "网关侧必须先按 8 KB 截断，别让网关日志库存整条正文"
    )
    assert "base64.encode(" in expression, "线上格式仍是 base64，适配器的解码路径不变"
    for shape in (
        "(?i)bearer[ ]+[A-Za-z0-9._~+/=-]{6,}",
        "(?i)sk-[A-Za-z0-9._-]{6,}",
        "(?i)(authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|"
        "client[_-]?secret)",
    ):
        assert shape in expression, "网关侧必须遮住这个形状：" + shape
    # The tag is a CEL string literal, not an identifier; AG would otherwise
    # treat glm-5.3 as a CEL expression and reject the config.
    assert [
        model["requestTransformation"]["set"]["X-Slipstream-Model"]
        for model in cfg["llm"]["models"]
    ] == ['"glm-5.3"', '"glm-4.6"']


def test_per_attempt_model_header_is_absent_without_the_access_log():
    cfg = render_config(_ir(), 3600)
    for model in cfg["llm"]["models"]:
        assert "X-Slipstream-Model" not in model.get("requestTransformation", {}).get("set", {})


def test_access_log_empty_url_renders_the_deployment_default():
    """ADR-029 ticket 04：库位置归适配器命名空间，空 URL = 适配器部署默认。"""
    from l02_domain.ir import AccessLogSpec
    from l03_adapters.agentgateway.deployment import reset_deployment_cache

    reset_deployment_cache()
    ir = _ir(policies=PoliciesSpec(access_log=AccessLogSpec(database_url="", llm="full")))
    cfg = render_config(ir, 3600)
    assert cfg["config"]["logging"]["database"]["url"] == "ag-data.db"
    assert cfg["frontendPolicies"]["accessLog"]["database"]["llm"] == "full"


# ── ADR-028 适配器遥测：tracing 不是系统策略，只由适配器接收器是否运行决定 ──


def test_tracing_is_absent_while_the_adapter_receiver_is_off():
    from l03_adapters.agentgateway import telemetry

    telemetry.set_export_enabled(False)
    cfg = render_config(_ir(), 3600)
    assert "frontendPolicies" not in cfg


def test_tracing_renders_the_e19_shape_while_the_receiver_runs():
    from l03_adapters.agentgateway import telemetry

    port = telemetry.trace_port()
    telemetry.set_export_enabled(True)
    try:
        cfg = render_config(_ir(), 3600)
    finally:
        telemetry.set_export_enabled(False)
    assert cfg["frontendPolicies"]["tracing"] == {
        "host": f"127.0.0.1:{port}",
        "protocol": "http",
        "path": telemetry.TRACE_PATH,
        "randomSampling": "true",
    }
    assert "tracing" not in cfg  # top-level tracing is rejected by AG 1.7 (E19)


def test_tracing_and_access_log_share_frontend_policies():
    from l02_domain.ir import AccessLogSpec
    from l03_adapters.agentgateway import telemetry

    telemetry.set_export_enabled(True)
    try:
        ir = _ir(
            policies=PoliciesSpec(
                access_log=AccessLogSpec(database_url="ag-data.db", llm="metadata")
            )
        )
        frontend = render_config(ir, 3600)["frontendPolicies"]
    finally:
        telemetry.set_export_enabled(False)
    assert set(frontend) == {"accessLog", "tracing"}


def test_param_expressions_render_per_channel_as_model_transformation():
    """llm.models[].transformation is per model entry: channel A's CEL never leaks to B."""
    from l02_domain.ir import ParamExpression

    def _upstream(uid: str, params: tuple) -> UpstreamSpec:
        return UpstreamSpec(
            id=uid,
            base_url="https://api.example.com/v1",
            api_style="openai_chat",
            key_file=f"keys/{uid}.key",
            transforms=TransformsSpec(request_params=params),
        )

    ir = _ir(
        upstreams=(
            _upstream(
                "ups_a",
                (
                    ParamExpression(
                        field="temperature",
                        expression='llmRequest.messages[0].role == "developer" ? 0.42 : 0.9',
                    ),
                ),
            ),
            _upstream("ups_b", (ParamExpression(field="top_p", expression="1.1"),)),
            _upstream("ups_c", ()),
        ),
        models=(
            UpstreamModelSpec(
                id="ma", upstream_id="ups_a", upstream_model_name="glm-5.3", model_type="chat"
            ),
            UpstreamModelSpec(
                id="mb", upstream_id="ups_b", upstream_model_name="glm-5.3", model_type="chat"
            ),
            UpstreamModelSpec(
                id="mc", upstream_id="ups_c", upstream_model_name="glm-5.3", model_type="chat"
            ),
        ),
        public_models=(),
    )
    entries = {entry["name"]: entry for entry in render_config(ir, 3600)["llm"]["models"]}
    assert entries["ma"]["transformation"] == {
        "temperature": 'llmRequest.messages[0].role == "developer" ? 0.42 : 0.9'
    }
    assert entries["mb"]["transformation"] == {"top_p": "1.1"}
    assert "transformation" not in entries["mc"]
