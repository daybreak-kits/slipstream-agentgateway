"""审计 D14/R23：上游密钥变更的审计 actor 必须来自操作人 principal.username。

以两个不同的合成权限角色（只有 upstreams:write）分别新增/改名/替换/单删/
批量删/测试密钥，逐动作核对 audit 的 action / entity_type / entity_id / actor。
另验证被拒操作不落审计也不改密钥行；服务层 actor 是必填非空关键字。
"""

from __future__ import annotations

import inspect
import json
import uuid

import pytest
from sqlalchemy import func, select
from tests.conftest import _app_client, make_admin, new_session_token, seed_channel

from l01_core.crypto import SecretBox
from l04_repo.orm import AuditLogORM, UpstreamORM
from l05_service import upstream_ops
from l06_api.deps import SESSION_COOKIE

SECRET_KEY = "test-secret"
UPSTREAM_ID = "ups_test"


def _role_key_client(admin_client, factory, *, role_name: str, username: str):
    created = admin_client.post(
        "/api/v1/roles",
        json={"name": f"{role_name}-{uuid.uuid4().hex[:6]}", "permissions": ["upstreams:write"]},
    )
    assert created.status_code == 201, created.text
    role_key = created.json()["key"]
    user_id = make_admin(factory, username=username, role=role_key)
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return client


def _audits(factory, action: str, *, entity_id: str = UPSTREAM_ID) -> list[AuditLogORM]:
    with factory() as session:
        return list(
            session.scalars(
                select(AuditLogORM)
                .where(
                    AuditLogORM.action == action,
                    AuditLogORM.entity_type == "upstream",
                    AuditLogORM.entity_id == entity_id,
                )
                .order_by(AuditLogORM.created_at_ms, AuditLogORM.id)
            ).all()
        )


def _by_actor(rows: list[AuditLogORM], *actors: str) -> dict[str, AuditLogORM]:
    assert len(rows) == len(actors), [(r.action, r.actor) for r in rows]
    indexed = {row.actor: row for row in rows}
    assert set(indexed) == set(actors)
    return indexed


def _detail(row: AuditLogORM) -> dict:
    return json.loads(row.detail_json or "{}")


def _snapshot(factory) -> tuple[str, int, int]:
    with factory() as session:
        upstream = session.get(UpstreamORM, UPSTREAM_ID)
        assert upstream is not None
        audits = int(session.scalar(select(func.count()).select_from(AuditLogORM)) or 0)
        return upstream.keys_json, int(upstream.version), audits


def _add(client, label: str, api_key: str) -> dict:
    response = client.post(
        f"/api/v1/upstreams/{UPSTREAM_ID}/keys",
        json={"label": label, "api_key": api_key},
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_key_mutations_record_principal_username_for_two_roles(
    client, engine_and_sessionmaker, monkeypatch
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    alice_name, bob_name = "key-ops-alice", "key-ops-bob"
    alice = _role_key_client(client, factory, role_name="key-operator-a", username=alice_name)
    bob = _role_key_client(client, factory, role_name="key-operator-b", username=bob_name)
    try:
        # ---- add_key：两人各新增两把（第一把用于改名/替换，第二/三把用于删除）----
        a1 = _add(alice, "alice-rename", "sk-actor-alice-0001")
        b1 = _add(bob, "bob-replace", "sk-actor-bob-0002")
        a_del = _add(alice, "alice-delete", "sk-actor-alice-0003")
        b_del = _add(bob, "bob-delete", "sk-actor-bob-0004")
        a_batch = [
            _add(alice, "alice-batch-1", "sk-actor-alice-0005"),
            _add(alice, "alice-batch-2", "sk-actor-alice-0006"),
        ]
        b_batch = [
            _add(bob, "bob-batch-1", "sk-actor-bob-0007"),
            _add(bob, "bob-batch-2", "sk-actor-bob-0008"),
        ]
        # 每个 actor 有多条 add_key：按 detail.key_id 逐一核对归属与 actor。
        add_by_key = {_detail(row)["key_id"]: row.actor for row in _audits(factory, "add_key")}
        expected_add = {
            a1["id"]: alice_name,
            a_del["id"]: alice_name,
            a_batch[0]["id"]: alice_name,
            a_batch[1]["id"]: alice_name,
            b1["id"]: bob_name,
            b_del["id"]: bob_name,
            b_batch[0]["id"]: bob_name,
            b_batch[1]["id"]: bob_name,
        }
        assert add_by_key == expected_add
        assert len(_audits(factory, "add_key")) == 8
        assert all(
            row.entity_type == "upstream" and row.entity_id == UPSTREAM_ID
            for row in _audits(factory, "add_key")
        )

        # ---- update_key（改名）----
        renamed_a = alice.patch(
            f"/api/v1/upstreams/{UPSTREAM_ID}/keys/{a1['id']}", json={"label": "alice-new-label"}
        )
        renamed_b = bob.patch(
            f"/api/v1/upstreams/{UPSTREAM_ID}/keys/{b1['id']}", json={"label": "bob-new-label"}
        )
        assert renamed_a.status_code == 200 and renamed_b.status_code == 200
        assert renamed_a.json()["label"] == "alice-new-label"
        assert renamed_b.json()["label"] == "bob-new-label"
        updates = _by_actor(_audits(factory, "update_key"), alice_name, bob_name)
        assert _detail(updates[alice_name]) == {"key_id": a1["id"]}
        assert _detail(updates[bob_name]) == {"key_id": b1["id"]}

        # ---- replace_key（轮换）：actor 必须落在替换者，detail 仍带旧/新 id ----
        replaced_a = alice.post(
            f"/api/v1/upstreams/{UPSTREAM_ID}/keys/{a1['id']}/replace",
            json={"label": "alice-replaced", "api_key": "sk-actor-alice-0011"},
        )
        replaced_b = bob.post(
            f"/api/v1/upstreams/{UPSTREAM_ID}/keys/{b1['id']}/replace",
            json={"label": "bob-replaced", "api_key": "sk-actor-bob-0012"},
        )
        assert replaced_a.status_code == 200, replaced_a.text
        assert replaced_b.status_code == 200, replaced_b.text
        a1_new, b1_new = replaced_a.json()["id"], replaced_b.json()["id"]
        replaced = _by_actor(_audits(factory, "replace_key"), alice_name, bob_name)
        assert _detail(replaced[alice_name]) == {"key_id": a1["id"], "new_key_id": a1_new}
        assert _detail(replaced[bob_name]) == {"key_id": b1["id"], "new_key_id": b1_new}

        # ---- delete_key（单删）----
        deleted_a = alice.delete(f"/api/v1/upstreams/{UPSTREAM_ID}/keys/{a_del['id']}")
        deleted_b = bob.delete(f"/api/v1/upstreams/{UPSTREAM_ID}/keys/{b_del['id']}")
        assert deleted_a.status_code == 200, deleted_a.text
        assert deleted_b.status_code == 200, deleted_b.text
        deletions = _by_actor(_audits(factory, "delete_key"), alice_name, bob_name)
        assert _detail(deletions[alice_name]) == {"key_id": a_del["id"]}
        assert _detail(deletions[bob_name]) == {"key_id": b_del["id"]}

        # ---- batch_delete_keys：一个请求删两把，detail.deleted 为去重请求序 ----
        batch_a = alice.post(
            f"/api/v1/upstreams/{UPSTREAM_ID}/keys/batch-delete",
            json={"ids": [a_batch[0]["id"], a_batch[1]["id"], a_batch[0]["id"]]},
        )
        batch_b = bob.post(
            f"/api/v1/upstreams/{UPSTREAM_ID}/keys/batch-delete",
            json={"ids": [item["id"] for item in b_batch]},
        )
        assert batch_a.status_code == 200, batch_a.text
        assert batch_b.status_code == 200, batch_b.text
        batches = _by_actor(_audits(factory, "batch_delete_keys"), alice_name, bob_name)
        assert _detail(batches[alice_name]) == {"deleted": [a_batch[0]["id"], a_batch[1]["id"]]}
        assert _detail(batches[bob_name]) == {"deleted": [b_batch[0]["id"], b_batch[1]["id"]]}

        # ---- test_keys：探测只更新测试结果也写审计，actor 同样来自 principal ----
        probes: list[str] = []

        def fake_fetch_models(*, base_url, api_style, api_key, timeout_s=8.0):
            probes.append(api_key)
            return 200, ["m1"], 1

        monkeypatch.setattr(upstream_ops, "fetch_models", fake_fetch_models)
        tested_a = alice.post(f"/api/v1/upstreams/{UPSTREAM_ID}/keys/test", json={"key_id": a1_new})
        tested_b = bob.post(f"/api/v1/upstreams/{UPSTREAM_ID}/keys/test", json={"key_id": b1_new})
        assert tested_a.status_code == 200, tested_a.text
        assert tested_b.status_code == 200, tested_b.text
        assert len(probes) == 2
        tests = _by_actor(_audits(factory, "test_keys"), alice_name, bob_name)
        assert _detail(tests[alice_name]) == {"ok": 1, "total": 1}
        assert _detail(tests[bob_name]) == {"ok": 1, "total": 1}
    finally:
        alice.close()
        bob.close()


def test_rejected_key_mutations_write_no_audit_and_leave_row_unchanged(
    client, engine_and_sessionmaker, monkeypatch
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    role_name = "key-operator-reject"
    actor_name = "key-ops-reject"
    actor = _role_key_client(client, factory, role_name=role_name, username=actor_name)
    probes: list[str] = []

    def fake_fetch_models(*, base_url, api_style, api_key, timeout_s=8.0):
        probes.append(api_key)
        return 200, ["m1"], 1

    monkeypatch.setattr(upstream_ops, "fetch_models", fake_fetch_models)
    try:
        before = _snapshot(factory)
        attempts = [
            actor.post(
                f"/api/v1/upstreams/{UPSTREAM_ID}/keys",
                json={"label": "dup", "api_key": "raw-upstream-key"},
            ),
            actor.patch(f"/api/v1/upstreams/{UPSTREAM_ID}/keys/upk_missing", json={"label": "x"}),
            actor.post(
                f"/api/v1/upstreams/{UPSTREAM_ID}/keys/upk_test/replace",
                json={"label": "same", "api_key": "raw-upstream-key"},
            ),
            actor.delete(f"/api/v1/upstreams/{UPSTREAM_ID}/keys/upk_test"),
            actor.post(
                f"/api/v1/upstreams/{UPSTREAM_ID}/keys/batch-delete",
                json={"ids": ["upk_test"]},
            ),
            actor.post(
                f"/api/v1/upstreams/{UPSTREAM_ID}/keys/batch-delete",
                json={"ids": ["upk_test", "upk_missing"]},
            ),
            actor.post(
                f"/api/v1/upstreams/{UPSTREAM_ID}/keys/test", json={"key_id": "upk_missing"}
            ),
        ]
        assert [r.status_code for r in attempts] == [409, 404, 409, 409, 409, 409, 422]
        assert _snapshot(factory) == before
        assert probes == []
        for action in (
            "add_key",
            "update_key",
            "replace_key",
            "delete_key",
            "batch_delete_keys",
            "test_keys",
        ):
            assert _audits(factory, action) == []
    finally:
        actor.close()


KEY_AUDIT_FUNCTIONS = (
    "add_key",
    "update_key",
    "replace_key",
    "delete_key",
    "batch_delete_keys",
    "test_keys",
)


@pytest.mark.parametrize("function_name", KEY_AUDIT_FUNCTIONS)
def test_key_audit_functions_require_keyword_only_actor(function_name: str) -> None:
    signature = inspect.signature(getattr(upstream_ops, function_name))
    actor = signature.parameters.get("actor")
    assert actor is not None
    assert actor.kind is inspect.Parameter.KEYWORD_ONLY
    assert actor.default is inspect.Parameter.empty


def test_empty_actor_is_rejected_before_any_key_mutation_or_audit(
    engine_and_sessionmaker, monkeypatch
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    box = SecretBox(SECRET_KEY)
    # 先补第二把密钥（显式 sys actor），让删除类操作在业务上原本可行。
    with factory() as session:
        upstream = session.get(UpstreamORM, UPSTREAM_ID)
        assert upstream is not None
        extra = upstream_ops.add_key(
            session,
            upstream,
            label="second",
            api_key="sk-guard-second-0002",
            secret_box=box,
            actor="sys:test-bootstrap",
        )
        session.commit()
        second_id = extra.id
    probes: list[str] = []

    def fake_fetch_models(*, base_url, api_style, api_key, timeout_s=8.0):
        probes.append(api_key)
        return 200, ["m1"], 1

    monkeypatch.setattr(upstream_ops, "fetch_models", fake_fetch_models)
    before = _snapshot(factory)
    with factory() as session:
        upstream = session.get(UpstreamORM, UPSTREAM_ID)
        assert upstream is not None
        calls = [
            (
                "add_key",
                lambda: upstream_ops.add_key(
                    session,
                    upstream,
                    label="empty-actor",
                    api_key="sk-guard-should-not-land",
                    secret_box=box,
                    actor="",
                ),
            ),
            (
                "update_key",
                lambda: upstream_ops.update_key(
                    session,
                    upstream,
                    "upk_test",
                    label="x",
                    secret_box=box,
                    actor="   ",
                ),
            ),
            (
                "replace_key",
                lambda: upstream_ops.replace_key(
                    session,
                    upstream,
                    "upk_test",
                    label="x",
                    api_key="sk-guard-should-not-replace",
                    secret_box=box,
                    actor="",
                ),
            ),
            (
                "delete_key",
                lambda: upstream_ops.delete_key(
                    session, upstream, "upk_test", secret_box=box, actor=""
                ),
            ),
            (
                "batch_delete_keys",
                lambda: upstream_ops.batch_delete_keys(
                    session,
                    upstream,
                    ids=["upk_test", second_id],
                    secret_box=box,
                    actor=" ",
                ),
            ),
            (
                "test_keys",
                lambda: upstream_ops.test_keys(
                    session,
                    upstream,
                    secret_box=box,
                    key_ids=["upk_test"],
                    actor="",
                ),
            ),
        ]
        for name, call in calls:
            session.rollback()
            upstream = session.get(UpstreamORM, UPSTREAM_ID)
            assert upstream is not None
            with pytest.raises(ValueError):
                call()
            session.rollback()
            # 每个失败调用都不改 keys/version、不写审计、不触发探测网络。
            assert _snapshot(factory) == before, name
        assert probes == []
