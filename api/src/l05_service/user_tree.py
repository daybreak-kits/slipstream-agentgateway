"""User hierarchy (ticket 04): root user Admin, parent/child tree, data scope.

User accounts (`users`) form a tree through `parent_user_id`; the seeded root
`Admin` is the ancestor of every account (its login name stays `admin`). Since
ADR-019 there is ONE user table:
the console login IS a users row, so the subtree rule binds by identity —

- an all-permission role (管理用户) sees every user;
- a role holding `billing:subtree` sees its own node plus every descendant;
- every other role sees only its own node.

Cross-branch reads/writes raise 403 here instead of returning empty data, so a
分销商 cannot probe whether a sibling account exists. The billing/dashboard
tickets call `visible_ids` too: this module is the single implementation of the
subtree rule.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import false, or_, select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.ids import new_id
from l01_core.timeutil import now_ms
from l04_repo.orm import ApiKeyORM, GatewayUsageEventORM, UserORM
from l05_service import rbac

if TYPE_CHECKING:
    from l05_service.auth import Principal

ROOT_USER_NAME = "Admin"
#: 0009 之前的显示名；旧库未迁移时也要认出来，就地改名而不是新建第二个根。
LEGACY_ROOT_USER_NAME = "D"
ROOT_USER_NAMES = (ROOT_USER_NAME, LEGACY_ROOT_USER_NAME)


# ---------------------------------------------------------------- root


def _root_by_name(session: Session, name: str) -> UserORM | None:
    return session.scalars(
        select(UserORM).where(UserORM.name == name, UserORM.parent_user_id.is_(None))
    ).first()


def root_user(session: Session) -> UserORM | None:
    """The root account (read-only; `ensure_root_user` creates or renames it)."""
    return _root_by_name(session, ROOT_USER_NAME) or _root_by_name(session, LEGACY_ROOT_USER_NAME)


def ensure_root_user(session: Session) -> UserORM:
    """Create root `Admin` if missing, rename legacy `D`, adopt every orphan.

    Idempotent; called once per app start and by the demo seed. Existing users
    whose `parent_user_id` is NULL (v1 data) join the root's subtree on the
    next start. An old database whose root is still named `D` is renamed in
    place (same id/login name), so no second root can appear. Caller commits.
    """
    root = root_user(session)
    changed = False
    if root is None:
        root = UserORM(
            id=new_id("user"),
            name=ROOT_USER_NAME,
            balance_micro=0,
            role=rbac.BUILTIN_ROLE_ADMIN,
            parent_user_id=None,
            status="active",
            created_at_ms=now_ms(),
            updated_at_ms=now_ms(),
        )
        session.add(root)
        session.flush()
        changed = True
    elif root.name != ROOT_USER_NAME:
        root.name = ROOT_USER_NAME
        changed = True
    orphans = session.scalars(
        select(UserORM).where(UserORM.parent_user_id.is_(None), UserORM.id != root.id)
    ).all()
    for row in orphans:
        row.parent_user_id = root.id
        changed = True
    if changed:
        session.flush()
    return root


# ---------------------------------------------------------------- tree math


def _children_map(session: Session) -> dict[str, list[str]]:
    children: dict[str, list[str]] = {}
    for user_id, parent_id in session.execute(select(UserORM.id, UserORM.parent_user_id)).all():
        if parent_id:
            children.setdefault(parent_id, []).append(user_id)
    return children


def descendant_ids(session: Session, root_id: str) -> list[str]:
    """`root_id` plus every descendant, breadth-first; cycles are cut by `seen`."""
    children = _children_map(session)
    seen: set[str] = {root_id}
    order: list[str] = []
    queue: list[str] = [root_id]
    while queue:
        current = queue.pop(0)
        order.append(current)
        for child in children.get(current, ()):
            if child in seen:
                continue
            seen.add(child)
            queue.append(child)
    return order


def descendants(session: Session, root_id: str) -> list[UserORM]:
    """ORM rows of `root_id` and its descendants, breadth-first."""
    rows = {row.id: row for row in session.scalars(select(UserORM)).all()}
    return [rows[user_id] for user_id in descendant_ids(session, root_id) if user_id in rows]


def snapshot(session: Session) -> dict:
    """Tree metrics for the whole table: depth, direct children, subtree size."""
    rows = list(session.scalars(select(UserORM)).all())
    by_id = {row.id: row for row in rows}
    children = {row.id: 0 for row in rows}
    sizes = {row.id: 1 for row in rows}
    depths: dict[str, int] = {}

    def depth_of(user_id: str) -> int:
        if user_id in depths:
            return depths[user_id]
        seen: set[str] = set()
        depth = 0
        current = by_id.get(user_id)
        while current is not None and current.parent_user_id in by_id and current.id not in seen:
            seen.add(current.id)
            current = by_id[current.parent_user_id]
            depth += 1
        depths[user_id] = depth
        return depth

    for row in rows:
        if row.parent_user_id in children:
            children[row.parent_user_id] += 1
    # Deepest rows first so each parent accumulates its complete subtree.
    for row in sorted(rows, key=lambda item: depth_of(item.id), reverse=True):
        if row.parent_user_id in sizes:
            sizes[row.parent_user_id] += sizes[row.id]
    root = next(
        (row for row in rows if row.name in ROOT_USER_NAMES and row.parent_user_id is None),
        None,
    )
    return {
        "root_id": root.id if root is not None else None,
        "nodes": {
            row.id: {
                "depth": depth_of(row.id),
                "direct_children": children[row.id],
                "subtree_size": sizes[row.id],
            }
            for row in rows
        },
    }


# ---------------------------------------------------------------- scope


def has_global_scope(principal: Principal) -> bool:
    """True for an unrestricted role (the built-in 管理用户 role holds every key)."""
    return rbac.PERMISSION_KEYS <= frozenset(principal.permissions)


def principal_node(session: Session, principal: Principal) -> UserORM | None:
    """The users row behind this console login: identity, not a linkage column.

    ADR-019: session.admin_id IS users.id; a login whose row was deleted
    (e.g. soft-deleted while the session was alive) has no node at all.
    """
    return session.get(UserORM, principal.admin_id)


def _role_key_for(principal: Principal) -> str:
    if principal.role in rbac.BUILTIN_ROLE_KEYS:
        return principal.role
    return rbac.BUILTIN_ROLE_CUSTOMER


def ensure_principal_node(session: Session, principal: Principal) -> UserORM:
    """Return the login's own user row, recreating it under root if it vanished.

    Can only miss when the row was deleted while a session stayed alive; the
    recreated row reuses the same id so the session keeps resolving to it.
    """
    node = principal_node(session, principal)
    if node is not None:
        return node
    root = ensure_root_user(session)
    node = UserORM(
        id=principal.admin_id,
        name=principal.name or principal.username,
        username=principal.username or None,
        balance_micro=0,
        role=_role_key_for(principal),
        parent_user_id=root.id,
        status="active",
        created_at_ms=now_ms(),
        updated_at_ms=now_ms(),
    )
    session.add(node)
    session.flush()
    return node


def visible_ids(session: Session, principal: Principal) -> frozenset[str] | None:
    """User ids this principal may read; None means "all users"."""
    if has_global_scope(principal):
        return None
    node = principal_node(session, principal)
    if node is None:
        return frozenset()
    if "billing:subtree" in principal.permissions:
        return frozenset(descendant_ids(session, node.id))
    return frozenset({node.id})


def can_see(session: Session, principal: Principal, user_id: str) -> bool:
    ids = visible_ids(session, principal)
    return ids is None or user_id in ids


def get_visible(session: Session, principal: Principal, user_id: str) -> UserORM:
    """Load one user inside the principal's scope; 404 unknown, 403 cross-branch."""
    row = session.get(UserORM, user_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, f"用户不存在：{user_id}")
    if not can_see(session, principal, user_id):
        raise AppError(
            ErrorCode.FORBIDDEN,
            "无权访问其它分支的用户",
            details={"user_id": user_id},
        )
    return row


def assert_password_target(session: Session, principal: Principal, user_id: str) -> UserORM:
    """PUT users/{id}/password 的目标：只能是当前登录的严格后代。

    Admin's global read scope is deliberately NOT reused here: a manager may set
    a descendant's password, but changing their own password must go through the
    old-password flow, and ancestors/siblings stay off limits. 404 unknown,
    403 otherwise.
    """
    row = session.get(UserORM, user_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, f"用户不存在：{user_id}")
    if row.id == principal.admin_id:
        raise AppError(
            ErrorCode.FORBIDDEN,
            "不能在这里修改自己的密码，请使用旧密码验证",
            details={"user_id": user_id},
        )
    seen: set[str] = {row.id}
    current = row.parent_user_id
    while current:
        if current == principal.admin_id:
            return row
        if current in seen:
            break
        seen.add(current)
        parent = session.get(UserORM, current)
        current = parent.parent_user_id if parent is not None else None
    raise AppError(
        ErrorCode.FORBIDDEN,
        "只能修改自己下级用户的密码",
        details={"user_id": user_id},
    )


# ---------------------------------------------------------------- data scope
#
# W10 ticket 44: the five read surfaces behind the subtree rule (logs, ledger,
# billing, reports, usage events) all filter through these two helpers - there
# is no per-surface "own data only" endpoint. An event belongs to a user when
# it was charged to them (billed, http 200) or when its client key is theirs
# (failed requests never reach billing, so the key is the durable link).


def event_scope_condition(visible: frozenset[str] | None):
    """ORM/SQL condition keeping events owned by the visible users; None = all."""
    if visible is None:
        return None
    if not visible:
        return false()
    member_ids = sorted(visible)
    return or_(
        GatewayUsageEventORM.charge_user_id.in_(member_ids),
        GatewayUsageEventORM.api_key_id.in_(
            select(ApiKeyORM.id).where(ApiKeyORM.user_id.in_(member_ids))
        ),
    )


def event_owner_ids(session: Session, row: GatewayUsageEventORM) -> frozenset[str]:
    """The users an event can be attributed to (charge recipient and key owner)."""
    owners: set[str] = set()
    if row.charge_user_id:
        owners.add(row.charge_user_id)
    if row.api_key_id:
        owner = session.scalar(select(ApiKeyORM.user_id).where(ApiKeyORM.id == row.api_key_id))
        if owner:
            owners.add(owner)
    return frozenset(owners)


def assert_event_visible(
    session: Session, principal: Principal, row: GatewayUsageEventORM, *, label: str = "用量记录"
) -> GatewayUsageEventORM:
    """403 when the event belongs to a branch this principal cannot read."""
    visible = visible_ids(session, principal)
    if visible is None or event_owner_ids(session, row) & visible:
        return row
    raise AppError(
        ErrorCode.FORBIDDEN,
        f"无权访问其它分支的{label}",
        details={"event_id": row.event_id},
    )


def assert_parent_allowed(session: Session, principal: Principal, parent_id: str) -> UserORM:
    """The chosen parent must be inside the caller's scope (no re-parenting out)."""
    return get_visible(session, principal, parent_id)


def assert_can_grant_role(session: Session, principal: Principal, role_key: str) -> str:
    """Who may hand out which role (W10 ticket 44).

    An unrestricted role may grant anything. Every other login that reaches this
    point holds users:create/users:update (a 分销商), and a 分销商 may only create
    or re-role customers: a reseller, an admin or a custom role all stay behind
    the admin boundary, so a branch cannot widen its own rights.
    """
    if has_global_scope(principal):
        return role_key
    if role_key != rbac.BUILTIN_ROLE_CUSTOMER:
        raise AppError(
            ErrorCode.FORBIDDEN,
            "只有管理用户可分配管理用户、分销商或自定义角色",
            details={"role": role_key},
        )
    return role_key


def assert_no_cycle(session: Session, user_id: str, parent_id: str) -> None:
    """Re-parenting into one's own subtree would orphan the tree; reject it."""
    if user_id == parent_id:
        raise AppError(ErrorCode.VALIDATION_ERROR, "不能把用户挂到自己下面")
    current: str | None = parent_id
    seen: set[str] = set()
    while current:
        if current == user_id:
            raise AppError(ErrorCode.VALIDATION_ERROR, "不能把用户挂到自己的子树下")
        if current in seen:
            break
        seen.add(current)
        row = session.get(UserORM, current)
        current = row.parent_user_id if row is not None else None
