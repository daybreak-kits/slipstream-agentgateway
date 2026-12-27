"""批量用户动作（票 154）：一次请求一批，启用/关闭/删除/充值。

Regression focus: 启停与充值逐条回执（一行失败不影响其它行），删除是整批预检
（一条不可删就整批都不删，409 带 refused 明细）；权限按动作判定——启停与充值要
users:update，删除要 users:delete（条款 7.10）。
"""

from __future__ import annotations

from uuid import uuid4

from tests.conftest import _app_client, make_admin, new_session_token

from l06_api.deps import SESSION_COOKIE

BATCH = "/api/v1/users/batch"
DELETE_BATCH = "/api/v1/users/batch-delete"
HEADER = "Idempotency-Key"
DEMO_PASSWORD = "Passw0rd!demo"


def _create(client, name: str, parent_id: str | None = None) -> dict:
    body: dict = {"name": name}
    if parent_id is not None:
        body["parent_user_id"] = parent_id
    created = client.post("/api/v1/users", json=body)
    assert created.status_code == 201, created.text
    return created.json()


def _root_id(client) -> str:
    return client.get("/api/v1/users/tree").json()["root_id"]


def _status(client, user_id: str) -> str:
    return client.get("/api/v1/users/" + user_id).json()["status"]


def _role_client(factory, *, username: str, permissions: list[str]):
    """一端已登录的客户端，角色只有给定的权限（用来钉按动作分权的行为）。"""
    admin_id = make_admin(factory, username="bulk-admin-" + uuid4().hex[:6])
    admin = _app_client(factory)
    admin.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
    created_role = admin.post(
        "/api/v1/roles", json={"name": "批量角色 " + username, "permissions": permissions}
    )
    assert created_role.status_code in (200, 201), created_role.text
    role_key = created_role.json()["key"]
    user_id = make_admin(factory, username=username, role=role_key, password=DEMO_PASSWORD)
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return client


def test_batch_disable_and_enable_report_each_row(client):
    root_id = _root_id(client)
    first = _create(client, "批量甲")
    second = _create(client, "批量乙")

    disabled = client.patch(BATCH, json={"ids": [first["id"], second["id"]], "action": "disable"})
    assert disabled.status_code == 200, disabled.text
    body = disabled.json()
    assert body["action"] == "disable"
    assert body["changed"] == [first["id"], second["id"]]
    assert body["missing"] == []
    assert body["failed"] == []
    assert _status(client, first["id"]) == "disabled"
    assert _status(client, second["id"]) == "disabled"

    enabled = client.patch(BATCH, json={"ids": [second["id"]], "action": "enable"})
    assert enabled.status_code == 200, enabled.text
    assert enabled.json()["changed"] == [second["id"]]
    assert _status(client, second["id"]) == "active"

    # 根用户不可停用：整批照常执行，只有这一行失败并回执原因。
    mixed = client.patch(BATCH, json={"ids": [first["id"], root_id], "action": "disable"})
    assert mixed.status_code == 200, mixed.text
    payload = mixed.json()
    assert payload["changed"] == [first["id"]]
    assert payload["missing"] == []
    assert [item["id"] for item in payload["failed"]] == [root_id]
    assert "根用户不可停用" in payload["failed"][0]["message"]

    # 不存在的 id 进 missing，已有的照常执行。
    partial = client.patch(BATCH, json={"ids": [second["id"], "usr_missing"], "action": "disable"})
    assert partial.status_code == 200, partial.text
    assert partial.json()["changed"] == [second["id"]]
    assert partial.json()["missing"] == ["usr_missing"]


def test_batch_delete_checks_every_row_before_deleting_anything(client):
    parent = _create(client, "批量父")
    child = _create(client, "批量子", parent["id"])

    refused = client.post(DELETE_BATCH, json={"ids": [child["id"], parent["id"]]})
    assert refused.status_code == 409, refused.text
    body = refused.json()
    assert "整批都没有删除" in body["message"]
    assert [item["id"] for item in body["details"]["failed"]] == [parent["id"]]
    # 整批没有任何落库：可删的那一行也还在。
    assert _status(client, child["id"]) == "active"
    assert _status(client, parent["id"]) == "active"

    # 不存在的 id 同样整批拒绝（删除不能「删掉能删的」）。
    stale = client.post(DELETE_BATCH, json={"ids": [child["id"], "usr_missing"]})
    assert stale.status_code == 409, stale.text
    assert stale.json()["details"]["missing"] == ["usr_missing"]
    assert _status(client, child["id"]) == "active"

    deleted = client.post(DELETE_BATCH, json={"ids": [child["id"]]})
    assert deleted.status_code == 200, deleted.text
    assert deleted.json()["changed"] == [child["id"]]
    assert _status(client, child["id"]) == "deleted"


def test_batch_topup_adds_the_same_amount_to_every_selected_user(client):
    first = _create(client, "批量充值甲")
    second = _create(client, "批量充值乙")

    topped = client.patch(
        BATCH,
        json={
            "ids": [first["id"], second["id"], "usr_missing"],
            "action": "topup",
            "amount_micro": 500000,
            "note": "批量充值",
        },
        headers={HEADER: "batch-topup-add"},
    )
    assert topped.status_code == 200, topped.text
    body = topped.json()
    assert body["changed"] == [first["id"], second["id"]]
    assert body["missing"] == ["usr_missing"]
    for item in (first, second):
        detail = client.get("/api/v1/users/" + item["id"]).json()
        assert detail["balance_micro"] == 500000
    ledger = client.get("/api/v1/ledger?user_id=" + first["id"]).json()
    assert ledger["items"][0]["note"] == "批量充值"
    assert ledger["items"][0]["delta_micro"] == 500000
    assert ledger["items"][0]["kind"] == "topup"


def test_batch_topup_requires_idempotency_key_and_replays_once(client):
    """审计 A06：批量充值必须带幂等键，同键同体重放只入账一次；同键换体 409。"""
    first = _create(client, "幂等批量甲")
    second = _create(client, "幂等批量乙")
    body = {
        "ids": [first["id"], second["id"], "usr_missing"],
        "action": "topup",
        "amount_micro": 500000,
        "note": "批量充值幂等",
    }

    missing = client.patch(BATCH, json=body)
    assert missing.status_code == 422, missing.text
    assert "幂等键" in missing.json()["message"]
    for item in (first, second):
        assert client.get("/api/v1/users/" + item["id"]).json()["balance_micro"] == 0

    first_try = client.patch(BATCH, json=body, headers={HEADER: "batch-topup-1"})
    assert first_try.status_code == 200, first_try.text
    again = client.patch(BATCH, json=body, headers={HEADER: "batch-topup-1"})
    assert again.status_code == 200, again.text
    assert again.json() == first_try.json()
    for item in (first, second):
        assert client.get("/api/v1/users/" + item["id"]).json()["balance_micro"] == 500000
        ledger = client.get("/api/v1/ledger?user_id=" + item["id"]).json()
        assert len(ledger["items"]) == 1
        assert ledger["items"][0]["kind"] == "topup"

    changed = dict(body)
    changed["amount_micro"] = 600000
    conflict = client.patch(BATCH, json=changed, headers={HEADER: "batch-topup-1"})
    assert conflict.status_code == 409, conflict.text
    for item in (first, second):
        assert client.get("/api/v1/users/" + item["id"]).json()["balance_micro"] == 500000


def test_batch_payload_is_bounded_and_action_whitelisted(client):
    assert client.patch(BATCH, json={"ids": [], "action": "disable"}).status_code == 422
    assert (
        client.patch(BATCH, json={"ids": ["usr_x"] * 201, "action": "disable"}).status_code == 422
    )
    assert client.patch(BATCH, json={"ids": ["usr_x"], "action": "nuke"}).status_code == 422
    # 删除要 users:delete，不在这一支的白名单里。
    assert client.patch(BATCH, json={"ids": ["usr_x"], "action": "delete"}).status_code == 422
    assert client.post(DELETE_BATCH, json={"ids": []}).status_code == 422
    assert client.post(DELETE_BATCH, json={"ids": ["usr_x"] * 201}).status_code == 422
    # 充值必须带金额；其它动作带了也不解释成充值。
    assert client.patch(BATCH, json={"ids": ["usr_x"], "action": "topup"}).status_code == 422
    assert (
        client.patch(
            BATCH, json={"ids": ["usr_x"], "action": "topup", "amount_micro": 0}
        ).status_code
        == 422
    )
    assert (
        client.patch(BATCH, json={"ids": ["usr_x"], "action": "disable", "extra": 1}).status_code
        == 422
    )


def test_batch_permissions_follow_the_action(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    # 只有删除权限的角色：能批量删除，但不能停用/充值（条款 7.10）。
    deleter = _role_client(
        factory,
        username="bulk-deleter",
        permissions=["users:read", "users:create", "users:delete", "billing:subtree"],
    )
    child = deleter.post("/api/v1/users", json={"name": "待删下级"})
    assert child.status_code == 201, child.text
    child_id = child.json()["id"]

    refused = deleter.patch(BATCH, json={"ids": [child_id], "action": "disable"})
    assert refused.status_code == 403
    assert refused.json()["code"] == "FORBIDDEN"
    assert (
        deleter.patch(
            BATCH, json={"ids": [child_id], "action": "topup", "amount_micro": 100}
        ).status_code
        == 403
    )
    assert _status(deleter, child_id) == "active"

    deleted = deleter.post(DELETE_BATCH, json={"ids": [child_id]})
    assert deleted.status_code == 200, deleted.text
    assert deleted.json()["changed"] == [child_id]

    # 只读角色：四类动作全都不行。
    reader = _role_client(factory, username="bulk-reader", permissions=["users:read"])
    assert reader.patch(BATCH, json={"ids": ["usr_any"], "action": "disable"}).status_code == 403
    assert reader.post(DELETE_BATCH, json={"ids": ["usr_any"]}).status_code == 403


def test_batch_route_is_declared_before_the_detail_route(client):
    """/users/batch 不能被 /users/{user_id} 吞掉（路由顺序金丝雀）。"""
    response = client.patch(BATCH, json={"ids": ["usr_x"], "action": "disable"})
    assert response.status_code == 200, response.text
    assert response.json()["missing"] == ["usr_x"]
