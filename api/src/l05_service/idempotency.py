"""幂等键（票 172 / ADR-033 修订注记）：重要写的重复提交只生效一次。

四类非幂等写（充值、退款、调账、重置密钥）在重试时最容易重复记账，前端又
拿不到「服务端到底写没写」的答案。做法是把幂等键放在请求头，服务端把第一次
成功的结果存下来，同一个操作者用同一个键再来一次就直接重放那份响应。

口径：

* 键必须带，缺失或格式不合法直接 422；键按操作者隔离，别人的键读不到。
* 同一个键配同一份请求体 = 重放第一次的响应；配不同请求体 = 409，避免
  「拿旧结果糊弄一次新提交」。
* 结果行与业务写入同一个事务提交：写入失败回滚时这一行也不留下，所以失败
  后的重试仍是一次干净的重做。
* 保留 24 小时（`TTL_MS`）。写入时顺手删掉过期行，表的规模由 24 小时内的
  写量封顶，不需要额外的清理任务。
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.ids import new_id
from l01_core.timeutil import now_ms
from l04_repo.orm import IdempotencyKeyORM

#: 四类重要写的请求头名；前端提交层带同名的值。
IDEMPOTENCY_HEADER = "Idempotency-Key"
#: 一次人工核对的窗口够用，又让表不会无限增长。
TTL_MS = 24 * 3_600_000
MAX_KEY_LENGTH = 128

_MISSING_KEY_MESSAGE = "重要操作必须带幂等键：请刷新页面后重试（请求头 Idempotency-Key 缺失）"
_INVALID_KEY_MESSAGE = "幂等键不合法：只接受 1 至 128 个可见 ASCII 字符"
_REUSED_KEY_MESSAGE = "同一个幂等键已用于另一次提交：请刷新页面核对后再提交"


def request_fingerprint(*, target: str, body: dict[str, Any]) -> str:
    """同一个键只认同一份请求：目标（路径里的对象）加规范化后的请求体。"""
    canonical = json.dumps(body, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256((target + "\x1f" + canonical).encode()).hexdigest()


def normalize_key(raw: str | None) -> str:
    """Trim and validate the header value: visible ASCII, 1..128 characters."""
    key = (raw or "").strip()
    if not key:
        raise AppError(ErrorCode.VALIDATION_ERROR, _MISSING_KEY_MESSAGE)
    if len(key) > MAX_KEY_LENGTH or any(character < "!" or character > "~" for character in key):
        raise AppError(ErrorCode.VALIDATION_ERROR, _INVALID_KEY_MESSAGE)
    return key


def begin(
    session: Session,
    *,
    raw_key: str | None,
    actor_id: str,
    operation: str,
    fingerprint: str,
) -> tuple[IdempotencyKeyORM, dict[str, Any] | None]:
    """Claim one idempotency key for this write.

    Returns the row to complete plus the stored response when this is a replay.
    The new row is flushed (not committed): the caller's own commit decides
    whether the claim survives, which is what makes a failed write retryable.
    """
    key = normalize_key(raw_key)
    now = now_ms()
    session.execute(delete(IdempotencyKeyORM).where(IdempotencyKeyORM.expires_at_ms <= now))
    existing = _find(session, actor_id=actor_id, key=key)
    if existing is not None:
        return existing, _replay(existing, operation=operation, fingerprint=fingerprint)

    row = IdempotencyKeyORM(
        id=new_id("idem"),
        actor_id=actor_id,
        key=key,
        operation=operation,
        fingerprint=fingerprint,
        response_json="",
        created_at_ms=now,
        expires_at_ms=now + TTL_MS,
    )
    session.add(row)
    try:
        session.flush()
    except IntegrityError:
        # 并发的第二次提交：另一个事务已经用掉了这个键，读回它的结果重放。
        session.rollback()
        existing = _find(session, actor_id=actor_id, key=key)
        if existing is None:
            raise
        return existing, _replay(existing, operation=operation, fingerprint=fingerprint)
    return row, None


def remember(row: IdempotencyKeyORM, payload: dict[str, Any]) -> None:
    """Store the response the first attempt returned; committed with the write."""
    row.response_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


def _find(session: Session, *, actor_id: str, key: str) -> IdempotencyKeyORM | None:
    return session.scalar(
        select(IdempotencyKeyORM).where(
            IdempotencyKeyORM.actor_id == actor_id, IdempotencyKeyORM.key == key
        )
    )


def _replay(row: IdempotencyKeyORM, *, operation: str, fingerprint: str) -> dict[str, Any]:
    if row.operation != operation or row.fingerprint != fingerprint:
        raise AppError(
            ErrorCode.CONFLICT,
            _REUSED_KEY_MESSAGE,
            details={"operation": row.operation},
        )
    if not row.response_json:
        raise AppError(
            ErrorCode.CONFLICT,
            "同一个幂等键的上一次提交还没有结果：请刷新页面核对后再提交",
            details={"operation": row.operation},
        )
    return json.loads(row.response_json)
