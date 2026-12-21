"""Storage codec invariants (v2 verbs, ADR-009): protected headers, fallback-last,
unknown op/mode rejection, body model/stream allowed (W2), roundtrip."""

from __future__ import annotations

import pytest

from l01_core.errors import AppError
from l02_domain.ir import TransformsSpec
from l02_domain.transforms_codec import (
    parse_transforms,
    transforms_from_json,
    transforms_to_json,
)


def test_protected_header_update_rejected():
    payload = {"request_headers": [{"op": "update", "name": "Authorization", "value": "x"}]}
    with pytest.raises(AppError) as excinfo:
        parse_transforms(payload)
    assert "authorization" in excinfo.value.message.lower()


def test_protected_header_copy_target_rejected():
    payload = {
        "request_headers": [
            {"op": "copy", "name": "x-trace", "source_name": "x-src", "target_name": "Host"}
        ]
    }
    with pytest.raises(AppError) as excinfo:
        parse_transforms(payload)
    assert "受保护的响应头" in excinfo.value.message


def test_rename_expansion_is_copy_then_delete_rows():
    parsed = parse_transforms(
        {
            "request_headers": [
                {"op": "copy", "name": "x-old", "source_name": "x-old", "target_name": "x-new"},
                {"op": "delete", "name": "x-old"},
            ]
        }
    )
    assert [rule.op for rule in parsed.request_headers] == ["copy", "delete"]


def test_header_copy_without_source_rejected():
    payload = {"request_headers": [{"op": "copy", "name": "x-a", "target_name": "x-b"}]}
    with pytest.raises(AppError) as excinfo:
        parse_transforms(payload)
    assert "source_name" in excinfo.value.message


def test_conditional_after_fallback_rejected():
    payload = {
        "request_headers": [
            {"op": "update", "name": "x-a", "value": "1"},
            {
                "op": "update",
                "name": "x-b",
                "value": "2",
                "conditions": [{"field": "model", "mode": "full", "value": "glm-5.3"}],
            },
        ]
    }
    with pytest.raises(AppError) as excinfo:
        parse_transforms(payload)
    assert "兜底规则必须放在最后" in excinfo.value.message


def test_unknown_op_rejected():
    with pytest.raises(AppError):
        parse_transforms({"request_body": [{"op": "explode", "path": "a"}]})


def test_removed_verbs_rejected():
    for op in ("set", "add", "remove", "rename"):
        with pytest.raises(AppError):
            parse_transforms({"request_headers": [{"op": op, "name": "x-a", "value": "1"}]})


def test_unknown_condition_mode_rejected():
    payload = {
        "request_body": [
            {
                "op": "update",
                "path": "temperature",
                "value": "0.2",
                "conditions": [{"field": "model", "mode": "approx", "value": "x"}],
            }
        ]
    }
    with pytest.raises(AppError):
        parse_transforms(payload)


def test_body_model_stream_paths_allowed():
    # W2 (user decision): body rules may rewrite ANY path including model/stream;
    # the consequence is the administrator's, so the codec no longer rejects it.
    for path in ("model", "model.id", "stream", "stream.options"):
        parsed = parse_transforms({"request_body": [{"op": "update", "path": path, "value": "x"}]})
        assert parsed.request_body[0].path == path


def test_body_list_index_path_rejected_with_row_number():
    """Ticket 124 probe: index writes cannot compile, so reject them at save time."""
    payload = {
        "request_body": [
            {"op": "update", "path": "temperature", "value": "0.2"},
            {"op": "update", "path": "messages.0.role", "value": "system"},
        ]
    }
    with pytest.raises(AppError) as excinfo:
        parse_transforms(payload)
    message = excinfo.value.message
    assert message.startswith("request_body 第 2 行：")
    assert "数组下标" in message
    assert "messages.0.role" in message


def test_unknown_segment_rejected():
    with pytest.raises(AppError) as excinfo:
        parse_transforms({"request_bodyz": []})
    assert "未知的规则段" in excinfo.value.message


def test_condition_field_may_use_list_index():
    # Conditions support integer indexes; only the action path cannot write them.
    parsed = parse_transforms(
        {
            "request_body": [
                {
                    "op": "update",
                    "path": "temperature",
                    "value": "0.2",
                    "conditions": [
                        {"field": "messages.0.role", "mode": "full", "value": "developer"}
                    ],
                }
            ]
        }
    )
    assert parsed.request_body[0].conditions[0].field == "messages.0.role"


def test_roundtrip_json_stable():
    payload = {
        "request_headers": [{"op": "update", "name": "x-trace", "value": "slipstream"}],
        "request_body": [
            {
                "op": "update",
                "path": "temperature",
                "value": "0.2",
                "conditions": [{"field": "model", "mode": "full", "value": "glm-5.3"}],
            },
            {"op": "create", "path": "metadata.trace", "value": "t1"},
        ],
        "response_headers": [{"op": "append", "name": "x-served-by", "value": "/slipstream"}],
    }
    raw = transforms_to_json(parse_transforms(payload))
    spec = transforms_from_json(raw)
    assert raw == transforms_to_json(spec)
    assert transforms_from_json("") is None
    assert transforms_from_json("{}") is None


def test_request_params_roundtrip_and_absent_key_for_legacy_documents():
    spec = parse_transforms(
        {
            "request_params": [
                {
                    "field": "temperature",
                    "expression": 'llmRequest.messages[0].role == "developer" ? 0.42 : 0.9',
                }
            ]
        }
    )
    assert [(row.field, row.expression) for row in spec.request_params] == [
        ("temperature", 'llmRequest.messages[0].role == "developer" ? 0.42 : 0.9')
    ]
    assert '"request_params":[{"field":"temperature"' in transforms_to_json(spec)
    legacy = parse_transforms({"request_body": [{"op": "delete", "path": "x-flag"}]})
    assert "request_params" not in transforms_to_json(legacy)


def test_request_params_field_must_be_a_top_level_identifier():
    with pytest.raises(AppError) as excinfo:
        parse_transforms({"request_params": [{"field": "messages.0.role", "expression": "1"}]})
    assert "顶层字段" in excinfo.value.message
    with pytest.raises(AppError) as excinfo:
        parse_transforms({"request_params": [{"field": "messages[0].role", "expression": "1"}]})
    assert "顶层字段" in excinfo.value.message


def test_request_params_reject_duplicates_and_empty_expression():
    with pytest.raises(AppError) as excinfo:
        parse_transforms(
            {
                "request_params": [
                    {"field": "temperature", "expression": "1.0"},
                    {"field": "temperature", "expression": "2.0"},
                ]
            }
        )
    assert "重复" in excinfo.value.message
    with pytest.raises(AppError) as excinfo:
        parse_transforms({"request_params": [{"field": "temperature", "expression": "  "}]})
    assert "expression" in excinfo.value.message


def test_request_params_alone_do_not_collapse_to_an_empty_spec():
    spec = parse_transforms({"request_params": [{"field": "top_p", "expression": "1.0"}]})
    assert spec.request_params and spec.request_body == ()


RAW_REQUEST_EXPRESSION = (
    'json(request.body).with(b, b.merge({"temperature": 0.0})) == null '
    '? request.body : toJson(json(request.body).with(b, b.merge({"temperature": 0.0})))'
)


def test_request_body_raw_roundtrip_and_absent_key_for_legacy_documents():
    """票 211（ADR-067）：直通文本进 IR 与存储；空则不写键，老文档字节不变。"""
    spec = parse_transforms({"request_body_raw": RAW_REQUEST_EXPRESSION})
    assert spec.request_body_raw == RAW_REQUEST_EXPRESSION
    assert spec.request_body == ()
    raw = transforms_to_json(spec)
    assert '"request_body_raw"' in raw
    assert transforms_from_json(raw) == spec
    # 空白文本等于未配置：不写该键，结构与老文档一致。
    blank = transforms_to_json(parse_transforms({"request_body_raw": "   "}))
    assert "request_body_raw" not in blank
    legacy = parse_transforms({"request_body": [{"op": "delete", "path": "x-flag"}]})
    assert "request_body_raw" not in transforms_to_json(legacy)
    assert "response_body_raw" not in transforms_to_json(legacy)


def test_response_body_raw_is_carried_by_the_storage_encoder():
    """两个直通键都铺进存储与 IR（票 217 复用同一条通路）；上游存储列真出现该键时读回拒绝。

    上游详情页不接受响应体直通（票 211 定死的永久文案，票 217 不另立判定），
    全局级的放开由 parse_transforms(level="global") 与下面的用例钉住。
    """
    from l02_domain.ir import TransformsSpec

    raw = transforms_to_json(TransformsSpec(response_body_raw="response.body"))
    assert '"response_body_raw"' in raw
    with pytest.raises(AppError) as excinfo:
        transforms_from_json(raw)
    assert "响应体改写只在网关策略 › 流量策略 › 全局改写规则里生效" in excinfo.value.message


def test_structured_rows_and_raw_text_same_segment_rejected():
    """同一段的结构化行与直通文本同时非空：后端拒绝并写清「该段只能二选一」。"""
    with pytest.raises(AppError) as excinfo:
        parse_transforms(
            {
                "request_body": [{"op": "update", "path": "temperature", "value": "0.2"}],
                "request_body_raw": RAW_REQUEST_EXPRESSION,
            }
        )
    assert "该段只能二选一" in excinfo.value.message
    assert "request_body" in excinfo.value.message
    with pytest.raises(AppError) as excinfo:
        parse_transforms(
            {
                "response_body": [{"op": "update", "path": "usage", "value": "x"}],
                "response_body_raw": "response.body",
            },
            level="global",
        )
    assert "该段只能二选一" in excinfo.value.message
    assert "response_body" in excinfo.value.message


def test_response_body_raw_rejected_at_upstream_level_with_permanent_wording():
    """上游详情页改写编辑器不接受响应体直通：保存期拒绝（永久文案，票 217 不另立判定）。"""
    with pytest.raises(AppError) as excinfo:
        parse_transforms({"response_body_raw": "response.body"})
    assert "响应体改写只在网关策略 › 流量策略 › 全局改写规则里生效" in excinfo.value.message
    # 结构化的响应体行不受影响：模型级渲染的既有能力拒绝（adapter）不在这里。
    parsed = parse_transforms({"response_body": [{"op": "update", "path": "a", "value": "b"}]})
    assert parsed.response_body[0].path == "a"


def test_response_body_raw_accepted_at_global_level_and_roundtrips():
    """票 217：全局改写规则接受响应体直通（票 211 的临时拒绝整段删掉），空则不写键。"""
    raw = 'toJson(json(response.body).with(b, b.merge({"x-slipstream": "on"})))'
    spec = parse_transforms({"response_body_raw": raw}, level="global")
    assert spec.response_body_raw == raw
    assert spec.response_body == ()
    encoded = transforms_to_json(spec)
    assert '"response_body_raw"' in encoded
    blank = transforms_to_json(parse_transforms({"response_body_raw": "   "}, level="global"))
    assert "response_body_raw" not in blank


def test_response_body_raw_alone_does_not_collapse_to_an_empty_spec():
    """只配响应体直通不配结构化行时，整份解析不得返回空规格（票 217，全局级）。"""
    spec = parse_transforms({"response_body_raw": "response.body"}, level="global")
    assert spec.response_body_raw == "response.body"
    assert spec != TransformsSpec()


def test_request_body_raw_alone_does_not_collapse_to_an_empty_spec():
    """空判定（2026-12-20 核实）：只配直通不配结构化行时，整份解析不得返回空规格。"""
    spec = parse_transforms({"request_body_raw": RAW_REQUEST_EXPRESSION})
    # 塌缩成 TransformsSpec() 会让 transforms_to_json 写出 "{}"，直通文本被静默丢弃。
    assert spec.request_body_raw == RAW_REQUEST_EXPRESSION


def test_raw_key_must_be_a_string():
    with pytest.raises(AppError) as excinfo:
        parse_transforms({"request_body_raw": ["not", "a", "string"]})
    assert "request_body_raw" in excinfo.value.message
    assert "字符串" in excinfo.value.message
    with pytest.raises(AppError) as excinfo:
        parse_transforms({"response_body_raw": 123}, level="global")
    assert "response_body_raw" in excinfo.value.message


# ---------------------------------------------------------------------------
# 票 214（ADR-068）：请求体改写 vs 模型级提示词注入的同槽互斥（保存期判定）。
# 与票 211 的「该段只能二选一」是同一校验层的两条不同规则：作用域不同、文案不同
# （「该段只能二选一」 vs 「请先移除其一」），共用 parse_transforms 这一个入口。
# ---------------------------------------------------------------------------


BODY_ROW = {"op": "update", "path": "temperature", "value": "0.2"}
RAW_BODY = 'toJson(json(request.body).with(b, b.merge({"temperature": 0.0})))'


def test_injection_on_rejects_request_body_rows_at_the_upstream_entrance():
    """注入开启时，上游入口保存请求体改写行被拒：文案写「请先移除其一」并指明位置。"""
    with pytest.raises(AppError) as excinfo:
        parse_transforms(
            {"request_body": [BODY_ROW]}, injection_on=True, location="上游 echo（改写规则）"
        )
    assert "请先移除其一" in excinfo.value.message
    assert "上游 echo（改写规则）" in excinfo.value.message


def test_injection_on_rejects_request_body_raw_at_both_levels():
    """直通文本同样占请求体挂载键：上游与全局两个层级都拒。"""
    for level in ("upstream", "global"):
        with pytest.raises(AppError) as excinfo:
            parse_transforms(
                {"request_body_raw": RAW_BODY},
                level=level,
                injection_on=True,
                location="上游 echo（改写规则）",
            )
        assert "请先移除其一" in excinfo.value.message


def test_injection_off_keeps_accepting_request_body_rewrites():
    """默认挡 off：请求体改写照常保存，互斥不误伤。"""
    spec = parse_transforms({"request_body": [BODY_ROW]})
    assert spec.request_body[0].path == "temperature"
    spec = parse_transforms({"request_body_raw": RAW_BODY})
    assert spec.request_body_raw == RAW_BODY


def test_injection_on_accepts_documents_without_request_body_rewrite():
    """注入开启时，只配头改写/参数表达式/响应体改写的文档不受影响。"""
    spec = parse_transforms(
        {
            "request_headers": [{"op": "update", "name": "x-trace", "value": "t"}],
            "response_headers": [{"op": "delete", "name": "x-debug"}],
            "request_params": [{"field": "temperature", "expression": "0.1"}],
        },
        injection_on=True,
        location="上游 echo（改写规则）",
    )
    assert spec.request_headers[0].name == "x-trace"


def test_request_body_rewrite_in_detects_rows_and_raw_from_stored_payload():
    """策略保存入口扫已存上游用：结构化行与直通文本都算请求体改写，其余不算。"""
    from l02_domain.transforms_codec import request_body_rewrite_in

    assert request_body_rewrite_in({"request_body": [BODY_ROW]}) is True
    assert request_body_rewrite_in({"request_body_raw": RAW_BODY}) is True
    assert request_body_rewrite_in({"request_body_raw": "   "}) is False
    assert (
        request_body_rewrite_in({"request_headers": [{"op": "update", "name": "a", "value": "b"}]})
        is False
    )
    assert request_body_rewrite_in({}) is False
    assert request_body_rewrite_in(None) is False
    assert request_body_rewrite_in("not-a-dict") is False


def test_injection_conflict_message_lists_every_conflict_location():
    """两个保存入口的文案同源：多个冲突位置逐一点名，只含一条规则文案。"""
    from l02_domain.transforms_codec import injection_conflict_message

    message = injection_conflict_message(["位置甲", "位置乙"])
    assert "请先移除其一" in message
    assert "位置甲" in message and "位置乙" in message
