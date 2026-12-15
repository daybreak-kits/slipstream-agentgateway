"""票 175：上游错误响应内容（下游响应体前缀）的采集、截断与脱敏。

三条事实分别在各自的一层上成立：渲染层只负责让基座网关把前缀写进请求属性，
适配器负责把 base64 前缀还原成文本并在入库前截断、脱敏，读侧不再重复加工。
"""

from __future__ import annotations

import base64
import json
import sqlite3

from l02_domain.redaction import MAX_ERROR_BODY_BYTES, redact_secrets, truncate_utf8
from l03_adapters.agentgateway.usage import fetch_events

_AG_SCHEMA = """
CREATE TABLE request_logs (
    id TEXT PRIMARY KEY, started_at TEXT, completed_at TEXT,
    duration_ms INTEGER, trace_id TEXT, span_id TEXT,
    http_status INTEGER, error TEXT, gen_ai_operation_name TEXT,
    gen_ai_provider_name TEXT, gen_ai_request_model TEXT,
    gen_ai_response_model TEXT, input_tokens INTEGER,
    output_tokens INTEGER, total_tokens INTEGER, cost REAL,
    agentgateway_user TEXT, agentgateway_group TEXT,
    user_agent_name TEXT, has_payload INTEGER, attributes_json TEXT,
    cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER,
    reasoning_tokens INTEGER, time_to_first_token_ms INTEGER,
    time_per_output_token_ms INTEGER
);
"""

BODY = (
    '{"error": {"message": "model not found: 上游没有这个模型", "type": "invalid_request_error"}}'
)


def _fetch_one(row: dict):
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    try:
        conn.executescript(_AG_SCHEMA)
        columns = ", ".join(row)
        placeholders = ", ".join("?" for _ in row)
        conn.execute(
            f"INSERT INTO request_logs ({columns}) VALUES ({placeholders})",
            tuple(row.values()),
        )
        return fetch_events(conn, None).events[0]
    finally:
        conn.close()


def _row(**overrides) -> dict:
    row = {
        "id": "evt_body",
        "started_at": "2026-12-15T10:00:00.000000+00:00",
        "http_status": 400,
        "gen_ai_provider_name": "ups_one#1",
        "gen_ai_request_model": "up-model",
        "gen_ai_response_model": "up-model",
    }
    row.update(overrides)
    return row


def _attrs(**values) -> str:
    return json.dumps(values, ensure_ascii=False)


def _wire_body(text: str) -> str:
    """基座网关在 attributes_json 里写的是 base64（CEL bytes）。"""
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


def test_wire_body_prefix_becomes_a_plain_text_fact() -> None:
    event = _fetch_one(_row(attributes_json=_attrs(upstream_error_body=_wire_body(BODY))))

    # 事实字段是解码后的原文，读侧不必知道 base64 这回事。
    assert event.upstream_error_body == BODY
    # 附件里也换成明文：诊断附件不再带一份 base64，也不会把体积放大两倍。
    attachment = json.loads(event.raw_json)
    stored = json.loads(attachment["attributes_json"])["upstream_error_body"]
    assert stored == BODY
    assert _wire_body(BODY) not in event.raw_json


def test_row_without_the_attribute_has_no_body() -> None:
    event = _fetch_one(_row(attributes_json=_attrs()))

    assert event.upstream_error_body == ""
    assert "upstream_error_body" not in event.raw_json


def test_success_row_keeps_the_empty_prefix() -> None:
    # 渲染层的条件表达式在 2xx 上给空串；空串不是「有正文」。
    event = _fetch_one(_row(http_status=200, attributes_json=_attrs(upstream_error_body="")))

    assert event.upstream_error_body == ""


def test_body_is_redacted_before_it_is_stored() -> None:
    leaked = (
        '{"error": {"message": "bad key: Authorization: Bearer sk-live-0123456789abcdef"}}'
        ' api_key="sk-live-fedcba9876543210"'
    )
    event = _fetch_one(_row(attributes_json=_attrs(upstream_error_body=_wire_body(leaked))))

    assert "sk-live-0123456789abcdef" not in event.upstream_error_body
    assert "sk-live-fedcba9876543210" not in event.upstream_error_body
    assert "bad key" in event.upstream_error_body  # 其余内容保留


def test_body_is_truncated_to_eight_kilobytes_before_storage() -> None:
    long_body = '{"error": {"message": "' + ("错" * 5000) + '"}}'
    event = _fetch_one(_row(attributes_json=_attrs(upstream_error_body=_wire_body(long_body))))

    assert len(event.upstream_error_body.encode("utf-8")) <= MAX_ERROR_BODY_BYTES
    assert event.upstream_error_body.startswith('{"error": {"message": "错')
    # 截断落在字符边界上：解码回来仍是合法 UTF-8（没有半个汉字）。
    event.upstream_error_body.encode("utf-8").decode("utf-8")


def test_undecodable_prefix_degrades_to_the_wire_text() -> None:
    # 防御：万一属性不是 base64（旧基座或人工注入），保留原文而不是抛错。
    event = _fetch_one(_row(attributes_json=_attrs(upstream_error_body="plain text body")))

    assert event.upstream_error_body == "plain text body"


def test_redact_secrets_masks_the_known_shapes() -> None:
    text = (
        "Authorization: Bearer abcdef1234567890 "
        '{"api_key": "sk-proj-abcdef123456", "password": "hunter2"} '
        "sk-short-1234567890"
    )
    redacted = redact_secrets(text)

    for secret in ("abcdef1234567890", "sk-proj-abcdef123456", "hunter2", "sk-short-1234567890"):
        assert secret not in redacted
    assert "Authorization" in redacted  # 字段名留着，值被替换


def test_truncate_utf8_keeps_whole_characters() -> None:
    text = "错" * 4000  # 12000 bytes

    cut = truncate_utf8(text, 1024)

    assert len(cut.encode("utf-8")) <= 1024
    assert cut == text[: len(cut)]  # 只砍尾巴，不改内容


def test_the_renderer_and_the_reader_agree_on_the_attribute_name() -> None:
    """渲染层写的键与服务层读的键是同一个（两侧不许互相导入，靠这条锁住）。"""
    from l03_adapters.agentgateway.usage import ERROR_BODY_ATTR as adapter_key
    from l05_service.log_search import ERROR_BODY_ATTR as service_key

    assert adapter_key == service_key == "upstream_error_body"
