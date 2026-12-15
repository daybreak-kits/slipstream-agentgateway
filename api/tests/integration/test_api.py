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
