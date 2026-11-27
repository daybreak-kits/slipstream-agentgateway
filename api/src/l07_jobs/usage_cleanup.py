"""Periodic pass that drains the deleted-model usage cleanup queue.

W6 ticket 70: the delete requests only remove configuration rows and queue the
scope (l05_service.usage_cleanup); this job is what actually removes the usage
history, a few thousand events per transaction. Its interval is deliberately
short - a delete should visibly clean up within about a minute - while the
per-pass batch keeps a huge scope from holding the database for long.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from sqlalchemy.orm import sessionmaker

from l05_service.usage_cleanup import (
    DEFAULT_BATCH_SIZE,
    DEFAULT_MAX_BATCHES,
    cleanup_pending,
)

#: A minute is the shortest cadence the runner supports without busy waiting and
#: matches the ~60 s usage-log feedback loop the console already promises.
USAGE_CLEANUP_INTERVAL_S = 60.0

__all__ = ["USAGE_CLEANUP_INTERVAL_S", "make_usage_cleanup_job"]


def make_usage_cleanup_job(
    session_factory: sessionmaker,
    *,
    batch_size: int = DEFAULT_BATCH_SIZE,
    max_batches: int = DEFAULT_MAX_BATCHES,
) -> Callable[[], Awaitable[dict[str, int]]]:
    """Coroutine factory registered with the JobRunner."""

    async def _job() -> dict[str, int]:
        return cleanup_pending(session_factory, batch_size=batch_size, max_batches=max_batches)

    return _job
