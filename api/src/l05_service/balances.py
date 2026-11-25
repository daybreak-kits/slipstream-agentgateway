"""Prepaid balance movements (ADR-007 + ADR-011): every change walks the ledger.

The ledger is the authority: users.balance_micro is the running total and each
movement row carries balance_after_micro. E10 lessons applied: the AG budget is
only a fast intercept (bills one request ahead, resets on restart), so nothing
here trusts the data plane. Balance may legitimately go negative by at most one
overshooting request; the precheck endpoint exists for stricter callers.
"""

from __future__ import annotations

import logging

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import set_committed_value

from l01_core.errors import AppError, ErrorCode
from l01_core.ids import new_id
from l01_core.timeutil import now_ms
from l04_repo.orm import AuditLogORM, LedgerEntryORM, UserORM

LEDGER_KINDS = ("charge", "topup", "refund", "adjust")

LOGGER = logging.getLogger("slipstream.balances")


def _audit(session: Session, *, actor: str, action: str, user_id: str, detail: str) -> None:
    session.add(
        AuditLogORM(
            id=new_id("aud"),
            actor=actor or "system",
            action=action,
            entity_type="user",
            entity_id=user_id,
            detail_json=detail,
            created_at_ms=now_ms(),
        )
    )


def _apply_delta(
    session: Session,
    user: UserORM,
    *,
    kind: str,
    delta_micro: int,
    currency: str,
    ref_type: str = "",
    ref_id: str | None = None,
    note: str = "",
    created_by: str = "",
) -> LedgerEntryORM:
    """Insert one ledger row and move the user balance; single source of movement.

    The balance moves with one atomic UPDATE users SET balance_micro =
    balance_micro + :delta ... RETURNING balance_micro, so concurrent charges
    cannot overwrite each other with a stale read. The returned value is what
    the ledger row records, and the in-memory user object is refreshed without
    being marked dirty (a second UPDATE would only repeat the same write).

    The passed user object may be stale; only its id is trusted.
    """
    if kind not in LEDGER_KINDS:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"unknown ledger kind: {kind}",
            details={"kind": kind, "known": list(LEDGER_KINDS)},
        )
    balance_after = session.execute(
        update(UserORM)
        .where(UserORM.id == user.id)
        .values(balance_micro=UserORM.balance_micro + delta_micro)
        .returning(UserORM.balance_micro)
    ).scalar_one_or_none()
    if balance_after is None:
        raise AppError(ErrorCode.NOT_FOUND, f"user not found: {user.id}")
    balance_after = int(balance_after)
    set_committed_value(user, "balance_micro", balance_after)
    row = LedgerEntryORM(
        id=new_id("led"),
        user_id=user.id,
        kind=kind,
        delta_micro=delta_micro,
        balance_after_micro=balance_after,
        currency=currency,
        ref_type=ref_type,
        ref_id=ref_id,
        note=note,
        created_by=created_by,
        created_at_ms=now_ms(),
    )
    session.add(row)
    session.flush()
    return row


def record_topup(
    session: Session,
    *,
    user_id: str,
    amount_micro: int,
    currency: str,
    created_by: str = "",
    note: str = "",
) -> LedgerEntryORM:
    """Prepaid top-up: strictly positive credit against the user balance."""
    user = session.get(UserORM, user_id)
    if user is None:
        raise AppError(ErrorCode.NOT_FOUND, f"user not found: {user_id}")
    if amount_micro <= 0:
        raise AppError(ErrorCode.VALIDATION_ERROR, "topup amount_micro must be positive")
    row = _apply_delta(
        session,
        user,
        kind="topup",
        delta_micro=amount_micro,
        currency=currency,
        ref_type="manual_topup",
        note=note,
        created_by=created_by,
    )
    _audit(session, actor=created_by, action="balance_topup", user_id=user_id, detail=note)
    return row


def record_refund(
    session: Session,
    *,
    user_id: str,
    amount_micro: int,
    currency: str,
    ref_type: str = "",
    ref_id: str | None = None,
    created_by: str = "",
    note: str = "",
) -> LedgerEntryORM:
    """Refund a previous charge: strictly positive credit referencing its entry."""
    user = session.get(UserORM, user_id)
    if user is None:
        raise AppError(ErrorCode.NOT_FOUND, f"user not found: {user_id}")
    if amount_micro <= 0:
        raise AppError(ErrorCode.VALIDATION_ERROR, "refund amount_micro must be positive")
    return _apply_delta(
        session,
        user,
        kind="refund",
        delta_micro=amount_micro,
        currency=currency,
        ref_type=ref_type,
        ref_id=ref_id,
        note=note,
        created_by=created_by,
    )


def record_adjust(
    session: Session,
    *,
    user_id: str,
    delta_micro: int,
    currency: str,
    created_by: str = "",
    note: str = "",
) -> LedgerEntryORM:
    """Manual correction with an explicit signed delta (audit-required in the UI)."""
    user = session.get(UserORM, user_id)
    if user is None:
        raise AppError(ErrorCode.NOT_FOUND, f"user not found: {user_id}")
    if delta_micro == 0:
        raise AppError(ErrorCode.VALIDATION_ERROR, "adjust delta_micro must be non-zero")
    return _apply_delta(
        session,
        user,
        kind="adjust",
        delta_micro=delta_micro,
        currency=currency,
        ref_type="manual_adjust",
        note=note,
        created_by=created_by,
    )


def deduct_for_charge(
    session: Session,
    *,
    user: UserORM,
    amount_micro: int,
    currency: str,
    event_id: str,
) -> LedgerEntryORM:
    """Ledger side of a priced usage event (negative delta, may go negative)."""
    return _apply_delta(
        session,
        user,
        kind="charge",
        delta_micro=-amount_micro,
        currency=currency,
        ref_type="usage_event",
        ref_id=event_id,
        created_by="billing",
    )


def reconcile_balances(session: Session) -> list[str]:
    """Rewrite balance_micro from the ledger sums; warn on drift, return changed ids.

    The ledger is the authority, so a drifted balance is simply set back to the
    sum of its rows with one UPDATE (users.version is left alone). No
    correction row is appended: a row with delta = expected - balance would
    make the new ledger sum disagree with the restored balance, and the next
    daily pass would keep inflating both. Idempotent: a clean book returns [].
    """
    sums = dict(
        session.execute(
            select(LedgerEntryORM.user_id, func.sum(LedgerEntryORM.delta_micro)).group_by(
                LedgerEntryORM.user_id
            )
        ).all()
    )
    changed: list[str] = []
    for user in session.scalars(select(UserORM)).all():
        expected = int(sums.get(user.id, 0))
        current = user.balance_micro or 0
        if current == expected:
            continue
        LOGGER.warning(
            "余额与流水合计不一致：user=%s 当前余额=%d 流水合计=%d，已按流水合计修正",
            user.id,
            current,
            expected,
        )
        session.execute(update(UserORM).where(UserORM.id == user.id).values(balance_micro=expected))
        set_committed_value(user, "balance_micro", expected)
        changed.append(user.id)
    session.flush()
    return changed
