"""Re-render the data plane when a cooldown window just expired (ADR-002)."""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from sqlalchemy.orm import Session, sessionmaker

from l01_core.timeutil import now_ms
from l04_repo.orm import AvailabilityRuleORM
from l05_service.availability import rules_changed_since
from l05_service.rollout import TriggerKind, save_and_apply
from l06_api.adapter_factory import get_adapter


def expired_since(session: Session, since_ms: int) -> list[AvailabilityRuleORM]:
    """Cooldown rules whose active state changed in (since_ms, now].

    Broader than once-expiry: a recurring daily/weekly/monthly window opening or
    closing is also a configuration change the data plane must re-render for.
    """
    return rules_changed_since(session, since_ms, now_ms())


def rerender_if_cooldowns_expired(
    session: Session, *, since_ms: int, operator: str = "job"
) -> str | None:
    """Apply a fresh revision when cooldowns expired in the window; else None."""
    if expired_since(session, since_ms):
        # Live render: the evaluator sees the just-expired window, so the
        # queue/confirmation path of ticket 56 applies to this automatic push.
        outcome = save_and_apply(
            session,
            get_adapter(),
            operator,
            reason="cooldown-expiry",
            trigger=TriggerKind.AUTO,
        )
        return outcome.revision.id if outcome.revision is not None else None
    return None


async def rerender_job(session_factory: sessionmaker, poll_seconds: float) -> str | None:
    """Runner-facing wrapper: tracks the last check in-process (v1, no persistence)."""
    current = now_ms()
    with session_factory() as session:
        revision = rerender_if_cooldowns_expired(
            session, since_ms=current - int(poll_seconds * 1000) - 1
        )
        session.commit()
        return revision


def make_rerender_job(
    session_factory: sessionmaker, poll_seconds: float
) -> Callable[[], Awaitable[str | None]]:
    async def _job() -> str | None:
        return await rerender_job(session_factory, poll_seconds)

    return _job
