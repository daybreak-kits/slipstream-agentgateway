"""Ticket 11: editable policies/guardrails/MCP with explicit capability refusals.

Every write is validated through the same IR -> adapter pipeline as apply, so
these tests pin both the happy path (stored + rendered) and the refusal path
(422/409, nothing silently dropped).
"""

from __future__ import annotations

from sqlalchemy import select
from tests.conftest import seed_channel

from l04_repo.orm import ConfigRevisionORM


def _policy_body(**overrides) -> dict:
    return {"config": overrides}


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
# 票 214（ADR-068）：提示词注入挡位与「请求体改写 vs 注入」的保存期互斥（策略入口）。
# ---------------------------------------------------------------------------


def test_policies_gear_defaults_to_off_and_roundtrips(client):
    body = client.get("/api/v1/policies").json()
    assert body["config"]["prompt_injection"] == {"gear": "off"}
    assert body["defaults"]["prompt_injection"] == {"gear": "off"}

    saved = client.put("/api/v1/policies", json=_policy_body(prompt_injection={"gear": "lite"}))
    assert saved.status_code == 200, saved.text
    assert saved.json()["config"]["prompt_injection"] == {"gear": "lite"}
    again = client.get("/api/v1/policies").json()
    assert again["config"]["prompt_injection"] == {"gear": "lite"}


def test_put_policies_rejects_unknown_injection_gear(client):
    response = client.put("/api/v1/policies", json=_policy_body(prompt_injection={"gear": "mega"}))
    assert response.status_code == 422
    assert response.json()["code"] == "VALIDATION_ERROR"


def test_put_policies_rejects_injection_while_an_upstream_has_body_rewrite(
    client, engine_and_sessionmaker
):
    """方向一：先有上游请求体改写、后开注入（或改挡位）要拒，文案指明冲突位置。"""
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    upstream_id = ids["upstream_id"]
    body_rows = client.put(
        f"/api/v1/upstreams/{upstream_id}/transforms",
        json={"request_body": [{"op": "update", "path": "temperature", "value": "0.2"}]},
    )
    assert body_rows.status_code == 200, body_rows.text

    rejected = client.put("/api/v1/policies", json=_policy_body(prompt_injection={"gear": "lite"}))
    assert rejected.status_code == 422, rejected.text
    assert "请先移除其一" in rejected.json()["message"]
    assert "upstream-example" in rejected.json()["message"]
    assert rejected.json()["details"]["errors"] == [rejected.json()["message"]]

    # 挡位改动（lite -> full）同样过互斥：仍被拒。
    again = client.put("/api/v1/policies", json=_policy_body(prompt_injection={"gear": "full"}))
    assert again.status_code == 422

    # 移除其一后照常保存：上游改写清空（改回只配响应头），策略保存 200。
    cleared = client.put(
        f"/api/v1/upstreams/{upstream_id}/transforms",
        json={"request_headers": [{"op": "update", "name": "x-trace", "value": "slip"}]},
    )
    assert cleared.status_code == 200, cleared.text
    ok = client.put("/api/v1/policies", json=_policy_body(prompt_injection={"gear": "lite"}))
    assert ok.status_code == 200, ok.text
    assert ok.json()["config"]["prompt_injection"]["gear"] == "lite"


def test_put_policies_rejects_injection_with_global_body_rewrite_in_same_document(client):
    """本级判定：同一份策略文档里全局改写规则带请求体改写 + 注入开启 → 拒。"""
    payload = {
        "config": {
            "prompt_injection": {"gear": "lite"},
            "transformations": {
                "global_rules": {
                    "request_body": [{"op": "update", "path": "temperature", "value": "0.2"}]
                }
            },
        }
    }
    response = client.put("/api/v1/policies", json=payload)
    assert response.status_code == 422, response.text
    assert "请先移除其一" in response.json()["message"]
    assert "全局改写规则" in response.json()["message"]
    assert response.json()["details"]["errors"] == [response.json()["message"]]


def test_validate_policies_reports_injection_conflict_without_raising(
    client, engine_and_sessionmaker
):
    """校验端点与保存入口同一互斥判定：冲突进 errors，ok=False。"""
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    client.put(
        f"/api/v1/upstreams/{ids['upstream_id']}/transforms",
        json={"request_body_raw": 'toJson(json(request.body).with(b, b.merge({"t": 1})))'},
    )
    response = client.post(
        "/api/v1/policies/validate", json=_policy_body(prompt_injection={"gear": "lite"})
    )
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert any("请先移除其一" in error for error in body["errors"])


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
    got = client.get("/api/v1/policies").json()["config"]["transformations"]["global_rules"]
    assert got["request_body_raw"] == raw
    assert got["request_body"] == []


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
