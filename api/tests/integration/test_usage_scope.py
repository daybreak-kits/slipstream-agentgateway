"""P1-5: the global ledger endpoint follows the caller's user scope.

Before the fix the route returned every row to anyone holding ledger:read, so an
ordinary user read the whole platform's money movements. The subtree rule
(user_tree.visible_ids) is the same one the user routes use:

- built-in admin role  -> every row;
- branch/subtree role  -> only its own subtree;
- ordinary role        -> only its own rows.
"""

from __future__ import annotations

from tests.conftest import _app_client, make_admin, new_session_token

from l01_core.timeutil import now_ms
from l04_repo.orm import LedgerEntryORM, UserORM
from l06_api.deps import SESSION_COOKIE


def _client_for(factory, role: str, username: str):
    admin_id = make_admin(factory, username=username, role=role)
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
    return client, admin_id


def _rows_for(factory, user_id: str, *, tag: str, amount: int) -> None:
    """One ledger row for a user (unique id per tag)."""
    with factory() as session:
        session.add(
            LedgerEntryORM(
                id=f"led_{tag}",
                user_id=user_id,
                kind="charge",
                delta_micro=-amount,
                balance_after_micro=1_000 - amount,
                currency="CNY",
                created_at_ms=now_ms(),
            )
        )
        session.commit()


def _branch_role(client, name: str, permissions: list[str]) -> str:
    created = client.post(
        "/api/v1/roles",
        json={"name": name, "description": "scope test", "permissions": permissions},
    )
    assert created.status_code == 201, created.text
    return created.json()["key"]


def test_ledger_shows_every_row_to_an_admin(engine_and_sessionmaker, client):
    engine, factory = engine_and_sessionmaker
    other = client.post("/api/v1/users", json={"name": "别家分支"})
    assert other.status_code == 201, other.text
    other_id = other.json()["id"]
    _rows_for(factory, other_id, tag="other", amount=200)

    ledger_users = {row["user_id"] for row in client.get("/api/v1/ledger").json()["items"]}
    assert other_id in ledger_users, "the built-in admin role sees every ledger row"


def test_ordinary_user_sees_only_its_own_rows(engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    plain, plain_id = _client_for(factory, "customer", "scope-plain")
    other_id = make_admin(factory, username="scope-other", role="customer")
    _rows_for(factory, plain_id, tag="self", amount=100)
    _rows_for(factory, other_id, tag="other", amount=200)

    assert [row["user_id"] for row in plain.get("/api/v1/ledger").json()["items"]] == [plain_id]


def test_branch_role_sees_only_its_subtree(engine_and_sessionmaker, client):
    """A subtree reader sees its own branch: its node, its child, not the outsider."""
    engine, factory = engine_and_sessionmaker
    reader_id = make_admin(factory, username="scope-branch-reader", role="admin")
    branch = client.post("/api/v1/users", json={"name": "分支甲", "parent_user_id": reader_id})
    assert branch.status_code == 201, branch.text
    branch_id = branch.json()["id"]
    child = client.post("/api/v1/users", json={"name": "分支甲下级", "parent_user_id": branch_id})
    assert child.status_code == 201, child.text
    child_id = child.json()["id"]
    root_id = client.get("/api/v1/users/tree").json()["root_id"]
    outsider = client.post("/api/v1/users", json={"name": "别家分支", "parent_user_id": root_id})
    assert outsider.status_code == 201, outsider.text
    outsider_id = outsider.json()["id"]

    _rows_for(factory, reader_id, tag="reader", amount=100)
    _rows_for(factory, branch_id, tag="branch", amount=100)
    _rows_for(factory, child_id, tag="child", amount=100)
    _rows_for(factory, outsider_id, tag="outsider", amount=999)

    with factory() as session:
        session.get(UserORM, reader_id).role = "reseller"
        session.commit()
    branch_client = _app_client(factory)
    branch_client.cookies.set(SESSION_COOKIE, new_session_token(factory, reader_id))

    ledger_users = {row["user_id"] for row in branch_client.get("/api/v1/ledger").json()["items"]}
    assert ledger_users == {reader_id, branch_id, child_id}
    assert outsider_id not in ledger_users
