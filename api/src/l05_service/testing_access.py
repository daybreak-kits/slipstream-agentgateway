"""Who pays for a model test or a Playground call: the operator (ADR-036).

Both surfaces relay with the operator's own first active client key, so the data
plane authenticates, routes and records the call under that key — usage, cost,
spend and the ledger land on the person who clicked. There is no hidden service
account any more, and this module never creates one: a missing key or a balance
at or below the 0.01 USD line is a clear business error raised before the data
plane is contacted.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.crypto import AesGcmBox
from l01_core.errors import AppError, ErrorCode
from l01_core.settings import get_settings
from l04_repo.orm import ApiKeyORM, UserORM

#: 0.01 USD in micro-currency: the same line that disables a connection key
#: (ADR-040 #3). A balance at or below it cannot pay for a test call.
MIN_BALANCE_MICRO = 10_000

NO_KEY_MESSAGE = "必须先创建密钥才能测试"
INSUFFICIENT_BALANCE_MESSAGE = "余额不足"


def first_active_key(session: Session, user_id: str) -> ApiKeyORM | None:
    """The operator's oldest enabled key, or None when they have none.

    "First" means earliest created (ADR-036 #2); a disabled or deleted key is
    skipped, so testing moves on to the next active key without creating a new
    one. Ties keep a stable order by id.
    """
    return session.scalars(
        select(ApiKeyORM)
        .where(ApiKeyORM.user_id == user_id, ApiKeyORM.status == "active")
        .order_by(ApiKeyORM.created_at_ms, ApiKeyORM.id)
    ).first()


def operator_test_credentials(session: Session, user_id: str) -> tuple[ApiKeyORM, str]:
    """(key row, plaintext) one model test or Playground call must use.

    Raises 409 before any data-plane request: no active key is a setup error,
    and a balance of 0.01 USD or less cannot pay for the call. The caller owns
    the transaction; nothing here writes.
    """
    user = session.get(UserORM, user_id)
    if user is None:
        raise AppError(ErrorCode.NOT_FOUND, f"user not found: {user_id}")
    key = first_active_key(session, user_id)
    if key is None:
        raise AppError(
            ErrorCode.CONFLICT,
            NO_KEY_MESSAGE,
            details={"reason": "no_active_key", "user_id": user_id},
        )
    balance = user.balance_micro or 0
    if balance <= MIN_BALANCE_MICRO:
        raise AppError(
            ErrorCode.CONFLICT,
            INSUFFICIENT_BALANCE_MESSAGE,
            details={
                "reason": "insufficient_balance",
                "user_id": user_id,
                "balance_micro": balance,
                "min_balance_micro": MIN_BALANCE_MICRO,
            },
        )
    plaintext = AesGcmBox(get_settings().secret_key).decrypt(key.key_enc)
    return key, plaintext
