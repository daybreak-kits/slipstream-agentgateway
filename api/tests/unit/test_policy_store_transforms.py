"""全局策略侧把配置转成规格的「有配置才算数」判定（票 211，2026-12-20 核实）。

不改这一处，只配直通的 global_rules 会在四段全空的判定里直接返回 None，
直通文本被静默丢弃。两个直通键都要算进「有配置」。
"""

from __future__ import annotations

from l02_domain.ir import TransformsSpec
from l05_service.policy_store import policies_spec_from_config

REQUEST_RAW = 'json(request.body).with(b, b.merge({"temperature": 0.0}))'
RESPONSE_RAW = 'toJson(json(response.body).with(b, b.merge({"x-slipstream": "on"})))'


def test_global_rules_with_only_request_body_raw_survive_the_empty_check():
    spec = policies_spec_from_config(
        {"transformations": {"global_rules": {"request_body_raw": REQUEST_RAW}}}
    )
    assert spec.global_transformations is not None
    assert spec.global_transformations.request_body_raw == REQUEST_RAW
    assert spec.global_transformations != TransformsSpec()


def test_global_rules_with_only_response_body_raw_survive_the_empty_check():
    """票 217：全局只配响应体直通也不能塌缩成 None（否则读回/下发时静默丢弃）。"""
    spec = policies_spec_from_config(
        {"transformations": {"global_rules": {"response_body_raw": RESPONSE_RAW}}}
    )
    assert spec.global_transformations is not None
    assert spec.global_transformations.response_body_raw == RESPONSE_RAW
    assert spec.global_transformations != TransformsSpec()


def test_global_rules_without_any_transforms_stay_none():
    spec = policies_spec_from_config({"transformations": {"global_rules": {}}})
    assert spec.global_transformations is None
    spec = policies_spec_from_config({"transformations": {"global_rules": None}})
    assert spec.global_transformations is None
