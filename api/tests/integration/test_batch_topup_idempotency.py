"""审计 D2/F01 + A06：批量充值（/users/batch topup）的持久幂等与回滚/隔离回归。

覆盖：同键同请求整批只入账一次并重放首次结果（余额/流水/审计/下发都不重复）；
同键换金额或换 ids 409 且不再入账；apply 失败整批回滚且不残留幂等存根，重试干净；
不同 actor 同键互不串账、无 billing:credit 权限 403 不落任何东西、树范围外用户不被入账；
退款同键重放不重复记账（已有能力的回归护栏）。所有适配器都是内存 FakeAdapter，
不启动真实网关、不占端口。
"""

from __future__ import annotations

from uuid import uuid4

from sqlalchemy import select
from tests.conftest import (
    DEMO_PASSWORD,
    _app_client,
    make_admin,
    new_session_token,
)

from l03_adapters.fake import FakeAdapter
from l03_adapters.spi import ApplyResult
from l04_repo.orm import (
    AuditLogORM,
    IdempotencyKeyORM,
    LedgerEntryORM,
    UserORM,
)
from l06_api.deps import SESSION_COOKIE, get_adapter

BATCH = "/api/v1/users/batch"
HEADER = "Idempotency-Key"
OPERATION = "users.batch.topup"


class ScriptedAdapter(FakeAdapter):
    """内存数据面替身：记录 apply 次数，可注入一次下发失败。"""

    def __init__(self) -> None:
        super().__init__()
        self.apply_calls = 0
        self.fail_next_apply = False

    def apply(self, artifact):
        self.apply_calls += 1
        if self.fail_next_apply:
            self.fail_next_apply = False
            return ApplyResult(ok=False, message="injected batch apply failure", rolled_back=True)
        return super().apply(artifact)


def _install_adapter(client) -> ScriptedAdapter:
    adapter = ScriptedAdapter()
    client.app.dependency_overrides[get_adapter] = lambda: adapter
    return adapter


def _create(client, name: str, parent_id: str | None = None) -> dict:
    body: dict = {"name": name}
    if parent_id is not None:
        body["parent_user_id"] = parent_id
    created = client.post("/api/v1/users", json=body)
    assert created.status_code == 201, created.text
    return created.json()


def _second_admin_client(factory):
    admin_id = make_admin(factory, username="batch-idem-" + uuid4().hex[:6], password=DEMO_PASSWORD)
    other = _app_client(factory)
    other.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
    return other


def _role_client(admin, factory, *, username: str, permissions: list[str]):
    """建一个只有给定权限的角色与登录账号，返回（客户端, 用户 id）。"""
    created_role = admin.post(
        "/api/v1/roles", json={"name": "批量幂等角色 " + username, "permissions": permissions}
    )
    assert created_role.status_code in (200, 201), created_role.text
    user_id = make_admin(
        factory, username=username, role=created_role.json()["key"], password=DEMO_PASSWORD
    )
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return client, user_id


def _balance(factory, user_id: str) -> int:
    with factory() as session:
        row = session.get(UserORM, user_id)
        assert row is not None
        return int(row.balance_micro or 0)


def _ledger(factory, user_id: str, kind: str = "topup") -> list[LedgerEntryORM]:
    with factory() as session:
        return list(
            session.scalars(
                select(LedgerEntryORM).where(
                    LedgerEntryORM.user_id == user_id, LedgerEntryORM.kind == kind
                )
            ).all()
        )


def _audit(factory, user_id: str, action: str = "balance_topup") -> list[AuditLogORM]:
    with factory() as session:
        return list(
            session.scalars(
                select(AuditLogORM).where(
                    AuditLogORM.action == action, AuditLogORM.entity_id == user_id
                )
            ).all()
        )


def _stubs(factory, key: str | None = None) -> list[IdempotencyKeyORM]:
    with factory() as session:
        statement = select(IdempotencyKeyORM).where(IdempotencyKeyORM.operation == OPERATION)
        if key is not None:
            statement = statement.where(IdempotencyKeyORM.key == key)
        return list(session.scalars(statement).all())


def test_same_key_replays_first_result_without_second_booking_ledger_audit_or_apply(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    adapter = _install_adapter(client)
    first_user = _create(client, "批量幂等甲")
    second_user = _create(client, "批量幂等乙")
    body = {
        "ids": [first_user["id"], second_user["id"], "usr_missing"],
        "action": "topup",
        "amount_micro": 500_000,
        "note": "批量充值幂等",
    }

    first = client.patch(BATCH, json=body, headers={HEADER: "batch-replay-1"})
    assert first.status_code == 200, first.text
    assert first.json() == {
        "action": "topup",
        "changed": [first_user["id"], second_user["id"]],
        "missing": ["usr_missing"],
        "failed": [],
    }
    assert adapter.apply_calls == 1
    for item in (first_user, second_user):
        assert _balance(factory, item["id"]) == 500_000
        assert len(_ledger(factory, item["id"])) == 1
        assert len(_audit(factory, item["id"])) == 1
    stubs = _stubs(factory, "batch-replay-1")
    assert len(stubs) == 1
    assert stubs[0].response_json
    assert stubs[0].actor_id

    replay = client.patch(BATCH, json=body, headers={HEADER: "batch-replay-1"})
    assert replay.status_code == 200, replay.text
    assert replay.json() == first.json()
    assert adapter.apply_calls == 1, "重放不得重复下发"
    for item in (first_user, second_user):
        assert _balance(factory, item["id"]) == 500_000, "重放不得二次入账"
        assert len(_ledger(factory, item["id"])) == 1, "重放不得多写流水"
        assert len(_audit(factory, item["id"])) == 1, "重放不得重复审计"
    assert len(_stubs(factory, "batch-replay-1")) == 1


def test_same_key_with_changed_amount_or_ids_is_409_and_books_nothing(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    adapter = _install_adapter(client)
    first_user = _create(client, "批量换参甲")
    second_user = _create(client, "批量换参乙")
    body = {
        "ids": [first_user["id"], second_user["id"]],
        "action": "topup",
        "amount_micro": 500_000,
        "note": "同键换参",
    }
    first = client.patch(BATCH, json=body, headers={HEADER: "batch-conflict-1"})
    assert first.status_code == 200, first.text
    assert adapter.apply_calls == 1

    changed_amount = dict(body)
    changed_amount["amount_micro"] = 600_000
    conflict_amount = client.patch(BATCH, json=changed_amount, headers={HEADER: "batch-conflict-1"})
    assert conflict_amount.status_code == 409, conflict_amount.text
    assert "幂等键" in conflict_amount.json()["message"]

    changed_ids = dict(body)
    changed_ids["ids"] = [first_user["id"]]
    conflict_ids = client.patch(BATCH, json=changed_ids, headers={HEADER: "batch-conflict-1"})
    assert conflict_ids.status_code == 409, conflict_ids.text

    for item in (first_user, second_user):
        assert _balance(factory, item["id"]) == 500_000
        assert len(_ledger(factory, item["id"])) == 1
        assert len(_audit(factory, item["id"])) == 1
    assert adapter.apply_calls == 1
    assert len(_stubs(factory, "batch-conflict-1")) == 1


def test_apply_failure_rolls_back_whole_batch_and_idempotency_stub_then_retry_is_clean(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    adapter = _install_adapter(client)
    first_user = _create(client, "批量回滚甲")
    second_user = _create(client, "批量回滚乙")
    body = {
        "ids": [first_user["id"], second_user["id"]],
        "action": "topup",
        "amount_micro": 700_000,
        "note": "失败必须整批回滚",
    }
    adapter.fail_next_apply = True
    failed = client.patch(BATCH, json=body, headers={HEADER: "batch-rollback-1"})
    assert failed.status_code == 502, failed.text
    assert failed.json()["code"] == "APPLY_FAILED"
    assert adapter.apply_calls == 1
    for item in (first_user, second_user):
        assert _balance(factory, item["id"]) == 0
        assert _ledger(factory, item["id"]) == []
        assert _audit(factory, item["id"]) == []
    assert _stubs(factory, "batch-rollback-1") == [], "失败事务不得残留幂等存根"

    # 同一个键在失败后是干净的重做：只入账一次，存根随业务写入一起提交。
    retried = client.patch(BATCH, json=body, headers={HEADER: "batch-rollback-1"})
    assert retried.status_code == 200, retried.text
    assert adapter.apply_calls == 2
    for item in (first_user, second_user):
        assert _balance(factory, item["id"]) == 700_000
        assert len(_ledger(factory, item["id"])) == 1
        assert len(_audit(factory, item["id"])) == 1
    stubs = _stubs(factory, "batch-rollback-1")
    assert len(stubs) == 1 and stubs[0].response_json

    replay = client.patch(BATCH, json=body, headers={HEADER: "batch-rollback-1"})
    assert replay.status_code == 200 and replay.json() == retried.json()
    assert adapter.apply_calls == 2
    for item in (first_user, second_user):
        assert _balance(factory, item["id"]) == 700_000
        assert len(_ledger(factory, item["id"])) == 1
        assert len(_audit(factory, item["id"])) == 1


def test_same_key_is_isolated_per_actor(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _install_adapter(client)
    other = _second_admin_client(factory)
    target = _create(client, "跨操作者同键目标")
    body = {
        "ids": [target["id"]],
        "action": "topup",
        "amount_micro": 400_000,
        "note": "操作者隔离",
    }
    mine = client.patch(BATCH, json=body, headers={HEADER: "batch-actor-shared"})
    theirs = other.patch(BATCH, json=body, headers={HEADER: "batch-actor-shared"})
    assert mine.status_code == 200, mine.text
    assert theirs.status_code == 200, theirs.text
    assert mine.json()["changed"] == [target["id"]]
    assert theirs.json()["changed"] == [target["id"]]
    # 两个操作者各自入账一次：不是把别人的结果重放给这个人，也没有互相覆盖。
    assert _balance(factory, target["id"]) == 800_000
    assert len(_ledger(factory, target["id"])) == 2
    assert len(_audit(factory, target["id"])) == 2
    stubs = _stubs(factory, "batch-actor-shared")
    assert len(stubs) == 2
    assert len({stub.actor_id for stub in stubs}) == 2


def test_missing_billing_credit_is_403_without_writes_and_does_not_consume_key(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    _install_adapter(client)
    target = _create(client, "无授信权限目标")
    # billing:subtree 只能看自己子树，没有 billing:credit 不能发钱。
    restricted, _restricted_id = _role_client(
        client,
        factory,
        username="batch-no-credit-" + uuid4().hex[:6],
        permissions=["users:read", "billing:subtree"],
    )
    body = {
        "ids": [target["id"]],
        "action": "topup",
        "amount_micro": 300_000,
        "note": "无权限不能发钱",
    }
    refused = restricted.patch(BATCH, json=body, headers={HEADER: "batch-perm-key"})
    assert refused.status_code == 403, refused.text
    assert refused.json()["code"] == "FORBIDDEN"
    assert _balance(factory, target["id"]) == 0
    assert _ledger(factory, target["id"]) == []
    assert _audit(factory, target["id"]) == []
    assert _stubs(factory, "batch-perm-key") == []

    # 有授信权限的另一个操作者用同一个键仍可正常入账一次（前一次 403 没有占用键）。
    allowed = client.patch(BATCH, json=body, headers={HEADER: "batch-perm-key"})
    assert allowed.status_code == 200, allowed.text
    assert _balance(factory, target["id"]) == 300_000
    assert len(_ledger(factory, target["id"])) == 1
    assert len(_audit(factory, target["id"])) == 1
    assert len(_stubs(factory, "batch-perm-key")) == 1


def test_out_of_subtree_users_are_failed_not_booked_while_visible_rows_are_once(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    adapter = _install_adapter(client)
    outsider = _create(client, "其它分支用户")
    scoped, scoped_id = _role_client(
        client,
        factory,
        username="batch-scoped-" + uuid4().hex[:6],
        permissions=["users:read", "users:update", "billing:credit", "billing:subtree"],
    )
    scoped.app.dependency_overrides[get_adapter] = lambda: adapter
    child = _create(client, "受限分支下级", parent_id=scoped_id)
    body = {
        "ids": [child["id"], outsider["id"]],
        "action": "topup",
        "amount_micro": 250_000,
        "note": "子树隔离",
    }
    response = scoped.patch(BATCH, json=body, headers={HEADER: "batch-scope-key"})
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["changed"] == [child["id"]]
    assert payload["missing"] == []
    assert [item["id"] for item in payload["failed"]] == [outsider["id"]]
    assert payload["failed"][0]["code"] == "FORBIDDEN"
    assert _balance(factory, child["id"]) == 250_000
    assert len(_ledger(factory, child["id"])) == 1
    assert len(_audit(factory, child["id"])) == 1
    assert _balance(factory, outsider["id"]) == 0
    assert _ledger(factory, outsider["id"]) == []
    assert _audit(factory, outsider["id"]) == []

    # 同键重放同一结果：不会因为再次提交而给子树下级重复入账，也不会把范围外用户入账。
    replay = scoped.patch(BATCH, json=body, headers={HEADER: "batch-scope-key"})
    assert replay.status_code == 200 and replay.json() == payload
    assert adapter.apply_calls == 1
    assert _balance(factory, child["id"]) == 250_000
    assert len(_ledger(factory, child["id"])) == 1
    assert len(_audit(factory, child["id"])) == 1
    assert _balance(factory, outsider["id"]) == 0


def test_refund_same_key_still_replays_once(client, engine_and_sessionmaker):
    """退款既有幂等能力回归：同键两次只记一笔退款流水。"""
    _, factory = engine_and_sessionmaker
    _install_adapter(client)
    target = _create(client, "退款幂等回归")
    url = f"/api/v1/users/{target['id']}/balance/refund"
    body = {
        "user_id": target["id"],
        "amount_micro": 300_000,
        "charge_entry_id": "led_charge_refund_regression",
        "note": "幂等退款回归",
    }
    first = client.post(url, json=body, headers={HEADER: "refund-regression-1"})
    assert first.status_code == 200, first.text
    replay = client.post(url, json=body, headers={HEADER: "refund-regression-1"})
    assert replay.status_code == 200, replay.text
    assert replay.json() == first.json()
    assert _balance(factory, target["id"]) == 300_000
    refunds = _ledger(factory, target["id"], "refund")
    assert len(refunds) == 1
    assert refunds[0].delta_micro == 300_000
