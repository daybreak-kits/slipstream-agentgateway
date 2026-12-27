"""审计第 2 波 A03：用户/余额生命周期与数据面权益重下发。

真实 SQLite + 真实 build_render_plan / Rollout.save_and_apply / AG renderer，
只在 adapter 传输边界替换为记录型 FakeAdapter（不启动网关、不占端口）。
"""

from __future__ import annotations

import re
from uuid import uuid4

from fastapi.routing import APIRoute
from sqlalchemy import select
from tests.conftest import (
    DEMO_PASSWORD,
    _app_client,
    give_funded_key,
    make_admin,
    new_session_token,
    seed_channel,
)

from l03_adapters.agentgateway.render import render_artifact
from l03_adapters.fake import FakeAdapter
from l03_adapters.spi import ApplyResult
from l04_repo.orm import (
    AdminSessionORM,
    ApiKeyORM,
    ConfigRevisionORM,
    IdempotencyKeyORM,
    LedgerEntryORM,
    UserORM,
)
from l05_service.rendering import build_render_plan
from l05_service.rollout import save_and_apply
from l06_api import routers_apikeys
from l06_api.deps import SESSION_COOKIE, apply_queue_turn, get_adapter

IDEM = "Idempotency-Key"
BATCH = "/api/v1/users/batch"
DELETE_BATCH = "/api/v1/users/batch-delete"
_KEY_HASH_RE = re.compile(r'keyHash:\s*"?([^"\s]+)"?')


class RecordingFakeAdapter(FakeAdapter):
    """FakeAdapter transport with the real AG renderer and scripted apply failure."""

    def __init__(self) -> None:
        super().__init__()
        self.applied: list[object] = []
        self.fail_next_apply = False

    def render(self, ir):
        return render_artifact(ir, llm_port=4000)

    def apply(self, artifact):
        if self.fail_next_apply:
            self.fail_next_apply = False
            return ApplyResult(ok=False, message="injected apply failure", rolled_back=True)
        self.applied.append(artifact)
        return super().apply(artifact)

    def current_key_hashes(self) -> set[str]:
        if self._current is None:
            return set()
        return set(_KEY_HASH_RE.findall(self._current.content))


def _install_adapter(client) -> RecordingFakeAdapter:
    adapter = RecordingFakeAdapter()
    client.app.dependency_overrides[get_adapter] = lambda: adapter
    return adapter


def _apply_now(factory, adapter, reason: str = "a03-test-setup"):
    with factory() as session:
        return save_and_apply(session, adapter, "pytest", reason=reason)


def _target_hashes(factory) -> set[str]:
    with factory() as session:
        ir, _credentials = build_render_plan(session, revision="rev_target", adapter=FakeAdapter())
        return {spec.key_hash for spec in ir.api_keys}


def _assert_in_sync(factory, adapter: RecordingFakeAdapter) -> set[str]:
    target = _target_hashes(factory)
    assert adapter.current_key_hashes() == target
    return target


def _active_revision(factory) -> ConfigRevisionORM:
    with factory() as session:
        rows = list(
            session.scalars(
                select(ConfigRevisionORM).where(ConfigRevisionORM.status == "active")
            ).all()
        )
    assert len(rows) == 1
    return rows[0]


def _revisions(factory) -> list[ConfigRevisionORM]:
    with factory() as session:
        return list(session.scalars(select(ConfigRevisionORM)).all())


def _failed_revisions(factory) -> list[ConfigRevisionORM]:
    return [row for row in _revisions(factory) if row.status == "failed"]


def _ledger_rows(factory, user_id: str, kind: str | None = None) -> list[LedgerEntryORM]:
    with factory() as session:
        statement = select(LedgerEntryORM).where(LedgerEntryORM.user_id == user_id)
        if kind is not None:
            statement = statement.where(LedgerEntryORM.kind == kind)
        return list(session.scalars(statement).all())


def _user(factory, user_id: str) -> UserORM:
    with factory() as session:
        row = session.get(UserORM, user_id)
        assert row is not None
        return row


def _key(factory, key_id: str) -> ApiKeyORM:
    with factory() as session:
        row = session.get(ApiKeyORM, key_id)
        assert row is not None
        return row


def _sessions(factory, admin_id: str) -> list[AdminSessionORM]:
    with factory() as session:
        return list(
            session.scalars(
                select(AdminSessionORM).where(AdminSessionORM.admin_id == admin_id)
            ).all()
        )


def _idem_row(factory, key: str) -> IdempotencyKeyORM | None:
    with factory() as session:
        return session.scalars(
            select(IdempotencyKeyORM).where(IdempotencyKeyORM.key == key)
        ).first()


def _login(factory, username: str, password: str = DEMO_PASSWORD):
    client = _app_client(factory)
    response = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert response.status_code == 200, response.text
    return client


def _new_target(factory, *, role: str = "customer") -> tuple[str, str]:
    username = "a03-" + uuid4().hex[:8]
    user_id = make_admin(factory, username=username, password=DEMO_PASSWORD, role=role)
    return user_id, username


def _has_active_session(factory, admin_id: str) -> bool:
    return any(row.revoked_at_ms is None for row in _sessions(factory, admin_id))


def _rendered_hashes(session) -> set[str]:
    return {
        spec.key_hash
        for spec in build_render_plan(session, revision="rev_p", adapter=FakeAdapter())[0].api_keys
    }


# ------------------------------------------------------------------ rendering


def test_render_plan_predicate_requires_active_key_active_user_and_balance_above_line(
    engine_and_sessionmaker,
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)

    with factory() as session:
        user = session.get(UserORM, ids["user_id"])
        assert user is not None
        assert ids["key_hash"] in _rendered_hashes(session)

        user.status = "disabled"
        session.flush()
        assert ids["key_hash"] not in _rendered_hashes(session)

        user.status = "deleted"
        session.flush()
        assert build_render_plan(session, revision="rev_p", adapter=FakeAdapter())[0].api_keys == ()

        user.status = "active"
        user.balance_micro = 10_000
        session.flush()
        assert build_render_plan(session, revision="rev_p", adapter=FakeAdapter())[0].api_keys == ()

        user.balance_micro = 10_001
        session.flush()
        assert ids["key_hash"] in _rendered_hashes(session)

        # 角色与父子关系不是数据面权益：无角色、挂在他人树下仍在配置里。
        parent = UserORM(id="usr_a03_parent", name="parent", balance_micro=0, status="active")
        session.add(parent)
        user.role = None
        user.parent_user_id = parent.id
        session.flush()
        assert ids["key_hash"] in _rendered_hashes(session)

        key = session.get(ApiKeyORM, ids["key_id"])
        assert key is not None
        key.status = "disabled"
        session.flush()
        assert build_render_plan(session, revision="rev_p", adapter=FakeAdapter())[0].api_keys == ()


# ------------------------------------------------------- control-plane session


def test_single_patch_and_delete_revoke_sessions_and_old_cookie_never_revives(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _install_adapter(client)
    target_id, username = _new_target(factory)
    given = give_funded_key(factory, target_id)
    _apply_now(factory, adapter)
    assert given["key_hash"] in adapter.current_key_hashes()

    old_client = _login(factory, username)
    assert old_client.get("/api/v1/auth/me").status_code == 200

    # active -> disabled：同一事务撤销会话并立刻重下发。
    disabled = client.patch(f"/api/v1/users/{target_id}", json={"status": "disabled"})
    assert disabled.status_code == 200, disabled.text
    assert disabled.json()["status"] == "disabled"
    assert old_client.get("/api/v1/auth/me").status_code == 401
    rows = _sessions(factory, target_id)
    assert rows and all(row.revoked_at_ms is not None for row in rows)
    active = _active_revision(factory)
    assert active.reason == "user-disable" and active.trigger == "manual"
    assert given["key_hash"] not in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)

    # 已是目标状态：幂等，不再撤会话、不再 apply、不留新版本。
    applied_before = len(adapter.applied)
    revisions_before = len(_revisions(factory))
    again = client.patch(f"/api/v1/users/{target_id}", json={"status": "disabled"})
    assert again.status_code == 200, again.text
    assert len(adapter.applied) == applied_before
    assert len(_revisions(factory)) == revisions_before
    assert all(row.revoked_at_ms is not None for row in _sessions(factory, target_id))

    # 重新启用：旧 cookie 仍 401（旧行保持 revoked），新登录成功。
    enabled = client.patch(f"/api/v1/users/{target_id}", json={"status": "active"})
    assert enabled.status_code == 200, enabled.text
    active = _active_revision(factory)
    assert active.reason == "user-enable" and active.trigger == "manual"
    assert given["key_hash"] in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)
    assert old_client.get("/api/v1/auth/me").status_code == 401
    assert all(row.revoked_at_ms is not None for row in _sessions(factory, target_id))

    # 已是 active 的 PATCH 同样跳过 apply。
    applied_before = len(adapter.applied)
    revisions_before = len(_revisions(factory))
    noop = client.patch(f"/api/v1/users/{target_id}", json={"status": "active"})
    assert noop.status_code == 200, noop.text
    assert len(adapter.applied) == applied_before
    assert len(_revisions(factory)) == revisions_before

    new_client = _login(factory, username)
    assert new_client.get("/api/v1/auth/me").status_code == 200
    assert _has_active_session(factory, target_id)

    # 正常改名不撤会话，也不触发数据面。
    applied_before = len(adapter.applied)
    revisions_before = len(_revisions(factory))
    renamed = client.patch(f"/api/v1/users/{target_id}", json={"name": "alice-edit"})
    assert renamed.status_code == 200, renamed.text
    assert len(adapter.applied) == applied_before
    assert len(_revisions(factory)) == revisions_before
    assert new_client.get("/api/v1/auth/me").status_code == 200
    assert _has_active_session(factory, target_id)

    # disabled 后再 active 的新会话，在 delete 时被撤销；删除同样不可复活旧 cookie。
    disabled_again = client.patch(f"/api/v1/users/{target_id}", json={"status": "disabled"})
    assert disabled_again.status_code == 200, disabled_again.text
    assert new_client.get("/api/v1/auth/me").status_code == 401
    restored = client.patch(f"/api/v1/users/{target_id}", json={"status": "active"})
    assert restored.status_code == 200, restored.text
    login_client = _login(factory, username)
    assert login_client.get("/api/v1/auth/me").status_code == 200

    deleted = client.delete(f"/api/v1/users/{target_id}")
    assert deleted.status_code == 200, deleted.text
    assert deleted.json()["status"] == "deleted"
    assert login_client.get("/api/v1/auth/me").status_code == 401
    assert all(row.revoked_at_ms is not None for row in _sessions(factory, target_id))
    active = _active_revision(factory)
    assert active.reason == "user-delete" and active.trigger == "manual"
    assert given["key_hash"] not in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)

    # 重复删除已是目标状态：幂等跳过 apply。
    applied_before = len(adapter.applied)
    revisions_before = len(_revisions(factory))
    deleted_again = client.delete(f"/api/v1/users/{target_id}")
    assert deleted_again.status_code == 200, deleted_again.text
    assert len(adapter.applied) == applied_before
    assert len(_revisions(factory)) == revisions_before

    # 软删后恢复：余额仍高于线，active key 回来；旧 cookie 仍 401，新登录成功。
    revived = client.patch(f"/api/v1/users/{target_id}", json={"status": "active"})
    assert revived.status_code == 200, revived.text
    active = _active_revision(factory)
    assert active.reason == "user-enable" and active.trigger == "manual"
    assert given["key_hash"] in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)
    assert login_client.get("/api/v1/auth/me").status_code == 401
    assert all(row.revoked_at_ms is not None for row in _sessions(factory, target_id))
    final_client = _login(factory, username)
    assert final_client.get("/api/v1/auth/me").status_code == 200


# ------------------------------------------------------------- rollout matrix


def test_batch_disable_enable_and_delete_revoke_sessions_and_apply_changed_rows_once(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    adapter = _install_adapter(client)
    first_id, first_name = _new_target(factory)
    second_id, second_name = _new_target(factory)
    third_id, _third_name = _new_target(factory)
    first = give_funded_key(factory, first_id)
    second = give_funded_key(factory, second_id)
    third = give_funded_key(factory, third_id)
    _apply_now(factory, adapter)
    seed_hash = seed["key_hash"]
    assert adapter.current_key_hashes() == {
        seed_hash,
        first["key_hash"],
        second["key_hash"],
        third["key_hash"],
    }
    _assert_in_sync(factory, adapter)
    first_old = _login(factory, first_name)
    second_old = _login(factory, second_name)
    third_client = _login(factory, _third_name)
    for browser in (first_old, second_old, third_client):
        assert browser.get("/api/v1/auth/me").status_code == 200
    root_id = client.get("/api/v1/users/tree").json()["root_id"]
    assert root_id not in {first_id, second_id, third_id}
    root_token = new_session_token(factory, root_id)
    assert root_token
    root_live_before = [row.id for row in _sessions(factory, root_id) if row.revoked_at_ms is None]
    assert root_live_before

    # adapter 失败：整批状态与会话撤销一起回滚，旧 cookie 仍可用、配置不变。
    applied_before = len(adapter.applied)
    revisions_before = len(_revisions(factory))
    adapter.fail_next_apply = True
    failed = client.patch(BATCH, json={"ids": [first_id, second_id], "action": "disable"})
    assert failed.status_code == 502, failed.text
    assert _user(factory, first_id).status == "active"
    assert _user(factory, second_id).status == "active"
    assert _has_active_session(factory, first_id)
    assert _has_active_session(factory, second_id)
    assert first_old.get("/api/v1/auth/me").status_code == 200
    assert second_old.get("/api/v1/auth/me").status_code == 200
    assert len(adapter.applied) == applied_before
    assert len(_revisions(factory)) == revisions_before + 1  # 仅失败留档
    _assert_in_sync(factory, adapter)

    # 部分行失败（根用户不可停用）：只对成功行停用并一次性重下发。
    applied_before = len(adapter.applied)
    revisions_before = len(_revisions(factory))
    disabled = client.patch(
        BATCH, json={"ids": [first_id, second_id, root_id], "action": "disable"}
    )
    assert disabled.status_code == 200, disabled.text
    body = disabled.json()
    assert body["changed"] == [first_id, second_id]
    assert [item["id"] for item in body["failed"]] == [root_id]
    assert len(adapter.applied) == applied_before + 1
    assert len(_revisions(factory)) == revisions_before + 1
    active = _active_revision(factory)
    assert active.reason == "user-disable-batch" and active.trigger == "manual"
    assert _user(factory, first_id).status == "disabled"
    assert _user(factory, second_id).status == "disabled"
    assert _user(factory, third_id).status == "active"
    assert _user(factory, root_id).status == "active"
    assert first_old.get("/api/v1/auth/me").status_code == 401
    assert second_old.get("/api/v1/auth/me").status_code == 401
    assert all(row.revoked_at_ms is not None for row in _sessions(factory, first_id))
    assert all(row.revoked_at_ms is not None for row in _sessions(factory, second_id))
    # 失败行（根用户）不被误撤会话，也不被停用；其 key 未被误动。
    assert _user(factory, root_id).status == "active"
    root_live_after = [row.id for row in _sessions(factory, root_id) if row.revoked_at_ms is None]
    assert root_live_before == root_live_after
    assert adapter.current_key_hashes() == {seed_hash, third["key_hash"]}
    _assert_in_sync(factory, adapter)

    # 已是目标状态（无实际变更）：幂等跳过 apply，不多出版本。
    applied_before = len(adapter.applied)
    revisions_before = len(_revisions(factory))
    repeat = client.patch(BATCH, json={"ids": [first_id], "action": "disable"})
    assert repeat.status_code == 200, repeat.text
    assert repeat.json()["changed"] == [first_id]
    assert len(adapter.applied) == applied_before
    assert len(_revisions(factory)) == revisions_before
    assert all(row.revoked_at_ms is not None for row in _sessions(factory, first_id))

    # 批量重新启用：旧 cookie 仍 401，新登录成功，key 恢复。
    enabled = client.patch(BATCH, json={"ids": [first_id], "action": "enable"})
    assert enabled.status_code == 200, enabled.text
    active = _active_revision(factory)
    assert active.reason == "user-enable-batch" and active.trigger == "manual"
    assert adapter.current_key_hashes() == {
        seed_hash,
        first["key_hash"],
        third["key_hash"],
    }
    _assert_in_sync(factory, adapter)
    assert first_old.get("/api/v1/auth/me").status_code == 401
    first_new = _login(factory, first_name)
    assert first_new.get("/api/v1/auth/me").status_code == 200

    # 批量删除整批预检：含根用户 -> 409，整批都不删，不撤会话、不 apply。
    applied_before = len(adapter.applied)
    revisions_before = len(_revisions(factory))
    refused = client.post(DELETE_BATCH, json={"ids": [first_id, root_id]})
    assert refused.status_code == 409, refused.text
    assert _user(factory, first_id).status == "active"
    assert first_new.get("/api/v1/auth/me").status_code == 200
    assert _has_active_session(factory, first_id)
    assert len(adapter.applied) == applied_before
    assert len(_revisions(factory)) == revisions_before
    assert first["key_hash"] in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)

    # 批量删除（active + disabled 混合）：整批成功，一次重下发，所有目标会话撤销。
    applied_before = len(adapter.applied)
    revisions_before = len(_revisions(factory))
    deleted = client.post(DELETE_BATCH, json={"ids": [first_id, second_id]})
    assert deleted.status_code == 200, deleted.text
    assert deleted.json()["changed"] == [first_id, second_id]
    assert len(adapter.applied) == applied_before + 1
    assert len(_revisions(factory)) == revisions_before + 1
    active = _active_revision(factory)
    assert active.reason == "user-delete-batch" and active.trigger == "manual"
    assert _user(factory, first_id).status == "deleted"
    assert _user(factory, second_id).status == "deleted"
    assert first_new.get("/api/v1/auth/me").status_code == 401
    assert all(row.revoked_at_ms is not None for row in _sessions(factory, first_id))
    assert all(row.revoked_at_ms is not None for row in _sessions(factory, second_id))
    assert adapter.current_key_hashes() == {seed_hash, third["key_hash"]}
    _assert_in_sync(factory, adapter)
    denied_login = _app_client(factory).post(
        "/api/v1/auth/login", json={"username": first_name, "password": DEMO_PASSWORD}
    )
    assert denied_login.status_code == 401

    # 重复批量删除已是目标状态：幂等跳过 apply。
    applied_before = len(adapter.applied)
    revisions_before = len(_revisions(factory))
    again = client.post(DELETE_BATCH, json={"ids": [second_id]})
    assert again.status_code == 200, again.text
    assert again.json()["changed"] == [second_id]
    assert len(adapter.applied) == applied_before
    assert len(_revisions(factory)) == revisions_before
    assert all(row.revoked_at_ms is not None for row in _sessions(factory, second_id))


# ------------------------------------------------------------- rollout matrix


def test_user_status_delete_and_unrelated_apply_keep_hashes_in_sync(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    adapter = _install_adapter(client)
    _apply_now(factory, adapter)
    alice_hash = ids["key_hash"]
    assert adapter.current_key_hashes() == {alice_hash}
    _assert_in_sync(factory, adapter)

    # active -> disabled：即时重下发，keyHash 消失；DB 里 key 自身仍是 active。
    patched = client.patch(f"/api/v1/users/{ids['user_id']}", json={"status": "disabled"})
    assert patched.status_code == 200, patched.text
    active = _active_revision(factory)
    assert active.reason == "user-disable" and active.trigger == "manual"
    assert alice_hash not in adapter.current_key_hashes()
    assert _key(factory, ids["key_id"]).status == "active"
    _assert_in_sync(factory, adapter)

    # 无关下发（给另一个用户充值、签发新 key）：已禁用用户的 keyHash 不会被带回。
    other_id, _ = _new_target(factory)
    topped = client.post(
        f"/api/v1/users/{other_id}/balance",
        json={"amount_micro": 50_000_000},
        headers={IDEM: "a03-other-topup"},
    )
    assert topped.status_code == 200, topped.text
    assert alice_hash not in adapter.current_key_hashes()
    first = client.post(f"/api/v1/users/{other_id}/api-keys", json={"name": "other-1"})
    assert first.status_code == 201, first.text
    other_hash_1 = _key(factory, first.json()["id"]).key_hash
    assert other_hash_1 in adapter.current_key_hashes()
    assert alice_hash not in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)

    # 重新启用且余额高于线：active key 恢复。
    enabled = client.patch(f"/api/v1/users/{ids['user_id']}", json={"status": "active"})
    assert enabled.status_code == 200, enabled.text
    active = _active_revision(factory)
    assert active.reason == "user-enable" and active.trigger == "manual"
    assert adapter.current_key_hashes() == {alice_hash, other_hash_1}
    _assert_in_sync(factory, adapter)

    # 软删：立即下发移除；后续无关下发仍不含其 keyHash。
    deleted = client.delete(f"/api/v1/users/{ids['user_id']}")
    assert deleted.status_code == 200, deleted.text
    active = _active_revision(factory)
    assert active.reason == "user-delete" and active.trigger == "manual"
    assert adapter.current_key_hashes() == {other_hash_1}
    _assert_in_sync(factory, adapter)

    second = client.post(f"/api/v1/users/{other_id}/api-keys", json={"name": "other-2"})
    assert second.status_code == 201, second.text
    other_hash_2 = _key(factory, second.json()["id"]).key_hash
    assert adapter.current_key_hashes() == {other_hash_1, other_hash_2}
    assert alice_hash not in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)

    # 软删状态恢复 active：active key 重新进入配置。
    restored = client.patch(f"/api/v1/users/{ids['user_id']}", json={"status": "active"})
    assert restored.status_code == 200, restored.text
    active = _active_revision(factory)
    assert active.reason == "user-enable" and active.trigger == "manual"
    assert adapter.current_key_hashes() == {alice_hash, other_hash_1, other_hash_2}
    _assert_in_sync(factory, adapter)

    # name/role/parent 改动不决定数据面权益、不误触发下发、不撤会话。
    with factory() as session:
        alice = session.get(UserORM, ids["user_id"])
        assert alice is not None
        alice.username = "alice"
        session.commit()
    token = new_session_token(factory, ids["user_id"])
    alice_client = _app_client(factory)
    alice_client.cookies.set(SESSION_COOKIE, token)
    assert alice_client.get("/api/v1/auth/me").status_code == 200
    applied_before = len(adapter.applied)
    revisions_before = len(_revisions(factory))
    active_before = _active_revision(factory).id
    edited = client.patch(
        f"/api/v1/users/{ids['user_id']}",
        json={"name": "alice-renamed", "role": "reseller", "parent_user_id": other_id},
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["role"] == "reseller"
    assert edited.json()["parent_user_id"] == other_id
    assert len(adapter.applied) == applied_before
    assert len(_revisions(factory)) == revisions_before
    assert _active_revision(factory).id == active_before
    assert adapter.current_key_hashes() == {alice_hash, other_hash_1, other_hash_2}
    _assert_in_sync(factory, adapter)
    assert alice_client.get("/api/v1/auth/me").status_code == 200
    assert _has_active_session(factory, ids["user_id"])


# -------------------------------------------------------- balance lifecycle


def test_adjust_refund_and_topup_crossing_both_ways_stay_in_sync(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    adapter = _install_adapter(client)
    _apply_now(factory, adapter)
    user_id = ids["user_id"]
    key_hash = ids["key_hash"]
    assert adapter.current_key_hashes() == {key_hash}
    adjust_url = f"/api/v1/users/{user_id}/balance/adjust"
    refund_url = f"/api/v1/users/{user_id}/balance/refund"
    topup_url = f"/api/v1/users/{user_id}/balance"

    # 高余额负调账跨线：立即停用，账本与余额一致。
    down = client.post(
        adjust_url,
        json={"delta_micro": -49_995_000, "note": "cross down"},
        headers={IDEM: "a03-adj-down-1"},
    )
    assert down.status_code == 200, down.text
    assert down.json()["balance_after_micro"] == 5_000
    active = _active_revision(factory)
    assert active.reason == "balance-adjust" and active.trigger == "manual"
    assert key_hash not in adapter.current_key_hashes()
    assert _assert_in_sync(factory, adapter) == set()
    adjust_rows = _ledger_rows(factory, user_id, "adjust")
    assert [(r.delta_micro, r.balance_after_micro) for r in adjust_rows] == [(-49_995_000, 5_000)]
    first_rev_id = active.id
    revisions_before = len(_revisions(factory))

    # 线下内变动：余额变化、流水追加，但目标内容不变 -> 不新增版本。
    inside = client.post(
        adjust_url,
        json={"delta_micro": 1_000, "note": "still below line"},
        headers={IDEM: "a03-adj-inside"},
    )
    assert inside.status_code == 200, inside.text
    assert inside.json()["balance_after_micro"] == 6_000
    assert len(_revisions(factory)) == revisions_before
    assert _active_revision(factory).id == first_rev_id
    assert key_hash not in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)
    assert len(_ledger_rows(factory, user_id, "adjust")) == 2

    # 正调账跨回线上：active key 恢复，新版本 reason=balance-adjust。
    up = client.post(
        adjust_url,
        json={"delta_micro": 5_000_000, "note": "cross up"},
        headers={IDEM: "a03-adj-up-1"},
    )
    assert up.status_code == 200, up.text
    assert up.json()["balance_after_micro"] == 5_006_000
    active = _active_revision(factory)
    assert active.reason == "balance-adjust" and active.trigger == "manual"
    assert active.id != first_rev_id
    assert adapter.current_key_hashes() == {key_hash}
    _assert_in_sync(factory, adapter)

    # 线上正退款（不跨线）：仍可统一 save_and_apply，内容不变不新增版本，流水正确。
    rev_before_refund = len(_revisions(factory))
    active_before_refund = active.id
    refund_above = client.post(
        refund_url,
        json={
            "user_id": user_id,
            "amount_micro": 1_000,
            "charge_entry_id": "led_charge_ref_1",
            "note": "partial refund above line",
        },
        headers={IDEM: "a03-ref-above"},
    )
    assert refund_above.status_code == 200, refund_above.text
    assert refund_above.json()["balance_after_micro"] == 5_007_000
    assert len(_revisions(factory)) == rev_before_refund
    assert _active_revision(factory).id == active_before_refund
    assert adapter.current_key_hashes() == {key_hash}
    _assert_in_sync(factory, adapter)
    refunds = _ledger_rows(factory, user_id, "refund")
    assert [(r.delta_micro, r.balance_after_micro) for r in refunds] == [(1_000, 5_007_000)]

    # 退款不接受非正金额（既有语义不变）：422，不记账、不下发。
    applied_before = len(adapter.applied)
    revisions_before = len(_revisions(factory))
    negative_refund = client.post(
        refund_url,
        json={"user_id": user_id, "amount_micro": -1_000, "charge_entry_id": "led_x"},
        headers={IDEM: "a03-ref-negative"},
    )
    assert negative_refund.status_code == 422, negative_refund.text
    assert _user(factory, user_id).balance_micro == 5_007_000
    assert len(_ledger_rows(factory, user_id, "refund")) == 1
    assert len(_revisions(factory)) == revisions_before
    assert len(adapter.applied) == applied_before

    # 再次负调账跨下线：key 移除。
    down2 = client.post(
        adjust_url,
        json={"delta_micro": -5_000_000, "note": "cross down again"},
        headers={IDEM: "a03-adj-down-2"},
    )
    assert down2.status_code == 200, down2.text
    assert down2.json()["balance_after_micro"] == 7_000
    active = _active_revision(factory)
    assert active.reason == "balance-adjust" and active.trigger == "manual"
    assert key_hash not in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)

    # 线下正退款跨回线上：key 恢复，reason=balance-refund。
    refund_up = client.post(
        refund_url,
        json={
            "user_id": user_id,
            "amount_micro": 10_000,
            "charge_entry_id": "led_charge_ref_2",
            "note": "refund restores service",
        },
        headers={IDEM: "a03-ref-up"},
    )
    assert refund_up.status_code == 200, refund_up.text
    assert refund_up.json()["balance_after_micro"] == 17_000
    active = _active_revision(factory)
    assert active.reason == "balance-refund" and active.trigger == "manual"
    assert adapter.current_key_hashes() == {key_hash}
    _assert_in_sync(factory, adapter)
    refunds = _ledger_rows(factory, user_id, "refund")
    assert sorted((r.delta_micro, r.balance_after_micro) for r in refunds) == [
        (1_000, 5_007_000),
        (10_000, 17_000),
    ]

    # 充值路径保持原语义：跨线恢复，reason=balance-topup，trigger=manual。
    down3 = client.post(
        adjust_url,
        json={"delta_micro": -10_000, "note": "below line before topup"},
        headers={IDEM: "a03-adj-down-3"},
    )
    assert down3.status_code == 200, down3.text
    assert down3.json()["balance_after_micro"] == 7_000
    assert key_hash not in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)
    topped = client.post(
        topup_url,
        json={"amount_micro": 5_000, "note": "topup restores service"},
        headers={IDEM: "a03-topup"},
    )
    assert topped.status_code == 200, topped.text
    assert topped.json()["balance_after_micro"] == 12_000
    active = _active_revision(factory)
    assert active.reason == "balance-topup" and active.trigger == "manual"
    assert adapter.current_key_hashes() == {key_hash}
    _assert_in_sync(factory, adapter)
    topups = _ledger_rows(factory, user_id, "topup")
    assert [(r.delta_micro, r.balance_after_micro) for r in topups] == [(5_000, 12_000)]
    adjust_rows = _ledger_rows(factory, user_id, "adjust")
    assert sum(row.delta_micro for row in adjust_rows) == -50_004_000
    assert _user(factory, user_id).balance_micro == 50_000_000 + sum(
        row.delta_micro for row in _ledger_rows(factory, user_id)
    )


# ----------------------------------------------- idempotency / RBAC / queue


def test_adjust_refund_require_credit_idempotency_and_apply_queue_turn(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    adapter = _install_adapter(client)
    _apply_now(factory, adapter)
    user_id = ids["user_id"]
    key_hash = ids["key_hash"]
    adjust_url = f"/api/v1/users/{user_id}/balance/adjust"
    refund_url = f"/api/v1/users/{user_id}/balance/refund"

    # 路由依赖里有 apply_queue_turn：与其它保存共用同一串行回合。
    expected_routes = [
        ("POST", "/api/v1/users/{user_id}/balance"),
        ("POST", "/api/v1/users/{user_id}/balance/adjust"),
        ("POST", "/api/v1/users/{user_id}/balance/refund"),
        ("PATCH", "/api/v1/users/{user_id}"),
        ("DELETE", "/api/v1/users/{user_id}"),
        ("PATCH", BATCH),
        ("POST", DELETE_BATCH),
    ]
    for method, path in expected_routes:
        route = next(
            route
            for route in routers_apikeys.router.routes
            if isinstance(route, APIRoute) and route.path == path and method in route.methods
        )
        calls = [dependency.call for dependency in route.dependant.dependencies]
        assert apply_queue_turn in calls, (method, path, calls)

    # 缺 Idempotency-Key：422，余额/流水/版本/下发都不动。
    applied_before = len(adapter.applied)
    revisions_before = len(_revisions(factory))
    for url, body in [
        (adjust_url, {"delta_micro": -1_000}),
        (refund_url, {"user_id": user_id, "amount_micro": 1_000}),
    ]:
        missing = client.post(url, json=body)
        assert missing.status_code == 422, missing.text
        assert "幂等键" in missing.json()["message"]
    assert _user(factory, user_id).balance_micro == 50_000_000
    assert _ledger_rows(factory, user_id, "adjust") == []
    assert _ledger_rows(factory, user_id, "refund") == []
    assert len(_revisions(factory)) == revisions_before
    assert len(adapter.applied) == applied_before

    # A01 门禁保持：只有 users:update/users:read 的自定义角色不能调账或退款。
    role = client.post(
        "/api/v1/roles",
        json={
            "name": "A03 仅用户编辑 " + uuid4().hex[:6],
            "permissions": ["users:read", "users:update"],
        },
    )
    assert role.status_code in (200, 201), role.text
    no_credit_id, no_credit_username = _new_target(factory, role=role.json()["key"])
    no_credit = _login(factory, no_credit_username)
    for url, body, idem in [
        (
            f"/api/v1/users/{no_credit_id}/balance/adjust",
            {"delta_micro": 1_000},
            "a03-no-credit-adj",
        ),
        (
            f"/api/v1/users/{no_credit_id}/balance/refund",
            {"user_id": no_credit_id, "amount_micro": 1_000},
            "a03-no-credit-ref",
        ),
    ]:
        refused = no_credit.post(url, json=body, headers={IDEM: idem})
        assert refused.status_code == 403, refused.text
        assert refused.json()["code"] == "FORBIDDEN"
        assert _idem_row(factory, idem) is None
    assert _ledger_rows(factory, no_credit_id) == []
    assert len(adapter.applied) == applied_before
    assert len(_revisions(factory)) == revisions_before

    # 显式持有 billing:credit 的自定义角色可以退款（不是写死 admin）。
    credit_role = client.post(
        "/api/v1/roles",
        json={
            "name": "A03 授信退款 " + uuid4().hex[:6],
            "permissions": ["billing:credit", "billing:subtree", "users:read", "users:create"],
        },
    )
    assert credit_role.status_code in (200, 201), credit_role.text
    credit_id, credit_username = _new_target(factory, role=credit_role.json()["key"])
    credit_client = _login(factory, credit_username)
    credited = credit_client.post(
        f"/api/v1/users/{credit_id}/balance/refund",
        json={"user_id": credit_id, "amount_micro": 500, "charge_entry_id": "led_charge_x"},
        headers={IDEM: "a03-credit-refund"},
    )
    assert credited.status_code == 200, credited.text
    assert credited.json()["ledger_id"]
    # 该自定义角色没有 billing:spend，响应里的余额字段按字段过滤规则隐藏；查库核对。
    assert _user(factory, credit_id).balance_micro == 500
    assert [row.delta_micro for row in _ledger_rows(factory, credit_id, "refund")] == [500]

    # 调账幂等重放：不重复扣款、不重复下发、不新增版本。
    applied_before = len(adapter.applied)
    revisions_before = len(_revisions(factory))
    body = {"delta_micro": -49_995_000, "note": "idempotent cross down"}
    first = client.post(adjust_url, json=body, headers={IDEM: "a03-idem-adj"})
    assert first.status_code == 200, first.text
    assert first.json()["balance_after_micro"] == 5_000
    assert len(adapter.applied) == applied_before + 1
    assert len(_revisions(factory)) == revisions_before + 1
    assert key_hash not in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)
    assert len(_ledger_rows(factory, user_id, "adjust")) == 1
    stub = _idem_row(factory, "a03-idem-adj")
    assert stub is not None and stub.response_json

    applied_after_first = len(adapter.applied)
    revisions_after_first = len(_revisions(factory))
    replay = client.post(adjust_url, json=body, headers={IDEM: "a03-idem-adj"})
    assert replay.status_code == 200, replay.text
    assert replay.json() == first.json()
    assert _user(factory, user_id).balance_micro == 5_000
    assert len(_ledger_rows(factory, user_id, "adjust")) == 1
    assert len(adapter.applied) == applied_after_first
    assert len(_revisions(factory)) == revisions_after_first
    conflict = client.post(adjust_url, json={"delta_micro": -1}, headers={IDEM: "a03-idem-adj"})
    assert conflict.status_code == 409, conflict.text
    assert _user(factory, user_id).balance_micro == 5_000
    assert len(_ledger_rows(factory, user_id, "adjust")) == 1
    assert len(adapter.applied) == applied_after_first

    # 退款幂等重放：跨回线上只加一次、只下发一次；同键换体 409。
    refund_body = {
        "user_id": user_id,
        "amount_micro": 100_000,
        "charge_entry_id": "led_charge_idem",
        "note": "idempotent refund",
    }
    first_refund = client.post(refund_url, json=refund_body, headers={IDEM: "a03-idem-ref"})
    assert first_refund.status_code == 200, first_refund.text
    assert first_refund.json()["balance_after_micro"] == 105_000
    assert _active_revision(factory).reason == "balance-refund"
    assert key_hash in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)
    applied_after_refund = len(adapter.applied)
    revisions_after_refund = len(_revisions(factory))
    assert applied_after_refund == applied_after_first + 1
    assert revisions_after_refund == revisions_after_first + 1
    assert len(_ledger_rows(factory, user_id, "refund")) == 1
    replay_refund = client.post(refund_url, json=refund_body, headers={IDEM: "a03-idem-ref"})
    assert replay_refund.status_code == 200, replay_refund.text
    assert replay_refund.json() == first_refund.json()
    assert _user(factory, user_id).balance_micro == 105_000
    assert len(_ledger_rows(factory, user_id, "refund")) == 1
    assert len(adapter.applied) == applied_after_refund
    assert len(_revisions(factory)) == revisions_after_refund
    changed_refund = dict(refund_body)
    changed_refund["amount_micro"] = 200_000
    refund_conflict = client.post(refund_url, json=changed_refund, headers={IDEM: "a03-idem-ref"})
    assert refund_conflict.status_code == 409, refund_conflict.text
    assert _user(factory, user_id).balance_micro == 105_000
    assert len(_ledger_rows(factory, user_id, "refund")) == 1


# ------------------------------------------------------------- rollback path


def test_adapter_failure_rolls_back_ledger_idempotency_and_status_then_retry_is_clean(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    adapter = _install_adapter(client)
    _apply_now(factory, adapter)
    user_id = ids["user_id"]
    key_hash = ids["key_hash"]
    adjust_url = f"/api/v1/users/{user_id}/balance/adjust"
    refund_url = f"/api/v1/users/{user_id}/balance/refund"
    initial_active = _active_revision(factory).id

    # 负调账跨线时 adapter 失败：502，余额/流水/幂等存根全部回滚，旧配置仍在。
    adapter.fail_next_apply = True
    failed = client.post(
        adjust_url,
        json={"delta_micro": -49_995_000, "note": "must roll back"},
        headers={IDEM: "a03-fail-adj"},
    )
    assert failed.status_code == 502, failed.text
    assert failed.json()["code"] == "APPLY_FAILED"
    assert _user(factory, user_id).balance_micro == 50_000_000
    assert _ledger_rows(factory, user_id, "adjust") == []
    assert _idem_row(factory, "a03-fail-adj") is None
    assert _active_revision(factory).id == initial_active
    assert key_hash in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)
    failed_rows = _failed_revisions(factory)
    assert len(failed_rows) == 1
    assert failed_rows[0].reason == "balance-adjust" and failed_rows[0].trigger == "manual"

    # 同一幂等键重试（失败不留下存根）：干净重做一次。
    retried = client.post(
        adjust_url,
        json={"delta_micro": -49_995_000, "note": "must roll back"},
        headers={IDEM: "a03-fail-adj"},
    )
    assert retried.status_code == 200, retried.text
    assert retried.json()["balance_after_micro"] == 5_000
    assert _user(factory, user_id).balance_micro == 5_000
    assert len(_ledger_rows(factory, user_id, "adjust")) == 1
    stub = _idem_row(factory, "a03-fail-adj")
    assert stub is not None and stub.response_json
    active_after_adjust = _active_revision(factory)
    assert active_after_adjust.reason == "balance-adjust"
    assert key_hash not in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)

    # 正退款跨回线上时 adapter 失败：同样整体回滚，key 仍未恢复。
    adapter.fail_next_apply = True
    failed_refund = client.post(
        refund_url,
        json={
            "user_id": user_id,
            "amount_micro": 100_000,
            "charge_entry_id": "led_charge_fail",
            "note": "refund must roll back",
        },
        headers={IDEM: "a03-fail-ref"},
    )
    assert failed_refund.status_code == 502, failed_refund.text
    assert _user(factory, user_id).balance_micro == 5_000
    assert _ledger_rows(factory, user_id, "refund") == []
    assert _idem_row(factory, "a03-fail-ref") is None
    assert _active_revision(factory).id == active_after_adjust.id
    assert key_hash not in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)

    retried_refund = client.post(
        refund_url,
        json={
            "user_id": user_id,
            "amount_micro": 100_000,
            "charge_entry_id": "led_charge_fail",
            "note": "refund must roll back",
        },
        headers={IDEM: "a03-fail-ref"},
    )
    assert retried_refund.status_code == 200, retried_refund.text
    assert retried_refund.json()["balance_after_micro"] == 105_000
    assert _user(factory, user_id).balance_micro == 105_000
    assert len(_ledger_rows(factory, user_id, "refund")) == 1
    stub = _idem_row(factory, "a03-fail-ref")
    assert stub is not None and stub.response_json
    active_after_refund = _active_revision(factory)
    assert active_after_refund.reason == "balance-refund"
    assert adapter.current_key_hashes() == {key_hash}
    _assert_in_sync(factory, adapter)

    # 用户禁用时 adapter 失败：status 与会话撤销随业务事务回滚，旧 cookie 仍可用。
    target_id, username = _new_target(factory)
    given = give_funded_key(factory, target_id)
    _apply_now(factory, adapter, reason="a03-target-key")
    target_client = _login(factory, username)
    assert target_client.get("/api/v1/auth/me").status_code == 200
    assert given["key_hash"] in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)
    active_before_disable = _active_revision(factory).id
    revisions_before_disable = len(_revisions(factory))

    adapter.fail_next_apply = True
    failed_disable = client.patch(f"/api/v1/users/{target_id}", json={"status": "disabled"})
    assert failed_disable.status_code == 502, failed_disable.text
    assert failed_disable.json()["code"] == "APPLY_FAILED"
    assert _user(factory, target_id).status == "active"
    assert _key(factory, given["key_id"]).status == "active"
    assert all(row.revoked_at_ms is None for row in _sessions(factory, target_id))
    assert target_client.get("/api/v1/auth/me").status_code == 200
    assert _active_revision(factory).id == active_before_disable
    assert len(_revisions(factory)) == revisions_before_disable + 1  # failed 留档
    assert given["key_hash"] in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)

    retried_disable = client.patch(f"/api/v1/users/{target_id}", json={"status": "disabled"})
    assert retried_disable.status_code == 200, retried_disable.text
    assert _user(factory, target_id).status == "disabled"
    assert target_client.get("/api/v1/auth/me").status_code == 401
    assert all(row.revoked_at_ms is not None for row in _sessions(factory, target_id))
    assert _active_revision(factory).reason == "user-disable"
    assert given["key_hash"] not in adapter.current_key_hashes()
    _assert_in_sync(factory, adapter)
