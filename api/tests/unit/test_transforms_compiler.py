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
# ADR-106: prompt reminders are appended after request-body rewrites.
# ---------------------------------------------------------------------------


def _reminder_item(rid: str, role: str, text: str, *, enabled: bool = True):
    from l02_domain.ir import PromptInjectionItemSpec

    return PromptInjectionItemSpec(
        id=rid, name=f"item-{rid}", role=role, text=text, enabled=enabled
    )


def test_prompt_injection_is_chat_only_and_preserves_model_rewrites():
    from l03_adapters.agentgateway.injection import (
        INJECTION_CHAT_PATH,
        injection_body_expression,
    )

    items = (_reminder_item("a1b2", "user", "U"),)
    expr = injection_body_expression(items)
    assert expr.startswith(f'request.path == "{INJECTION_CHAT_PATH}" ? ')
    assert expr.endswith(" : null")
    assert "\n" not in expr
    structured_body = _compile(
        {"request_body": [{"op": "update", "path": "temperature", "value": "0.2"}]}
    )["request"]["body"]
    for body in (RAW_REQUEST_EXPRESSION, structured_body):
        combined = injection_body_expression(items, rewritten_body=body)
        assert combined.startswith(f'request.path == "{INJECTION_CHAT_PATH}" ? ')
        # Non-chat requests keep the existing model rewrite result unchanged.
        assert combined.endswith(" : " + body)
        assert f"({body}).with(r, " in combined
        assert combined.count("request.path ==") == 1
        assert "\n" not in combined


def test_prompt_injection_keeps_all_enabled_items_in_configuration_order():
    from l02_domain.ir import PromptInjectionSpec
    from l02_domain.prompt_injection import reminder_block
    from l03_adapters.agentgateway.injection import (
        enabled_prompt_injection_items,
        injection_body_expression,
    )

    items = (
        _reminder_item("a001", "user", "U1"),
        _reminder_item("b002", "system", "S1"),
        _reminder_item("c003", "user", "U2"),
        _reminder_item("d004", "user", "DISABLED", enabled=False),
        _reminder_item("e005", "developer", "D1"),
        _reminder_item("f006", "user", "U3"),
    )
    active = enabled_prompt_injection_items(PromptInjectionSpec(items=items))
    assert [item.id for item in active] == ["a001", "b002", "c003", "e005", "f006"]
    expr = injection_body_expression(active)
    user_blocks = "\n".join(reminder_block(i.id, i.text) for i in (items[0], items[2], items[5]))
    for role_blocks in (
        user_blocks,
        reminder_block("b002", "S1"),
        reminder_block("e005", "D1"),
    ):
        literal = json.dumps(role_blocks, ensure_ascii=False).replace("$", "$$")
        assert literal in expr
    # Blocks for one role follow configuration order; disabled items never render.
    assert expr.index("a001") < expr.index("c003") < expr.index("f006")
    assert "d004" not in expr and "DISABLED" not in expr
    # Only roles that actually have enabled items get a placeholder branch.
    for tag in ("!", "@", "#"):
        assert f'startsWith("~{tag}")' in expr
    assert 'startsWith("~^")' not in expr


def test_prompt_injection_requires_enabled_items_and_rejects_invalid_storage():
    from l02_domain.ir import PromptInjectionSpec
    from l03_adapters.agentgateway.injection import (
        enabled_prompt_injection_items,
        injection_body_expression,
    )

    assert enabled_prompt_injection_items(None) == ()
    assert enabled_prompt_injection_items(PromptInjectionSpec()) == ()
    disabled = PromptInjectionSpec(
        items=(_reminder_item("a1b2", "user", "x", enabled=False),)
    )
    assert enabled_prompt_injection_items(disabled) == ()
    with pytest.raises(ValueError):
        injection_body_expression((_reminder_item("a1b2", "user", "x", enabled=False),))
    for bad in (
        _reminder_item("a1b2", "tool", "x"),
        _reminder_item("ABCD", "user", "x"),
        _reminder_item("a1b2", "user", "forged SLIPSTREAM-REMINDER marker"),
    ):
        with pytest.raises(ValueError):
            enabled_prompt_injection_items(PromptInjectionSpec(items=(bad,)))


def test_prompt_injection_escapes_text_for_cel_and_gateway_config():
    from l02_domain.prompt_injection import reminder_block
    from l03_adapters.agentgateway.injection import injection_body_expression

    text = '引号" 反斜杠\\ 换行\n第二行 $HOME ${X} $$ 中文 ✓'
    expr = injection_body_expression((_reminder_item("a1b2", "user", text),))
    blocks = reminder_block("a1b2", text)
    expected = json.dumps(blocks, ensure_ascii=False).replace("$", "$$")
    # Text is a CEL string literal; "$" is doubled because agentgateway expands
    # $VAR / ${VAR} over the whole config document ("$$" is literal "$").
    assert expected in expr
    assert json.dumps(blocks, ensure_ascii=False) not in expr
    assert "\n" not in expr
    assert "$$HOME" in expr and "${X}" not in expr.replace("$${X}", "")
    assert "$$$$" in expr


def test_prompt_injection_locks_only_the_first_message_of_each_role():
    from l03_adapters.agentgateway import injection
    from l03_adapters.agentgateway.injection import injection_body_expression

    expr = injection_body_expression(
        (
            _reminder_item("a1b2", "user", "U"),
            _reminder_item("c3d4", "system", "S"),
        )
    )
    # Messages travel as <tag><base64(json)> lines. Role tags sit outside the
    # base64 alphabet, so indexOf(tag) hits exactly the first message of a role.
    assert "msgs.map(m, (" in expr
    assert "base64.encode(toJson(m))" in expr
    assert expr.count('indexOf("#")') == 1
    assert expr.count('indexOf("!")') == 1
    assert 'tkU.substring(0, atU) + "~#"' in expr
    assert 't.startsWith("~#")' in expr and 't.startsWith("~!")' in expr
    assert 'json(string(base64.decode(t.substring(1, t.size()))))' in expr
    base64_alphabet = set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=")
    for tag in injection.ROLE_TAG.values():
        assert tag not in base64_alphabet
        assert tag != injection.PLACEHOLDER_PREFIX


def test_prompt_injection_skips_null_missing_and_other_content_types():
    from l03_adapters.agentgateway.injection import injection_body_expression

    expr = injection_body_expression((_reminder_item("a1b2", "user", "U"),))
    # Only a map with a list "messages" is touched; empty/missing lists pass through.
    assert "type(p) == type({}) ?" in expr
    assert 'type(coalesce(p["messages"], null)) == type([])' in expr
    assert 'p.with(b, b["messages"].with(msgs, msgs.size() == 0 ? r :' in expr
    # Only string and array content are rewritten; null/missing/other keeps msg.
    assert 'coalesce(msg["content"], null).with(c, type(c) == type("") ?' in expr
    assert ': type(c) == type([]) ?' in expr
    assert expr.count('msg.merge({"content":') == 2
    assert ": msg)" in expr


def test_prompt_injection_string_rebuild_trims_unicode_whitespace_and_removes_managed_blocks():
    from l03_adapters.agentgateway.injection import injection_body_expression

    expr = injection_body_expression((_reminder_item("a1b2", "user", "U"),))
    assert "rest.regexReplaceAll(" in expr
    for marker in ("\\x{00a0}", "\\x{3000}", "\\x{2028}", "\\x{2029}", "\\x{0085}"):
        assert marker in expr
    assert r"]+\\z" in expr
    assert ' + "\\n\\n" + ' in expr
    # Old blocks are removed by splitting on l02's open prefix and checking the
    # close marker carries the SAME 4-hex id (no RE2 backreferences needed).
    assert '.split("<!-- SLIPSTREAM-REMINDER:")' in expr
    assert ".substring(0, 4)" in expr
    assert 'rid.matches("^[0-9a-f]{4}$$")' in expr
    assert '"<!-- /SLIPSTREAM-REMINDER:" + rid' in expr
    assert 'rid + " -->' in expr
    assert "seg.indexOf(closing).with(at," in expr
    assert '.contains("SLIPSTREAM-REMINDER")' in expr
    assert "seg.substring(at + closing.size(), seg.size())" in expr


def test_prompt_injection_multimodal_keeps_original_parts_and_rebuilds_managed_part():
    from l02_domain.prompt_injection import reminder_block
    from l03_adapters.agentgateway.injection import injection_body_expression

    expr = injection_body_expression((_reminder_item("a1b2", "user", "U"),))
    # Filter drops only pure {"type":"text","text": managed blocks} parts.
    assert "c.filter(part, !(" in expr
    assert "size(part) == 2" in expr
    assert 'part["type"] == "text"' in expr
    assert 'tx.contains("<!-- SLIPSTREAM-REMINDER:")' in expr
    assert '.trim() == "")' in expr
    literal = json.dumps(reminder_block("a1b2", "U"), ensure_ascii=False).replace("$", "$$")
    assert '+ [{"type": "text", "text": ' + literal + "}]" in expr
