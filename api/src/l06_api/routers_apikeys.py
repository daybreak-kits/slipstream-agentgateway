"""User + client-key routes (ADR-007/008/011/019/023): unified users, masked keys.

Users are one table now (ADR-019): creation takes/derives an immutable username
and always yields a password, returned exactly once as initial_password. Key
lists show the mask only (`sk-...abcd`); the plaintext copy exists purely for
the audited reveal endpoint (`apikeys:write` + user scope). A user holds up to 50 keys (ADR-023)
with name / last_used_at_ms surfaced in list payloads.
"""

from __future__ import annotations

import json

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from l01_core.crypto import AesGcmBox
from l01_core.errors import AppError, ErrorCode
from l01_core.settings import get_settings
from l01_core.timeutil import now_ms
from l03_adapters.spi import DataPlaneAdapter
from l04_repo.orm import ApiKeyORM, IdempotencyKeyORM, UserORM
from l04_repo.paging import CappedCount
from l05_service import (
    audit,
    auth,
    balances,
    client_keys,
    crud,
    idempotency,
    list_facets,
    rbac,
    roles,
    user_tree,
)
from l05_service.concurrency import batch_delete_refused, bump, claim_version
from l05_service.rollout import save_and_apply
from l05_service.upstream_ops import unique_ids
from l06_api.deps import (
    DEFAULT_PAGE_SIZE,
    apply_queue_turn,
    current_principal,
    get_adapter,
    page_params,
    require,
    session_of,
)
from l06_api.list_models import ApiKeyOut, UserOut
from l06_api.list_support import (
    FilterCountGroupOut,
    FilterCountsOut,
    ListEnvelope,
    envelope,
    exact_count,
    fetch_page,
    filter_counts_payload,
    order_by_stable,
    parse_sort,
)
from l06_api.responses.apikeys import (
    ApiKeyIssuedOut,
    ApiKeyRevealedOut,
    ApiKeyRotatedOut,
    BalanceChangeOut,
    UserBatchResultOut,
    UserCreatedOut,
    UserDeletedOut,
    UserPasswordOut,
    UserTreeOut,
)
from l06_api.schemas import (
    ApiKeyIssue,
    ApiKeyRename,
    ApiKeyStatusPatch,
    BalanceAdjust,
    BalanceTopup,
    RefundCreate,
    UserBulk,
    UserBulkDelete,
    UserCreate,
    UserPasswordSet,
    UserUpdate,
)

router = APIRouter(tags=["users-keys"])

USER_SORTS = {
    "name": UserORM.name,
    "created_at_ms": UserORM.created_at_ms,
    "balance_micro": UserORM.balance_micro,
}
API_KEY_SORTS = {
    "name": ApiKeyORM.name,
    "created_at_ms": ApiKeyORM.created_at_ms,
    "last_used_at_ms": ApiKeyORM.last_used_at_ms,
}


def _key_counts(session: Session, user_ids: list[str] | None = None) -> dict[str, int]:
    """Live connection keys per user, disabled included; deleted tombstones excluded."""
    statement = (
        select(ApiKeyORM.user_id, func.count())
        .where(ApiKeyORM.status != client_keys.DELETED_KEY_STATUS)
        .group_by(ApiKeyORM.user_id)
    )
    if user_ids is not None:
        if not user_ids:
            return {}
        statement = statement.where(ApiKeyORM.user_id.in_(user_ids))
    return {str(user_id): int(total) for user_id, total in session.execute(statement).all()}


def _user_body(
    session: Session,
    row: UserORM,
    snapshot: dict | None = None,
    key_counts: dict[str, int] | None = None,
) -> dict:
    """User payload with hierarchy metrics (ticket 04); money filtered by callers."""
    tree = snapshot if snapshot is not None else user_tree.snapshot(session)
    metrics = tree["nodes"].get(row.id, {"depth": 0, "direct_children": 0, "subtree_size": 1})
    if key_counts is None:
        key_counts = _key_counts(session, [row.id])
    return {
        "id": row.id,
        "name": row.name,
        # Every user is a login account (W7): the name is always a string, the
        # type column of the old console/API split is gone for good.
        "username": row.username or "",
        "balance_micro": row.balance_micro,
        "role": row.role or rbac.BUILTIN_ROLE_CUSTOMER,
        "parent_user_id": row.parent_user_id,
        "status": row.status or "active",
        "depth": metrics["depth"],
        "direct_children": metrics["direct_children"],
        "subtree_size": metrics["subtree_size"],
        "key_count": key_counts.get(row.id, 0),
        "created_at_ms": row.created_at_ms,
        "updated_at_ms": row.updated_at_ms,
        # Optimistic-concurrency token for PATCH /api/v1/users/{id} (甲-3).
        "version": row.version,
    }


def _resolve_username(session: Session, name: str, requested: str | None) -> str:
    """ADR-019: username is unique and immutable; derive it from name when omitted.

    An explicit username that is already taken is a CONFLICT; a derived one gets
    a numeric suffix so the creation call never fails on a display-name clash.
    """
    if requested is not None:
        cleaned = requested.strip()
        if not cleaned:
            raise AppError(ErrorCode.VALIDATION_ERROR, "username 不能为空")
        taken = session.scalars(select(UserORM.username).where(UserORM.username == cleaned)).first()
        if taken is not None:
            raise AppError(ErrorCode.CONFLICT, f"username 已存在: {cleaned}")
        return cleaned
    base = (name.strip() or "user")[:120]
    candidate = base
    suffix = 2
    while (
        session.scalars(select(UserORM.username).where(UserORM.username == candidate)).first()
        is not None
    ):
        candidate = f"{base}-{suffix}"
        suffix += 1
    return candidate


def _scoped_users(session: Session, principal: auth.Principal) -> list[UserORM]:
    """Every user the caller may read, tree order (depth then creation)."""
    visible = user_tree.visible_ids(session, principal)
    stmt = select(UserORM).order_by(UserORM.created_at_ms, UserORM.id)
    if visible is not None:
        if not visible:
            return []
        stmt = stmt.where(UserORM.id.in_(visible))
    rows = list(session.scalars(stmt).all())
    tree = user_tree.snapshot(session)
    return sorted(rows, key=lambda row: (tree["nodes"][row.id]["depth"], row.created_at_ms, row.id))


def _key_body(row: ApiKeyORM) -> dict:
    return {
        "id": row.id,
        "user_id": row.user_id,
        "name": row.name,
        "mask": client_keys.mask_of(row.prefix, row.key_suffix),
        "key_suffix": row.key_suffix,
        "status": row.status,
        "last_used_at_ms": row.last_used_at_ms,
        "created_at_ms": row.created_at_ms,
        # Optimistic-concurrency token for rename/status writes (甲-3).
        "version": row.version,
        "updated_at_ms": row.updated_at_ms,
    }


def _box() -> AesGcmBox:
    return AesGcmBox(get_settings().secret_key)


def _visible_key(session: Session, principal, key_id: str) -> ApiKeyORM:
    """Load one key inside the caller's user scope (ADR-008 admin/global scope).

    Keys hang off a user, so the subtree rule that guards users guards them too:
    an all-permission admin sees every key, a subtree role sees its branch, and
    anyone else is stopped with 403 before the key is touched. 404 for an
    unknown key keeps the two cases from being distinguished from the outside.
    """
    row = session.get(ApiKeyORM, key_id)
    if row is None or row.status == client_keys.DELETED_KEY_STATUS:
        raise AppError(ErrorCode.NOT_FOUND, f"连接密钥不存在：{key_id}")
    user_tree.get_visible(session, principal, row.user_id)
    return row


def _claim_idempotency(
    session: Session,
    request: Request,
    principal: auth.Principal,
    *,
    operation: str,
    user_id: str,
    body: BaseModel | None,
    box: AesGcmBox | None = None,
) -> tuple[IdempotencyKeyORM, dict | None]:
    """Claim the request's idempotency key (票 172); a replay returns the first response.

    The key travels in the raw request header rather than a declared Header
    parameter: the four writes keep their current OpenAPI shape, and the
    generated contract stays byte-identical.
    """
    return idempotency.begin(
        session,
        raw_key=request.headers.get(idempotency.IDEMPOTENCY_HEADER),
        actor_id=principal.admin_id,
        operation=operation,
        fingerprint=idempotency.request_fingerprint(
            target=f"{operation}:{user_id}",
            body=body.model_dump() if body is not None else {},
        ),
        box=box,
    )


# ---------------------------------------------------------------- users


@router.post(
    "/api/v1/users",
    status_code=201,
    response_model=UserCreatedOut,
    dependencies=[Depends(require("users:create"))],
)
def create_user(
    payload: UserCreate,
    request: Request,
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("users:create")),
) -> dict:
    """Create a user under the caller's node; an initial balance books a topup.

    ADR-019: password is mandatory - taken from the request or generated (12
    chars, upper/lower/digit/symbol). The plaintext is returned exactly once,
    as initial_password on THIS creation response; it is never retrievable.
    """
    if payload.balance_micro > 0:
        # 审计 A01 / ADR-070：初始余额也是发钱，除 users:create 外还要显式授信权限。
        rbac.require_permission(principal.permissions, "billing:credit")
    role_key = roles.require_role(session, payload.role or rbac.BUILTIN_ROLE_CUSTOMER)
    role_key = user_tree.assert_can_grant_role(session, principal, role_key)
    if payload.parent_user_id:
        parent = user_tree.get_visible(session, principal, payload.parent_user_id)
    elif user_tree.has_global_scope(principal):
        parent = user_tree.ensure_root_user(session)
    else:
        # 分销商：第一次创建下级时自动在 D 下开户并绑定当前登录
        parent = user_tree.ensure_principal_node(session, principal)
    username = _resolve_username(session, payload.name.strip(), payload.username)
    # 审计 A06：带初始余额建号会发钱，必须走幂等键；初始密码也随响应密封存根。
    box = _box()
    claim: IdempotencyKeyORM | None = None
    if payload.balance_micro > 0:
        claim, replayed = _claim_idempotency(
            session,
            request,
            principal,
            operation="user.create",
            user_id="new",
            body=payload,
            box=box,
        )
        if replayed is not None:
            return replayed
    initial_password = payload.password or auth.generate_password()
    row = crud.create_user(
        session,
        name=payload.name.strip(),
        username=username,
        password_hash=auth.hash_password(initial_password),
        parent_user_id=parent.id,
        role=role_key,
        status=payload.status,
        actor=principal.username,
    )
    if payload.balance_micro > 0:
        balances.record_topup(
            session,
            user_id=row.id,
            amount_micro=payload.balance_micro,
            currency="USD",
            created_by=principal.username,
            note="initial balance at user creation",
        )
    body = _user_body(session, row)
    body["initial_password"] = initial_password
    if claim is not None:
        idempotency.remember(claim, body, box=box)
    session.commit()
    return body


@router.get(
    "/api/v1/users",
    response_model=ListEnvelope[UserOut],
    dependencies=[Depends(require("users:read"))],
)
def list_users(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("users:read")),
    page_size: int = DEFAULT_PAGE_SIZE,
    offset: int = 0,
    q: str = "",
    sort: str = "",
    order: str = "",
    role: str = "",
    status: str = "",
    parent_user_id: str = "",
) -> ListEnvelope[UserOut]:
    """Scoped user list: admin sees all, 分销商 its subtree, others only self.

    q searches display name and username; filters role/status/parent_user_id.
    Sort keys: name、created_at_ms、balance_micro (default created_at_ms.desc,
    id tie-break). Total is exact (users are a small table). Without an explicit
    sort/order the rows that are not active are listed last.
    """
    limit, off = page_params(page_size, offset)
    key, descending = parse_sort(sort, allowed=USER_SORTS, default="created_at_ms", order=order)
    strict_sort = bool((sort or "").strip() or (order or "").strip())
    if not strict_sort:
        descending = True
    filters, visible = list_facets.user_filters(
        session, principal, q=q, parent_user_id=parent_user_id
    )
    if not visible:
        return ListEnvelope(
            **envelope([], count=CappedCount(0, False), has_more=False, limit=limit, offset=off)
        )
    statement = select(UserORM).where(*filters)
    if role:
        statement = statement.where(UserORM.role == role)
    if status:
        statement = statement.where(UserORM.status == status)
    count = exact_count(session, statement)
    statement = order_by_stable(
        statement,
        column=USER_SORTS[key],
        descending=descending,
        tiebreak=UserORM.id,
        closed_last=None if strict_sort else UserORM.status != "active",
    )
    rows, has_more = fetch_page(session, statement, limit=limit, offset=off)
    tree = user_tree.snapshot(session)
    key_counts = _key_counts(session, [row.id for row in rows])
    items = [_user_body(session, row, tree, key_counts) for row in rows]
    return ListEnvelope(**envelope(items, count=count, has_more=has_more, limit=limit, offset=off))


@router.get(
    "/api/v1/users/filter-counts",
    response_model=FilterCountsOut,
    dependencies=[Depends(require("users:read"))],
)
def user_filter_counts(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("users:read")),
    q: str = "",
    parent_user_id: str = "",
    role: str = "",
    status: str = "",
) -> FilterCountsOut:
    """Status and role hit counts for the user list (W13 ticket 103).

    One GROUP BY (role, status) under the same scope and keyword filters the list
    uses: the status group keeps the selected role filter, and the role group
    keeps the selected status filter, because each number is "this option only,
    every other filter stays applied" (ADR-053 / spec 6.7). Every offered option
    is filled in - zero is measured, not guessed - and roles come from the role
    dictionary so a role nobody holds reads 0 instead of disappearing.
    """
    status_counts, role_counts = list_facets.user_facet_counts(
        session,
        principal,
        q=q,
        parent_user_id=parent_user_id,
        role=role,
        status=status,
    )
    return FilterCountsOut(
        groups=[
            FilterCountGroupOut(
                key="status",
                counts=filter_counts_payload(status_counts.total, status_counts.by_option),
            ),
            FilterCountGroupOut(
                key="role",
                counts=filter_counts_payload(role_counts.total, role_counts.by_option),
            ),
        ]
    )


@router.get(
    "/api/v1/users/tree",
    response_model=UserTreeOut,
    dependencies=[Depends(require("users:read"))],
)
def user_tree_view(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("users:read")),
) -> dict:
    """Flat tree payload for the user panel (ticket 04).

    "nodes" is ordered by depth; "root_ids" lists the visible nodes whose parent
    is outside the caller's scope, so a 分销商's subtree renders as its own
    forest instead of a dangling edge to D.
    """
    rows = _scoped_users(session, principal)
    tree = user_tree.snapshot(session)
    key_counts = _key_counts(session, [row.id for row in rows])
    nodes = [_user_body(session, row, tree, key_counts) for row in rows]
    visible = {node["id"] for node in nodes}
    root_ids = [
        node["id"]
        for node in nodes
        if not node["parent_user_id"] or node["parent_user_id"] not in visible
    ]
    return {
        "root_id": tree["root_id"],
        "root_ids": root_ids,
        "total": len(nodes),
        "nodes": nodes,
    }


def _batch_row_failure(user_id: str, name: str, error: AppError) -> dict:
    return {
        "id": user_id,
        "name": name,
        "code": error.code.value,
        "message": error.message,
        "details": error.details,
    }


def _batch_load(
    session: Session, principal: auth.Principal, ids: list[str]
) -> tuple[list[UserORM], list[str], list[dict]]:
    """Split ids into visible rows / stale ids / per-row failures.

    A stale id only ever lands in missing: unlike the single-row routes the
    batch endpoint answers 200 and reports it, so one leftover page does not
    fail a whole selection.
    """
    rows: list[UserORM] = []
    missing: list[str] = []
    failed: list[dict] = []
    for user_id in ids:
        try:
            rows.append(user_tree.get_visible(session, principal, user_id))
        except AppError as error:
            if error.code == ErrorCode.NOT_FOUND:
                missing.append(user_id)
            else:
                failed.append(_batch_row_failure(user_id, user_id, error))
    return rows, missing, failed


def _delete_user_batch(
    session: Session,
    adapter: DataPlaneAdapter,
    principal: auth.Principal,
    rows: list[UserORM],
    missing: list[str],
    failed: list[dict],
) -> dict:
    """Soft-delete the whole selection or nothing (same contract as model batch).

    Every row is checked first (root stays, a row with direct children stays);
    one blocker or one stale id rejects the batch with 409 and nothing is
    written, so a half-deleted subtree can never happen.
    """
    root = user_tree.root_user(session)
    tree = user_tree.snapshot(session)
    deletable: list[UserORM] = []
    for row in rows:
        if root is not None and row.id == root.id:
            failed.append(
                {
                    "id": row.id,
                    "name": row.name,
                    "code": ErrorCode.CONFLICT.value,
                    "message": "根用户不可删除",
                }
            )
            continue
        if tree["nodes"][row.id]["direct_children"] > 0:
            failed.append(
                {
                    "id": row.id,
                    "name": row.name,
                    "code": ErrorCode.CONFLICT.value,
                    "message": "请先迁移或删除该用户的下级",
                }
            )
            continue
        deletable.append(row)
    if failed or missing:
        raise batch_delete_refused("用户", failed, missing)
    transitioned = False
    for row in deletable:
        if row.status != "deleted":
            row.status = "deleted"
            bump(row)
            transitioned = True
        # 审计 A03 / ADR-076：停用/软删与撤销会话同一事务；重复删除幂等。
        auth.revoke_sessions_for_admin(session, row.id)
    if transitioned:
        save_and_apply(session, adapter, principal.username, reason="user-delete-batch")
    else:
        session.commit()
    return {
        "action": "delete",
        "changed": [row.id for row in deletable],
        "missing": [],
        "failed": [],
    }


@router.patch(
    "/api/v1/users/batch",
    response_model=UserBatchResultOut,
    dependencies=[Depends(apply_queue_turn)],
)
def batch_users(
    payload: UserBulk,
    request: Request,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal: auth.Principal = Depends(current_principal),
) -> dict:
    """批量启用 / 关闭 / 充值（票 154）：一次请求一批，逐条回执。

    删除不在这一支：它要 users:delete 而不是 users:update（条款 7.10），
    所以另有 POST /api/v1/users/batch-delete。启停与充值逐条执行：不存在的
    id 进 missing，被拒绝的行进 failed 并带上单条动作的那句话，其余行照常
    生效。充值是每位选中用户各加同一金额，一次下发（reason=balance-topup-batch）。

    路由必须声明在 /api/v1/users/{user_id} 之前，否则 batch 会被当成 id。
    """
    # 审计 A01 / ADR-070：充值是资金动作，只认授信权限；启停仍归 users:update。
    if payload.action == "topup":
        rbac.require_permission(principal.permissions, "billing:credit")
    else:
        rbac.require_permission(principal.permissions, "users:update")
    if payload.action == "topup" and payload.amount_micro is None:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "批量充值要写明每位用户加多少",
            details={"field": "amount_micro"},
        )
    rows, missing, failed = _batch_load(session, principal, unique_ids(payload.ids))
    if payload.action == "topup":
        assert payload.amount_micro is not None  # 上面已经拦掉 None
        # 审计 A06：批量充值也是发钱，和单条充值同一条幂等保护；启停不是资金写，不受影响。
        claim, replayed = _claim_idempotency(
            session,
            request,
            principal,
            operation="users.batch.topup",
            user_id="batch",
            body=payload,
        )
        if replayed is not None:
            return replayed
        return _topup_user_batch(
            session,
            adapter,
            principal,
            rows,
            missing,
            failed,
            payload.amount_micro,
            payload.note,
            claim,
        )
    return _status_user_batch(session, adapter, principal, rows, missing, failed, payload.action)


@router.post(
    "/api/v1/users/batch-delete",
    response_model=UserBatchResultOut,
    dependencies=[Depends(require("users:delete")), Depends(apply_queue_turn)],
)
def batch_delete_users(
    payload: UserBulkDelete,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal: auth.Principal = Depends(require("users:delete")),
) -> dict:
    """批量软删除（票 154）：整批预检，一行不可删就整批都不删。

    用 POST 而不是 DELETE：批量删除要带一组 id，仓库里同类端点是
    POST /api/v1/upstreams/{id}/keys/batch-delete。软删除撤销目标会话，
    并在实际有行变为 deleted 时重下发一次（审计 A03 / ADR-076）。
    """
    rows, missing, failed = _batch_load(session, principal, unique_ids(payload.ids))
    return _delete_user_batch(session, adapter, principal, rows, missing, failed)


def _status_user_batch(
    session: Session,
    adapter: DataPlaneAdapter,
    principal: auth.Principal,
    rows: list[UserORM],
    missing: list[str],
    failed: list[dict],
    action: str,
) -> dict:
    target = "active" if action == "enable" else "disabled"
    root = user_tree.root_user(session)
    changed: list[str] = []
    entitlement_changed = False
    for row in rows:
        # 与单条 PATCH 同一条规则：根用户不可停用。
        if target == "disabled" and root is not None and row.id == root.id:
            failed.append(
                {
                    "id": row.id,
                    "name": row.name,
                    "code": ErrorCode.VALIDATION_ERROR.value,
                    "message": "根用户不可停用",
                }
            )
            continue
        changed.append(row.id)
        was_active = row.status == "active"
        if row.status != target:
            row.status = target
            bump(row)
        if was_active != (target == "active"):
            entitlement_changed = True
        if target == "disabled":
            auth.revoke_sessions_for_admin(session, row.id)
    if entitlement_changed:
        # 只对实际切换了数据面权益的行生效；空变更/仅已是目标状态时不重复下发。
        save_and_apply(session, adapter, principal.username, reason=f"user-{action}-batch")
    else:
        session.commit()
    return {"action": action, "changed": changed, "missing": missing, "failed": failed}


def _topup_user_batch(
    session: Session,
    adapter: DataPlaneAdapter,
    principal: auth.Principal,
    rows: list[UserORM],
    missing: list[str],
    failed: list[dict],
    amount_micro: int,
    note: str | None,
    claim: IdempotencyKeyORM,
) -> dict:
    for row in rows:
        balances.record_topup(
            session,
            user_id=row.id,
            amount_micro=amount_micro,
            currency="USD",
            created_by=principal.username,
            note=note or "批量充值",
        )
    result = {
        "action": "topup",
        "changed": [row.id for row in rows],
        "missing": missing,
        "failed": failed,
    }
    idempotency.remember(claim, result)
    if rows:
        # 保存即生效：确认不到就整批回滚（与单条充值同一条路）；幂等存根随业务写入同事务提交。
        save_and_apply(session, adapter, principal.username, reason="balance-topup-batch")
    else:
        # 全部 missing 也是一次可重放的确定结果：单独提交存根，避免下次重试再计一次。
        session.commit()
    return result


@router.get(
    "/api/v1/users/{user_id}",
    response_model=UserOut,
    dependencies=[Depends(require("users:read"))],
)
def get_user(
    user_id: str,
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("users:read")),
) -> dict:
    row = user_tree.get_visible(session, principal, user_id)
    return _user_body(session, row)


@router.patch(
    "/api/v1/users/{user_id}",
    response_model=UserOut,
    dependencies=[Depends(require("users:update")), Depends(apply_queue_turn)],
)
def update_user(
    user_id: str,
    payload: UserUpdate,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal: auth.Principal = Depends(require("users:update")),
) -> dict:
    """Edit name/role/status or re-parent a user inside the caller's scope.

    username is immutable (ADR-019): sending it is a 422 regardless of value.
    """
    if "username" in payload.model_fields_set:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "username 不可修改（ADR-019：登录名一经设定不可变更）",
            details={"field": "username"},
        )
    row = user_tree.get_visible(session, principal, user_id)
    claim_version(session, row, payload.version, entity="用户")
    root = user_tree.root_user(session)
    if "parent_user_id" in payload.model_fields_set:
        if root is not None and row.id == root.id:
            if payload.parent_user_id is not None:
                raise AppError(ErrorCode.VALIDATION_ERROR, "根用户必须位于树根")
            new_parent_id: str | None = None
        elif payload.parent_user_id is None:
            if not user_tree.has_global_scope(principal):
                raise AppError(ErrorCode.FORBIDDEN, "只有管理用户可以把用户挂到根用户下")
            new_parent_id = user_tree.ensure_root_user(session).id
        else:
            user_tree.get_visible(session, principal, payload.parent_user_id)
            new_parent_id = payload.parent_user_id
            user_tree.assert_no_cycle(session, row.id, new_parent_id)
        row.parent_user_id = new_parent_id
    if payload.role is not None:
        role_key = roles.require_role(session, payload.role)
        row.role = user_tree.assert_can_grant_role(session, principal, role_key)
    if payload.name is not None:
        row.name = payload.name.strip() or row.name
    entitlement_changed = False
    if payload.status is not None:
        if root is not None and row.id == root.id and payload.status != "active":
            raise AppError(ErrorCode.VALIDATION_ERROR, "根用户不可停用")
        was_active = row.status == "active"
        row.status = payload.status
        if was_active != (payload.status == "active"):
            entitlement_changed = True
        if payload.status != "active":
            # 审计 A03 / ADR-076：停用与撤销该账号全部会话在同一事务；失败随 apply 回滚。
            auth.revoke_sessions_for_admin(session, row.id)
    if entitlement_changed:
        reason = "user-enable" if payload.status == "active" else "user-disable"
        save_and_apply(session, adapter, principal.username, reason=reason)
    else:
        # name/role/parent 与已是目标状态的 PATCH 不动数据面；仅提交资料/撤销。
        session.commit()
    return _user_body(session, row)


@router.delete(
    "/api/v1/users/{user_id}",
    response_model=UserDeletedOut,
    dependencies=[Depends(require("users:delete")), Depends(apply_queue_turn)],
)
def delete_user(
    user_id: str,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal: auth.Principal = Depends(require("users:delete")),
) -> dict:
    """Soft-delete (status=deleted); a root or a parent with children stays."""
    row = user_tree.get_visible(session, principal, user_id)
    root = user_tree.root_user(session)
    if root is not None and row.id == root.id:
        raise AppError(ErrorCode.CONFLICT, "根用户不可删除")
    tree = user_tree.snapshot(session)
    if tree["nodes"][row.id]["direct_children"] > 0:
        raise AppError(ErrorCode.CONFLICT, "请先迁移或删除该用户的下级")
    transitioned = row.status != "deleted"
    row.status = "deleted"
    bump(row)
    auth.revoke_sessions_for_admin(session, row.id)
    if transitioned:
        save_and_apply(session, adapter, principal.username, reason="user-delete")
    else:
        session.commit()
    return {"id": row.id, "status": row.status}


@router.put(
    "/api/v1/users/{user_id}/password",
    response_model=UserPasswordOut,
    dependencies=[Depends(require("users:update"))],
)
def set_user_password(
    user_id: str,
    payload: UserPasswordSet,
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("users:update")),
) -> dict:
    """设置严格后代的新密码（ADR-019）；管理员同样不能改自己或越出子树。

    Scope comes from user_tree.assert_password_target (403 for self, ancestors
    and cross-branch targets); setting it signs the account out everywhere so
    stale sessions cannot survive. Self-service change (verify old password)
    lives in routers_auth.
    """
    row = user_tree.assert_password_target(session, principal, user_id)
    row.password_hash = auth.hash_password(payload.password)
    row.updated_at_ms = now_ms()
    auth.revoke_sessions_for_admin(session, row.id)
    session.commit()
    return {"id": row.id, "username": row.username}


@router.post(
    "/api/v1/users/{user_id}/balance",
    response_model=BalanceChangeOut,
    dependencies=[Depends(require("billing:credit")), Depends(apply_queue_turn)],
)
def topup_balance(
    user_id: str,
    payload: BalanceTopup,
    request: Request,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal: auth.Principal = Depends(require("billing:credit")),
) -> dict:
    """Prepaid top-up (ADR-007: 预付余额) + one re-render so the bucket tracks it."""
    user_tree.get_visible(session, principal, user_id)
    claim, replayed = _claim_idempotency(
        session, request, principal, operation="balance.topup", user_id=user_id, body=payload
    )
    if replayed is not None:
        return replayed
    row = balances.record_topup(
        session,
        user_id=user_id,
        amount_micro=payload.amount_micro,
        currency=payload.currency,
        created_by=principal.username,
        note=payload.note,
    )
    result = {"ledger_id": row.id, "balance_after_micro": row.balance_after_micro}
    idempotency.remember(claim, result)
    # W10 票 56：充值保存即生效；确认不到就回滚这笔充值并返回 502。
    save_and_apply(session, adapter, principal.username, reason="balance-topup")
    return result


@router.post(
    "/api/v1/users/{user_id}/balance/adjust",
    response_model=BalanceChangeOut,
    dependencies=[Depends(require("billing:credit")), Depends(apply_queue_turn)],
)
def adjust_balance(
    user_id: str,
    payload: BalanceAdjust,
    request: Request,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal: auth.Principal = Depends(require("billing:credit")),
) -> dict:
    user_tree.get_visible(session, principal, user_id)
    claim, replayed = _claim_idempotency(
        session, request, principal, operation="balance.adjust", user_id=user_id, body=payload
    )
    if replayed is not None:
        return replayed
    row = balances.record_adjust(
        session,
        user_id=user_id,
        delta_micro=payload.delta_micro,
        currency=payload.currency,
        created_by=principal.username,
        note=payload.note,
    )
    result = {"ledger_id": row.id, "balance_after_micro": row.balance_after_micro}
    idempotency.remember(claim, result)
    # 审计 A03 / ADR-076：与充值同一条保存即生效路径；失败回滚本次余额/流水/幂等存根。
    save_and_apply(session, adapter, principal.username, reason="balance-adjust")
    return result


@router.post(
    "/api/v1/users/{user_id}/balance/refund",
    response_model=BalanceChangeOut,
    dependencies=[Depends(require("billing:credit")), Depends(apply_queue_turn)],
)
def refund_balance(
    user_id: str,
    payload: RefundCreate,
    request: Request,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal: auth.Principal = Depends(require("billing:credit")),
) -> dict:
    user_tree.get_visible(session, principal, user_id)
    claim, replayed = _claim_idempotency(
        session, request, principal, operation="balance.refund", user_id=user_id, body=payload
    )
    if replayed is not None:
        return replayed
    row = balances.record_refund(
        session,
        user_id=user_id,
        amount_micro=payload.amount_micro,
        currency=payload.currency,
        ref_type="usage_event",
        ref_id=payload.charge_entry_id,
        created_by=principal.username,
        note=payload.note,
    )
    result = {"ledger_id": row.id, "balance_after_micro": row.balance_after_micro}
    idempotency.remember(claim, result)
    # 审计 A03 / ADR-076：退款语义不变（仍只记正退款），仅补生效重下发。
    save_and_apply(session, adapter, principal.username, reason="balance-refund")
    return result


# ---------------------------------------------------------------- api keys


@router.post(
    "/api/v1/users/{user_id}/api-keys",
    status_code=201,
    response_model=ApiKeyIssuedOut,
    dependencies=[Depends(require("apikeys:write")), Depends(apply_queue_turn)],
)
def issue_key(
    user_id: str,
    payload: ApiKeyIssue,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal: auth.Principal = Depends(require("apikeys:write")),
) -> dict:
    """Issue one more key (ADR-023: up to 50 per user); plaintext appears once.

    The target user must be inside the caller's scope (ADR-019 subtree rule), so
    a branch admin cannot mint a key for another branch.
    """
    user_tree.get_visible(session, principal, user_id)
    issued = client_keys.issue_client_key(
        session,
        user_id=user_id,
        box=_box(),
        length=payload.length,
        prefix=payload.prefix,
        name=payload.name,
    )
    audit.write_audit(
        session,
        entity_type="api_key",
        actor=principal.username,
        action="issue_key",
        entity_id=issued.key_id,
        detail_json="",
    )
    save_and_apply(session, adapter, principal.username, reason="key-issue")
    return {
        "id": issued.key_id,
        "name": session.get_one(ApiKeyORM, issued.key_id).name,
        "key": issued.plaintext,
        "key_hash": issued.key_hash,
        "note": "store this value now; it is only revealable through the audited endpoint",
    }


@router.get(
    "/api/v1/api-keys",
    response_model=ListEnvelope[ApiKeyOut],
    dependencies=[Depends(require("apikeys:read"))],
)
def list_keys(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("apikeys:read")),
    page_size: int = DEFAULT_PAGE_SIZE,
    offset: int = 0,
    q: str = "",
    sort: str = "",
    order: str = "",
    user_id: str = "",
    status: str = "",
) -> ListEnvelope[ApiKeyOut]:
    """Keys of the users this caller may see (ADR-008/019); admin sees all.

    q searches key name/prefix; filters user_id/status. Sort keys:
    name、created_at_ms、last_used_at_ms (default created_at_ms.desc, id tie-break).
    The subtree rule is the same one the user routes use, so a branch admin's
    key list stops at its own branch instead of leaking sibling key metadata.
    Without an explicit sort/order keys that are not active are listed last.
    """
    limit, off = page_params(page_size, offset)
    key, descending = parse_sort(sort, allowed=API_KEY_SORTS, default="created_at_ms", order=order)
    strict_sort = bool((sort or "").strip() or (order or "").strip())
    if not strict_sort:
        descending = True
    filters, visible = list_facets.key_filters(session, principal, q=q, user_id=user_id)
    if not visible:
        return ListEnvelope(
            **envelope([], count=CappedCount(0, False), has_more=False, limit=limit, offset=off)
        )
    statement = select(ApiKeyORM).where(*filters)
    if status:
        statement = statement.where(ApiKeyORM.status == status)
    count = exact_count(session, statement)
    statement = order_by_stable(
        statement,
        column=API_KEY_SORTS[key],
        descending=descending,
        tiebreak=ApiKeyORM.id,
        closed_last=None if strict_sort else ApiKeyORM.status != "active",
    )
    rows, has_more = fetch_page(session, statement, limit=limit, offset=off)
    return ListEnvelope(
        **envelope(
            [_key_body(row) for row in rows],
            count=count,
            has_more=has_more,
            limit=limit,
            offset=off,
        )
    )


@router.get(
    "/api/v1/api-keys/filter-counts",
    response_model=FilterCountsOut,
    dependencies=[Depends(require("apikeys:read"))],
)
def key_filter_counts(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("apikeys:read")),
    q: str = "",
    user_id: str = "",
) -> FilterCountsOut:
    """Per-status hit counts for the client-key list (W13 ticket 103).

    One GROUP BY status under the same scope, keyword and user_id filters the list
    uses; the status condition itself is dropped. Declared before the parametrized
    route so "filter-counts" is never read as a key id.
    """
    counts = list_facets.key_status_counts(session, principal, q=q, user_id=user_id)
    return FilterCountsOut(
        groups=[
            FilterCountGroupOut(
                key="status", counts=filter_counts_payload(counts.total, counts.by_option)
            )
        ]
    )


@router.get(
    "/api/v1/api-keys/{key_id}",
    response_model=ApiKeyOut,
    dependencies=[Depends(require("apikeys:read"))],
)
def get_key(
    key_id: str,
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("apikeys:read")),
) -> dict:
    """One key's console metadata — the detail page stops pulling the list (甲-3)."""
    row = _visible_key(session, principal, key_id)
    return _key_body(row)


@router.patch(
    "/api/v1/api-keys/{key_id}",
    response_model=ApiKeyOut,
    dependencies=[Depends(require("apikeys:write"))],
)
def rename_key(
    key_id: str,
    payload: ApiKeyRename,
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("apikeys:write")),
) -> dict:
    """ADR-023: rename a key; console metadata only, no data-plane rollout.

    W7 B 方案：维护动作也要过 user scope——customer 拿到 apikeys:write 后
    也不能按 key id 改别人分支的密钥；未知 id 仍 404。
    """
    current = _visible_key(session, principal, key_id)
    claim_version(session, current, payload.version, entity="连接密钥")
    row = client_keys.rename_client_key(session, key_id, payload.name)
    audit.write_audit(
        session,
        entity_type="api_key",
        actor=principal.username,
        action="rename_key",
        entity_id=key_id,
        detail_json=payload.name,
    )
    session.commit()
    return _key_body(row)


@router.delete(
    "/api/v1/api-keys/{key_id}",
    status_code=204,
    dependencies=[Depends(require("apikeys:write")), Depends(apply_queue_turn)],
)
def delete_key(
    key_id: str,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal: auth.Principal = Depends(require("apikeys:write")),
) -> None:
    """ADR-023: delete a key outright; keeping an active key is never required.

    W7 B 方案：删除同样按 user scope 鉴权（path 仍是 REST 风格，无 user 段）。
    """
    _visible_key(session, principal, key_id)
    client_keys.delete_client_key(session, key_id)
    audit.write_audit(
        session,
        entity_type="api_key",
        actor=principal.username,
        action="delete_key",
        entity_id=key_id,
        detail_json="",
    )
    save_and_apply(session, adapter, principal.username, reason="key-delete")


@router.patch(
    "/api/v1/api-keys/{key_id}/status",
    response_model=ApiKeyOut,
    dependencies=[Depends(require("apikeys:write")), Depends(apply_queue_turn)],
)
def patch_key_status(
    key_id: str,
    payload: ApiKeyStatusPatch,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal: auth.Principal = Depends(require("apikeys:write")),
) -> dict:
    """ADR-023: enable/disable a key from the console row action.

    W7 B 方案：行操作的启停也按 user scope 鉴权，customer 不能动别人分支的密钥。
    """
    current = _visible_key(session, principal, key_id)
    claim_version(session, current, payload.version, entity="连接密钥")
    row = client_keys.set_key_status(session, key_id, payload.status)
    audit.write_audit(
        session,
        entity_type="api_key",
        actor=principal.username,
        action="set_key_status",
        entity_id=key_id,
        detail_json=payload.status,
    )
    save_and_apply(session, adapter, principal.username, reason=f"key-{payload.status}")
    return _key_body(row)


@router.post(
    "/api/v1/api-keys/{key_id}/rotate",
    response_model=ApiKeyRotatedOut,
    dependencies=[Depends(require("apikeys:write")), Depends(apply_queue_turn)],
)
def rotate_key(
    key_id: str,
    request: Request,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal: auth.Principal = Depends(require("apikeys:write")),
) -> dict:
    """ADR-023: rotate renews key material once; the old hash stops validating.

    W7 B 方案：重置同样按 user scope 鉴权（path 仍是 REST 风格，无 user 段）。
    重放那次提交拿到的是第一次生成的新密钥，密钥不会再换一次。
    """
    current = _visible_key(session, principal, key_id)
    box = _box()
    claim, replayed = _claim_idempotency(
        session, request, principal, operation="api-key.rotate", user_id=key_id, body=None, box=box
    )
    if replayed is not None:
        return replayed
    # Rotating material is a manual write: the row's version moves with it.
    # 先原子占用版本再让 client_keys 内部 flush 写密钥材料，避免无守卫先写。
    bump(current)
    issued = client_keys.rotate_client_key(session, key_id, box)
    audit.write_audit(
        session,
        entity_type="api_key",
        actor=principal.username,
        action="rotate_key",
        entity_id=key_id,
        detail_json="",
    )
    result = {
        "id": issued.key_id,
        "key": issued.plaintext,
        "key_hash": issued.key_hash,
        "note": "previous material stops working after this apply; store the new value now",
    }
    idempotency.remember(claim, result, box=box)
    save_and_apply(session, adapter, principal.username, reason="key-rotate")
    return result


@router.post(
    "/api/v1/api-keys/{key_id}/reveal",
    response_model=ApiKeyRevealedOut,
    dependencies=[Depends(require("apikeys:write"))],
)
def reveal_key(
    key_id: str,
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("apikeys:write")),
) -> dict:
    """ADR-008 copy-key feature: audited plaintext reveal (requires `apikeys:write`).

    W10 ticket 44 border: the built-in admin role may reveal any key, everyone
    else only a key that belongs to their own user row. A 分销商 can see (masked)
    keys of its branch but never recover a subordinate's plaintext - an existing
    key is the subordinate's credential, not the reseller's to copy. Unknown
    ids stay 404 and out-of-scope keys stay 403 (the _visible_key gate runs
    first, so a reseller cannot probe sibling branches).
    """
    key = _visible_key(session, principal, key_id)
    if not user_tree.has_global_scope(principal) and key.user_id != principal.admin_id:
        raise AppError(
            ErrorCode.FORBIDDEN,
            "只能揭示自己的连接密钥",
            details={"key_id": key_id},
        )
    plaintext = client_keys.reveal_client_key(session, key_id, _box())
    owner = session.get(UserORM, key.user_id)
    audit.write_audit(
        session,
        entity_type="api_key",
        actor=principal.username,
        action="reveal_key",
        entity_id=key_id,
        detail_json=json.dumps(
            {
                "user_id": key.user_id,
                "username": (owner.username or owner.name) if owner else "",
                "key_name": key.name,
            },
            ensure_ascii=False,
        ),
    )
    session.commit()
    return {"id": key_id, "key": plaintext}
