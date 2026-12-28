"""API surface: RBAC, pagination tiers, transforms endpoints, keys, balances (ADR-007/008)."""

from __future__ import annotations

import json

from sqlalchemy import select
from tests.conftest import seed_channel

from l04_repo.orm import AuditLogORM

TRANSFORMS = {
    "request_headers": [{"op": "update", "name": "x-trace", "value": "slip"}],
    "request_body": [
        {
            "op": "update",
            "path": "temperature",
            "value": "0.2",
            "conditions": [{"field": "model", "mode": "full", "value": "glm-5.3"}],
        }
    ],
}


def _assert_saved_temperature_row(transforms: dict) -> None:
    """Stored upstream transforms are canonical rows (defaults filled in)."""
    rows = transforms["request_body"]
    assert len(rows) == 1
    assert rows[0]["op"] == "update"
    assert rows[0]["path"] == "temperature"
    assert rows[0]["value"] == "0.2"


def test_health(client):
    response = client.get("/api/v1/health")
    assert response.status_code == 200
    # 只回一个状态（W7 乙-1 票 74）：适配器名与端口不再随免登录接口出去。
    assert response.json() == {"status": "ok"}


def test_rbac_customer_cannot_write(client, login_cookies):
    response = client.post(
        "/api/v1/upstreams",
        json={"base_url": "https://v.example/v1", "api_style": "openai_chat", "api_key": "sk-v"},
        cookies=login_cookies("customer"),
    )
    assert response.status_code == 403
    assert response.json()["code"] == "FORBIDDEN"


def test_rbac_unknown_role_rejected(anon_client):
    # Header spoofing is no longer an identity source: no cookie means 401.
    response = anon_client.get("/api/v1/upstreams", headers={"X-Admin-Role": "superboss"})
    assert response.status_code == 401


def test_pagination_tiers(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    ok = client.get("/api/v1/upstreams", params={"page_size": 200})
    assert ok.status_code == 200
    bad = client.get("/api/v1/upstreams", params={"page_size": 30})
    assert bad.status_code == 422
    assert bad.json()["code"] == "VALIDATION_ERROR"


def test_upstream_transforms_put_get_preview(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    upstream_id = ids["upstream_id"]
    # AG 1.7 only supports conditional rewrite rules in the global
    # llm.policies.transformations surface, so saving the conditional variant
    # is now refused by the render/validate gate (ticket 56). Headers alone
    # are a valid model-level transform and still round-trip here.
    saved = {"request_headers": TRANSFORMS["request_headers"]}
    put = client.put(
        f"/api/v1/upstreams/{upstream_id}/transforms",
        json=saved,
    )
    assert put.status_code == 200
    got = client.get(
        f"/api/v1/upstreams/{upstream_id}/transforms",
    )
    assert got.status_code == 200
    assert got.json()["transforms"]["request_headers"][0]["name"] == "x-trace"
    preview = client.post(
        f"/api/v1/upstreams/{upstream_id}/transforms/preview",
        json=TRANSFORMS,
    )
    assert preview.status_code == 200
    body = preview.json()
    assert body["after"]["request"]["set"] == {"x-trace": '"slip"'}
    assert body["after"]["conditional"][0]["condition"].startswith("json(request.body)")
    assert body["skipped"] == []
    assert isinstance(body["notes"], list)


def test_protected_header_rejected_with_readable_error(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    bad = dict(TRANSFORMS)
    bad["request_headers"] = [{"op": "update", "name": "x-api-key", "value": "evil"}]
    put = client.put(
        f"/api/v1/upstreams/{ids['upstream_id']}/transforms",
        json=bad,
    )
    assert put.status_code == 422
    assert "x-api-key" in put.json()["message"].lower()


def test_key_issue_once_mask_list_and_reveal(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    listed = client.get("/api/v1/api-keys")
    assert listed.status_code == 200
    rows = [r for r in listed.json()["items"] if r["id"] == ids["key_id"]]
    assert rows and rows[0]["mask"].startswith("sk-...")
    assert ids["key_plaintext"] not in listed.text  # mask only in list views
    created = client.post(
        "/api/v1/users",
        json={"name": "bob", "balance_micro": 1_000},
        headers={"Idempotency-Key": "create-bob-with-initial-balance"},
    )
    assert created.status_code == 201
    new_id = created.json()["id"]
    issued = client.post(
        f"/api/v1/users/{new_id}/api-keys",
        json={"user_id": new_id, "length": 64},
    )
    assert issued.status_code == 201
    assert issued.json()["key"].startswith("sk-")
    again = client.post(
        f"/api/v1/users/{new_id}/api-keys",
        json={"user_id": new_id, "length": 64},
    )
    assert again.status_code == 201  # ADR-023: a user holds many keys (cap 50)
    assert again.json()["name"] == "密钥 2"
    revealed = client.post(
        f"/api/v1/api-keys/{ids['key_id']}/reveal",
    )
    assert revealed.status_code == 200
    assert revealed.json()["key"] == ids["key_plaintext"]

    # W10 ticket 34: the reveal audit names the owner, not only the key id.
    with factory() as session:
        audit = session.scalars(select(AuditLogORM).where(AuditLogORM.action == "reveal_key")).one()
    assert json.loads(audit.detail_json) == {
        "user_id": ids["user_id"],
        "username": "alice",
        "key_name": "密钥 1",
    }


def test_balance_topup_books_ledger_and_user(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    top = client.post(
        f"/api/v1/users/{ids['user_id']}/balance",
        json={"amount_micro": 500, "note": "recharge"},
        headers={"Idempotency-Key": "test-topup-1"},
    )
    assert top.status_code == 200
    assert top.json()["balance_after_micro"] == 50_000_500
    ledger = client.get("/api/v1/ledger", params={"user_id": ids["user_id"]})
    assert ledger.status_code == 200
    assert "topup" in {row["kind"] for row in ledger.json()["items"]}
    user = client.get(f"/api/v1/users/{ids['user_id']}")
    assert user.json()["balance_micro"] == 50_000_500


def test_upstream_transforms_request_params_roundtrip_and_field_validation(
    client, engine_and_sessionmaker
):
    """Per-model CEL rows round-trip and reject path-shaped field names (AG keys are literal)."""
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    upstream_id = ids["upstream_id"]
    saved = {
        "request_params": [
            {
                "field": "temperature",
                "expression": 'llmRequest.messages[0].role == "developer" ? 0.42 : 0.9',
            }
        ]
    }
    put = client.put(f"/api/v1/upstreams/{upstream_id}/transforms", json=saved)
    assert put.status_code == 200, put.text
    got = client.get(f"/api/v1/upstreams/{upstream_id}/transforms").json()["transforms"]
    assert got["request_params"] == saved["request_params"]
    assert got["request_body"] == []
    preview = client.post(f"/api/v1/upstreams/{upstream_id}/transforms/preview", json=saved)
    assert preview.status_code == 200
    body = preview.json()
    assert body["after"]["params"] == {"temperature": saved["request_params"][0]["expression"]}
    assert any("transformation" in note for note in body["notes"])
    bad = {"request_params": [{"field": "messages.0.role", "expression": "1"}]}
    rejected = client.put(f"/api/v1/upstreams/{upstream_id}/transforms", json=bad)
    assert rejected.status_code == 422
    assert "顶层字段" in rejected.json()["message"]


def test_upstream_body_rewrites_saved_while_prompt_injection_is_enabled(
    client, engine_and_sessionmaker
):
    """ADR-106：注入与请求体改写不再互斥；启用注入时上游保存入口照常落库。"""
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    upstream_id = ids["upstream_id"]
    items = [
        {
            "id": "a3f9",
            "name": "系统提醒",
            "role": "system",
            "text": "先核对约束再回答。",
            "enabled": True,
        }
    ]
    opened = client.put("/api/v1/policies", json={"config": {"prompt_injection": {"items": items}}})
    assert opened.status_code == 200, opened.text
    assert opened.json()["effective"]["prompt_injection"] == {"items": items}

    rows = [{"op": "update", "path": "temperature", "value": "0.2"}]
    raw = 'toJson(json(request.body).with(b, b.merge({"temperature": 0.0})))'

    # 改写编辑器 PUT：结构化行与直通文本各自保存，且都没有被注入开关拒绝。
    structured = client.put(
        f"/api/v1/upstreams/{upstream_id}/transforms", json={"request_body": rows}
    )
    assert structured.status_code == 200, structured.text
    got_rows = client.get(f"/api/v1/upstreams/{upstream_id}/transforms").json()["transforms"]
    _assert_saved_temperature_row(got_rows)

    passthrough = client.put(
        f"/api/v1/upstreams/{upstream_id}/transforms", json={"request_body_raw": raw}
    )
    assert passthrough.status_code == 200, passthrough.text
    got_raw = client.get(f"/api/v1/upstreams/{upstream_id}/transforms").json()["transforms"]
    assert got_raw["request_body_raw"] == raw
    assert got_raw["request_body"] == []

    # 上游编辑 PATCH：结构化行与直通文本同样可保存并读回。
    patched = client.patch(
        f"/api/v1/upstreams/{upstream_id}", json={"transforms": {"request_body": rows}}
    )
    assert patched.status_code == 200, patched.text
    _assert_saved_temperature_row(patched.json()["transforms"])

    patched_raw = client.patch(
        f"/api/v1/upstreams/{upstream_id}", json={"transforms": {"request_body_raw": raw}}
    )
    assert patched_raw.status_code == 200, patched_raw.text
    assert patched_raw.json()["transforms"]["request_body_raw"] == raw

    # 上游创建 POST：带请求体改写的新上游正常入库，数据完整。
    created = client.post(
        "/api/v1/upstreams",
        json={
            "name": "inj-coexist",
            "base_url": "https://coexist.example/v1",
            "api_style": "openai_chat",
            "api_key": "sk-x",
            "transforms": {"request_body": rows},
        },
    )
    assert created.status_code == 201, created.text
    created_body = created.json()
    _assert_saved_temperature_row(created_body["transforms"])
    created_id = created_body["id"]
    saved_created = client.get(f"/api/v1/upstreams/{created_id}/transforms").json()["transforms"]
    _assert_saved_temperature_row(saved_created)

    # 注入仍处于启用状态，数据未被互相覆盖。
    policies = client.get("/api/v1/policies").json()
    assert policies["effective"]["prompt_injection"] == {"items": items}


def test_upstream_transforms_request_body_raw_roundtrip_and_rejections(
    client, engine_and_sessionmaker
):
    """票 211：请求体直通端到端（上游编辑器）；响应体直通在该层被永久拒绝。"""
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    upstream_id = ids["upstream_id"]
    raw = 'toJson(json(request.body).with(b, b.merge({"temperature": 0.0})))'

    saved = client.put(
        f"/api/v1/upstreams/{upstream_id}/transforms", json={"request_body_raw": raw}
    )
    assert saved.status_code == 200, saved.text
    got = client.get(f"/api/v1/upstreams/{upstream_id}/transforms").json()["transforms"]
    assert got["request_body_raw"] == raw
    assert got["request_body"] == []
    assert got["response_body_raw"] == ""

    # 同一段结构化行与直通文本同时非空：后端拒绝并写清「该段只能二选一」。
    mixed = client.put(
        f"/api/v1/upstreams/{upstream_id}/transforms",
        json={
            "request_body_raw": raw,
            "request_body": [{"op": "update", "path": "t", "value": "1"}],
        },
    )
    assert mixed.status_code == 422
    assert "该段只能二选一" in mixed.json()["message"]

    # 响应体直通键在上游级即拒（永久文案，票 217 只在全局级开放）。
    rejected = client.put(
        f"/api/v1/upstreams/{upstream_id}/transforms", json={"response_body_raw": "response.body"}
    )
    assert rejected.status_code == 422
    assert "响应体改写只在网关策略 › 流量策略 › 全局改写规则里生效" in rejected.json()["message"]

    # 预览不求值直通段，但预览产物里会出现这段文本。
    preview = client.post(
        f"/api/v1/upstreams/{upstream_id}/transforms/preview", json={"request_body_raw": raw}
    )
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["after"]["request"] == {"body": raw}
    assert any("不求值" in note and "原样" in note for note in body["notes"])

    # 空直通清空后读回没有该键（空则不写键）。
    cleared = client.put(
        f"/api/v1/upstreams/{upstream_id}/transforms", json={"request_body_raw": "  "}
    )
    assert cleared.status_code == 200
    gone = client.get(f"/api/v1/upstreams/{upstream_id}/transforms").json()
    assert gone["transforms"] is None or gone["transforms"].get("request_body_raw", "") == ""
