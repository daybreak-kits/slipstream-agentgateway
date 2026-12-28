"""ADR-106: user-managed prompt reminders (pure l02/l05 rules).

Every reminder has its own stable 4-hex id, free name, exactly one target role,
and a self-delimiting managed-block wire format. The old fixed lite/full/ultra
gears are gone: only enabled items reach the renderer IR, while the effective
preview keeps disabled rows in configured order for editing.
"""

from __future__ import annotations

import copy
import re

import pytest

from l01_core.errors import AppError
from l02_domain.ir import PromptInjectionItemSpec, PromptInjectionSpec
from l02_domain.prompt_injection import (
    PROMPT_INJECTION_ID_PATTERN,
    PROMPT_INJECTION_MARKER_PREFIX,
    PROMPT_INJECTION_ROLES,
    ReminderItem,
    normalize_reminder_text,
    reminder_block,
    reminder_close_marker,
    reminder_items,
    reminder_open_marker,
    reminder_payload,
    reminder_text_problem,
)
from l05_service.policy_store import (
    DEFAULT_POLICY_CONFIG,
    normalize_policy_config,
    policies_spec_from_config,
    prompt_injection_effective,
)


def _item(
    rid: str = "a3f9",
    name: str = "合规提醒",
    role: str = "system",
    text: str = "请先核对用户意图再回答。",
    *,
    enabled: bool = True,
) -> dict:
    return {"id": rid, "name": name, "role": role, "text": text, "enabled": enabled}


def test_normalize_reminder_text_trims_leading_and_trailing_unicode_whitespace():
    assert normalize_reminder_text("\u3000\t 正文内容 \r\n\u00a0") == "正文内容"
    assert normalize_reminder_text("正文\t\u3000") == "正文"
    assert normalize_reminder_text("   \t\u3000\u00a0") == ""
    assert normalize_reminder_text("") == ""


def test_reminder_markers_and_block_format_use_four_lowercase_hex_digits():
    pattern = re.compile(PROMPT_INJECTION_ID_PATTERN)
    for rid in ("a3f9", "0000", "ffff"):
        assert pattern.fullmatch(rid)
    for rid in ("A3F9", "a3f", "a3f99", "g3f9", "", "a3f9\n"):
        assert not pattern.fullmatch(rid)

    assert PROMPT_INJECTION_ROLES == ("system", "developer", "user", "assistant")
    assert PROMPT_INJECTION_MARKER_PREFIX == "SLIPSTREAM-REMINDER"
    assert reminder_open_marker("a3f9") == "<!-- SLIPSTREAM-REMINDER:a3f9 -->"
    assert reminder_close_marker("a3f9") == "<!-- /SLIPSTREAM-REMINDER:a3f9 -->"
    assert reminder_block("a3f9", "正文") == "\n".join(
        (
            "<!-- SLIPSTREAM-REMINDER:a3f9 -->",
            "正文",
            "<!-- /SLIPSTREAM-REMINDER:a3f9 -->",
        )
    )


def test_reminder_text_problem_rejects_the_reserved_marker_substring():
    assert reminder_text_problem("普通正文，不包含保留标记。") is None
    problem = reminder_text_problem("前文\nSLIPSTREAM-REMINDER:a3f9\n后文")
    assert problem is not None
    assert PROMPT_INJECTION_MARKER_PREFIX in problem
    assert "保留" in problem


def test_reminder_payload_and_reminder_items_roundtrip_configured_fields():
    raw_items = [
        _item("a3f9", "系统提醒", "system", "系统正文", enabled=True),
        _item("b2c1", "用户提醒", "user", "用户正文", enabled=False),
    ]
    parsed = reminder_items({"items": raw_items})
    assert parsed == (
        ReminderItem("a3f9", "系统提醒", "system", "系统正文", True),
        ReminderItem("b2c1", "用户提醒", "user", "用户正文", False),
    )
    assert reminder_payload(parsed[0]) == raw_items[0]
    assert reminder_payload(parsed[1]) == raw_items[1]
    assert set(reminder_payload(parsed[0])) == {"id", "name", "role", "text", "enabled"}
    assert reminder_items(None) == ()
    assert reminder_items({}) == ()
    assert reminder_items({"items": []}) == ()


def test_policies_spec_keeps_only_enabled_reminders_in_configured_order():
    items = [
        _item("a3f9", "系统一", "system", "系统提醒一", enabled=True),
        _item("b2c1", "停用的用户提醒", "user", "停用正文", enabled=False),
        _item("c0de", "用户二", "user", "用户提醒二", enabled=True),
        _item("d00d", "助手提醒", "assistant", "助手提醒正文", enabled=True),
    ]
    spec = policies_spec_from_config({"prompt_injection": {"items": items}})
    assert spec.prompt_injection == PromptInjectionSpec(
        items=(
            PromptInjectionItemSpec("a3f9", "系统一", "system", "系统提醒一", True),
            PromptInjectionItemSpec("c0de", "用户二", "user", "用户提醒二", True),
            PromptInjectionItemSpec("d00d", "助手提醒", "assistant", "助手提醒正文", True),
        )
    )
    assert policies_spec_from_config({}).prompt_injection is None


@pytest.mark.parametrize(
    "raw",
    [
        {"items": []},
        {},
        {"items": [_item("a3f9", enabled=False), _item("b2c1", role="user", enabled=False)]},
    ],
)
def test_policies_spec_returns_none_when_no_reminder_is_enabled(raw):
    assert policies_spec_from_config({"prompt_injection": raw}).prompt_injection is None


@pytest.mark.parametrize(
    ("raw", "needle"),
    [
        ([], "必须是对象"),
        ({"items": {}}, "必须是数组"),
        ({"items": ["not-an-object"]}, "每一项必须是对象"),
        ({"items": [_item("A3F9")]}, "4 位小写十六进制"),
        ({"items": [_item("a3f")]}, "4 位小写十六进制"),
        ({"items": [_item("")]}, "4 位小写十六进制"),
        ({"items": [_item(role="tool")]}, "目标角色不支持"),
        ({"items": [_item(role="")]}, "目标角色不支持"),
        ({"items": [_item(text="")]}, "正文不能为空"),
        ({"items": [_item(text=" \t\u3000 ")]}, "正文不能为空"),
        ({"items": [_item(text="前缀 SLIPSTREAM-REMINDER:a3f9 后缀")]}, "SLIPSTREAM-REMINDER"),
    ],
)
def test_policies_spec_rejects_malformed_persisted_reminders(raw, needle):
    with pytest.raises(AppError) as excinfo:
        policies_spec_from_config({"prompt_injection": raw})
    assert needle in excinfo.value.message


@pytest.mark.parametrize("second_enabled", [True, False])
def test_policies_spec_rejects_duplicate_ids_even_when_one_is_disabled(second_enabled):
    config = {
        "prompt_injection": {
            "items": [
                _item("a3f9"),
                _item("a3f9", "重复", "user", "另一条正文", enabled=second_enabled),
            ]
        }
    }
    with pytest.raises(AppError) as excinfo:
        policies_spec_from_config(config)
    assert "ID 重复：a3f9" in excinfo.value.message


def test_prompt_injection_effective_keeps_only_items_in_order_including_disabled():
    items = [
        _item("a3f9", "系统提醒", "system", "系统正文", enabled=True),
        _item("b2c1", "停用提醒", "developer", "停用正文", enabled=False),
        _item("c0de", "用户提醒", "user", "用户正文", enabled=True),
    ]
    block = prompt_injection_effective({"prompt_injection": {"items": items}})
    assert block == {"items": items}
    assert set(block) == {"items"}
    assert prompt_injection_effective({}) == {"items": []}
    assert prompt_injection_effective({"prompt_injection": {"items": []}}) == {"items": []}


def test_normalize_policy_config_ignores_legacy_gear_and_overrides():
    assert DEFAULT_POLICY_CONFIG["prompt_injection"] == {"items": []}
    legacy = {
        "prompt_injection": {
            "gear": "full",
            "overrides": {"full": "SLIPSTREAM-REMINDER\n旧的固定档位覆盖"},
        }
    }
    snapshot = copy.deepcopy(legacy)
    normalized = normalize_policy_config(legacy)
    assert normalized["prompt_injection"] == {"items": []}
    assert legacy == snapshot
    assert prompt_injection_effective(legacy) == {"items": []}
    assert policies_spec_from_config(legacy).prompt_injection is None

    mixed = {"prompt_injection": {"gear": "lite", "items": [_item()]}}
    assert normalize_policy_config(mixed)["prompt_injection"] == {"items": [_item()]}
    assert normalize_policy_config({})["prompt_injection"] == {"items": []}
