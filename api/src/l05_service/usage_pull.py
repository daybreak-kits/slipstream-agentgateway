"""Incremental usage pull from the data plane request log (idempotent by event_id).

Lives in the service layer so the admin API can trigger a manual pull without
importing l07_jobs (l06 must never import l07); the job layer only wires it to a
timer.
"""

from __future__ import annotations

import logging

from sqlalchemy.orm import Session

from l01_core.timeutil import now_ms
from l03_adapters.spi import DataPlaneAdapter, UsageCursor, probe_runtime
from l04_repo.repository import JOB_USAGE_PULL, get_job, job_state, put_job_state
from l05_service import notification_cache, report_cache
from l05_service.gateway_addresses import admin_base_url
from l05_service.rollout import TriggerKind, save_and_apply
from l05_service.usage_ingest import bill_events, ingest_usage_events

LOGGER = logging.getLogger("slipstream.usage_pull")

#: jobs.state_json keys: when the last pull actually succeeded, and the quiet
#: offline episode (ticket 58) used to log exactly one recovery line.
LAST_SUCCESS_KEY = "last_success_at_ms"
OFFLINE_KEY = "offline"
OFFLINE_SINCE_KEY = "offline_since_ms"
LAST_OFFLINE_KEY = "last_offline_at_ms"


def pull_once(session: Session, adapter: DataPlaneAdapter) -> int:
    """One cursor-advanced pull plus the billing pass; replays are safe.

    The billing pass reports the users who actually crossed the prepaid
    suspension line. Only then is the configuration applied once for the whole
    batch; a pass that crosses nobody never re-applies the data plane.
    """
    job = get_job(session, JOB_USAGE_PULL)
    cursor_raw = job.cursor
    page = adapter.usage(UsageCursor(value=cursor_raw) if cursor_raw else None)
    added = ingest_usage_events(session, page.events)
    if added:
        # cost/charge columns + ledger deduction + balance-line crossings.
        result = bill_events(session)
        if result.crossings:
            # Book the ledger before touching the data plane: a failed apply must
            # not suspend users whose charges never became durable (same order as
            # the top-up path).
            session.commit()
            # Booked first, then one push for the batch; a failed push keeps the
            # charges and books the failure (ADR-038) instead of re-billing.
            save_and_apply(
                session,
                adapter,
                "billing",
                reason=result.crossings.reason(),
                trigger=TriggerKind.AUTO,
                save=None,
                on_failure="keep-booked",
            )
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
