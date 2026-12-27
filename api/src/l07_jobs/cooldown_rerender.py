"""Reconcile the data plane with the effective availability state (R22/ADR-002).

The old job only asked which rules changed inside the last poll interval. An
expiry or a recurring-window opening that happened while the process was down
produces the same state at both ends of that tiny lookback, so the gateway kept
serving a stale artifact. This module instead persists a signature of the
render-relevant availability state after a confirmed/no-op apply and compares
the current signature on every scan. Startup without a baseline reconciles the
desired render against the active artifact through normal save_and_apply(AUTO)
semantics (unchanged content is a no-op, never a fresh auto revision).

Only the cooldown job's own jobs.state_json row is used. Unconfirmed/failed
attempts never advance ``last_applied_signature``; an unconfirmed attempt leaves
``pending_signature`` so the next scan retries with force=True even if the
active artifact already equals the desired content (the same rule as A15's
persisted pending balance crossings).
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable

from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from l01_core.timeutil import now_ms
from l03_adapters.spi import DataPlaneAdapter
from l04_repo.orm import AvailabilityRuleORM, ConfigRevisionORM
from l04_repo.repository import JOB_COOLDOWN_RERENDER, job_state, put_job_state
from l05_service.availability import effective_availability_signature, rules_changed_since
from l05_service.rollout import TriggerKind, save_and_apply
from l06_api.adapter_factory import get_adapter

logger = logging.getLogger(__name__)

#: Keys owned by this job in jobs.state_json (JOB_COOLDOWN_RERENDER only).
SIGNATURE_KEY = "last_applied_signature"
PENDING_SIGNATURE_KEY = "pending_signature"
RECONCILED_AT_KEY = "last_reconciled_at_ms"
ATTEMPTED_AT_KEY = "last_attempt_at_ms"
REVISION_KEY = "last_reconciled_revision_id"
OUTCOME_KEY = "last_reconcile_outcome"


def expired_since(session: Session, since_ms: int) -> list[AvailabilityRuleORM]:
    """Legacy adjacent-interval probe retained for callers/tests, not the job."""
    return rules_changed_since(session, since_ms, now_ms())


def _latest_active(session: Session) -> ConfigRevisionORM | None:
    return session.scalars(
        select(ConfigRevisionORM)
        .where(ConfigRevisionORM.status == "active")
        .order_by(ConfigRevisionORM.created_at_ms.desc())
        .limit(1)
    ).first()


def _has_any_rule(session: Session) -> bool:
    return session.scalars(select(AvailabilityRuleORM.id).limit(1)).first() is not None


def _stored_string(state: dict, key: str) -> str | None:
    value = state.get(key)
    return value if isinstance(value, str) and value else None


def _store_confirmed(
    session: Session,
    *,
    signature: str,
    moment: int,
    revision_id: str | None,
    outcome: str,
) -> None:
    # save_and_apply commits/rolls back its own transaction; re-read after it.
    state = job_state(session, JOB_COOLDOWN_RERENDER)
    state[SIGNATURE_KEY] = signature
    state[RECONCILED_AT_KEY] = moment
    state[REVISION_KEY] = revision_id or ""
    state[OUTCOME_KEY] = outcome
    state.pop(PENDING_SIGNATURE_KEY, None)
    state.pop(ATTEMPTED_AT_KEY, None)
    put_job_state(session, JOB_COOLDOWN_RERENDER, state, stamp=moment)
    session.flush()


def _store_unconfirmed(session: Session, *, signature: str, moment: int) -> None:
    state = job_state(session, JOB_COOLDOWN_RERENDER)
    # Keep SIGNATURE_KEY exactly as it was (possibly absent): the applied
    # watermark only moves on a confirmed apply or a genuine AUTO no-op.
    state[PENDING_SIGNATURE_KEY] = signature
    state[ATTEMPTED_AT_KEY] = moment
    put_job_state(session, JOB_COOLDOWN_RERENDER, state, stamp=moment)
    session.flush()


def rerender_if_cooldowns_expired(
    session: Session,
    *,
    since_ms: int | None = None,
    operator: str = "job",
    at_ms: int | None = None,
    adapter: DataPlaneAdapter | None = None,
) -> str | None:
    """Reconcile effective availability with the last confirmed state (R22).

    ``since_ms`` is accepted only for backwards compatibility with the old
    adjacent-interval API and is intentionally ignored: two equal endpoint
    samples cannot tell whether a rule expired or a window opened in between.
    ``at_ms`` is the evaluation instant (defaults to now); the persistent
    signature is per job row and advances only after confirmation or an AUTO
    no-op. Returns the new confirmed revision id only when a reconcile actually
    changed the applied configuration; no-op/unchanged passes return None.
    """
    del since_ms
    moment = int(at_ms if at_ms is not None else now_ms())
    driver = adapter if adapter is not None else get_adapter()
    signature = effective_availability_signature(session, moment)
    state = job_state(session, JOB_COOLDOWN_RERENDER)
    baseline = _stored_string(state, SIGNATURE_KEY)
    pending = _stored_string(state, PENDING_SIGNATURE_KEY)

    if baseline is not None and baseline == signature:
        active = _latest_active(session)
        recorded_revision = _stored_string(state, REVISION_KEY)
        # A signature is only a claim about the artifact this job last saw.
        # Operator saves / rollbacks can replace active without touching the
        # job row; even if the effective signature later returns to the old
        # baseline (e.g. an operator set an active cooldown, the process stopped
        # before the next scan, and it expired while down), active must still be
        # compared with the desired render through AUTO. Identical content is a
        # harmless no-op that refreshes the recorded revision id.
        active_changed = active is not None and active.id != recorded_revision
        if not active_changed:
            if pending is not None:
                # The desired effective state returned to the already-applied
                # one before a pending retry ran. No apply is needed; it is a
                # no-op success that clears the retry marker only.
                state.pop(PENDING_SIGNATURE_KEY, None)
                state.pop(ATTEMPTED_AT_KEY, None)
                put_job_state(session, JOB_COOLDOWN_RERENDER, state, stamp=moment)
                session.flush()
            return None

    if baseline is None and pending is None:
        # First start after upgrade/fresh database with no durable baseline.
        # Reconcile via AUTO: identical content is a real no-op (no auto revision
        # and active stays as-is), stale content is re-rendered. Only a truly
        # empty control plane (no active revision and no rules at all) is
        # recorded as a quiet baseline instead of creating an initial artifact.
        if _latest_active(session) is None and not _has_any_rule(session):
            _store_confirmed(
                session,
                signature=signature,
                moment=moment,
                revision_id=None,
                outcome="noop-bootstrap",
            )
            return None

    # force=True only for persisted unconfirmed work: AUTO's unchanged-content
    # skip would otherwise swallow a retry when an earlier write already updated
    # the active artifact but confirmation was unavailable. Normal boundary
    # changes use plain AUTO so an operator save that already applied the same
    # content becomes a harmless no-op and still advances the baseline.
    outcome = save_and_apply(
        session,
        driver,
        operator,
        reason="cooldown-expiry",
        trigger=TriggerKind.AUTO,
        force=pending is not None,
    )
    if outcome.skipped or (outcome.confirmed and not outcome.unavailable):
        revision_id = outcome.revision.id if outcome.revision is not None else None
        noop = bool(outcome.skipped) or not outcome.changed
        _store_confirmed(
            session,
            signature=signature,
            moment=moment,
            revision_id=revision_id,
            outcome="noop" if noop else "applied",
        )
        return None if noop else revision_id
    _store_unconfirmed(session, signature=signature, moment=moment)
    logger.warning(
        "冷却/周期窗口重渲染尚未确认，保留待下轮重试：%s",
        outcome.detail,
    )
    return None


async def rerender_job(session_factory: sessionmaker, poll_seconds: float) -> str | None:
    """Runner-facing entry: one durable signature reconciliation pass."""
    del poll_seconds  # accepted for wiring/back-compat; identity is state-based
    with session_factory() as session:
        revision = rerender_if_cooldowns_expired(session, operator="job")
        session.commit()
        return revision


def make_rerender_job(
    session_factory: sessionmaker, poll_seconds: float
) -> Callable[[], Awaitable[str | None]]:
    async def _job() -> str | None:
        return await rerender_job(session_factory, poll_seconds)

    return _job
