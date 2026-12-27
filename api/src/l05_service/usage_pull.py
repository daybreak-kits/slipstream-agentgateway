"""Incremental usage pull from the data plane request log (idempotent by event_id).

Lives in the service layer so the admin API can trigger a manual pull without
importing l07_jobs (l06 must never import l07); the job layer only wires it to a
timer.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any

from sqlalchemy.orm import Session

from l01_core.timeutil import now_ms
from l03_adapters.spi import DataPlaneAdapter, UsageCursor, probe_runtime
from l04_repo.repository import JOB_USAGE_PULL, get_job, job_state, put_job_state
from l05_service import notification_cache, report_cache
from l05_service.gateway_addresses import admin_base_url
from l05_service.rollout import TriggerKind, save_and_apply
from l05_service.suspension import BalanceCrossings
from l05_service.usage_ingest import bill_events, ingest_usage_events

LOGGER = logging.getLogger("slipstream.usage_pull")

#: jobs.state_json keys: when the last pull actually succeeded, and the quiet
#: offline episode (ticket 58) used to log exactly one recovery line.
LAST_SUCCESS_KEY = "last_success_at_ms"
OFFLINE_KEY = "offline"
OFFLINE_SINCE_KEY = "offline_since_ms"
LAST_OFFLINE_KEY = "last_offline_at_ms"
#: Persisted set of balance-line crossings whose automatic rollout has not been
#: confirmed yet. Stored as {"suspended": [...], "resumed": [...]} in the same
#: jobs.state_json row, so it survives restarts without a schema migration.
PENDING_CROSSINGS_KEY = "pending_balance_crossings"


def _pending_from_state(state: Mapping[str, Any]) -> BalanceCrossings:
    raw = state.get(PENDING_CROSSINGS_KEY)
    if not isinstance(raw, dict):
        return BalanceCrossings()

    def ids(name: str) -> tuple[str, ...]:
        value = raw.get(name)
        if not isinstance(value, list):
            return ()
        return tuple(sorted({item for item in value if isinstance(item, str) and item}))

    return BalanceCrossings(suspended=ids("suspended"), resumed=ids("resumed"))


def _store_pending(state: dict[str, Any], pending: BalanceCrossings) -> None:
    if pending:
        state[PENDING_CROSSINGS_KEY] = {
            "suspended": list(pending.suspended),
            "resumed": list(pending.resumed),
        }
    else:
        state.pop(PENDING_CROSSINGS_KEY, None)


def pull_once(session: Session, adapter: DataPlaneAdapter) -> int:
    """One cursor-advanced pull plus the billing pass; replays are safe.

    The billing pass reports the users who actually crossed the prepaid
    suspension line. Those crossings are merged with any persisted pending set
    from an earlier failed/unconfirmed rollout and applied once with
    ``trigger=auto``. Pending survives failed, rejected and unconfirmed applies
    and is retried on every later pull even when that pull has no new events or
    crossings; it is cleared only after a confirmed (and available) outcome.
    Charges are committed before touching the data plane so a failed apply
    keeps the books without re-billing on retry.
    """
    job = get_job(session, JOB_USAGE_PULL)
    pending = _pending_from_state(job_state(session, JOB_USAGE_PULL))
    cursor_raw = job.cursor
    page = adapter.usage(UsageCursor(value=cursor_raw) if cursor_raw else None)
    added = ingest_usage_events(session, page.events)
    crossings = BalanceCrossings()
    if added:
        # cost/charge columns + ledger deduction + balance-line crossings.
        result = bill_events(session)
        crossings = result.crossings
    retry = pending.merge(crossings)
    if retry:
        # Book the ledger (new charges and, when retrying only, any earlier
        # durable bookings) before touching the data plane: a failed apply must
        # not suspend users whose charges never became durable, and rollout's
        # rollback must never drop this pass's deductions.
        session.commit()
        try:
            # force=True only when retrying persisted work: the active artifact
            # may already equal the rendered config (e.g. an earlier apply wrote
            # it but confirmation was unavailable), in which case AUTO would
            # otherwise skip without calling apply/confirmation again.
            outcome = save_and_apply(
                session,
                adapter,
                "billing",
                reason=retry.reason(),
                trigger=TriggerKind.AUTO,
                force=bool(pending),
                save=None,
                on_failure="keep-booked",
            )
        except Exception as exc:  # noqa: BLE001 - keep pending and retry next pull
            # save_and_apply re-raises pre-apply render/validation failures even
            # with keep-booked. The charges are already committed; keep them and
            # persist the pending crossing for the next pull.
            session.rollback()
            pending = retry
            LOGGER.warning(
                "余额越线自动下发失败，保留待下轮重试（%s）：%s",
                retry.reason(),
                exc,
                exc_info=True,
            )
        else:
            if outcome.confirmed and not outcome.unavailable:
                pending = BalanceCrossings()
            else:
                pending = retry
                LOGGER.warning(
                    "余额越线自动下发尚未确认，保留待下轮重试（%s）：%s",
                    retry.reason(),
                    outcome.detail,
                )
    else:
        pending = BalanceCrossings()
    # save_and_apply rolls back/commits its own transaction; re-read the job so
    # the cursor and persisted pending set are written on the current session.
    job = get_job(session, JOB_USAGE_PULL)
    if page.next_cursor is not None:
        job.cursor = page.next_cursor.value
    finished_ms = now_ms()
    job.last_run_at_ms = finished_ms
    job.last_status = "ok"
    state = job_state(session, JOB_USAGE_PULL)
    state[LAST_SUCCESS_KEY] = finished_ms
    # A successful pull ends any offline episode; the next scheduled pass sees
    # the flag and logs one recovery line.
    state.pop(OFFLINE_KEY, None)
    state.pop(OFFLINE_SINCE_KEY, None)
    _store_pending(state, pending)
    put_job_state(session, JOB_USAGE_PULL, state)
    # W6 ticket 71: the dashboard's cached payloads are only valid inside one
    # pull interval (default 10 seconds, configurable), so a successful pull -
    # which also ran the billing/待补价 pass above - drops them. Clearing before
    # the caller's commit is safe: a rollback only discards cache entries, it
    # never serves a stale one.
    report_cache.clear_report_cache()
    # W16 ticket 146: a successful pull is one of the five events that changes
    # what the notification list derives (待补价 count, usage-pull freshness,
    # balances crossing the suspension line), so it also drops that list.
    notification_cache.clear_notification_cache()
    return added


def pull_quietly(session: Session, adapter: DataPlaneAdapter) -> tuple[int, str]:
    """Pull once unless the base gateway is known offline.

    While the gateway is offline the pull is skipped silently (no adapter call,
    no retry storm), the skip is recorded as a normal runner pass, and one
    recovery line is logged when a later probe says it is back. Returns
    (added, skip_reason); a non-empty reason means this pass was skipped.
    """
    job = get_job(session, JOB_USAGE_PULL)
    state = job_state(session, JOB_USAGE_PULL)
    info = probe_runtime(adapter, admin_base_url(session))
    if info.available and not info.online:
        skipped_ms = now_ms()
        state[OFFLINE_KEY] = True
        state.setdefault(OFFLINE_SINCE_KEY, skipped_ms)
        state[LAST_OFFLINE_KEY] = skipped_ms
        put_job_state(session, JOB_USAGE_PULL, state)
        job.last_run_at_ms = skipped_ms
        job.last_status = "skipped"
        detail = f"：{info.last_error}" if info.last_error else ""
        return 0, f"基座网关离线，跳过本轮回流{detail}"
    was_offline = bool(state.get(OFFLINE_KEY))
    added = pull_once(session, adapter)
    if was_offline:
        LOGGER.info("基座网关恢复在线，日志回流已恢复")
    return added, ""
