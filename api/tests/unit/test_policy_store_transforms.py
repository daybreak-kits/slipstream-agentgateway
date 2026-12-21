"""全局策略侧把配置转成规格的「有配置才算数」判定（票 211，2026-12-20 核实）。

不改这一处，只配直通的 global_rules 会在四段全空的判定里直接返回 None，
直通文本被静默丢弃。两个直通键都要算进「有配置」。
"""

from __future__ import annotations

import pytest

from l01_core.errors import AppError
from l02_domain.ir import TransformsSpec
from l05_service.policy_store import policies_spec_from_config

REQUEST_RAW = 'json(request.body).with(b, b.merge({"temperature": 0.0}))'


def test_global_rules_with_only_request_body_raw_survive_the_empty_check():
    spec = policies_spec_from_config(
        {"transformations": {"global_rules": {"request_body_raw": REQUEST_RAW}}}
    )
    assert spec.global_transformations is not None
    assert spec.global_transformations.request_body_raw == REQUEST_RAW
    assert spec.global_transformations != TransformsSpec()


def test_global_rules_with_only_response_body_raw_are_rejected_temporarily():
    with pytest.raises(AppError) as excinfo:
        policies_spec_from_config(
            {"transformations": {"global_rules": {"response_body_raw": "response.body"}}}
        )
    assert "响应体直通暂不接受保存，界面开关未接入" in excinfo.value.message


def test_global_rules_without_any_transforms_stay_none():
    spec = policies_spec_from_config({"transformations": {"global_rules": {}}})
    assert spec.global_transformations is None
    spec = policies_spec_from_config({"transformations": {"global_rules": None}})
    assert spec.global_transformations is None
