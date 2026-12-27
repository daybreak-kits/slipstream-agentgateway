"""Notifications computed from facts the system already stores (W10 ticket 58).

There is deliberately no notifications table: every request derives the list
from configuration revisions, job rows, usage events, users and the runtime
probe. The only state is the offline-episode marker on the runtime monitor,
which keeps one gateway outage to one entry across requests and restarts.

The list is newest first and the router pages it with the shared W3 envelope.
``unread_count``` is the number of items that still need attention: this
endpoint has no read state, so it equals the total (the console may render it
as a badge; ticket 69 wires the UI).

W16 ticket 146 takes the cost out of the two scans over the usage table and the
user table: the 待补价 count stops at the shared cap, its newest timestamp is one
indexed row instead of `max()` over every match, and the suspended-account check
is a WHERE clause with a bounded name sample instead of loading every active user
and filtering in Python. The whole collection then sits behind
`notification_cache` (30 s TTL), which the five write paths that can change an
item clear immediately.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from l01_core.timeutil import ms_to_iso, now_ms
from l04_repo.orm import ApiKeyORM, ConfigRevisionORM, GatewayUsageEventORM, JobORM, UserORM
from l04_repo.paging import capped_count
from l04_repo.repository import (
    JOB_DAILY_STATUS_CHECK,
    JOB_FX_SYNC,
    JOB_RECONCILE,
    JOB_USAGE_PULL,
)
from l05_service import notification_cache, runtime_status, status_notice, user_tree
from l05_service.jobs_status import JOB_LABELS, USAGE_PULL_TIMEOUT_MS, read_job_state, recent_runs
from l05_service.rollout import RevisionStatus, TriggerKind
from l05_service.suspension import SUSPEND_THRESHOLD_MICRO

if TYPE_CHECKING:
    from l05_service.auth import Principal

#: Notification categories the console colors and filters by.

BALANCE_LINK = "/users"
#: 配置版本是网关策略的第四个页签（W10 票62 把原 /config-revisions 独立页并了进来）。
CONFIG_LINK = "/gateway-policies?tab=revisions"
#: 日志类通知落到日志页时带上页面自己的筛选参数（票 157）：参数名与合法取值同源，
#: 见 web/src/components/logs/query.ts 的 LOG_FILTER_DEFAULTS / LOG_FILTER_WINDOW_VALUES /
#: LOG_FILTER_STATUS_VALUES，由 web/src/lib/backend-links.test.ts 逐条校验。
#: 归属缺失的用量事件是成功请求（只是没归到模型上），按状态筛反而会把它们藏起来，
#: 所以这条只收窄时间窗、取最宽的预设；回流失败才按「全部错误」筛。
LOG_LINK = "/logs?window=30d"
LOG_ERROR_LINK = "/logs?window=24h&status=error"
#: 价目是模型管理的第三个页签（W10 票62 把原 /pricing 独立页并了进来）。
PRICING_LINK = "/models?tab=pricing"
RUNTIME_LINK = "/ops-settings/runtime"
#: 汇率取不到 jumps straight to the ops-settings fx section (ticket 68).
FX_LINK = "/ops-settings/fx"
#: 成员看不到管理员页面：自己的余额/待补价通知落到他们能打开的资源页（ADR-072）。
SELF_BALANCE_LINK = "/settings/spend"
SELF_UNPRICED_LINK = LOG_LINK

#: How many suspended account names one notification spells out before "等 N 个".
SUSPENDED_NAMES = 3


@dataclass(frozen=True, slots=True)
class NotificationScope:
    """Who is asking: ``visible_ids is None`` is the built-in global/admin view.

    The cache key includes both the visible user set and the principal's role
    and permissions (ADR-072), so different roles or tenants never share a
    cached list even when their subtree happens to look similar.
    """

    visible_ids: frozenset[str] | None = None
    principal_id: str = ""
    role: str = ""
    permissions: frozenset[str] = frozenset()

    @property
    def is_global(self) -> bool:
        return self.visible_ids is None

    @property
    def cache_key(self) -> tuple[Any, ...]:
        if self.is_global:
            return ("global",)
        return (
            "user",
            self.principal_id,
            self.role,
            tuple(sorted(self.permissions)),
            tuple(sorted(self.visible_ids or ())),
        )


def scope_for(session: Session, principal: Principal | None) -> NotificationScope:
    """Resolve the notification scope from the single subtree rule (user_tree)."""
    if principal is None:
        return NotificationScope()
    return NotificationScope(
        visible_ids=user_tree.visible_ids(session, principal),
        principal_id=principal.admin_id,
        role=principal.role,
        permissions=frozenset(principal.permissions),
    )


@dataclass(frozen=True, slots=True)
class Notification:
    """One actionable item; ``link`` is an in-console path, not an absolute URL."""

    id: str
    type: str
    title: str
    summary: str
    at_ms: int
    link: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "type": self.type,
            "title": self.title,
            "summary": self.summary,
            "at_ms": self.at_ms,
            "link": self.link,
        }


def _short(text: Any, limit: int = 200) -> str:
    return " ".join(str(text or "").split())[:limit]


def _cap_suffix(capped: bool) -> str:
    """A capped count means "at least this many", so it never prints as exact."""
    return "+" if capped else ""


def _config_failures(session: Session, scope: NotificationScope) -> list[Notification]:
    """Latest failed apply and latest failed rollback are separate entries."""
    if not scope.is_global:
        return []
    items: list[Notification] = []
    for rollback, prefix, title in (
        (False, "apply_failed", "配置下发失败"),
        (True, "rollback_failed", "配置回滚失败"),
    ):
        statement = select(ConfigRevisionORM).where(
            ConfigRevisionORM.status == RevisionStatus.FAILED.value
        )
        if rollback:
            statement = statement.where(ConfigRevisionORM.trigger == TriggerKind.ROLLBACK.value)
        else:
            statement = statement.where(ConfigRevisionORM.trigger != TriggerKind.ROLLBACK.value)
        row = session.scalars(statement.order_by(ConfigRevisionORM.created_at_ms.desc())).first()
        if row is None:
            continue
        detail = _short(row.error_detail) or "失败详情见配置版本记录"
        items.append(
            Notification(
                id=f"config:{prefix}:{row.id}",
                type="config",
                title=title,
                summary=f"版本 {row.id}：{detail}",
                at_ms=int(row.created_at_ms or 0),
                link=CONFIG_LINK,
            )
        )
    return items


def _not_applied(
    session: Session, info: Any, offline: bool, scope: NotificationScope
) -> Notification | None:
    """Live runtime first, daily check store as the fallback (offline suppresses)."""
    if not scope.is_global or offline:
        return None
    store = read_job_state(session, JOB_DAILY_STATUS_CHECK).get(status_notice.STATUS_NOTICE_KEY)
    store = store if isinstance(store, dict) else {}
    checks = store.get("checks") if isinstance(store.get("checks"), dict) else {}
    if info.available and info.online:
        if not info.synchronized or info.last_error:
            detail = _short(info.last_error) or "基座网关尚未与最新配置同步"
            return Notification(
                id="config:not_applied",
                type="config",
                title="配置未生效",
                summary=f"基座网关运行版本与最新配置不一致：{detail}",
                at_ms=int(info.checked_at_ms or now_ms()),
                link=CONFIG_LINK,
            )
        return None
    check = checks.get("config_hash") if isinstance(checks, dict) else None
    if isinstance(check, dict) and check.get("status") == "mismatch":
        detail = _short(check.get("detail")) or "基座网关运行版本与最新配置不一致"
        return Notification(
            id="config:not_applied",
            type="config",
            title="配置未生效",
            summary=detail,
            at_ms=int(store.get("checked_at_ms") or now_ms()),
            link=CONFIG_LINK,
        )
    return None


def _offline(state: Any, info: Any, scope: NotificationScope) -> Notification | None:
    """One entry per continuous offline episode; the monitor owns the dedup."""
    if not scope.is_global or not (info.available and not info.online):
        return None
    monitor = getattr(state, "runtime_probe", None)
    episode: dict[str, Any] = {}
    if monitor is not None and hasattr(monitor, "offline_episode"):
        raw = monitor.offline_episode()
        episode = raw if isinstance(raw, dict) else {}
    since_ms = int(episode.get("since_ms") or info.checked_at_ms or now_ms())
    if (
        monitor is not None
        and hasattr(monitor, "mark_offline_notified")
        and not episode.get("notified")
    ):
        monitor.mark_offline_notified(since_ms)
    detail = _short(info.last_error) or "无法连接基座网关"
    return Notification(
        id="runtime:gateway_offline",
        type="runtime",
        title="基座网关离线",
        summary=f"基座网关自 {ms_to_iso(since_ms)} 起离线：{detail}",
        at_ms=since_ms,
        link=RUNTIME_LINK,
    )


def _job_failures(session: Session, scope: NotificationScope) -> list[Notification]:
    """One per failing background job (the pull has its own freshness rule)."""
    if not scope.is_global:
        return []
    items: list[Notification] = []
    for job, label in JOB_LABELS.items():
        if job == JOB_USAGE_PULL:
            continue
        row = session.get(JobORM, job)
        if row is None:
            continue
        runs = recent_runs(row)
        last = runs[-1] if runs else {}
        last_failure: dict[str, Any] = next(
            (run for run in reversed(runs) if run.get("ok") is False), {}
        )
        failures = int(row.consecutive_failures or 0)
        # A self-gated skip keeps the failure streak (the runner does not treat a
        # skip as a success), so it must not hide an unresolved failure either.
        failed = failures > 0 or (row.last_status or "") == "error" or bool(last_failure)
        if not failed:
            continue
        detail = (
            _short(last_failure.get("error") or last_failure.get("summary"))
            or _short(last.get("error") or last.get("summary"))
            or "详见运行记录"
        )
        prefix = f"连续失败 {failures} 次" if failures else "最近一次失败"
        at_ms = int(last_failure.get("finished_at_ms") or row.last_run_at_ms or 0)
        items.append(
            Notification(
                id=f"runtime:job_failed:{job}",
                type="runtime",
                title=f"后台任务失败：{label}",
                summary=f"{prefix}：{detail}",
                at_ms=at_ms,
                link=RUNTIME_LINK,
            )
        )
    return items


def _balance_suspended(session: Session, scope: NotificationScope) -> Notification | None:
    """Suspended accounts, decided by the database rather than in Python.

    Only accounts that actually hold an active key: an operator login with a
    zero wallet is not "suspended", because no key of theirs got disabled. The
    suspension line is the same constant the data-plane render uses, so it is a
    WHERE clause here (W16 ticket 146); the count stops at the shared cap and
    only three names are read, instead of loading every active user.
    """
    has_active_key = select(ApiKeyORM.user_id).where(ApiKeyORM.status == "active")
    statement = select(UserORM).where(
        UserORM.status == "active",
        func.coalesce(UserORM.balance_micro, 0) <= SUSPEND_THRESHOLD_MICRO,
        UserORM.id.in_(has_active_key),
    )
    if not scope.is_global:
        if not scope.visible_ids:
            return None
        statement = statement.where(UserORM.id.in_(scope.visible_ids))
    total = capped_count(session, statement)
    if total.total <= 0:
        return None
    named = list(
        session.scalars(
            statement.order_by(UserORM.updated_at_ms.desc()).limit(SUSPENDED_NAMES)
        ).all()
    )
    names = "、".join(user.name or user.id for user in named)
    more = (
        f" 等 {total.total}{_cap_suffix(total.capped)} 个" if total.total > SUSPENDED_NAMES else ""
    )
    return Notification(
        id="billing:balance_suspended",
        type="billing",
        title="余额不足已停用",
        summary=f"余额不足已停用：{names}{more}用户，充值后自动恢复调用。",
        at_ms=int(named[0].updated_at_ms or 0),
        link=(
            BALANCE_LINK
            if scope.is_global or "users:read" in scope.permissions
            else SELF_BALANCE_LINK
        ),
    )


def _unpriced(session: Session, scope: NotificationScope) -> Notification | None:
    """Waiting requests: capped count, bounded sample, one indexed newest row.

    The count is the shared capped form (at most cap + 1 rows walked), so a
    million-row table costs the same as a thousand when enough rows wait; the
    newest timestamp is the first row of a backward walk on the indexed
    `started_at_ms`, not `max()` over every match (W16 ticket 146).
    """
    clause = or_(
        GatewayUsageEventORM.cost_status == "unpriced",
        GatewayUsageEventORM.charge_status == "unpriced",
    )
    if not scope.is_global:
        if not scope.visible_ids:
            return None
        # 待补价是资源通知：成员只统计归属到自己/子树的用量事件（与日志列表同一
        # event_scope_condition：扣费归属或密钥归属任一落在可见范围），未归属行仅管理员可见。
        owner_condition = user_tree.event_scope_condition(scope.visible_ids)
        if owner_condition is not None:
            clause = and_(clause, owner_condition)
    total = capped_count(session, select(GatewayUsageEventORM.event_id).where(clause))
    if total.total <= 0:
        return None
    count = f"{total.total}{_cap_suffix(total.capped)}"
    models = list(
        session.scalars(
            select(GatewayUsageEventORM.requested_model)
            .where(clause, GatewayUsageEventORM.requested_model != "")
            .distinct()
            .limit(5)
        ).all()
    )
    at_ms = int(
        session.scalar(
            select(GatewayUsageEventORM.started_at_ms)
            .where(clause)
            .order_by(GatewayUsageEventORM.started_at_ms.desc())
            .limit(1)
        )
        or 0
    )
    suffix = f"（{'、'.join(models)}）" if models else ""
    return Notification(
        id="billing:unpriced",
        type="billing",
        title=f"有待补价：{count} 条请求",
        summary=f"有待补价：{count} 条请求缺少价格{suffix}",
        at_ms=at_ms or now_ms(),
        link=(
            PRICING_LINK
            if scope.is_global or "upstream_models:read" in scope.permissions
            else SELF_UNPRICED_LINK
        ),
    )


def _reconcile_drift(session: Session, scope: NotificationScope) -> Notification | None:
    if not scope.is_global:
        return None
    result = read_job_state(session, JOB_RECONCILE).get("last_result")
    if not isinstance(result, dict):
        return None
    changed = int(result.get("changed_count") or 0)
    if changed <= 0:
        return None
    ids = result.get("changed_user_ids")
    names = "、".join(str(value) for value in ids[:3]) if isinstance(ids, list) else ""
    suffix = f"（{names}）" if names else ""
    failed = "；下发失败，已保留账面" if result.get("apply_failed") else ""
    return Notification(
        id="billing:reconcile_drift",
        type="billing",
        title="余额与流水对不上",
        summary=f"余额与流水对不上：{changed} 个用户已按流水校正{suffix}{failed}",
        at_ms=int(result.get("checked_at_ms") or 0),
        link=BALANCE_LINK,
    )


def _attribution_missing(session: Session, scope: NotificationScope) -> Notification | None:
    if not scope.is_global:
        return None
    store = read_job_state(session, JOB_DAILY_STATUS_CHECK).get(status_notice.STATUS_NOTICE_KEY)
    if not isinstance(store, dict):
        return None
    checks = store.get("checks")
    check = checks.get("attribution_missing") if isinstance(checks, dict) else None
    if not isinstance(check, dict) or check.get("status") != "mismatch":
        return None
    detail = _short(check.get("detail")) or "存在未归属到公开模型或上游模型的用量"
    return Notification(
        id="runtime:attribution_missing",
        type="runtime",
        title="归属缺失",
        summary=detail,
        at_ms=int(store.get("checked_at_ms") or 0),
        link=LOG_LINK,
    )


def _fx_missing(session: Session, scope: NotificationScope) -> Notification | None:
    """Currencies the last fx pass could not read keep their previous rate (ticket 68).

    The pass itself is healthy (the feed answered), so this is not a job failure:
    it is one runtime entry pointing at the fx section, where the operator either
    fixes the rule or types the rate by hand.
    """
    if not scope.is_global:
        return None
    result = read_job_state(session, JOB_FX_SYNC).get("last_result")
    if not isinstance(result, dict):
        return None
    raw = result.get("missing")
    codes = [str(code) for code in raw] if isinstance(raw, list) else []
    if not codes:
        return None
    shown = "、".join(codes[:5])
    more = f" 等 {len(codes)} 个币种" if len(codes) > 5 else ""
    return Notification(
        id="runtime:fx_missing",
        type="runtime",
        title="汇率取不到",
        summary=f"汇率取不到：{shown}{more} 沿用上一次的汇率，请检查汇率接口或手动填写。",
        at_ms=int(result.get("checked_at_ms") or 0) or now_ms(),
        link=FX_LINK,
    )


def _usage_pull(
    session: Session, offline: bool, current: int, scope: NotificationScope
) -> Notification | None:
    """The pull has one reminder: never succeeded, or stale past the timeout."""
    if not scope.is_global or offline:
        return None
    row = session.get(JobORM, JOB_USAGE_PULL)
    if row is None:
        # No row means the scheduler never attempted a pull (a fresh install or
        # jobs disabled), which is not an incident to report.
        return None
    state = read_job_state(session, JOB_USAGE_PULL)
    last_success = int(state.get("last_success_at_ms") or 0)
    if not last_success and (row.last_status or "") == "ok":
        last_success = int(row.last_run_at_ms or 0)
    if last_success <= 0:
        at_ms = int(row.last_run_at_ms or 0)
        return Notification(
            id="runtime:usage_pull",
            type="runtime",
            title="日志回流从未成功",
            summary="日志回流从未成功，用量与计费数据可能不完整。",
            at_ms=at_ms or current,
            link=LOG_ERROR_LINK,
        )
    if current - last_success > USAGE_PULL_TIMEOUT_MS:
        return Notification(
            id="runtime:usage_pull",
            type="runtime",
            title="日志回流超时",
            summary=f"日志回流超时：上次成功 {ms_to_iso(last_success)}，已超过 5 分钟。",
            at_ms=last_success,
            link=LOG_ERROR_LINK,
        )
    return None


def collect(
    state: Any,
    session: Session,
    now: int | None = None,
    *,
    scope: NotificationScope | None = None,
) -> list[Notification]:
    """Every notification visible to ``scope``, newest first (ADR-072).

    Global/admin scope keeps the deployment-wide collection (and the offline
    episode marking). Member scopes only see resource notifications for their
    own subtree (balance suspension and own/subtree unpriced requests);
    deployment faults, job errors, global checks and config summaries are not
    collected for them at all.
    """
    scope = scope or NotificationScope()
    current = now_ms() if now is None else int(now)
    items: list[Notification] = []
    if not scope.is_global:
        for extra in (_balance_suspended(session, scope), _unpriced(session, scope)):
            if extra is not None:
                items.append(extra)
        items.sort(key=lambda item: (-item.at_ms, item.id))
        return items
    info = runtime_status.snapshot_of(state)
    offline = bool(info.available and not info.online)
    # A fresh install has no config revision yet; the gateway is intentionally
    # waiting for its first config.yaml, not failing. Do not raise an outage
    # notification for that expected wait (the UI shows it as 待配置).
    unconfigured = bool(
        offline
        and not info.synchronized
        and not info.last_error
        and runtime_status.last_apply_confirmed(session) is None
    )
    items.extend(_config_failures(session, scope))
    not_applied = _not_applied(session, info, offline, scope)
    if not_applied is not None:
        items.append(not_applied)
    offline_item = None if unconfigured else _offline(state, info, scope)
    if offline_item is not None:
        items.append(offline_item)
    items.extend(_job_failures(session, scope))
    for extra in (
        _balance_suspended(session, scope),
        _unpriced(session, scope),
        _reconcile_drift(session, scope),
        _attribution_missing(session, scope),
        _fx_missing(session, scope),
        _usage_pull(session, offline, current, scope),
    ):
        if extra is not None:
            items.append(extra)
    items.sort(key=lambda item: (-item.at_ms, item.id))
    return items


def collect_cached(
    state: Any,
    session: Session,
    now: int | None = None,
    *,
    principal: Principal | None = None,
) -> list[Notification]:
    """`collect` behind the process-local TTL cache (W16 ticket 146).

    The routes read through here so a console polling once a minute does not pay
    for the usage-table scans once a minute. The runtime probe is inside the same
    cached list on purpose: it is one more fact the list is derived from, and the
    ticket puts the whole collection behind the cache. Nothing mutates the stored
    list - a fresh list is returned on both the hit and the miss path. The cache
    key is derived from ``principal``'s visibility scope (ADR-072), never a
    single deployment-wide slot that a member could hit.
    """
    current = now_ms() if now is None else int(now)
    scope = scope_for(session, principal)
    key = scope.cache_key
    cached = notification_cache.NOTIFICATION_CACHE.get(current, key)
    if cached is not None:
        return list(cached)
    items = collect(state, session, current, scope=scope)
    notification_cache.NOTIFICATION_CACHE.put(current, items, key)
    return list(items)
