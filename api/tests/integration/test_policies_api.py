"""Ticket 11: editable policies/guardrails/MCP with explicit capability refusals.

Every write is validated through the same IR -> adapter pipeline as apply, so
these tests pin both the happy path (stored + rendered) and the refusal path
(422/409, nothing silently dropped).
"""

from __future__ import annotations

import json

import pytest
from sqlalchemy import select
from tests.conftest import seed_channel

from l04_repo.orm import ConfigRevisionORM, SettingsORM
from l04_repo.repository import ensure_settings_row
from l05_service.policy_store import policies_spec_from_config


def _policy_body(**overrides) -> dict:
    return {"config": overrides}


def _prompt_item(
    rid: str = "a3f9",
    *,
    name: str = "合规提醒",
    role: str = "system",
    text: str = "请先核对用户意图再回答。",
    enabled: bool = True,
) -> dict:
    return {"id": rid, "name": name, "role": role, "text": text, "enabled": enabled}


def _prompt_injection_errors(client, prompt_injection: object) -> list[str]:
    response = client.put("/api/v1/policies", json=_policy_body(prompt_injection=prompt_injection))
    assert response.status_code == 422, response.text
    body = response.json()
    assert body["code"] == "VALIDATION_ERROR"
    errors = body["details"]["errors"]
    assert errors
    return errors


def _assert_saved_temperature_row(transforms: dict) -> None:
    """Stored upstream transforms are canonical rows (defaults filled in)."""
    rows = transforms["request_body"]
    assert len(rows) == 1
    assert rows[0]["op"] == "update"
    assert rows[0]["path"] == "temperature"
    assert rows[0]["value"] == "0.2"


def test_policies_get_exposes_editable_config_and_capabilities(client):
    response = client.get("/api/v1/policies")
    assert response.status_code == 200
    body = response.json()
    assert body["config"]["cors"]["enabled"] is False
    assert body["config"]["api_key"] == {"enabled": True, "mode": "strict"}
    assert body["config"]["retry"] is None
    assert body["config"]["health"] is None
    assert body["defaults"]["transformations"]["default_response_header_deletes"] == [
        "server",
        "x-powered-by",
    ]
    # M3 (ADR-024): retry renders as top-level route policy -> management surface
    # reopens; health marks + eviction are per-model configurable.
    assert body["capabilities"]["retry"]["supported"] is True
    assert body["capabilities"]["health"]["supported"] is True
    # ADR-028: attempt-chain observation is an adapter capability, not a policy.
    assert body["capabilities"]["request_attempts"]["supported"] is True
    assert body["capabilities"]["request_attempts"]["verified"] is True
    assert "tracing" not in body["effective"]
    # Default-off semantic: absent blocks mean the current behavior.
    assert body["effective"]["retry"] is None
    assert body["effective"]["health"] is None
    assert body["capabilities"]["guardrails_webhook"]["supported"] is True
    assert body["effective"]["key_auth"]["enabled"] is True
    assert body["counts"]["upstreams"] == 0
    assert body["updated_at_ms"] > 0


def test_put_policies_persists_and_previews_effective_data_plane(client):
    payload = _policy_body(
        cors={
            "enabled": True,
            "allow_origins": ["https://app.example"],
            "allow_credentials": False,
            "expose_headers": ["x-request-id"],
            "allow_methods": [],
            "allow_headers": [],
            "max_age": 600,
        },
        api_key={"enabled": False, "mode": "strict"},
        local_rate_limit={"requests_per_minute": 120, "tokens_per_minute": 5000},
        timeout={"request_timeout": "60s"},
    )
    response = client.put("/api/v1/policies", json=payload)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["config"]["timeout"]["request_timeout"] == "60s"
    assert body["config"]["api_key"]["enabled"] is False
    assert body["effective"]["key_auth"]["enabled"] is False
    assert body["effective"]["timeout"]["request_timeout"] == "60s"
    assert body["effective"]["local_rate_limit"]["requests_per_minute"] == 120
    assert body["effective"]["cors"]["enabled"] is True
    assert body["updated_at_ms"] > 0

    again = client.get("/api/v1/policies").json()
    assert again["config"] == body["config"]


def test_put_policies_accepts_retry_with_health_pair(client):
    response = client.put(
        "/api/v1/policies",
        json=_policy_body(
            retry={"attempts": 2, "codes": ["429", "500", "502", "503"], "backoff": "100ms"},
            health={
                "unhealthy_expression": "response.code >= 400",
                "consecutive_failures": 1,
                "duration": "60s",
                "restore_health": 0,
            },
        ),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["config"]["retry"]["attempts"] == 2
    assert body["config"]["retry"]["codes"] == ["429", "500", "502", "503"]
    assert body["config"]["health"]["consecutive_failures"] == 1
    assert body["effective"]["retry"] == {
        "attempts": 2,
        "codes": ["429", "500", "502", "503"],
        "backoff": "100ms",
    }
    assert body["effective"]["health"]["unhealthy_expression"] == "response.code >= 400"
    assert client.get("/api/v1/policies").json()["config"] == body["config"]


def test_put_policies_accepts_retry_code_ranges(client):
    response = client.put(
        "/api/v1/policies",
        json=_policy_body(
            retry={"attempts": 2, "codes": ["429", "500-504"], "backoff": "200ms"},
            health={
                "unhealthy_expression": "response.code == 429 || response.code >= 500",
                "consecutive_failures": 1,
                "duration": "60s",
                "restore_health": 0,
            },
        ),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["config"]["retry"]["codes"] == ["429", "500-504"]
    assert body["effective"]["retry"]["codes"] == ["429", "500-504"]
    assert client.get("/api/v1/policies").json()["config"] == body["config"]


def test_put_policies_normalizes_legacy_int_retry_codes(client):
    response = client.put(
        "/api/v1/policies",
        json=_policy_body(
            retry={"attempts": 2, "codes": [429, 500, 500, 502], "backoff": "100ms"},
            health={
                "unhealthy_expression": "response.code == 429 || response.code >= 500",
                "consecutive_failures": 1,
                "duration": "60s",
                "restore_health": 0,
            },
        ),
    )
    assert response.status_code == 200, response.text
    assert response.json()["config"]["retry"]["codes"] == ["429", "500", "502"]


def test_put_policies_rejects_reversed_retry_code_range(client):
    response = client.put(
        "/api/v1/policies",
        json=_policy_body(retry={"attempts": 2, "codes": ["504-500"]}),
    )
    assert response.status_code == 422, response.text
    assert "codes" in response.text


def test_put_policies_rejects_4xx_retry_without_health(client):
    """ADR-024 pairing rule: 4xx codes alone never switch layers (E16/E17)."""
    response = client.put(
        "/api/v1/policies", json=_policy_body(retry={"attempts": 2, "codes": ["401", "500"]})
    )
    assert response.status_code == 422, response.text
    body = response.json()
    assert body["code"] == "VALIDATION_ERROR"
    errors = body["details"]["errors"]
    assert any("4xx" in error and "health" in error for error in errors), errors


def test_put_policies_rejects_out_of_range_retry_codes(client):
    response = client.put(
        "/api/v1/policies", json=_policy_body(retry={"attempts": 2, "codes": ["302", "500"]})
    )
    assert response.status_code == 422
    assert "retry" in response.text


def test_put_policies_rejects_invalid_timeout(client):
    response = client.put("/api/v1/policies", json=_policy_body(timeout={"request_timeout": "60"}))
    assert response.status_code == 422
    assert any("requestTimeout" in error for error in response.json()["details"]["errors"])


def test_put_policies_rejects_unknown_top_level_field(client):
    response = client.put("/api/v1/policies", json=_policy_body(retry_policy={}))
    assert response.status_code == 422
    assert response.json()["code"] == "VALIDATION_ERROR"


def test_delete_policies_restores_defaults(client):
    client.put("/api/v1/policies", json=_policy_body(timeout={"request_timeout": "30s"}))
    response = client.delete("/api/v1/policies")
    assert response.status_code == 200
    body = response.json()
    assert body["config"]["timeout"]["request_timeout"] == ""
    assert body["updated_at_ms"] > 0


# ---------------------------------------------------------------------------
# ADR-106：用户自定义提示词提醒（items）与请求体改写不再互斥。
# ---------------------------------------------------------------------------


def test_policies_prompt_injection_defaults_to_empty_items_and_roundtrips(client):
    body = client.get("/api/v1/policies").json()
    assert body["config"]["prompt_injection"] == {"items": []}
    assert body["defaults"]["prompt_injection"] == {"items": []}
    assert body["effective"]["prompt_injection"] == {"items": []}
    assert set(body["effective"]["prompt_injection"]) == {"items"}

    items = [
        _prompt_item("a3f9", name="系统提醒", role="system", text="先核对约束。"),
        _prompt_item("b2c1", name="用户提醒", role="user", text="按步骤作答。", enabled=False),
    ]
    saved = client.put("/api/v1/policies", json=_policy_body(prompt_injection={"items": items}))
    assert saved.status_code == 200, saved.text
    saved_body = saved.json()
    assert saved_body["config"]["prompt_injection"] == {"items": items}
    assert saved_body["defaults"]["prompt_injection"] == {"items": []}
    assert saved_body["effective"]["prompt_injection"] == {"items": items}
    again = client.get("/api/v1/policies").json()
    assert again["config"]["prompt_injection"] == {"items": items}
    assert again["effective"]["prompt_injection"] == {"items": items}


def test_policies_prompt_injection_enabled_defaults_to_true(client):
    item = {"id": "a3f9", "name": "默认启用", "role": "developer", "text": "按开发规范回答。"}
    saved = client.put("/api/v1/policies", json=_policy_body(prompt_injection={"items": [item]}))
    assert saved.status_code == 200, saved.text
    expected = {**item, "enabled": True}
    body = saved.json()
    assert body["config"]["prompt_injection"] == {"items": [expected]}
    assert body["effective"]["prompt_injection"] == {"items": [expected]}


def test_policies_prompt_injection_trims_name_and_text_before_save(client, engine_and_sessionmaker):
    raw = _prompt_item(name="\u3000 合规提醒 \t", text="\n\u00a0请先核对约束。\r\n")
    saved = client.put("/api/v1/policies", json=_policy_body(prompt_injection={"items": [raw]}))
    assert saved.status_code == 200, saved.text
    expected = _prompt_item(name="合规提醒", text="请先核对约束。")
    body = saved.json()
    assert body["config"]["prompt_injection"] == {"items": [expected]}
    assert body["effective"]["prompt_injection"] == {"items": [expected]}
    again = client.get("/api/v1/policies").json()
    assert again["config"]["prompt_injection"] == {"items": [expected]}
    _engine, factory = engine_and_sessionmaker
    with factory() as session:
        row = session.scalar(select(SettingsORM))
        stored = json.loads(row.policy_json or "{}")
    assert stored["prompt_injection"] == {"items": [expected]}


def test_policies_prompt_injection_name_accepts_120_chars_and_rejects_121(client):
    ok_name = "名" * 120
    saved = client.put(
        "/api/v1/policies",
        json=_policy_body(prompt_injection={"items": [_prompt_item(name=ok_name)]}),
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["config"]["prompt_injection"]["items"][0]["name"] == ok_name

    errors = _prompt_injection_errors(client, {"items": [_prompt_item(name="名" * 121)]})
    joined = "；".join(errors)
    assert "prompt_injection.items.0.name" in joined
    assert "不能超过 120 个字符" in joined


def test_policies_prompt_injection_disabled_items_stay_editable_but_do_not_reach_ir(client):
    items = [
        _prompt_item("a3f9", name="启用一", role="system", text="启用正文一", enabled=True),
        _prompt_item("b2c1", name="停用", role="user", text="停用正文", enabled=False),
        _prompt_item("c0de", name="启用二", role="assistant", text="启用正文二", enabled=True),
    ]
    saved = client.put("/api/v1/policies", json=_policy_body(prompt_injection={"items": items}))
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["config"]["prompt_injection"] == {"items": items}
    assert body["effective"]["prompt_injection"] == {"items": items}
    assert set(body["effective"]["prompt_injection"]) == {"items"}
    spec = policies_spec_from_config(body["config"])
    assert spec.prompt_injection is not None
    assert [(i.id, i.name, i.role, i.text, i.enabled) for i in spec.prompt_injection.items] == [
        ("a3f9", "启用一", "system", "启用正文一", True),
        ("c0de", "启用二", "assistant", "启用正文二", True),
    ]


def test_policies_prompt_injection_multiple_roles_keep_configured_order(client):
    items = [
        _prompt_item("0001", name="助手", role="assistant", text="助手正文"),
        _prompt_item("0002", name="系统", role="system", text="系统正文"),
        _prompt_item("0003", name="用户一", role="user", text="用户正文一"),
        _prompt_item("0004", name="开发者", role="developer", text="开发者正文"),
        _prompt_item("0005", name="用户二", role="user", text="用户正文二"),
    ]
    saved = client.put("/api/v1/policies", json=_policy_body(prompt_injection={"items": items}))
    assert saved.status_code == 200, saved.text
    assert saved.json()["config"]["prompt_injection"] == {"items": items}
    assert saved.json()["effective"]["prompt_injection"] == {"items": items}
    spec = policies_spec_from_config(saved.json()["config"])
    assert spec.prompt_injection is not None
    assert [(i.id, i.role) for i in spec.prompt_injection.items] == [
        ("0001", "assistant"),
        ("0002", "system"),
        ("0003", "user"),
        ("0004", "developer"),
        ("0005", "user"),
    ]
    again = client.get("/api/v1/policies").json()["effective"]["prompt_injection"]
    assert again == {"items": items}


@pytest.mark.parametrize(
    ("field", "bad_value", "needle"),
    [
        ("id", "A3F9", "格式不对"),
        ("id", "a3f", "格式不对"),
        ("id", "g3f9", "格式不对"),
        ("id", "", "格式不对"),
        ("name", "", "提示词名称不能为空"),
        ("name", " \t\u3000 ", "提示词名称不能为空"),
        ("name", "名" * 121, "提示词名称不能超过 120 个字符"),
        ("role", "tool", "不在可选项里"),
        ("role", "System", "不在可选项里"),
        ("role", "", "不在可选项里"),
        ("text", "", "提示词正文不能为空"),
        ("text", "\n\t\u00a0", "提示词正文不能为空"),
        ("text", "前缀 SLIPSTREAM-REMINDER:a3f9 后缀", "不能包含保留的注入边界标识"),
    ],
)
def test_put_policies_rejects_invalid_prompt_injection_item_fields(
    client, field, bad_value, needle
):
    item = _prompt_item()
    item[field] = bad_value
    errors = _prompt_injection_errors(client, {"items": [item]})
    joined = "；".join(errors)
    assert f"prompt_injection.items.0.{field}" in joined, errors
    assert needle in joined, errors


@pytest.mark.parametrize("field", ["id", "name", "role", "text"])
def test_put_policies_rejects_missing_prompt_injection_item_fields(client, field):
    item = _prompt_item()
    item.pop(field)
    errors = _prompt_injection_errors(client, {"items": [item]})
    joined = "；".join(errors)
    assert f"prompt_injection.items.0.{field}" in joined
    assert "缺少必填项" in joined


@pytest.mark.parametrize("second_enabled", [True, False])
def test_put_policies_rejects_duplicate_prompt_injection_ids(client, second_enabled):
    items = [
        _prompt_item("a3f9"),
        _prompt_item("a3f9", name="重复", role="user", text="另一条", enabled=second_enabled),
    ]
    errors = _prompt_injection_errors(client, {"items": items})
    joined = "；".join(errors)
    assert "prompt_injection.items" in joined
    assert "ID 重复：a3f9" in joined


@pytest.mark.parametrize(
    "legacy",
    [
        {"gear": "lite"},
        {"gear": "off"},
        {"gear": "full", "overrides": {"full": "旧覆盖"}},
        {"items": [_prompt_item()], "gear": "lite"},
    ],
)
def test_put_policies_rejects_legacy_prompt_injection_gear_shape(client, legacy):
    errors = _prompt_injection_errors(client, legacy)
    joined = "；".join(errors)
    assert "prompt_injection" in joined
    if "gear" in legacy:
        assert any("gear" in error for error in errors), errors
    if "overrides" in legacy:
        assert any("overrides" in error for error in errors), errors
    assert "不接受的字段" in joined


def test_put_policies_rejects_unknown_prompt_injection_item_field(client):
    item = _prompt_item()
    item["kind"] = "regex"
    errors = _prompt_injection_errors(client, {"items": [item]})
    joined = "；".join(errors)
    assert "prompt_injection.items.0.kind" in joined
    assert "不接受的字段" in joined


def test_put_policies_rejects_malformed_prompt_injection_container(client):
    errors = _prompt_injection_errors(client, [])
    joined = "；".join(errors)
    assert "prompt_injection" in joined

    errors = _prompt_injection_errors(client, {"items": {"a3f9": _prompt_item()}})
    joined = "；".join(errors)
    assert any("prompt_injection.items" in error and "数组" in error for error in errors), errors

    errors = _prompt_injection_errors(client, {"items": ["not-an-object"]})
    joined = "；".join(errors)
    assert "prompt_injection.items.0" in joined, errors


def test_put_policies_accepts_injection_with_existing_upstream_body_rewrite(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    upstream_id = ids["upstream_id"]
    rows = [{"op": "update", "path": "temperature", "value": "0.2"}]
    rewrite = client.put(f"/api/v1/upstreams/{upstream_id}/transforms", json={"request_body": rows})
    assert rewrite.status_code == 200, rewrite.text

    items = [
        _prompt_item("a3f9", name="系统提醒", role="system", text="先核对约束。"),
        _prompt_item("b2c1", name="用户提醒", role="user", text="再给结论。"),
    ]
    saved = client.put("/api/v1/policies", json=_policy_body(prompt_injection={"items": items}))
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["config"]["prompt_injection"] == {"items": items}
    assert body["effective"]["prompt_injection"] == {"items": items}
    upstream = client.get(f"/api/v1/upstreams/{upstream_id}/transforms").json()["transforms"]
    _assert_saved_temperature_row(upstream)

    updated_items = [_prompt_item("a3f9", name="系统提醒", role="system", text="更新后的提醒。")]
    again = client.put(
        "/api/v1/policies", json=_policy_body(prompt_injection={"items": updated_items})
    )
    assert again.status_code == 200, again.text
    assert again.json()["config"]["prompt_injection"] == {"items": updated_items}
    upstream_again = client.get(f"/api/v1/upstreams/{upstream_id}/transforms").json()["transforms"]
    _assert_saved_temperature_row(upstream_again)


@pytest.mark.parametrize(
    "global_rules",
    [
        {"request_body": [{"op": "update", "path": "temperature", "value": "0.2"}]},
        {"request_body_raw": 'toJson(json(request.body).with(b, b.merge({"temperature": 0.0})))'},
    ],
)
def test_put_policies_accepts_injection_and_global_body_rewrite_in_same_document(
    client, engine_and_sessionmaker, global_rules
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    items = [_prompt_item("a3f9", name="系统提醒", role="system", text="先核对约束。")]
    payload = _policy_body(
        prompt_injection={"items": items},
        transformations={"global_rules": global_rules},
    )
    saved = client.put("/api/v1/policies", json=payload)
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["config"]["prompt_injection"] == {"items": items}
    got_rules = body["config"]["transformations"]["global_rules"]
    if "request_body_raw" in global_rules:
        assert got_rules["request_body_raw"] == global_rules["request_body_raw"]
    else:
        _assert_saved_temperature_row(got_rules)
    assert body["effective"]["prompt_injection"] == {"items": items}

    with factory() as session:
        row = session.scalar(select(SettingsORM))
        stored = json.loads(row.policy_json or "{}")
    assert stored["prompt_injection"] == {"items": items}
    stored_rules = stored["transformations"]["global_rules"]
    if "request_body_raw" in global_rules:
        assert stored_rules["request_body_raw"] == global_rules["request_body_raw"]
    else:
        _assert_saved_temperature_row(stored_rules)

    again = client.get("/api/v1/policies").json()
    assert again["config"]["prompt_injection"] == {"items": items}
    again_rules = again["config"]["transformations"]["global_rules"]
    assert again_rules.get("request_body") == got_rules.get("request_body")
    if "request_body_raw" in global_rules:
        assert again_rules["request_body_raw"] == global_rules["request_body_raw"]


def test_validate_policies_accepts_injection_and_body_rewrites_together(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    upstream_raw = 'toJson(json(request.body).with(b, b.merge({"temperature": 0.1})))'
    seeded = client.put(
        f"/api/v1/upstreams/{ids['upstream_id']}/transforms",
        json={"request_body_raw": upstream_raw},
    )
    assert seeded.status_code == 200, seeded.text
    items = [
        _prompt_item("a3f9", name="系统提醒", role="system", text="先核对约束。"),
        _prompt_item("b2c1", name="用户提醒", role="user", text="再给结论。"),
    ]
    payload = _policy_body(
        prompt_injection={"items": items},
        transformations={
            "global_rules": {
                "request_body": [{"op": "update", "path": "temperature", "value": "0.2"}]
            }
        },
    )
    response = client.post("/api/v1/policies/validate", json=payload)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["ok"] is True, body
    assert body["errors"] == []
    assert not any("请先移除其一" in error for error in body["errors"])


def test_validate_policies_rejects_invalid_prompt_injection_item(client):
    payload = _policy_body(prompt_injection={"items": [_prompt_item(rid="A3F9")]})
    response = client.post("/api/v1/policies/validate", json=payload)
    assert response.status_code == 422, response.text
    body = response.json()
    assert body["code"] == "VALIDATION_ERROR"
    joined = "；".join(body["details"]["errors"])
    assert "prompt_injection.items.0.id" in joined


def test_policy_bundle_saves_injection_and_body_rewrites_together(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    rows = [{"op": "update", "path": "temperature", "value": "0.2"}]
    rewrite = client.put(
        f"/api/v1/upstreams/{ids['upstream_id']}/transforms", json={"request_body": rows}
    )
    assert rewrite.status_code == 200, rewrite.text
    version = client.get("/api/v1/policies").json()["version"]
    items = [_prompt_item("a3f9", name="系统提醒", role="system", text="先核对约束。")]
    raw = 'toJson(json(request.body).with(b, b.merge({"temperature": 0.0})))'
    payload = {
        "policies": {
            "version": version,
            "config": {
                "prompt_injection": {"items": items},
                "transformations": {"global_rules": {"request_body_raw": raw}},
            },
        }
    }
    response = client.put("/api/v1/policy-bundle", json=payload)
    assert response.status_code == 200, response.text
    policies = response.json()["policies"]
    assert policies["config"]["prompt_injection"] == {"items": items}
    assert policies["effective"]["prompt_injection"] == {"items": items}
    assert policies["config"]["transformations"]["global_rules"]["request_body_raw"] == raw
    upstream = client.get(f"/api/v1/upstreams/{ids['upstream_id']}/transforms").json()["transforms"]
    _assert_saved_temperature_row(upstream)
    with factory() as session:
        row = session.scalar(select(SettingsORM))
        stored = json.loads(row.policy_json or "{}")
    assert stored["prompt_injection"] == {"items": items}
    assert stored["transformations"]["global_rules"]["request_body_raw"] == raw


def test_policies_ignore_legacy_stored_gear_and_overrides(client, engine_and_sessionmaker):
    _engine, factory = engine_and_sessionmaker
    with factory() as session:
        row = ensure_settings_row(session)
        row.policy_json = json.dumps(
            {
                "prompt_injection": {
                    "gear": "full",
                    "overrides": {"full": "SLIPSTREAM-REMINDER\n旧的固定档位覆盖"},
                }
            }
        )
        session.commit()
    body = client.get("/api/v1/policies").json()
    assert body["config"]["prompt_injection"] == {"items": []}
    assert body["defaults"]["prompt_injection"] == {"items": []}
    assert body["effective"]["prompt_injection"] == {"items": []}

    saved = client.put("/api/v1/policies", json=_policy_body(timeout={"request_timeout": "10s"}))
    assert saved.status_code == 200, saved.text
    assert saved.json()["config"]["prompt_injection"] == {"items": []}
    with factory() as session:
        row = session.scalar(select(SettingsORM))
        stored = json.loads(row.policy_json or "{}")
    assert "prompt_injection" not in stored


def test_policies_clearing_all_prompt_injection_items_omits_storage_key(
    client, engine_and_sessionmaker
):
    saved = client.put(
        "/api/v1/policies",
        json=_policy_body(prompt_injection={"items": [_prompt_item()]}),
    )
    assert saved.status_code == 200, saved.text
    cleared = client.put("/api/v1/policies", json=_policy_body(prompt_injection={"items": []}))
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["config"]["prompt_injection"] == {"items": []}
    assert cleared.json()["effective"]["prompt_injection"] == {"items": []}
    _engine, factory = engine_and_sessionmaker
    with factory() as session:
        row = session.scalar(select(SettingsORM))
        stored = json.loads(row.policy_json or "{}")
    assert "prompt_injection" not in stored


def test_customer_cannot_write_policies(client, login_cookies):
    response = client.put(
        "/api/v1/policies",
        json=_policy_body(timeout={"request_timeout": "30s"}),
        cookies=login_cookies("customer"),
    )
    assert response.status_code == 403
    assert response.json()["code"] == "FORBIDDEN"


def test_guardrails_put_regex_and_webhook_then_reset(client):
    payload = {
        "config": {
            "streaming": "Enabled",
            "request": [
                {
                    "kind": "regex",
                    "action": "mask",
                    "rules": [{"builtin": "ssn"}, {"pattern": "secret-[0-9]+"}],
                    "scope": ["messages"],
                    "rejection_status": 403,
                }
            ],
            "response": [
                {
                    "kind": "webhook",
                    "action": "reject",
                    "webhook_target": "https://audit.example",
                    "failure_mode": "failOpen",
                }
            ],
        }
    }
    response = client.put("/api/v1/guardrails", json=payload)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["config"]["streaming"] == "Enabled"
    assert body["config"]["request"][0]["rules"][0]["builtin"] == "ssn"
    assert body["capabilities"]["webhook"]["supported"] is True

    reset = client.delete("/api/v1/guardrails")
    assert reset.status_code == 200
    assert reset.json()["config"] == {"streaming": "Disabled", "request": [], "response": []}


def test_guardrails_reject_webhook_target_path(client):
    response = client.put(
        "/api/v1/guardrails",
        json={
            "config": {
                "request": [
                    {
                        "kind": "webhook",
                        "action": "reject",
                        "webhook_target": "https://audit.example/check",
                    }
                ]
            }
        },
    )
    assert response.status_code == 422
    assert any("路径" in error for error in response.json()["details"]["errors"])


def test_guardrails_reject_unsupported_backend(client):
    response = client.put(
        "/api/v1/guardrails",
        json={"config": {"request": [{"kind": "openai_moderation", "action": "reject"}]}},
    )
    assert response.status_code == 422
    assert any("kind" in str(item) for item in response.json()["details"]["errors"])


def test_guardrails_reject_webhook_scope(client):
    response = client.put(
        "/api/v1/guardrails",
        json={
            "config": {
                "request": [
                    {
                        "kind": "webhook",
                        "action": "reject",
                        "webhook_target": "https://audit.example/check",
                        "scope": ["messages"],
                    }
                ]
            }
        },
    )
    assert response.status_code == 422
    assert any("scope" in error for error in response.json()["details"]["errors"])


def test_guardrails_reject_empty_regex_rules(client):
    response = client.put(
        "/api/v1/guardrails",
        json={"config": {"request": [{"kind": "regex", "action": "mask"}]}},
    )
    assert response.status_code == 422
    assert any("rules" in error for error in response.json()["details"]["errors"])


def test_mcp_whole_document_save_and_transport_capabilities(client):
    # 票 54：MCP 配置整份保存，逐台的 POST/PUT/DELETE 已删除。
    saved = client.put(
        "/api/v1/mcp-servers",
        json={
            "servers": [
                {"name": "search", "transport": "sse", "host": "https://mcp.example/sse"},
                {
                    "name": "fs",
                    "transport": "stdio",
                    "cmd": "npx",
                    "args": ["-y", "server-filesystem"],
                    "env": {"FOO": "bar"},
                },
            ]
        },
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["supported"] is True
    assert saved.json()["transports"]["http"]["supported"] is False
    assert [server["name"] for server in saved.json()["servers"]] == ["search", "fs"]

    replaced = client.put(
        "/api/v1/mcp-servers",
        json={
            "servers": [
                {"name": "search", "transport": "sse", "host": "https://mcp2.example/sse"},
            ]
        },
    )
    assert replaced.status_code == 200, replaced.text
    remaining = client.get("/api/v1/mcp-servers").json()
    assert [server["name"] for server in remaining["servers"]] == ["search"]
    assert remaining["servers"][0]["host"] == "https://mcp2.example/sse"


def test_mcp_rejects_http_transport_explicitly(client):
    response = client.put(
        "/api/v1/mcp-servers",
        json={"servers": [{"name": "web", "transport": "http", "host": "https://mcp.example"}]},
    )
    assert response.status_code == 422
    assert any("http" in error for error in response.json()["details"]["errors"])


def test_mcp_rejects_duplicate_name(client):
    response = client.put(
        "/api/v1/mcp-servers",
        json={
            "servers": [
                {"name": "search", "transport": "sse", "host": "https://mcp.example/sse"},
                {"name": "search", "transport": "sse", "host": "https://other.example/sse"},
            ]
        },
    )
    assert response.status_code == 409
    assert response.json()["code"] == "CONFLICT"


def test_mcp_stdio_requires_cmd(client):
    response = client.put(
        "/api/v1/mcp-servers",
        json={"servers": [{"name": "fs", "transport": "stdio"}]},
    )
    assert response.status_code == 422
    assert any("cmd" in error for error in response.json()["details"]["errors"])


def test_saved_config_flows_into_the_next_apply_revision(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    client.put(
        "/api/v1/policies",
        json=_policy_body(
            timeout={"request_timeout": "60s"},
            local_rate_limit={"requests_per_minute": 120},
            retry={"attempts": 2, "codes": ["429", "500-504"], "backoff": "100ms"},
            health={
                "unhealthy_expression": "response.code >= 400",
                "consecutive_failures": 1,
            },
        ),
    )
    client.put(
        "/api/v1/guardrails",
        json={
            "config": {
                "request": [
                    {
                        "kind": "regex",
                        "action": "mask",
                        "rules": [{"builtin": "ssn"}],
                    }
                ]
            }
        },
    )
    client.put(
        "/api/v1/mcp-servers",
        json={
            "servers": [
                {"name": "fs", "transport": "stdio", "cmd": "npx", "args": ["-y", "fs"]},
            ]
        },
    )

    applied = client.post("/api/v1/config/apply", json={"reason": "ticket-11"})
    assert applied.status_code == 200, applied.text
    revision_id = applied.json()["id"]
    assert applied.json()["status"] == "active"

    with factory() as session:
        row = session.scalars(
            select(ConfigRevisionORM)
            .where(ConfigRevisionORM.status == "active")
            .order_by(ConfigRevisionORM.created_at_ms.desc())
        ).first()
        assert row is not None and row.id == revision_id
        artifact = row.artifact

    assert "requestTimeout: 60s" in artifact
    assert "localRateLimit:" in artifact
    # M3 render confirmation (ADR-024, E16/E17): retry is a TOP-LEVEL policies[]
    # entry targeting the implicit LLM route, and health is per rendered model.
    assert "internal/llm:request" in artifact
    # E21: the admin range token reaches the artifact expanded, not verbatim.
    assert "500-504" not in artifact
    assert (
        "        codes:\n"
        "          - 429\n"
        "          - 500\n"
        "          - 501\n"
        "          - 502\n"
        "          - 503\n"
        "          - 504\n"
        "        backoff: 100ms"
    ) in artifact
    assert "consecutiveFailures: 1" in artifact
    assert "unhealthyExpression:" in artifact
    assert "guardrails:" in artifact
    assert "builtin: ssn" in artifact
    assert "mcp:" in artifact
    assert "cmd: npx" in artifact

    status = client.get("/api/v1/config/status").json()
    assert status["active_revision"]["id"] == revision_id


def test_global_rules_request_body_raw_saves_and_roundtrips(client):
    """票 211：全局级请求体直通经严格模型保存并读回（不加键会报未知字段）。"""
    raw = 'toJson(json(request.body).with(b, b.merge({"temperature": 0.0})))'
    payload = _policy_body(transformations={"global_rules": {"request_body_raw": raw}})
    saved = client.put("/api/v1/policies", json=payload)
    assert saved.status_code == 200, saved.text
    saved_global = saved.json()["config"]["transformations"]["global_rules"]
    assert saved_global["request_body_raw"] == raw
    assert "response_body_raw" not in saved_global
    got = client.get("/api/v1/policies").json()["config"]["transformations"]["global_rules"]
    assert got["request_body_raw"] == raw
    assert "response_body_raw" not in got
    assert got["request_body"] == []


def test_global_rules_empty_raw_keys_and_default_prompt_injection_are_not_written(
    client, engine_and_sessionmaker
):
    """票 211 / ADR-106：空直通键与空提示词列表不落盘，读响应仍给出默认形状。"""
    payload = _policy_body(
        timeout={"request_timeout": "10s"},
        prompt_injection={"items": []},
        transformations={
            "global_rules": {"request_headers": [{"op": "update", "name": "x-trace", "value": "1"}]}
        },
    )
    saved = client.put("/api/v1/policies", json=payload)
    assert saved.status_code == 200, saved.text
    presented = saved.json()["config"]
    assert presented["prompt_injection"] == {"items": []}
    got = presented["transformations"]["global_rules"]
    assert "request_body_raw" not in got
    assert "response_body_raw" not in got
    assert got["request_headers"][0]["name"] == "x-trace"

    engine, factory = engine_and_sessionmaker
    with factory() as session:
        row = session.scalar(select(SettingsORM))
        stored = json.loads(row.policy_json or "{}")
    assert "prompt_injection" not in stored
    stored_global = stored["transformations"]["global_rules"]
    assert "request_body_raw" not in stored_global
    assert "response_body_raw" not in stored_global
    assert stored_global["request_body"] == []
    assert stored_global["request_headers"][0]["name"] == "x-trace"


def test_global_rules_response_body_raw_saves_and_roundtrips(client):
    """票 217：全局响应体直通经严格模型保存并读回（票 211 的临时拒绝已撤掉）。"""
    raw = 'toJson(json(response.body).with(b, b.merge({"x-slipstream": "on"})))'
    payload = _policy_body(transformations={"global_rules": {"response_body_raw": raw}})
    saved = client.put("/api/v1/policies", json=payload)
    assert saved.status_code == 200, saved.text
    got = client.get("/api/v1/policies").json()["config"]["transformations"]["global_rules"]
    assert got["response_body_raw"] == raw
    assert got["response_body"] == []


def test_global_rules_response_body_raw_coexists_with_response_headers(client):
    """票 217：响应体直通与同相位的响应头规则挂在不同字段，保存与读回都保留。"""
    raw = 'toJson(json(response.body).with(b, b.merge({"x-slipstream": "on"})))'
    payload = _policy_body(
        transformations={
            "global_rules": {
                "response_body_raw": raw,
                "response_headers": [{"op": "update", "name": "x-slipstream-raw", "value": "on"}],
            }
        }
    )
    saved = client.put("/api/v1/policies", json=payload)
    assert saved.status_code == 200, saved.text
    got = client.get("/api/v1/policies").json()["config"]["transformations"]["global_rules"]
    assert got["response_body_raw"] == raw
    assert got["response_headers"][0]["name"] == "x-slipstream-raw"
    assert got["response_body"] == []


def test_global_rules_response_body_raw_with_structured_rows_rejected(client):
    """票 217：全局响应体段的结构化行与直通文本同时非空，保存被拒「该段只能二选一」。"""
    payload = _policy_body(
        transformations={
            "global_rules": {
                "response_body_raw": "response.body",
                "response_body": [{"op": "update", "path": "usage", "value": "x"}],
            }
        }
    )
    rejected = client.put("/api/v1/policies", json=payload)
    assert rejected.status_code == 422, rejected.text
    assert "该段只能二选一" in rejected.json()["message"]
    got = client.get("/api/v1/policies").json()["config"]["transformations"]["global_rules"]
    assert got is None or got.get("response_body_raw", "") == ""


def test_global_rules_response_body_raw_with_conditional_rows_rejected(client):
    """票 217：全局响应体直通与条件行同块混用，沿用既有混用判据拒绝。"""
    payload = _policy_body(
        transformations={
            "global_rules": {
                "response_body_raw": "response.body",
                "response_headers": [
                    {
                        "op": "update",
                        "name": "x-slipstream-raw",
                        "value": "on",
                        "conditions": [{"field": "x-mode", "mode": "full", "value": "golden"}],
                    }
                ],
            }
        }
    )
    rejected = client.put("/api/v1/policies", json=payload)
    assert rejected.status_code == 422, rejected.text
    body = rejected.json()
    assert "策略配置未通过基座网关校验，未保存" in body["message"]
    errors = "；".join(body["details"]["errors"])
    assert "条件行与无条件行只能二选一" in errors, errors


def test_global_rules_request_body_raw_with_conditional_rows_rejected(client):
    """票 211：全局级请求体直通与条件行同块混用，后端沿用既有混用判据拒绝并写清原因。"""
    raw = 'toJson(json(request.body).with(b, b.merge({"temperature": 0.0})))'
    payload = _policy_body(
        transformations={
            "global_rules": {
                "request_body_raw": raw,
                "request_headers": [
                    {
                        "op": "update",
                        "name": "x-tenant",
                        "value": "t",
                        "conditions": [{"field": "x-mode", "mode": "full", "value": "golden"}],
                    }
                ],
            }
        }
    )
    rejected = client.put("/api/v1/policies", json=payload)
    assert rejected.status_code == 422, rejected.text
    body = rejected.json()
    assert "策略配置未通过基座网关校验，未保存" in body["message"]
    errors = "；".join(body["details"]["errors"])
    assert "条件行与无条件行只能二选一" in errors, errors
    # 拒绝不写库。
    got = client.get("/api/v1/policies").json()["config"]["transformations"]["global_rules"]
    assert got is None or got.get("request_body_raw", "") == ""
