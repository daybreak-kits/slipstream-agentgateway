"""Background cleanup of usage history for deleted configuration rows.

W6 ticket 70 / ADR-033: deleting an upstream model (or a public model, or a
whole upstream) also removes its usage history - the events, their raw
attachments and the attempts of the same chain. The W6 baseline measured that
the database cascade for a model holding ~100k events takes ~10 s on SQLite
(FTS5 index included), far past the 2 s budget, so the delete request now only
removes the configuration rows and records the scope here.

The pending scopes live on the usage_cleanup row of the jobs table
(state_json), so a restart resumes them instead of losing the intent. Each
pass deletes a bounded number of events per scope, in its own transaction:

* the events themselves and their payload rows, deleted explicitly in the same
  batch (the usage_event_payloads cascade stays in the schema, but a delete
  must not depend on the foreign-key pragma of the connection),
* the attempts of the same chain, matched by correlation_key (ADR-033 §2:
  no foreign key, the key is the binding),
* never ledger_entries - the ledger keeps the money trail; its ref_id is a
  plain reference, not a row of the deleted table.

Runs are idempotent: a scope is re-derived from its column and value, so
repeating a pass after a crash simply continues where it stopped, and a scope
is dropped from the queue only after a count proves no matching event is left.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.orm import InstrumentedAttribute, Session, sessionmaker

from l01_core.timeutil import now_ms
from l04_repo.orm import GatewayUsageEventORM, RequestAttemptORM, UsageEventPayloadORM
from l04_repo.repository import JOB_USAGE_CLEANUP, get_job, job_state, put_job_state
from l05_service import report_cache

#: Which event column a scope selects. Both are logical references since
#: migration 0003, so nothing cascades when the configuration row disappears.
SCOPE_COLUMNS: dict[str, InstrumentedAttribute[str | None]] = {
    "upstream_model_id": GatewayUsageEventORM.upstream_model_id,
    "public_model_id": GatewayUsageEventORM.public_model_id,
}

#: Events deleted per transaction. Small enough that one pass never blocks the
#: database for long, large enough that 100k rows take a few passes.
DEFAULT_BATCH_SIZE = 5_000

#: Passes per scope inside one job tick (the runner re-schedules the job, so a
#: huge scope simply takes several ticks instead of one long transaction).
DEFAULT_MAX_BATCHES = 40

#: state_json key holding the queue.
PENDING_KEY = "pending"

__all__ = [
    "DEFAULT_BATCH_SIZE",
    "DEFAULT_MAX_BATCHES",
    "PENDING_KEY",
    "SCOPE_COLUMNS",
    "cleanup_pending",
    "pending_scopes",
    "queue_event_cleanup",
    "queue_many",
]


def _scope_column(column: str) -> InstrumentedAttribute[str | None]:
    try:
        return SCOPE_COLUMNS[column]
    except KeyError:  # pragma: no cover - programming error, not user input
        raise ValueError("不支持的清理范围：" + column) from None


def _scopes(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    return [entry for entry in raw if isinstance(entry, dict)]


def pending_scopes(session: Session) -> list[dict[str, Any]]:
    """The queued scopes, oldest first; empty when nothing is pending."""
    return _scopes(job_state(session, JOB_USAGE_CLEANUP).get(PENDING_KEY))


def queue_event_cleanup(
    session: Session,
    *,
    column: str,
    value: str,
    label: str = "",
    cap_ms: int | None = None,
) -> bool:
    """Record that events selected by column == value must be cleaned up.

    Returns True when a new scope was queued, False when the same scope was
    already pending (the delete request is retried). The caller keeps its
    transaction: the scope and the configuration delete commit together or not
    at all.
    """
    _scope_column(column)
    if not value:
        return False
    state = job_state(session, JOB_USAGE_CLEANUP)
    pending = _scopes(state.get(PENDING_KEY))
    if any(entry.get("column") == column and entry.get("value") == value for entry in pending):
        return False
    cap = int(cap_ms if cap_ms is not None else now_ms())
    pending.append(
        {
            "column": column,
            "value": value,
            "label": label or value,
            "cap_ms": cap,
            "queued_at_ms": now_ms(),
        }
    )
    state[PENDING_KEY] = pending
    put_job_state(session, JOB_USAGE_CLEANUP, state)
    return True


def _remaining(session: Session, column: str, value: str, cap_ms: int) -> int:
    attr = _scope_column(column)
    return int(
        session.scalar(
            select(func.count())
            .select_from(GatewayUsageEventORM)
            .where(attr == value, GatewayUsageEventORM.started_at_ms <= cap_ms)
        )
        or 0
    )


def _delete_batch(
    session: Session, column: str, value: str, cap_ms: int, batch_size: int
) -> tuple[int, int]:
    """Delete one batch of events; returns (events, attempts) removed."""
    attr = _scope_column(column)
    ids = list(
        session.scalars(
            select(GatewayUsageEventORM.event_id)
            .where(attr == value, GatewayUsageEventORM.started_at_ms <= cap_ms)
            .limit(batch_size)
        ).all()
    )
    if not ids:
        return 0, 0
    keys = [
        key
        for key in session.scalars(
            select(GatewayUsageEventORM.correlation_key).where(
                GatewayUsageEventORM.event_id.in_(ids)
            )
        ).all()
        if key
    ]
    attempts = 0
    if keys:
        attempts = _rowcount(
            session.execute(
                delete(RequestAttemptORM).where(RequestAttemptORM.correlation_key.in_(keys))
            )
        )
    session.execute(delete(UsageEventPayloadORM).where(UsageEventPayloadORM.event_id.in_(ids)))
    events = _rowcount(
        session.execute(delete(GatewayUsageEventORM).where(GatewayUsageEventORM.event_id.in_(ids)))
    )
    session.commit()
    if events:
        # W6 ticket 71: the background cleanup deletes usage rows, so a cached
        # report would keep counting traffic that no longer exists.
        report_cache.clear_report_cache()
    return events, attempts


def _rowcount(result: Any) -> int:
    """Deleted-row count; only a cursor result has rowcount, so read it defensively."""
    return int(getattr(result, "rowcount", 0) or 0)


def _mark_run(session: Session, status: str) -> None:
    job = get_job(session, JOB_USAGE_CLEANUP)
    job.last_run_at_ms = now_ms()
    job.last_status = status


def cleanup_pending(
    session_factory: sessionmaker,
    *,
    batch_size: int = DEFAULT_BATCH_SIZE,
    max_batches: int = DEFAULT_MAX_BATCHES,
) -> dict[str, int]:
    """One bounded cleanup pass over every queued scope; returns what it removed."""
    totals = {"events": 0, "attempts": 0, "scopes_done": 0, "scopes_left": 0}
    with session_factory() as session:
        state = job_state(session, JOB_USAGE_CLEANUP)
        pending = _scopes(state.get(PENDING_KEY))
        if not pending:
            _mark_run(session, "idle")
            session.commit()
            return totals
        left: list[dict[str, Any]] = []
        for scope in pending:
            column = str(scope.get("column") or "")
            value = str(scope.get("value") or "")
            cap_ms = int(scope.get("cap_ms") or now_ms())
            if column not in SCOPE_COLUMNS or not value:
                continue
            for _ in range(max(1, max_batches)):
                events, attempts = _delete_batch(session, column, value, cap_ms, batch_size)
                totals["events"] += events
                totals["attempts"] += attempts
                if events < batch_size:
                    break
            if _remaining(session, column, value, cap_ms) > 0:
                left.append(scope)
            else:
                totals["scopes_done"] += 1
        state[PENDING_KEY] = left
        put_job_state(session, JOB_USAGE_CLEANUP, state)
        _mark_run(session, "ok" if not left else "partial")
        session.commit()
    totals["scopes_left"] = len(left)
    return totals


def queue_many(session: Session, scopes: Iterable[tuple[str, str, str]]) -> int:
    """Queue several (column, value, label) scopes; returns how many were new."""
    queued = 0
    for column, value, label in scopes:
        if queue_event_cleanup(session, column=column, value=value, label=label):
            queued += 1
    return queued
