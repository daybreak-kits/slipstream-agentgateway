"""票 215：提示词注入挡位、覆盖与有效态块（l02 / l05 的纯规则）。

预设文本是后端单份常量；自定义覆盖存策略配置。有效态在同一块里给出
生效档、标记、三段预设与全部自定义覆盖，前端一次取全。
"""

from __future__ import annotations

import pytest

from l01_core.errors import AppError
from l02_domain.prompt_injection import (
    PROMPT_INJECTION_MARKER,
    prompt_injection_preset,
)
from l05_service.policy_store import policies_spec_from_config, prompt_injection_effective

LITE_CUSTOM = PROMPT_INJECTION_MARKER + "\nlite 自定义覆盖：先核对用户意图再回答。"
FULL_CUSTOM = PROMPT_INJECTION_MARKER + "\nfull 自定义覆盖：先给结论，再给依据。"


def test_policies_spec_uses_only_the_active_gears_custom_override():
    spec = policies_spec_from_config(
        {
            "prompt_injection": {
                "gear": "full",
                "overrides": {"lite": LITE_CUSTOM, "full": FULL_CUSTOM},
            }
        }
    )
    assert spec.prompt_injection is not None
    assert spec.prompt_injection.gear == "full"
    assert spec.prompt_injection.override == FULL_CUSTOM


def test_policies_spec_off_never_carries_an_override_even_when_overrides_exist():
    spec = policies_spec_from_config(
        {
            "prompt_injection": {
                "gear": "off",
                "overrides": {"full": FULL_CUSTOM},
            }
        }
    )
    assert spec.prompt_injection is None


def test_policies_spec_without_override_leaves_override_empty_for_the_renderer():
    spec = policies_spec_from_config({"prompt_injection": {"gear": "ultra"}})
    assert spec.prompt_injection is not None
    assert spec.prompt_injection.gear == "ultra"
    assert spec.prompt_injection.override == ""


def test_policies_spec_rejects_stored_override_without_the_marker_first_line():
    with pytest.raises(AppError) as excinfo:
        policies_spec_from_config(
            {"prompt_injection": {"gear": "lite", "overrides": {"lite": "没有标记的覆盖"}}}
        )
    assert "首行必须是固定标记 " + PROMPT_INJECTION_MARKER in excinfo.value.message


def test_prompt_injection_effective_block_carries_presets_overrides_and_all_customized():
    block = prompt_injection_effective(
        {
            "prompt_injection": {
                "gear": "full",
                "overrides": {"lite": LITE_CUSTOM, "full": FULL_CUSTOM},
            }
        }
    )
    assert block["gear"] == "full"
    assert block["marker"] == PROMPT_INJECTION_MARKER
    assert [item["gear"] for item in block["gears"]] == ["lite", "full", "ultra"]
    assert block["customized"] == ["lite", "full"]
    assert block["active_text"] == FULL_CUSTOM
    by_gear = {item["gear"]: item for item in block["gears"]}
    assert by_gear["lite"]["preset"] == prompt_injection_preset("lite")
    assert by_gear["lite"]["override"] == LITE_CUSTOM
    assert by_gear["lite"]["effective_text"] == LITE_CUSTOM
    assert by_gear["lite"]["customized"] is True
    assert by_gear["full"]["effective_text"] == FULL_CUSTOM
    assert by_gear["ultra"]["override"] == ""
    assert by_gear["ultra"]["customized"] is False
    assert by_gear["ultra"]["effective_text"] == prompt_injection_preset("ultra")
