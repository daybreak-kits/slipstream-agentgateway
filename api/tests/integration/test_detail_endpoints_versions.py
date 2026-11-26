"""W10 ticket 51: per-row detail reads, optimistic versions and the 409 shape.

Contract (交底 甲-3/甲-4):
- public models, upstream models, client keys and availability rules get a
  GET-by-id route so a detail page never has to pull a whole list;
- every list row and every detail body carries the row version, and a write
  that names a version must match it or answer 409 with the latest version;
- members ride the public model's version; the settings row carries one
  version per section (ops / policy / guardrail / mcp);
- machine writes (balance, key test results, fx sync, job state) never move a
  version an editor holds (spec 106).
"""

from __future__ import annotations

import pytest
from tests.conftest import seed_channel

from l01_core.timeutil import now_ms
from l04_repo.orm import UpstreamORM, UserORM
from l04_repo.repository import ensure_settings_row, put_job_state
from l05_service import balances, prices, upstream_ops


def _seed(engine_and_sessionmaker) -> dict:
    engine, factory = engine_and_sessionmaker
    return seed_channel(engine, factory)


def _versions(client) -> dict[str, int]:
    payload = client.get("/api/v1/settings")
    assert payload.status_code == 200, payload.text
    return payload.json()["versions"]


def _row_versions(factory, *, user_id: str, upstream_id: str) -> dict[str, int]:
    with factory() as session:
        user = session.get(UserORM, user_id)
        upstream = session.get(UpstreamORM, upstream_id)
        settings = ensure_settings_row(session)
        return {
            "user": int(user.version or 0),
            "upstream": int(upstream.version or 0),
            "ops": int(settings.ops_version or 0),
            "policy": int(settings.policy_version or 0),
            "guardrail": int(settings.guardrail_version or 0),
            "mcp": int(settings.mcp_version or 0),
        }


def _assert_conflict(response, *, latest_version: int) -> dict:
    assert response.status_code == 409, response.text
    body = response.json()
    assert body["code"] == "CONFLICT"
    assert body["message"] == "别人已经改过，这次没有生效"
    assert body["details"]["latest_version"] == latest_version
    assert body["details"]["updated_at_ms"] >= 0
    assert body["request_id"]
    return body


def test_four_detail_endpoints_answer_one_row(client, engine_and_sessionmaker):
    ids = _seed(engine_and_sessionmaker)

    upstream_model = client.get(f"/api/v1/upstream-models/{ids['upstream_model_id']}")
    assert upstream_model.status_code == 200, upstream_model.text
    um = upstream_model.json()
    assert um["id"] == ids["upstream_model_id"]
    assert um["version"] >= 1 and "updated_at_ms" in um

    public_model = client.get(f"/api/v1/public-models/{ids['public_id']}")
    assert public_model.status_code == 200, public_model.text
    pm = public_model.json()
    assert pm["id"] == ids["public_id"]
    assert pm["version"] >= 1 and "updated_at_ms" in pm
    assert [target["id"] for target in pm["targets"]] == ["mt_test"]

    api_key = client.get(f"/api/v1/api-keys/{ids['key_id']}")
    assert api_key.status_code == 200, api_key.text
    key = api_key.json()
    assert key["id"] == ids["key_id"] and key["version"] >= 1
    assert "updated_at_ms" in key

    created = client.post(
        "/api/v1/availability-rules",
        json={
            "kind": "ban",
            "scope": "upstream",
            "scope_id": ids["upstream_id"],
            "note": "详情页",
        },
    )
    assert created.status_code == 201, created.text
    rule_id = created.json()["id"]
    rule = client.get(f"/api/v1/availability-rules/{rule_id}")
    assert rule.status_code == 200, rule.text
    assert rule.json()["id"] == rule_id and rule.json()["version"] >= 1

    # The list rows carry the same version the detail page reads.
    listing = client.get("/api/v1/public-models").json()
    listed = next(item for item in listing["items"] if item["id"] == ids["public_id"])
    assert listed["version"] == pm["version"]


def test_detail_of_unknown_id_is_a_404_with_request_id(client, engine_and_sessionmaker):
    _seed(engine_and_sessionmaker)
    for path in (
        "/api/v1/upstream-models/umdl_missing",
        "/api/v1/public-models/pmdl_missing",
        "/api/v1/api-keys/key_missing",
        "/api/v1/availability-rules/rule_missing",
    ):
        response = client.get(path)
        assert response.status_code == 404, (path, response.text)
        body = response.json()
        assert body["code"] == "NOT_FOUND"
        assert body["request_id"]
        assert body["request_id"] == response.headers["x-request-id"]


def test_public_model_write_rejects_a_stale_version(client, engine_and_sessionmaker):
    ids = _seed(engine_and_sessionmaker)
    opened = client.get(f"/api/v1/public-models/{ids['public_id']}").json()["version"]

    first = client.patch(
        f"/api/v1/public-models/{ids['public_id']}",
        json={"version": opened, "note": "第一次编辑"},
    )
    assert first.status_code == 200, first.text
    assert first.json()["version"] == opened + 1
    assert first.json()["note"] == "第一次编辑"

    second = client.patch(
        f"/api/v1/public-models/{ids['public_id']}",
        json={"version": opened, "note": "第二个标签页"},
    )
    body = _assert_conflict(second, latest_version=opened + 1)
    assert body["details"]["entity"] == "公开模型"
    assert body["details"]["your_version"] == opened

    current = client.get(f"/api/v1/public-models/{ids['public_id']}").json()
    assert current["version"] == opened + 1
    assert current["note"] == "第一次编辑"


def test_members_ride_the_public_model_version(client, engine_and_sessionmaker):
    ids = _seed(engine_and_sessionmaker)
    opened = client.get(f"/api/v1/public-models/{ids['public_id']}").json()["version"]

    priority = client.patch("/api/v1/model-targets/mt_test", json={"priority": 2})
    assert priority.status_code == 200, priority.text

    after_member = client.get(f"/api/v1/public-models/{ids['public_id']}").json()
    assert after_member["version"] == opened + 1

    # The member list rows expose that same version so a row action knows its token.
    targets = client.get("/api/v1/model-targets").json()["items"]
    mine = next(item for item in targets if item["id"] == "mt_test")
    assert mine["version"] == after_member["version"]

    # A member edit checks the public model's version, not a member-local one.
    stale_token = client.patch(
        "/api/v1/model-targets/mt_test",
        json={"version": opened, "priority": 3},
    )
    _assert_conflict(stale_token, latest_version=after_member["version"])
    fresh_token = client.patch(
        "/api/v1/model-targets/mt_test",
        json={"version": after_member["version"], "priority": 3},
    )
    assert fresh_token.status_code == 200, fresh_token.text
    assert fresh_token.json()["version"] == after_member["version"] + 1

    stale = client.patch(
        f"/api/v1/public-models/{ids['public_id']}",
        json={
            "version": opened,
            "targets": [{"upstream_model_id": ids["upstream_model_id"], "priority": 2}],
        },
    )
    _assert_conflict(stale, latest_version=opened + 2)

    fresh = client.patch(
        f"/api/v1/public-models/{ids['public_id']}",
        json={
            "version": opened + 2,
            "targets": [{"upstream_model_id": ids["upstream_model_id"], "priority": 2}],
        },
    )
    assert fresh.status_code == 200, fresh.text
    assert fresh.json()["version"] == opened + 3


def test_transform_save_checks_the_upstream_version(client, engine_and_sessionmaker):
    ids = _seed(engine_and_sessionmaker)
    upstream = client.get(f"/api/v1/upstreams/{ids['upstream_id']}").json()
    opened = upstream["version"]

    saved = client.put(
        f"/api/v1/upstreams/{ids['upstream_id']}/transforms",
        params={"version": opened},
        json={"request_headers": [{"op": "update", "name": "x-trace", "value": "slip"}]},
    )
    assert saved.status_code == 200, saved.text
    assert client.get(f"/api/v1/upstreams/{ids['upstream_id']}").json()["version"] == opened + 1

    stale = client.put(
        f"/api/v1/upstreams/{ids['upstream_id']}/transforms",
        params={"version": opened},
        json={"request_headers": [{"op": "update", "name": "x-trace", "value": "other"}]},
    )
    _assert_conflict(stale, latest_version=opened + 1)


def test_upstream_model_and_rule_versions_conflict(client, engine_and_sessionmaker):
    ids = _seed(engine_and_sessionmaker)

    um_version = client.get(f"/api/v1/upstream-models/{ids['upstream_model_id']}").json()["version"]
    renamed = client.patch(
        f"/api/v1/upstream-models/{ids['upstream_model_id']}",
        json={"version": um_version, "name": "glm-5.3-renamed"},
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["version"] == um_version + 1
    stale_um = client.patch(
        f"/api/v1/upstream-models/{ids['upstream_model_id']}",
        json={"version": um_version, "name": "glm-5.3-again"},
    )
    _assert_conflict(stale_um, latest_version=um_version + 1)

    rule = client.post(
        "/api/v1/availability-rules",
        json={"kind": "ban", "scope": "upstream", "scope_id": ids["upstream_id"], "note": "a"},
    ).json()
    ok = client.patch(
        f"/api/v1/availability-rules/{rule['id']}",
        json={"version": rule["version"], "note": "b"},
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["version"] == rule["version"] + 1
    stale_rule = client.patch(
        f"/api/v1/availability-rules/{rule['id']}",
        json={"version": rule["version"], "note": "c"},
    )
    _assert_conflict(stale_rule, latest_version=rule["version"] + 1)


def test_user_and_client_key_versions(client, engine_and_sessionmaker):
    ids = _seed(engine_and_sessionmaker)

    user_version = client.get(f"/api/v1/users/{ids['user_id']}").json()["version"]
    edited = client.patch(
        f"/api/v1/users/{ids['user_id']}", json={"version": user_version, "name": "alice-b"}
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["version"] == user_version + 1
    stale_user = client.patch(
        f"/api/v1/users/{ids['user_id']}", json={"version": user_version, "name": "alice-c"}
    )
    _assert_conflict(stale_user, latest_version=user_version + 1)

    key = client.get(f"/api/v1/api-keys/{ids['key_id']}").json()
    renamed = client.patch(
        f"/api/v1/api-keys/{ids['key_id']}", json={"version": key["version"], "name": "主密钥"}
    )
    assert renamed.status_code == 200, renamed.text
    stale_key = client.patch(
        f"/api/v1/api-keys/{ids['key_id']}", json={"version": key["version"], "name": "旧标签页"}
    )
    _assert_conflict(stale_key, latest_version=key["version"] + 1)

    status_now = client.get(f"/api/v1/api-keys/{ids['key_id']}").json()["version"]
    disabled = client.patch(
        f"/api/v1/api-keys/{ids['key_id']}/status",
        json={"version": status_now, "status": "disabled"},
    )
    assert disabled.status_code == 200, disabled.text
    rotated = client.post(f"/api/v1/api-keys/{ids['key_id']}/rotate")
    assert rotated.status_code == 200, rotated.text
    assert client.get(f"/api/v1/api-keys/{ids['key_id']}").json()["version"] == status_now + 2


def test_role_edit_rejects_a_stale_version(client, engine_and_sessionmaker):
    _seed(engine_and_sessionmaker)
    created = client.post("/api/v1/roles", json={"name": "值班员", "permissions": ["reports:read"]})
    assert created.status_code == 201, created.text
    role = created.json()
    assert role["version"] >= 1

    saved = client.patch(
        f"/api/v1/roles/{role['id']}",
        json={"version": role["version"], "description": "白班"},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["version"] == role["version"] + 1

    stale = client.patch(
        f"/api/v1/roles/{role['id']}",
        json={"version": role["version"], "description": "夜班"},
    )
    _assert_conflict(stale, latest_version=role["version"] + 1)


def test_settings_row_has_four_independent_section_versions(client, engine_and_sessionmaker):
    _seed(engine_and_sessionmaker)
    before = _versions(client)
    assert set(before) == {"ops", "policy", "guardrail", "mcp"}

    ok = client.put(
        "/api/v1/settings",
        json={"values": {"gateway_base_url": "https://api.example.com/"}, "version": before["ops"]},
    )
    assert ok.status_code == 200, ok.text
    after_ops = _versions(client)
    assert after_ops["ops"] == before["ops"] + 1
    for section in ("policy", "guardrail", "mcp"):
        assert after_ops[section] == before[section]

    stale_ops = client.put(
        "/api/v1/settings",
        json={
            "values": {"gateway_base_url": "https://api2.example.com/"},
            "version": before["ops"],
        },
    )
    _assert_conflict(stale_ops, latest_version=before["ops"] + 1)

    policy = client.get("/api/v1/policies").json()
    saved_policy = client.put(f"/api/v1/policies?version={policy['version']}", json={"config": {}})
    assert saved_policy.status_code == 200, saved_policy.text
    after_policy = _versions(client)
    assert after_policy["policy"] == policy["version"] + 1
    assert after_policy["ops"] == after_ops["ops"]
    stale_policy = client.put(f"/api/v1/policies?version={policy['version']}", json={"config": {}})
    _assert_conflict(stale_policy, latest_version=policy["version"] + 1)

    guardrail = client.get("/api/v1/guardrails").json()
    saved_guardrail = client.put(
        f"/api/v1/guardrails?version={guardrail['version']}", json={"config": {}}
    )
    assert saved_guardrail.status_code == 200, saved_guardrail.text
    assert _versions(client)["guardrail"] == guardrail["version"] + 1

    mcp = client.get("/api/v1/mcp-servers").json()
    stale_mcp = client.put(
        f"/api/v1/mcp-servers?version={mcp['version'] - 1}",
        json={"servers": [], "port": None},
    )
    _assert_conflict(stale_mcp, latest_version=mcp["version"])
    saved_mcp = client.put(
        f"/api/v1/mcp-servers?version={mcp['version']}",
        json={"servers": [], "port": None},
    )
    assert saved_mcp.status_code == 200, saved_mcp.text
    assert _versions(client)["mcp"] == mcp["version"] + 1


def test_machine_writes_never_move_a_version(client, engine_and_sessionmaker):
    ids = _seed(engine_and_sessionmaker)
    _, factory = engine_and_sessionmaker
    before = _row_versions(factory, user_id=ids["user_id"], upstream_id=ids["upstream_id"])

    with factory() as session:
        balances.record_topup(
            session,
            user_id=ids["user_id"],
            amount_micro=1_000_000,
            currency="USD",
            created_by="pytest",
            note="machine write",
        )
        balances.record_adjust(
            session,
            user_id=ids["user_id"],
            delta_micro=-500_000,
            currency="USD",
            created_by="pytest",
            note="machine write",
        )
        prices.put_fx_snapshot(session, currency="EUR", rate_micro=11_000_000, source="sync")
        upstream = session.get(UpstreamORM, ids["upstream_id"])
        assert upstream is not None
        upstream_ops._store_probe(
            session,
            upstream,
            upstream_ops.ProbeRecord(
                id="upr_test",
                kind="connection",
                status="ok",
                http_status=200,
                latency_ms=12,
                message="ok",
                model_count=1,
                models=["glm-5.3"],
                tested_at_ms=now_ms(),
            ),
        )
        put_job_state(session, "usage-pull", {"cursor": "machine write"})
        session.commit()

    after = _row_versions(factory, user_id=ids["user_id"], upstream_id=ids["upstream_id"])
    assert after == before


def test_unique_name_clash_is_a_409_naming_the_field(client, engine_and_sessionmaker):
    _seed(engine_and_sessionmaker)

    upstream = client.post(
        "/api/v1/upstreams",
        json={
            "name": "upstream-example",
            "base_url": "https://other.example/v1",
            "api_style": "openai_chat",
            "api_key": "sk-upstream",
        },
    )
    assert upstream.status_code == 409, upstream.text
    body = upstream.json()
    assert body["code"] == "CONFLICT"
    assert body["details"]["field"] == "name"
    assert body["details"]["value"] == "upstream-example"
    assert "upstream-example" in body["message"] or "名称" in body["message"]

    public = client.post("/api/v1/public-models", json={"name": "flagship"})
    assert public.status_code == 409, public.text
    assert public.json()["details"]["value"] == "flagship"


def test_my_spend_window_needs_both_ends(client, engine_and_sessionmaker):
    ids = _seed(engine_and_sessionmaker)
    end = now_ms()
    start = end - 3_600_000

    half = client.get("/api/v1/bills/my-spend", params={"from_ms": start})
    assert half.status_code == 422, half.text
    assert half.json()["code"] == "VALIDATION_ERROR"
    assert "from_ms" in half.json()["details"] and "to_ms" in half.json()["details"]

    full = client.get(
        "/api/v1/bills/my-spend",
        params={"from_ms": start, "to_ms": end, "user_id": ids["user_id"]},
    )
    assert full.status_code == 200, full.text
    body = full.json()
    assert (body["from_ms"], body["to_ms"]) == (start, end)
    assert body["range"] == "custom"


def test_api_key_issue_reads_the_owner_from_the_path_only(client, engine_and_sessionmaker):
    ids = _seed(engine_and_sessionmaker)

    plain = client.post(f"/api/v1/users/{ids['user_id']}/api-keys", json={"name": "无编号"})
    assert plain.status_code == 201, plain.text

    # A stale client that still sends user_id must not smuggle another owner in.
    smuggled = client.post(
        f"/api/v1/users/{ids['user_id']}/api-keys",
        json={"user_id": "usr_someone_else", "name": "带编号"},
    )
    assert smuggled.status_code == 201, smuggled.text
    issued = client.get(f"/api/v1/api-keys/{smuggled.json()['id']}").json()
    assert issued["user_id"] == ids["user_id"]


@pytest.mark.parametrize(
    "path",
    ["/api/v1/upstream-models/{id}", "/api/v1/public-models/{id}"],
)
def test_detail_routes_are_declared_after_static_siblings(client, engine_and_sessionmaker, path):
    """Route-order canary: /batch and /modelsdev-status must not swallow details."""
    ids = _seed(engine_and_sessionmaker)
    target = path.format(id=ids["upstream_model_id"] if "upstream" in path else ids["public_id"])
    assert client.get(target).status_code == 200
