"""Batch availability/delete for upstream models, public models and targets.

The three model-family entities share one batch contract (ADR-027): delete is
all-or-nothing, enable/disable/cooldown/release are per-row. The route layer
parses the request and triggers the rollout; the decisions live here.
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l04_repo.orm import PublicModelORM, UpstreamModelORM
from l05_service import audit, crud
from l05_service.availability import (
    SCOPE_PUBLIC_MODEL,
    SCOPE_UPSTREAM_MODEL,
    release_model_cooldown,
    set_model_cooldown,
    validate_cooldown_until,
)
from l05_service.concurrency import batch_delete_refused, bump
from l05_service.model_enablement import set_model_enabled
from l05_service.upstream_ops import unique_ids


def _row_scope(row: UpstreamModelORM | PublicModelORM) -> str:
    if isinstance(row, UpstreamModelORM):
        return SCOPE_UPSTREAM_MODEL
    return SCOPE_PUBLIC_MODEL


def _release_row_cooldown(session: Session, row: UpstreamModelORM | PublicModelORM) -> None:
    release_model_cooldown(session, scope=_row_scope(row), scope_id=row.id)


def apply_model_batch(
    session: Session,
    repo,
    *,
    kind: str,
    ids: list[str],
    action: str,
    cooldown_until_ms: int | None = None,
    actor: str,
    allow_cooldown: bool = True,
    cooldown_error: str = "成员没有冷却语义；请对上游模型设置冷却",
) -> dict:
    """Apply one batch action to the model family.

    Delete checks every id first (one stale id or one hand-authored reference
    rejects the whole batch with a 409 naming the rows). Enable/disable/
    cooldown/release stay per-row: a mutual-exclusion conflict is a per-id
    failure, never an overall failure. The schedule action is not a batch
    action (periodic rules live on /api/v1/availability-rules).
    """
    audit.require_actor(actor, operation="模型批量操作")
    changed: list[str] = []
    missing: list[str] = []
    failed: list[dict] = []
    # 启用落到周期冷却窗口内时逐行记下跳过的窗口（GLOSSARY §3），随结果带回。
    skipped_windows: list[dict] = []
    if action in {"cooldown", "release"} and not allow_cooldown:
        # The entity family has no cooldown semantics: fail loudly with the
        # family-specific explanation instead of writing nothing.
        raise AppError(ErrorCode.VALIDATION_ERROR, cooldown_error)
    deadline = 0
    if action == "cooldown":
        deadline = validate_cooldown_until(cooldown_until_ms)
        if not deadline:
            raise AppError(ErrorCode.VALIDATION_ERROR, "批量冷却必须提供 cooldown_until_ms")
    if action == "delete":
        for entity_id in unique_ids(ids):
            row = repo.get(session, entity_id)
            if row is None:
                missing.append(entity_id)
                continue
            if isinstance(row, UpstreamModelORM):
                blocker = crud.upstream_model_delete_blocker(session, entity_id)
                if blocker is not None:
                    failed.append(
                        {
                            "id": entity_id,
                            "name": row.name,
                            "code": blocker.code.value,
                            "message": blocker.message,
                            "details": blocker.details,
                        }
                    )
        if failed or missing:
            raise batch_delete_refused(kind, failed, missing)
    for entity_id in unique_ids(ids):
        row = repo.get(session, entity_id)
        if row is None:
            missing.append(entity_id)
            continue
        if action == "delete":
            if isinstance(row, UpstreamModelORM):
                crud.delete_upstream_model(session, entity_id, actor=actor)
            elif isinstance(row, PublicModelORM):
                crud.delete_public_model(session, entity_id, actor=actor)
            else:
                repo.delete(session, row)
            changed.append(entity_id)
            continue
        try:
            if action in {"enable", "disable"}:
                # 与单条 PATCH、公开模型整页保存共用同一条写路径（bump 与
                # window_skip 都在里面）；批量曾自己写 row.enabled 而不 bump，
                # 乐观锁因此失真（W11 票 85 ①）。
                window_skip = set_model_enabled(session, row, action == "enable")
                if window_skip:
                    skipped_windows.append({"id": entity_id, **window_skip})
            elif action == "cooldown":
                set_model_cooldown(
                    session,
                    scope=_row_scope(row),
                    scope_id=entity_id,
                    until_ms=deadline,
                )
                # 冷却也是行编辑：推进版本，陈旧客户端不能用旧 version 覆盖。
                bump(row)
            else:  # release
                _release_row_cooldown(session, row)
                bump(row)
        except AppError as exc:
            # 409 conflict details ride along so the console can name the blocker.
            failed.append(
                {
                    "id": entity_id,
                    "code": exc.code.value,
                    "message": exc.message,
                    "details": exc.details,
                }
            )
            continue
        changed.append(entity_id)
    # No commit here: the caller's save_and_apply commits these writes together
    # with the archived revision, or rolls the whole save back (ticket 56).
    result = {"action": action, "changed": changed, "missing": missing, "failed": failed}
    if action == "enable":
        result["window_skipped"] = skipped_windows
    return result
