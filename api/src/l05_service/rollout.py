"""One deep module for configuration rollouts (architecture review #1).

The data plane changes in exactly two ways: apply a freshly rendered revision or
roll back to an archived one. Both live here so the archived row, its status
vocabulary, the active-revision marker and the operator are decided once. Callers
choose the failure policy explicitly instead of each re-inventing a try/except.

W10 ticket 56 adds the one save→apply entry (ADR-037 保存即生效):

* ``save_and_apply`` owns the five steps: take the process-wide apply turn,
  write the business change (already staged in the caller's session by the route,
  or through the ``save`` callback), render + validate in the same session, write
  the config and key files, wait for the gateway's own confirmation (at most 30s;
  an admin endpoint that is off counts as success), and only then commit the
  business rows together with the archived revision;
* a render/validate rejection rolls the save back and answers 422, a write or
  confirmation failure rolls it back, records a failed revision in an independent
  transaction and answers 502; a confirmation timeout first restores the previous
  revision (and says 「基座网关当前运行的配置与系统记录不一致」 when even that fails);
* the queue is process-wide and FIFO, so two saves never interleave their writes,
  and a request whose rendered content equals the active revision is a no-op
  success (manual retries always re-apply).
* no renderable public model is an explicit, deliverable empty-route state: it
  goes through the same apply/confirm/archive path and clears old routes and
  client keys instead of reporting success while the old config keeps serving.
* operator-initiated saves default to ``trigger=manual``; only background jobs
  and automatic billing/reconcile actions pass ``trigger=auto`` explicitly.
"""

from __future__ import annotations

import json
import logging
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from enum import StrEnum
from typing import Literal

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.ids import new_id
from l01_core.timeutil import now_ms
from l02_domain.ir import GatewayIR
from l03_adapters.spi import (
    ApplyResult,
    Artifact,
    CredentialFile,
    DataPlaneAdapter,
    DataPlaneStatus,
    make_artifact,
    normalize_config,
)
from l03_adapters.yaml_dumps import strip_top_level_section
from l04_repo.orm import ConfigRevisionORM
from l04_repo.repository import REVISION_REPO, get_settings_row
from l05_service import audit, notification_cache, rendering, report_cache
from l05_service.gateway_addresses import admin_base_url

logger = logging.getLogger(__name__)

FailurePolicy = Literal["raise", "keep-booked"]

#: Marker on the request's Session once the queue dependency holds the turn.
_QUEUE_HELD_KEY = "slipstream.rollout.queue_held"

#: 票 56: the one wording for a failed restore after an unconfirmed apply.
INCONSISTENT_CONFIG_MESSAGE = "基座网关当前运行的配置与系统记录不一致"

#: 票 56: filesystem failures never echo the absolute path (W10 ticket 34).
WRITE_FAILED_MESSAGE = "写入基座网关配置失败（服务端文件系统错误，详见服务端日志）"


class TriggerKind(StrEnum):
    """Who asked for the apply (config_revisions.trigger, ADR-037)."""

    MANUAL = "manual"
    AUTO = "auto"
    ROLLBACK = "rollback"


class RevisionStatus(StrEnum):
    """The only vocabulary for config_revisions.status (also sent via OpenAPI)."""

    ACTIVE = "active"
    SUPERSEDED = "superseded"
    FAILED = "failed"


@dataclass(frozen=True, slots=True)
class RolloutStatus:
    """The driver truth plus the archived row that explains it."""

    data_plane: DataPlaneStatus
    active_revision: ConfigRevisionORM | None


@dataclass(frozen=True, slots=True)
class PreparedRollout:
    """One fully rendered candidate, before anything is written to the data plane."""

    revision: str
    artifact: Artifact
    ir: GatewayIR
    credentials: tuple[CredentialFile, ...]
    validation_note: str = ""


@dataclass(frozen=True, slots=True)
class RolloutOutcome:
    """What one save→apply produced (the route only needs the revision)."""

    revision: ConfigRevisionORM | None = None
    saved: object = None
    changed: bool = False
    skipped: bool = False
    confirmed: bool = False
    unavailable: bool = False
    detail: str = ""


class _ApplyQueue:
    """Process-wide FIFO gate: one save→apply at a time, in arrival order.

    A ticket is taken when the request reaches the queue (the FastAPI dependency
    runs before the endpoint body), so a request never holds a database write
    lock while it waits for its turn.
    """

    def __init__(self) -> None:
        self._condition = threading.Condition()
        self._next_ticket = 0
        self._now_serving = 0
        self._busy = False

    @contextmanager
    def turn(self, session: Session) -> Iterator[None]:
        """Acquire the turn for this session; re-entrant for the same session."""
        if session.info.get(_QUEUE_HELD_KEY):
            yield
            return
        with self._condition:
            ticket = self._next_ticket
            self._next_ticket += 1
            while self._busy or ticket != self._now_serving:
                self._condition.wait()
            self._busy = True
        session.info[_QUEUE_HELD_KEY] = True
        try:
            yield
        finally:
            # W16 ticket 146 / A09: every apply and every rollback (including
            # failures and exceptions) passes through this one finally and
            # drops notification data. Report cache is also cleared by default
            # (rollouts/rollbacks); R07 lets a settings save explicitly keep it
            # only when no report currency/effective FX rate can have changed.
            keep_report_cache = bool(session.info.pop(REPORT_CACHE_KEEP_KEY, False))
            notification_cache.clear_notification_cache()
            if not keep_report_cache:
                report_cache.clear_report_cache()
            session.info.pop(_QUEUE_HELD_KEY, None)
            with self._condition:
                self._busy = False
                self._now_serving = ticket + 1
                self._condition.notify_all()


_apply_queue = _ApplyQueue()

#: Session-info flag set by a settings save that does not change report money.
REPORT_CACHE_KEEP_KEY = "slipstream.keep_report_cache_on_queue_exit"


def keep_report_cache_on_queue_exit(session: Session) -> None:
    """Keep cached reports when this queued save cannot change their money context."""
    session.info[REPORT_CACHE_KEEP_KEY] = True


@contextmanager
def apply_queue_turn(session: Session) -> Iterator[None]:
    """Take the apply turn before the handler runs (route dependency).

    FastAPI may enter the dependency and run the endpoint on different worker
    threads, so ownership is recorded on the request's Session (the one object
    both share), never on a thread id.
    """
    with _apply_queue.turn(session):
        yield


def _next_stamp(session: Session) -> int:
    """A strictly increasing archive timestamp (票57).

    Several applies can land in the same millisecond (the fake/stub drivers are
    instant). The revision order is the product's "newest first" contract, so
    the timestamp never goes backwards; retention, the active marker and the
    list endpoint all sort on it.
    """
    latest = session.execute(select(func.max(ConfigRevisionORM.created_at_ms))).scalar_one_or_none()
    stamp = now_ms()
    if latest is None:
        return stamp
    return max(stamp, int(latest) + 1)


def trim_revision_artifacts(session: Session, *, keep: int | None = None) -> int:
    """Clear archived configuration content beyond the retention cap (票57).

    Only the newest N rows keep their rendered configuration; older rows keep
    the summary (id/operator/time/reason/status/content hash) and answer
    has_full_content=False, which also blocks rollback and text diff. The
    active revision is never cleared: it is the durable record of what the data
    plane serves, and startup reconciliation / failure recovery re-applies it.
    Returns the number of cleared rows.
    """
    if keep is None:
        keep = int(get_settings_row(session).revision_keep_full or 200)
    limit = max(1, int(keep))
    ids = list(
        session.scalars(
            select(ConfigRevisionORM.id)
            .where(ConfigRevisionORM.artifact != "")
            .order_by(ConfigRevisionORM.created_at_ms.desc(), ConfigRevisionORM.id.desc())
            .offset(limit)
        ).all()
    )
    if not ids:
        return 0
    active = set(
        session.scalars(
            select(ConfigRevisionORM.id).where(
                ConfigRevisionORM.id.in_(ids),
                ConfigRevisionORM.status == RevisionStatus.ACTIVE.value,
            )
        ).all()
    )
    clear = [revision_id for revision_id in ids if revision_id not in active]
    if not clear:
        return 0
    session.execute(
        update(ConfigRevisionORM)
        .where(ConfigRevisionORM.id.in_(clear))
        .values(artifact="")
        .execution_options(synchronize_session=False)
    )
    return len(clear)


def _same_content(adapter: DataPlaneAdapter, left: str, right: str) -> bool:
    """True when two config texts carry the same content (driver state ignored).

    Ticket 57: content equality decides whether a save archives a revision. The
    driver owns what its own state is (AG rewrites `config.session.key` on load),
    so the comparison runs through the driver's optional `normalize_config` method
    and falls back to byte equality for drivers without one.
    """
    return normalize_config(adapter, left) == normalize_config(adapter, right)


class Rollout:
    """Apply, rollback, status and history over one session + injected driver."""

    def __init__(self, session: Session, adapter: DataPlaneAdapter) -> None:
        self._session = session
        self._adapter = adapter

    # ---------------------------------------------------------------- save→apply

    def save_and_apply(
        self,
        principal: str,
        reason: str = "",
        *,
        trigger: TriggerKind = TriggerKind.MANUAL,
        save: Callable[[], object] | None = None,
        deadline_s: float | None = None,
        force: bool = False,
        on_failure: FailurePolicy = "raise",
    ) -> RolloutOutcome:
        """One save: queue, render, write, confirm, then commit (ticket 56).

        ``save`` runs inside the turn and the same transaction as the render;
        HTTP routes pass None because their handler already staged the business
        rows in this session (the queue dependency ran before the handler).
        ``on_failure="keep-booked"`` is for background callers whose business
        rows were committed before the apply (billing reconciliation): the
        failure is recorded and returned instead of raised.

        ``trigger`` defaults to ``manual`` because the default caller is an
        operator save; background auto-adjustments must pass ``auto`` explicitly.

        ``force=True`` only bypasses the unchanged-content short-circuit for a
        non-manual retry: it still runs adapter.apply, confirmation and failure
        recording (used by the usage-pull pending balance-crossing retry).
        """
        with _apply_queue.turn(self._session):
            return self._save_and_apply_locked(
                principal,
                reason,
                trigger=trigger,
                save=save,
                deadline_s=deadline_s,
                force=force,
                on_failure=on_failure,
            )

    def _save_and_apply_locked(
        self,
        principal: str,
        reason: str,
        *,
        trigger: TriggerKind,
        save: Callable[[], object] | None,
        deadline_s: float | None,
        force: bool,
        on_failure: FailurePolicy,
    ) -> RolloutOutcome:
        session = self._session
        saved = self._run_save(save)
        try:
            prepared = self._prepare()
        except AppError as exc:
            session.rollback()
            raise self._as_save_validation_error(exc) from exc
        previous = self._latest_active()
        # 票57: 内容是否变化按驱动自己的归一化口径比较（AG 写回的 session 状态
        # 不是操作人的配置内容）；手动下发例外，它要重新下发做失败重试，但同样
        # 不在内容没变时新增版本（ADR-037 第4条）。
        unchanged = previous is not None and _same_content(
            self._adapter, previous.artifact, prepared.artifact.content
        )
        if unchanged and trigger != TriggerKind.MANUAL and not force:
            # 排队后渲染结果与当前生效版本内容一致：不重复下发，也不留新版本。
            # 这里也跑一次保留上限清理：运营设置改小上限时，内容不变的那次保存
            # 就是最早能生效的时机（票57）。
            trim_revision_artifacts(session)
            session.commit()
            return RolloutOutcome(
                revision=previous,
                saved=saved,
                skipped=True,
                confirmed=True,
                detail="内容与当前生效版本一致，未重复下发",
            )
        try:
            self._adapter.materialize_credentials(prepared.credentials, prune=False)
            result = self._adapter.apply(prepared.artifact)
        except Exception as exc:  # noqa: BLE001 - one Chinese failure, no path leak
            session.rollback()
            logger.warning("下发写盘异常（principal=%s）", principal, exc_info=True)
            self._record_failure(
                prepared,
                operator=principal,
                reason=reason,
                trigger=trigger,
                detail=WRITE_FAILED_MESSAGE,
                previous=previous,
            )
            if on_failure == "keep-booked":
                return RolloutOutcome(saved=saved, detail=WRITE_FAILED_MESSAGE)
            raise AppError(
                ErrorCode.APPLY_FAILED,
                WRITE_FAILED_MESSAGE,
                details={
                    "revision": prepared.revision,
                    "trigger": trigger.value,
                    # The driver raised instead of reporting a read-back/rollback
                    # verdict: the candidate may have reached the external gateway.
                    "state_inconsistent": True,
                },
            ) from exc
        if not result.ok:
            session.rollback()
            message = result.message or "基座网关配置下发失败（已自动回滚上一版）"
            if result.rejected:
                # 校验拒绝 = 保存被拒（与 422 同类）：候选没有写进任何文件、旧配置仍在
                # 服务，所以不记失败版本、不把「最近一次下发」改成失败——否则一次
                # 写错表达式就会把配置状态钉在异常，且内容没变时重试下发也不会自愈。
                logger.info("候选配置被网关校验拒绝（principal=%s）：%s", principal, message)
                self._record_rejection(
                    prepared,
                    operator=principal,
                    reason=reason,
                    trigger=trigger,
                    result=result,
                )
                if on_failure == "keep-booked":
                    return RolloutOutcome(saved=saved, detail=message)
                raise AppError(
                    ErrorCode.VALIDATION_ERROR,
                    message,
                    details={
                        "errors": list(result.errors),
                        "validation": result.validation_note,
                        "reason": "save_and_apply",
                    },
                )
            self._record_failure(
                prepared,
                operator=principal,
                reason=reason,
                trigger=trigger,
                detail=message,
                previous=previous,
                result=result,
            )
            if on_failure == "keep-booked":
                return RolloutOutcome(saved=saved, detail=message)
            raise AppError(
                ErrorCode.APPLY_FAILED,
                message,
                details={
                    "revision": prepared.revision,
                    "trigger": trigger.value,
                    "errors": list(result.errors),
                    "validation": result.validation_note,
                    "file_hash": result.file_hash,
                    # ApplyResult.rolled_back is the driver's verdict that the old
                    # config keeps serving. False/unknown must not be shown as a
                    # clean "nothing took effect" failure.
                    "state_inconsistent": not bool(result.rolled_back),
                },
            )
        from l05_service.runtime_status import CONFIRM_DEADLINE_S, wait_for_sync

        sync = wait_for_sync(
            self._adapter,
            admin_base_url=admin_base_url(self._session),
            deadline_s=CONFIRM_DEADLINE_S if deadline_s is None else deadline_s,
            expected=prepared.ir,
        )
        if not sync.ok:
            session.rollback()
            restored, restore_detail = self._restore_previous(previous)
            message = self._unconfirmed_message(sync.detail, previous, restored, restore_detail)
            self._record_failure(
                prepared,
                operator=principal,
                reason=reason,
                trigger=trigger,
                detail=message,
                previous=previous,
                result=result,
            )
            if on_failure == "keep-booked":
                return RolloutOutcome(saved=saved, detail=message)
            raise AppError(
                ErrorCode.APPLY_FAILED,
                message,
                details={
                    "revision": prepared.revision,
                    "trigger": trigger.value,
                    "restored": restored,
                    "waited_ms": sync.waited_ms,
                    "state_inconsistent": not restored,
                },
            )
        if unchanged:
            # 手动重试重新下发了同一份内容：不留新版本，返回当前生效的那一条。
            # 网关已确认在跑 active 那份，之前失败的尝试不再代表当前状态，否则
            # 配置状态会永久钉在「异常」（ADR-037 第 4 条不产生可覆盖它的新版本）。
            self._retire_failed_attempts(detail=sync.detail)
            self._prune_stale_credentials(prepared.credentials)
            if trigger == TriggerKind.MANUAL and previous.trigger == TriggerKind.AUTO.value:
                # An operator save/apply on top of an auto-only active revision
                # is the manual checkpoint that makes the current config
                # rollback-eligible. Once active is manual/rollback, unchanged
                # retries keep returning that row without archiving a duplicate.
                row = self._archive(
                    revision=prepared.revision,
                    artifact=prepared.artifact.content,
                    artifact_hash=result.file_hash or result.applied_hash or prepared.artifact.hash,
                    result=result,
                    operator=principal,
                    reason=reason,
                    trigger=trigger,
                )
                session.commit()
                return RolloutOutcome(
                    revision=row,
                    saved=saved,
                    changed=False,
                    confirmed=sync.confirmed,
                    unavailable=sync.unavailable,
                    detail="内容与当前生效版本一致：已重新下发，并归档为人工版本",
                )
            trim_revision_artifacts(session)
            session.commit()
            return RolloutOutcome(
                revision=previous,
                saved=saved,
                changed=False,
                confirmed=sync.confirmed,
                unavailable=sync.unavailable,
                detail="内容与当前生效版本一致：已重新下发，未新增版本",
            )
        row = self._archive(
            revision=prepared.revision,
            artifact=prepared.artifact.content,
            artifact_hash=result.file_hash or result.applied_hash or prepared.artifact.hash,
            result=result,
            operator=principal,
            reason=reason,
            trigger=trigger,
        )
        self._prune_stale_credentials(prepared.credentials)
        session.commit()
        return RolloutOutcome(
            revision=row,
            saved=saved,
            changed=True,
            confirmed=sync.confirmed,
            unavailable=sync.unavailable,
            detail=sync.detail,
        )

    def _run_save(self, save: Callable[[], object] | None) -> object:
        if save is None:
            return None
        try:
            return save()
        except BaseException:
            self._session.rollback()
            raise

    def _prepare(self) -> PreparedRollout:
        """Render + generic validation + driver validation, without writing files."""
        # Flush the pending business writes first: sessions run with
        # autoflush=False, so without this the render query would still see the
        # pre-save rows and the save could push (and compare) a stale config.
        self._session.flush()
        revision = new_id("rev")
        ir, credentials = rendering.build_render_plan(
            self._session, revision=revision, adapter=self._adapter
        )
        validation = self._adapter.validate(ir)
        if not validation.ok:
            raise AppError(
                ErrorCode.APPLY_FAILED,
                "适配器校验未通过，拒绝下发",
                details={"errors": list(validation.errors)},
            )
        artifact = self._adapter.render(ir)
        return PreparedRollout(
            revision=revision,
            artifact=artifact,
            ir=ir,
            credentials=tuple(credentials),
            validation_note="; ".join(validation.warnings),
        )

    def _as_save_validation_error(self, exc: AppError) -> AppError:
        """Render/validate rejection is a 422 for a save; anything else stays."""
        if exc.code != ErrorCode.APPLY_FAILED:
            return exc
        return AppError(
            ErrorCode.VALIDATION_ERROR,
            exc.message,
            details={**exc.details, "reason": "save_and_apply"},
        )

    def _unconfirmed_message(
        self,
        sync_detail: str,
        previous: ConfigRevisionORM | None,
        restored: bool,
        restore_detail: str,
    ) -> str:
        head = f"基座网关未确认新配置生效（{sync_detail or '等待期间没有收到同步报告'}）"
        if restored and previous is not None:
            return f"{head}；已恢复上一版 {previous.id}，本次保存未生效"
        tail = restore_detail or "没有可恢复的上一版"
        return f"{head}；恢复上一版失败（{tail}）：{INCONSISTENT_CONFIG_MESSAGE}"

    def _restore_previous(self, previous: ConfigRevisionORM | None) -> tuple[bool, str]:
        """Put the previous revision back after an unconfirmed apply."""
        if previous is None:
            return False, "没有已记录的上一版"
        try:
            result = self._adapter.rollback(previous.id)
        except Exception:  # noqa: BLE001 - restore is best effort, reported below
            logger.warning("恢复上一版失败（rollback 抛异常）", exc_info=True)
            result = None
        if result is None or not result.ok:
            try:
                result = self._adapter.apply(make_artifact(previous.artifact, revision=previous.id))
            except Exception as exc:  # noqa: BLE001 - report, never mask the timeout
                logger.warning("恢复上一版失败（re-apply 抛异常）", exc_info=True)
                return False, str(exc)[:200]
        if result.ok:
            return True, ""
        return False, (result.message or "恢复上一版失败")[:200]

    def _record_failure(
        self,
        prepared: PreparedRollout,
        *,
        operator: str,
        reason: str,
        trigger: TriggerKind,
        detail: str,
        previous: ConfigRevisionORM | None,
        result: ApplyResult | None = None,
    ) -> None:
        """Archive a failed revision in an independent transaction (ADR-038).

        The business transaction is already rolled back, so this row must be
        written through its own Session bound to the same engine; a failure to
        record never replaces the caller-visible error.
        """
        try:
            bind = self._session.get_bind()
            with Session(bind=bind, expire_on_commit=False, autoflush=False) as store:
                row = ConfigRevisionORM(
                    id=prepared.revision,
                    artifact=prepared.artifact.content,
                    artifact_hash=(
                        result.file_hash
                        if result is not None and result.file_hash
                        else prepared.artifact.hash
                    ),
                    adapter_id=self._adapter.describe().adapter_id,
                    operator=operator,
                    reason=reason,
                    trigger=trigger.value,
                    status=RevisionStatus.FAILED.value,
                    previous_revision_id=previous.id if previous is not None else None,
                    error_detail=detail,
                    validation_note=(
                        result.validation_note if result is not None else prepared.validation_note
                    ),
                    created_at_ms=_next_stamp(store),
                )
                REVISION_REPO.add(store, row)
                store.flush()
                trim_revision_artifacts(store)
                store.commit()
        except Exception:  # noqa: BLE001 - keep the original failure visible
            logger.exception("记录失败的下发版本时出错（不影响本次错误响应）")

    def _record_rejection(
        self,
        prepared: PreparedRollout,
        *,
        operator: str,
        reason: str,
        trigger: TriggerKind,
        result: ApplyResult,
    ) -> None:
        """Leave an audit trail for a candidate the gateway validation refused.

        The candidate never reached any file and produced no revision, so this
        row is the only record of who tried to save what (票 129). Written
        through its own Session like _record_failure: the business transaction
        is already rolled back, and a failure here never replaces the 422.
        """
        try:
            detail = {
                "revision": prepared.revision,
                "trigger": trigger.value,
                "reason": reason,
                "errors": list(result.errors),
                "validation": result.validation_note,
            }
            bind = self._session.get_bind()
            with Session(bind=bind, expire_on_commit=False, autoflush=False) as store:
                audit.write_audit(
                    store,
                    actor=operator,
                    action="config_rejected",
                    entity_type="config",
                    entity_id=prepared.revision,
                    detail_json=json.dumps(detail, ensure_ascii=False),
                )
                store.commit()
        except Exception:  # noqa: BLE001 - 审计写失败不影响本次 422
            logger.exception("记录被拒配置的审计时出错（不影响本次错误响应）")

    # ------------------------------------------------------------------ primitive

    def apply(
        self,
        principal: str,
        reason: str = "",
        *,
        trigger: TriggerKind = TriggerKind.MANUAL,
        on_failure: FailurePolicy = "raise",
    ) -> ConfigRevisionORM | None:
        """Render the full desired state and archive one revision.

        on_failure="raise" (default): archive a failed row, then raise APPLY_FAILED.
        on_failure="keep-booked": a driver/validation failure is archived (when the
        flow reached the archive step) and returned instead of raised; a failure
        before archiving returns None. Callers that committed business rows before
        the rollout (top-ups) can therefore leave them booked without a bare except.
        """
        try:
            prepared = self._prepare()
            # Ticket 03: the adapter materializes its own credential files (write
            # phase only) so the candidate config's key references resolve when the
            # apply gate reads them; the whitelist cleanup runs after the apply
            # actually succeeded, never on a failed one.
            self._adapter.materialize_credentials(prepared.credentials, prune=False)
            result = self._adapter.apply(prepared.artifact)
        except AppError as exc:
            if on_failure == "raise":
                raise
            logger.warning(
                "config apply failed before archiving (principal=%s): %s", principal, exc.message
            )
            return None
        if result.rejected:
            # 校验拒绝 = 保存被拒（见 save_and_apply 同一分支）：没写任何文件，
            # 不归档版本，也不把「最近一次下发」改成失败。
            message = result.message or "配置未通过网关校验，未写入任何文件"
            logger.info("候选配置被网关校验拒绝（principal=%s）：%s", principal, message)
            # 被拒 = 这次什么都没写：先结束调用方的事务，独立事务才能落审计（SQLite
            # 内存库共用一个连接，开着读事务时另一条连接写入会报 database is locked）。
            self._session.rollback()
            self._record_rejection(
                prepared,
                operator=principal,
                reason=reason,
                trigger=trigger,
                result=result,
            )
            if on_failure == "keep-booked":
                return None
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                message,
                details={
                    "errors": list(result.errors),
                    "validation": result.validation_note,
                    "reason": "apply",
                },
            )
        previous = self._latest_active()
        unchanged = (
            previous is not None
            and result.ok
            and _same_content(self._adapter, previous.artifact, prepared.artifact.content)
        )
        if unchanged:
            # 票57: 内容没变就重新下发，不新增版本（ADR-037 第4条）。
            self._prune_stale_credentials(prepared.credentials)
            trim_revision_artifacts(self._session)
            return previous
        row = self._archive(
            revision=prepared.revision,
            artifact=prepared.artifact.content,
            artifact_hash=result.file_hash or result.applied_hash or prepared.artifact.hash,
            result=result,
            operator=principal,
            reason=reason,
            trigger=trigger,
        )
        if result.ok:
            self._prune_stale_credentials(prepared.credentials)
            return row
        if on_failure == "raise":
            raise AppError(
                ErrorCode.APPLY_FAILED,
                result.message or "基座网关配置下发失败（已自动回滚上一版）",
                details={
                    "revision": prepared.revision,
                    "errors": list(result.errors),
                    "validation": result.validation_note,
                    "file_hash": result.file_hash,
                },
            )
        return row

    def _prune_stale_credentials(self, credentials) -> None:
        """Ticket 16/03: drop managed credential files the applied config no longer uses.

        Best effort by contract: a cleanup failure must never turn a successful
        apply into a failed one. The prune-only pass deletes managed files
        outside this render's whitelist WITHOUT rewriting the whitelist files --
        the write phase already materialized their exact bytes (W6 review P2-1);
        the plan (stale list) is logged by the adapter and failures as warnings,
        so the operator can audit the managed directory.
        """
        try:
            audit = self._adapter.materialize_credentials(credentials, prune_only=True)
        except Exception:  # pragma: no cover - prune is best-effort
            logger.warning(
                "key 文件清理失败，本次配置已生效但受管 keys/ 目录可能残留陈旧文件",
                exc_info=True,
            )
            return
        if audit.failed:
            logger.warning(
                "key 文件清理部分失败：%d 个文件保留请人工处理：%s",
                len(audit.failed),
                ", ".join(audit.failed),
            )

    def rollback(self, revision_id: str, principal: str) -> ConfigRevisionORM:
        """Roll the data plane back to an archived revision and re-archive it.

        A09: the entire rollback runs inside the process-wide apply queue, so it
        cannot interleave with saves/automatic applies from another session or
        thread. The turn is re-entrant for the same session when a route-level
        ``apply_queue_turn`` dependency already holds it.

        A04: archived routing and non-auth policy intent are kept, but the
        client-auth section is rebound from the current database (current
        api_key policy + currently entitled keys). The rebound artifact, never
        the archived old apiKeys or adapter history replay, is what is applied,
        hashed and archived. Unsupported/malformed archived auth fails closed.

        Ticket 57: the key files that revision needs may have been pruned by a
        later apply, so they are re-materialized from the database first; a
        failure is archived in an independent transaction while the previous
        configuration keeps serving.
        """
        with _apply_queue.turn(self._session):
            return self._rollback_locked(revision_id, principal)

    def _rollback_locked(self, revision_id: str, principal: str) -> ConfigRevisionORM:
        target = self._session.get(ConfigRevisionORM, revision_id)
        if target is None:
            raise AppError(ErrorCode.NOT_FOUND, f"配置版本不存在：{revision_id}")
        if not target.has_full_content:
            # 票57: 超出保留上限的版本只剩摘要（编号/操作人/时间/原因/结果/哈希），
            # 没有可重新下发的配置内容，不能作为回滚目标。
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                "该配置版本只保留了摘要（完整内容已按保留上限清理），不能回滚",
                details={"revision": revision_id},
            )
        if target.trigger == TriggerKind.AUTO:
            # ADR-037 第 5 条：自动调整的版本不作为回滚目标（票61 只是在前端列表
            # 默认收起；服务端这里是最终防线）。判断在取锁与写任何东西之前。
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                "自动调整的版本不作为回滚目标；如需回到那一刻的配置，请选择相邻的人工下发版本",
                details={"revision": revision_id},
            )
        previous = self._latest_active()
        target_artifact = make_artifact(target.artifact, revision=target.id)
        # 1) Refill the credential files this revision needs (ticket 57): the
        #    prune pass after a later apply may have deleted them; the driver's
        #    --validate-only then rejects the candidate without touching the
        #    serving config. Materialize the write phase only (never prune here:
        #    the rollback config may legitimately use keys a fresh render would
        #    drop).
        try:
            self._adapter.materialize_credentials(
                rendering.stored_credential_files(self._session), prune=False
            )
        except AppError as exc:
            logger.warning("回滚前补齐密钥文件失败：%s", exc.message)
            self._record_rollback_failure(
                target,
                revision_id=revision_id,
                principal=principal,
                detail=f"回滚下发失败：{exc.message}",
                previous=previous,
            )
            raise AppError(
                ErrorCode.APPLY_FAILED,
                "回滚下发失败：基座网关继续服务原配置",
                details={"message": exc.message, "revision": revision_id},
            ) from exc
        except Exception as exc:  # noqa: BLE001 - one Chinese failure, no path leak
            logger.warning("回滚前补齐密钥文件失败", exc_info=True)
            detail = "回滚下发失败：补齐密钥文件失败（基座网关继续服务原配置）"
            self._record_rollback_failure(
                target,
                revision_id=revision_id,
                principal=principal,
                detail=detail,
                previous=previous,
            )
            raise AppError(
                ErrorCode.APPLY_FAILED,
                "回滚下发失败：基座网关继续服务原配置",
                details={"revision": revision_id},
            ) from exc
        # A04: archived routing/non-auth policy intent stays, but client auth is
        # always re-derived from the current DB. Never adapter.rollback(target.id):
        # driver history would replay the old apiKeys/keyHashes verbatim.
        rebind_failure = "回滚下发失败：无法按当前客户端权益重绑定归档配置的客户端认证"
        try:
            policy, api_keys = rendering.current_client_auth(self._session)
            rebinder = getattr(self._adapter, "rebind_client_auth", None)
            if not callable(rebinder):
                raise ValueError("当前数据面驱动不支持客户端认证重绑定端口")
            repaired = rebinder(target_artifact, policy=policy, api_keys=api_keys)
            if not isinstance(getattr(repaired, "content", None), str):
                raise ValueError("数据面驱动返回了无效的客户端认证重绑定配置")
            # Ticket 02: archived artifacts rendered before the retirement may
            # still carry a top-level `mcp:` section. It must never be replayed
            # to the gateway or written into the new active revision.
            scrubbed_content = strip_top_level_section(repaired.content, "mcp")
            if scrubbed_content != repaired.content:
                logger.warning(
                    "回滚 %s：已丢弃归档中已退场的 MCP 配置段，不重新下发旧裸定义",
                    revision_id,
                )
            repaired = make_artifact(scrubbed_content, revision=target.id)
        except Exception as exc:  # noqa: BLE001 - fail closed, old config keeps serving
            reason = str(exc).strip() or type(exc).__name__
            logger.warning("回滚前重绑定客户端认证失败：%s", reason, exc_info=True)
            detail = f"{rebind_failure}（{reason}）"
            self._record_rollback_failure(
                target,
                revision_id=revision_id,
                principal=principal,
                detail=detail,
                previous=previous,
            )
            raise AppError(
                ErrorCode.APPLY_FAILED,
                rebind_failure,
                details={"message": reason, "revision": revision_id},
            ) from exc
        if repaired.content != target.artifact:
            logger.warning(
                "回滚 %s：已丢弃归档中的旧客户端认证段，按当前数据库策略与有效权益重新派生",
                revision_id,
            )
        unchanged = previous is not None and _same_content(
            self._adapter, repaired.content, previous.artifact
        )
        # Apply the rebound artifact through the normal atomic validate/write path.
        try:
            result = self._adapter.apply(repaired)
        except Exception as exc:  # noqa: BLE001 - the previous config keeps serving
            logger.warning("回滚下发异常（principal=%s）", principal, exc_info=True)
            detail = "回滚下发失败：基座网关继续服务原配置"
            self._record_rollback_failure(
                target,
                revision_id=revision_id,
                principal=principal,
                detail=detail,
                previous=previous,
                artifact=repaired.content,
                artifact_hash=repaired.hash,
            )
            raise AppError(
                ErrorCode.APPLY_FAILED,
                detail,
                details={"revision": revision_id, "trigger": TriggerKind.ROLLBACK.value},
            ) from exc
        if not result.ok:
            message = result.message or "基座网关拒绝目标版本"
            self._record_rollback_failure(
                target,
                revision_id=revision_id,
                principal=principal,
                detail=f"回滚下发失败：基座网关继续服务原配置（{message}）",
                previous=previous,
                result=result,
                artifact=repaired.content,
                artifact_hash=repaired.hash,
            )
            raise AppError(
                ErrorCode.APPLY_FAILED,
                "回滚下发失败：基座网关继续服务原配置",
                details={"message": message, "errors": list(result.errors)},
            )
        # 2) Wait for the gateway to confirm the rollback (ticket 57): the write
        #    is already read-back confirmed by the driver; this waits until the
        #    gateway reports synchronized again (an admin API that is off counts
        #    as written, ADR-038). The archived text cannot be compared with the
        #    effective config here: that check needs the IR the text was rendered
        #    from, and the driver has no YAML parser for the reverse direction.
        from l05_service.runtime_status import CONFIRM_DEADLINE_S, wait_for_sync

        sync = wait_for_sync(
            self._adapter,
            admin_base_url=admin_base_url(self._session),
            deadline_s=CONFIRM_DEADLINE_S,
        )
        if not sync.ok:
            restored, restore_detail = self._restore_previous(previous)
            head = (
                "回滚下发失败：基座网关未确认目标版本生效"
                f"（{sync.detail or '等待期间没有收到同步报告'}）"
            )
            if previous is not None and restored:
                detail = f"{head}；已恢复原配置 {previous.id}"
            else:
                detail = (
                    f"{head}；恢复原配置失败（{restore_detail or '没有可恢复的版本'}）："
                    f"{INCONSISTENT_CONFIG_MESSAGE}"
                )
            self._record_rollback_failure(
                target,
                revision_id=revision_id,
                principal=principal,
                detail=detail,
                previous=previous,
                result=result,
                artifact=repaired.content,
                artifact_hash=repaired.hash,
            )
            raise AppError(
                ErrorCode.APPLY_FAILED,
                "回滚下发失败：基座网关继续服务原配置",
                details={
                    "revision": revision_id,
                    "restored": restored,
                    "waited_ms": sync.waited_ms,
                },
            )
        if unchanged and previous is not None:
            # 重绑定后的目标内容与当前生效版本一致：重新下发但不新增版本。
            trim_revision_artifacts(self._session)
            return previous
        return self._archive(
            revision=new_id("rev"),
            artifact=repaired.content,
            artifact_hash=result.file_hash or result.applied_hash or repaired.hash,
            result=result,
            operator=principal,
            reason=f"rollback to {revision_id}",
            trigger=TriggerKind.ROLLBACK,
        )

    def _record_rollback_failure(
        self,
        target: ConfigRevisionORM,
        *,
        revision_id: str,
        principal: str,
        detail: str,
        previous: ConfigRevisionORM | None,
        result: ApplyResult | None = None,
        artifact: str | None = None,
        artifact_hash: str | None = None,
    ) -> None:
        """Archive a failed rollback in an independent transaction (票57).

        The route-level session is about to surface an error, so a row written
        in that session would be rolled back with it. The data plane keeps
        serving the previous configuration either way (ADR-037 第8条).
        """
        target_artifact = artifact if artifact is not None else target.artifact
        target_hash = artifact_hash or target.artifact_hash
        previous_id = previous.id if previous is not None else None
        # Release any read/write transaction this session opened before touching
        # the independent audit session (SQLite would otherwise self-deadlock on
        # a fresh settings-row read during current_client_auth).
        self._session.rollback()
        try:
            bind = self._session.get_bind()
            with Session(bind=bind, expire_on_commit=False, autoflush=False) as store:
                row = ConfigRevisionORM(
                    id=new_id("rev"),
                    artifact=target_artifact,
                    artifact_hash=(
                        result.file_hash if result is not None and result.file_hash else target_hash
                    ),
                    adapter_id=self._adapter.describe().adapter_id,
                    operator=principal,
                    reason=f"rollback to {revision_id}",
                    trigger=TriggerKind.ROLLBACK.value,
                    status=RevisionStatus.FAILED.value,
                    previous_revision_id=previous_id,
                    error_detail=detail,
                    validation_note=result.validation_note if result is not None else "",
                    created_at_ms=_next_stamp(store),
                )
                REVISION_REPO.add(store, row)
                store.flush()
                trim_revision_artifacts(store)
                store.commit()
        except Exception:  # noqa: BLE001 - keep the original failure visible
            logger.exception("记录失败的回滚版本时出错（不影响本次错误响应）")

    def status(self) -> RolloutStatus:
        """What the data plane serves now and which archived row explains it."""
        return RolloutStatus(
            data_plane=self._adapter.status(), active_revision=self._latest_active()
        )

    def history(self, limit: int = 20) -> list[ConfigRevisionORM]:
        """Newest archived revisions first (limit is caller-bounded)."""
        return list(
            self._session.scalars(
                select(ConfigRevisionORM)
                .order_by(ConfigRevisionORM.created_at_ms.desc())
                .limit(limit)
            ).all()
        )

    def _archive(
        self,
        *,
        revision: str,
        artifact: str,
        artifact_hash: str,
        result: ApplyResult,
        operator: str,
        reason: str,
        trigger: TriggerKind = TriggerKind.MANUAL,
    ) -> ConfigRevisionORM:
        """Insert the revision row; a successful apply also supersedes the old actives."""
        previous_rows = self._active_rows()
        row = ConfigRevisionORM(
            id=revision,
            artifact=artifact,
            artifact_hash=artifact_hash,
            adapter_id=self._adapter.describe().adapter_id,
            operator=operator,
            reason=reason,
            trigger=trigger.value,
            status=(RevisionStatus.ACTIVE if result.ok else RevisionStatus.FAILED).value,
            previous_revision_id=previous_rows[0].id if previous_rows else None,
            error_detail="" if result.ok else result.message,
            validation_note=result.validation_note,
            created_at_ms=_next_stamp(self._session),
        )
        REVISION_REPO.add(self._session, row)
        if result.ok:
            for old in previous_rows:
                old.status = RevisionStatus.SUPERSEDED.value
        self._session.flush()
        trim_revision_artifacts(self._session)
        return row

    def _retire_failed_attempts(self, *, detail: str) -> None:
        """Retire failed rows above the live revision after a confirmed re-apply（ADR-062）.

        只在「重新下发同一份内容且网关确认同步」之后调用：此刻网关跑的就是
        active 那一版，失败尝试只该留在历史里，不该再参与「最近一次下发是否
        已确认」的判定。
        """
        active = self._latest_active()
        floor = active.created_at_ms if active is not None else 0
        rows = self._session.scalars(
            select(ConfigRevisionORM).where(
                ConfigRevisionORM.status == RevisionStatus.FAILED.value,
                ConfigRevisionORM.created_at_ms >= floor,
            )
        ).all()
        for row in rows:
            row.status = RevisionStatus.SUPERSEDED.value
            note = (row.validation_note or "").strip()
            cleared = f"重试后已确认同一份内容（{detail}）"
            row.validation_note = f"{note} · {cleared}" if note else cleared

    def _latest_active(self) -> ConfigRevisionORM | None:
        rows = self._active_rows()
        return rows[0] if rows else None

    def _active_rows(self) -> list[ConfigRevisionORM]:
        return list(
            self._session.scalars(
                select(ConfigRevisionORM)
                .where(ConfigRevisionORM.status == RevisionStatus.ACTIVE.value)
                .order_by(ConfigRevisionORM.created_at_ms.desc())
            ).all()
        )


def save_and_apply(
    session: Session,
    adapter: DataPlaneAdapter,
    principal: str,
    reason: str = "",
    *,
    trigger: TriggerKind = TriggerKind.MANUAL,
    save: Callable[[], object] | None = None,
    deadline_s: float | None = None,
    force: bool = False,
    on_failure: FailurePolicy = "raise",
) -> RolloutOutcome:
    """Module-level form of Rollout.save_and_apply (one import for every route)."""
    return Rollout(session, adapter).save_and_apply(
        principal,
        reason,
        trigger=trigger,
        save=save,
        deadline_s=deadline_s,
        force=force,
        on_failure=on_failure,
    )
