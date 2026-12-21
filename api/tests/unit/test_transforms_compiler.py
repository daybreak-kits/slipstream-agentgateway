"""Every v2 verb compiles (task-164/ADR-009) plus determinism invariant (4.5)."""

from __future__ import annotations

import json

import pytest

from l02_domain.ir import BodyRule, TransformsSpec
from l02_domain.transforms_codec import parse_transforms
from l03_adapters.agentgateway.transforms import compile_transforms, compile_warnings
from l03_adapters.yaml_dumps import to_yaml


def _compile(payload: dict, *, level: str = "upstream") -> dict:
    return compile_transforms(parse_transforms(payload, level=level))


def test_header_create_adds_without_overwrite():
    out = _compile({"request_headers": [{"op": "create", "name": "x-trace", "value": "slip"}]})
    assert out["request"]["add"] == {"x-trace": '"slip"'}


def test_header_update_sets():
    out = _compile({"request_headers": [{"op": "update", "name": "x-trace", "value": "slip"}]})
    assert out["request"]["set"] == {"x-trace": '"slip"'}


def test_header_overwrite_compiles_add_and_set():
    out = _compile({"request_headers": [{"op": "overwrite", "name": "x-trace", "value": "slip"}]})
    assert out["request"]["add"] == {"x-trace": '"slip"'}
    assert out["request"]["set"] == {"x-trace": '"slip"'}


def test_header_values_keep_cel_string_quotes_in_yaml():
    """AG parses add/set values as CEL; YAML must preserve the CEL string quotes."""
    out = _compile(
        {
            "request_headers": [
                {"op": "overwrite", "name": "X-Codegen-Client-Version", "value": "1.8.21"}
            ]
        }
    )
    rendered = to_yaml({"requestTransformation": out["request"]})
    assert 'X-Codegen-Client-Version: "\\"1.8.21\\""' in rendered


def test_header_delete_removes():
    out = _compile({"request_headers": [{"op": "delete", "name": "x-trace"}]})
    assert out["request"]["remove"] == ["x-trace"]


def test_header_copy_reads_source_header():
    out = _compile({"request_headers": [{"op": "copy", "name": "x-new", "source_name": "x-old"}]})
    assert out["request"]["add"] == {"x-new": 'request.headers["x-old"]'}


def test_header_prepend_and_append():
    out = _compile(
        {
            "request_headers": [
                {"op": "prepend", "name": "x-a", "value": "v-"},
                {"op": "append", "name": "x-b", "value": "-w"},
            ]
        }
    )
    assert out["request"]["set"] == {
        "x-a": '"v-" + request.headers["x-a"]',
        "x-b": 'request.headers["x-b"] + "-w"',
    }


def test_header_regex_and_case_ops():
    out = _compile(
        {
            "response_headers": [
                {"op": "regex_replace", "name": "x-q", "regex": "a+", "replacement": " "},
                {"op": "to_upper", "name": "x-t"},
                {"op": "to_lower", "name": "x-l"},
            ]
        }
    )
    assert out["response"]["set"] == {
        "x-q": 'regexReplaceAll(response.headers["x-q"], "a+", " ")',
        "x-t": 'response.headers["x-t"].upperAscii()',
        "x-l": 'response.headers["x-l"].lowerAscii()',
    }
    assert ".replace(" not in json.dumps(out)


def test_body_create_nested_path_guards_existing():
    out = _compile({"request_body": [{"op": "create", "path": "metadata.trace", "value": "t1"}]})
    expr = out["request"]["body"]
    assert expr.startswith("toJson(json(request.body).with(b, ")
    assert 'b.merge({"metadata": b["metadata"].merge({"trace":' in expr
    assert 'b["metadata"]["trace"] == null ? "t1" : b["metadata"]["trace"]' in expr


def test_body_update_number_value():
    out = _compile({"request_body": [{"op": "update", "path": "temperature", "value": "0.2"}]})
    assert out["request"]["body"] == (
        "toJson(json(request.body).with(b, "
        'b.merge({"temperature": b["temperature"] != null ? 0.2 : b["temperature"]})))'
    )


def test_body_delete_top_level_and_nested():
    out = _compile(
        {
            "request_body": [
                {"op": "delete", "path": "seed"},
                {"op": "delete", "path": "metadata.seed"},
            ]
        }
    )
    expr = out["request"]["body"]
    assert 'b.filterKeys(k, k != "seed")' in expr
    assert 'b["metadata"].filterKeys(k, k != "seed")' in expr


def test_body_copy():
    # source_path "model" is forbidden (ADR-010 action 3), so copy from a safe field.
    out = _compile(
        {"request_body": [{"op": "copy", "source_path": "prompt", "target_path": "meta.src"}]}
    )
    assert 'b.merge({"meta": b["meta"].merge({"src": b["prompt"]})})' in out["request"]["body"]


def test_body_prepend_and_append():
    out = _compile(
        {
            "request_body": [
                {"op": "prepend", "path": "prefix_me", "value": "pre-"},
                {"op": "append", "path": "suffix_me", "value": "-post"},
            ]
        }
    )
    assert '"pre-" + b["prefix_me"]' in out["request"]["body"]
    assert 'b["suffix_me"] + "-post"' in out["request"]["body"]


def test_body_regex_replace_and_case_ops():
    out = _compile(
        {
            "request_body": [
                {"op": "regex_replace", "path": "q", "regex": "a+", "replacement": " "},
                {"op": "to_upper", "path": "tag"},
                {"op": "to_lower", "path": "lang"},
            ]
        }
    )
    expr = out["request"]["body"]
    assert 'regexReplaceAll(b["q"], "a+", " ")' in expr
    assert ".replace(" not in expr
    assert 'b["tag"].upperAscii()' in expr
    assert 'b["lang"].lowerAscii()' in expr


def test_conditional_row_gates_on_condition():
    """AG 1.7 reads the gate from `condition`; an unknown key runs on every request."""
    payload = {
        "request_body": [
            {
                "op": "update",
                "path": "temperature",
                "value": "0.2",
                "conditions": [{"field": "model", "mode": "full", "value": "glm-5.3"}],
            }
        ]
    }
    out = _compile(payload)
    assert out["conditional"][0]["condition"] == 'json(request.body)["model"] == "glm-5.3"'
    assert "predicate" not in json.dumps(out)
    assert "request" not in out  # conditional-only rows produce no fallback bucket


def test_condition_list_index_is_integer():
    """Ticket 124 probe: ["messages"]["0"] never matches; ["messages"][0] does."""
    payload = {
        "request_body": [
            {
                "op": "update",
                "path": "temperature",
                "value": "0.2",
                "conditions": [{"field": "messages.0.role", "mode": "full", "value": "developer"}],
            }
        ]
    }
    predicate = _compile(payload)["conditional"][0]["condition"]
    assert predicate == 'json(request.body)["messages"][0]["role"] == "developer"'


def test_condition_index_segments_are_integers_anywhere_in_the_path():
    """A digit-only segment is a list index wherever it sits, including first."""

    def predicate_for(field: str) -> str:
        payload = {
            "request_body": [
                {
                    "op": "update",
                    "path": "temperature",
                    "value": "0.2",
                    "conditions": [{"field": field, "mode": "full", "value": "x"}],
                }
            ]
        }
        return _compile(payload)["conditional"][0]["condition"]

    assert predicate_for("a.1.b") == 'json(request.body)["a"][1]["b"] == "x"'
    assert predicate_for("0.role") == 'json(request.body)[0]["role"] == "x"'


def test_body_list_index_action_rejected():
    """No AG CEL form updates one list position; reject instead of a runtime 503."""
    with pytest.raises(ValueError) as excinfo:
        compile_transforms(
            TransformsSpec(
                request_body=(BodyRule(op="update", path="messages.0.role", value="system"),)
            )
        )
    assert "数组下标" in str(excinfo.value)


def test_body_rules_chain_compose():
    payload = {
        "request_body": [
            {"op": "update", "path": "temperature", "value": "0.2"},
            {"op": "update", "path": "max_tokens", "value": "2048"},
        ]
    }
    expr = _compile(payload)["request"]["body"]
    # second row consumes the first row's whole expression
    assert expr.count("toJson(json(") == 2
    assert expr.index("max_tokens") > expr.index("temperature")


def test_compile_is_deterministic_and_regex_has_no_gap_warning():
    payload = {
        "request_headers": [{"op": "update", "name": "x-a", "value": "1"}],
        "request_body": [{"op": "regex_replace", "path": "t", "regex": "a", "replacement": "b"}],
    }
    once = json.dumps(_compile(payload))
    assert once == json.dumps(_compile(payload))
    # regex_replace is a real CEL call now: no "pending E9" warning, no literal replace.
    compiled = json.dumps(_compile(payload))
    assert "regexReplaceAll" in compiled
    assert ".replace(" not in compiled
    notes = compile_warnings(parse_transforms(payload))
    assert notes == []


def test_request_params_compile_verbatim_and_warn():
    out = _compile(
        {
            "request_params": [
                {"field": "temperature", "expression": 'llmRequest.model == "x" ? 0.1 : 0.2'}
            ]
        }
    )
    assert out["params"] == {"temperature": 'llmRequest.model == "x" ? 0.1 : 0.2'}
    assert out.get("request") is None and out.get("conditional") is None
    warnings = compile_warnings(
        parse_transforms({"request_params": [{"field": "top_p", "expression": "1.0"}]})
    )
    assert any("transformation" in warning for warning in warnings)


RAW_REQUEST_EXPRESSION = (
    'json(request.body).with(b, b.merge({"temperature": 0.0})) == null '
    '? request.body : toJson(json(request.body).with(b, b.merge({"temperature": 0.0})))'
)


def test_request_body_raw_compiles_verbatim_into_the_phase_mount_key():
    """票 211：直通文本原样透传到该相位唯一的请求体挂载键，不包一层编译。"""
    out = _compile({"request_body_raw": RAW_REQUEST_EXPRESSION})
    assert out["request"] == {"body": RAW_REQUEST_EXPRESSION}
    assert out.get("conditional") is None and out.get("response") is None


def test_response_body_raw_compiles_verbatim_into_the_response_mount_key():
    """票 211 / 217：响应体直通文本原样挂到全局 response.body（全局级保存期已接受）。"""
    from l02_domain.ir import TransformsSpec

    out = compile_transforms(TransformsSpec(response_body_raw="response.body"))
    assert out["response"] == {"body": "response.body"}
    assert out.get("request") is None


def test_raw_text_and_structured_rows_in_the_same_phase_cannot_both_compile():
    """段级二选一在渲染层的依据：同一相位只有一个请求体挂载键，两者并存即拒绝。

    编解码层在保存期已拒（parse 不可达），这里用直接构造的 IR 钉住渲染层兜底。
    """
    from l02_domain.ir import BodyRule, TransformsSpec

    spec = TransformsSpec(
        request_body=(BodyRule(op="update", path="temperature", value="0.2"),),
        request_body_raw=RAW_REQUEST_EXPRESSION,
    )
    with pytest.raises(ValueError) as excinfo:
        compile_transforms(spec)
    assert "该段只能二选一" in str(excinfo.value)


def test_raw_body_counts_as_an_unconditional_block_for_the_global_mix_gate():
    """全局级配了请求体直通后同块里不能再有条件行：沿用混用判据（adapter/render 各一处）。"""
    spec = parse_transforms(
        {
            "request_body_raw": RAW_REQUEST_EXPRESSION,
            "request_headers": [
                {
                    "op": "update",
                    "name": "x-tenant",
                    "value": "t",
                    "conditions": [{"field": "x-mode", "mode": "full", "value": "golden"}],
                }
            ],
        },
        level="global",
    )
    compiled = compile_transforms(spec)
    assert compiled.get("conditional") and compiled.get("request")
    # adapter 的保存期副本与渲染层都用这条判据：直通文本让 compiled["request"] 非空，
    # 混用判定必须真的拒绝并给出 GLOBAL_MIX_MESSAGE，不能只引用常量。
    from l02_domain.ir import GatewayIR, PoliciesSpec
    from l03_adapters.agentgateway.adapter import AgentgatewayAdapter
    from l03_adapters.agentgateway.render import render_config
    from l03_adapters.agentgateway.transforms import GLOBAL_MIX_MESSAGE

    ir = GatewayIR(
        revision="r1",
        upstreams=(),
        models=(),
        public_models=(),
        api_keys=(),
        policies=PoliciesSpec(global_transformations=spec),
    )
    with pytest.raises(ValueError) as excinfo:
        render_config(ir, 3600)
    assert GLOBAL_MIX_MESSAGE in str(excinfo.value)
    validation = AgentgatewayAdapter(config_dir="unused").validate(ir)
    assert not validation.ok
    assert GLOBAL_MIX_MESSAGE in validation.errors


def test_compile_warnings_name_the_passthrough_preview_semantics():
    """预览与样例回放不求值直通段，但预览产物里会出现这段文本：语义要写进预览注记。"""
    warnings = compile_warnings(parse_transforms({"request_body_raw": RAW_REQUEST_EXPRESSION}))
    assert any("不求值" in warning and "原样" in warning for warning in warnings)
    structured_only = compile_warnings(
        parse_transforms({"request_body": [{"op": "update", "path": "t", "value": "1"}]})
    )
    assert all("不求值" not in warning for warning in structured_only)


def test_compile_warnings_stream_only_for_response_body_raw():
    """票 217：响应体直通只对非流式请求生效，预览注记要单独给出这条提示。"""
    from l02_domain.ir import TransformsSpec

    warnings = compile_warnings(TransformsSpec(response_body_raw="response.body"))
    assert any(
        "non-streaming" in warning and "response_body_raw" in warning for warning in warnings
    )
    # 提示里的「不求值」语义同样覆盖响应体直通。
    assert any("不求值" in warning and "原样" in warning for warning in warnings)


# ---------------------------------------------------------------------------
# 票 214（ADR-068）：模型级提示词注入。三条会失败的检查之一落在这里：
# 注入表达式必须按入站端点精确限定到 chat，去掉限定则下面这条断言红
# （responses 请求运行时 503 的表现只在真实网关联调里作佐证，不进单测）。
# ---------------------------------------------------------------------------


def test_prompt_injection_expression_is_qualified_to_the_chat_endpoint():
    """会失败的检查（一）：编译产物带 chat 端点限定（按入站端点，不按上游协议）。

    else 分支返回 ``null``（不替换请求体）：写 ``request.body`` 会让 1.8.0 原生
    Gemini 路由（模型在 URL 路径、请求体未缓冲）求值时报 ``No such key: body``
    并 503；真实网关边界用例钉这条行为，这里钉编译产物形态防止退回。
    """
    from l03_adapters.agentgateway.injection import (
        injection_body_expression,
        prompt_injection_preset,
    )

    for gear in ("lite", "full", "ultra"):
        expr = injection_body_expression(prompt_injection_preset(gear))
        assert expr.startswith(
            'request.path == "/v1/chat/completions" ? toJson(json(request.body)'
        ), (gear, expr)
        assert expr.endswith(": null"), (gear, expr)


def test_prompt_injection_preset_first_line_is_the_fixed_marker():
    """三段预设首行是固定标记，标记不带内容摘要；off 不是预设挡位。"""
    from l03_adapters.agentgateway.injection import (
        PROMPT_INJECTION_MARKER,
        prompt_injection_preset,
    )

    for gear in ("lite", "full", "ultra"):
        preset = prompt_injection_preset(gear)
        assert preset.splitlines()[0] == PROMPT_INJECTION_MARKER, (gear, preset)
        assert len(preset.splitlines()) >= 2, (gear, preset)
    with pytest.raises(ValueError):
        prompt_injection_preset("off")
    with pytest.raises(ValueError):
        prompt_injection_preset("nope")


def test_prompt_injection_expression_guards_type_before_contains():
    """会失败的检查（三）：先判 content 是字符串，再判包含；去掉类型判据则本单测红。

    票面 2026-12-21 实施期实测标注（待维护者确认）：钉住的 1.8.0 上合法多模态
    content 数组的包含判断恒假（content 为纯字符串数组会在进入变换前被网关 400
    拒绝），去掉类型判据后真实网关多模态用例不会红；因此这条会失败的检查落点
    定在本编译器单测，真实网关
    test_multimodal_system_content_array_is_not_misjudged_as_injected 只钉行为。
    """
    from l03_adapters.agentgateway.injection import (
        PROMPT_INJECTION_MARKER,
        injection_body_expression,
        prompt_injection_preset,
    )

    expr = injection_body_expression(prompt_injection_preset("full"))
    marker_literal = json.dumps(PROMPT_INJECTION_MARKER, ensure_ascii=False)
    guard = (
        'm["role"] == "system" && type(m["content"]) == type("") && m["content"].contains('
        + marker_literal
        + ")"
    )
    assert expr.count(guard) == 2, expr  # exists 判定与 map 替换各一处
    # 只替换带标记那条消息的 content 字段，不整条重建消息对象（工具结构不丢）。
    assert 'm.merge({"content":' in expr, expr
    assert '"role": m["role"]' not in expr, expr


def test_prompt_injection_expression_escapes_the_preset_for_cel():
    """预设文本经 CEL 字符串字面量转义进表达式：换行是 \\n 转义，不破坏单行表达式。"""
    from l03_adapters.agentgateway.injection import (
        PROMPT_INJECTION_MARKER,
        injection_body_expression,
        prompt_injection_preset,
    )

    expr = injection_body_expression(prompt_injection_preset("full"))
    assert "\n" not in expr, "表达式必须保持单行：换行只能以 \\n 转义出现在字符串字面量里"
    assert PROMPT_INJECTION_MARKER in expr
