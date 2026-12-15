"""Daily status check job (W6 ticket 08): config drift + build version drift.

Once a day -- the runner anchors the first pass to just after local midnight
and the wrapper self-gates on the jobs last-run date, so a restart or
a second replica never repeats the pass inside the same local day (W6 review
P1-1) -- the job runs two checks and hands the raw results to the notice store
(l05_service.status_notice), which decides whether an operator-visible
reminder is pushed into the notification center via ``GET /api/v1/system-status``:

* the latest active config revision's artifact hash vs the data plane's running
  hash (the adapter ``status()`` port). A missing running hash or an unreachable
  status port reports ``unknown`` -- never a false "consistent";
* the control-plane release version vs the served web build version. The web
  build injects its package version as an ``app-version`` meta tag into
  dist/index.html (vite.config.ts), which is the lightest available signal; an
  unreadable build reports ``unknown`` too.

Registering here means the job follows SLIPSTREAM_JOBS_ENABLED like the other
in-process jobs; failures are JobRunner-visible (logged, loop keeps running)
and never affect service startup.

The notice store it feeds is l05_service/status_notice.py: that module owns the
store and the wire payload, so it keeps the status_notice name. This module is
only the daily check and is named for the check, so the two layers no longer
carry the same file name.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Awaitable, Callable
from typing import Protocol

from sqlalchemy import func, or_, select
from sqlalchemy.orm import sessionmaker

from l01_core.settings import Settings, get_settings
from l01_core.timeutil import local_today, now_ms
from l03_adapters.spi import DataPlaneStatus
from l04_repo.orm import (
    ConfigRevisionORM,
    GatewayUsageEventORM,
    UpstreamModelORM,
    UpstreamORM,
)
from l04_repo.repository import JOB_DAILY_STATUS_CHECK, job_state, put_job_state
from l05_service.rollout import RevisionStatus
from l05_service.status_notice import CONTROL_PLANE_VERSION, apply_check_result
from l06_api.adapter_factory import make_adapter
from l06_api.spa import resolve_web_dist

LOGGER = logging.getLogger("slipstream.jobs")

#: Daily housekeeping cadence, same as log_cleanup / models_dev_sync.
STATUS_CHECK_INTERVAL_S = 24 * 3600

#: jobs state key recording the last-run local date (restart/multi-replica gate).
STATUS_CHECK_LAST_RUN_KEY = "last_run_date"

#: Neutral check ids reported in the notice payload.
CHECK_CONFIG_HASH = "config_hash"
CHECK_FRONTEND_VERSION = "frontend_version"
CHECK_ATTRIBUTION_MISSING = "attribution_missing"
CHECK_UNPRICED_MODELS = "unpriced_models"

_APP_VERSION_META = re.compile(r'name="app-version"\s+content="([^"]+)"')

#: "This event used tokens" for the daily attribution check: any token bucket.
_USAGE_TOKENS = (
    func.coalesce(GatewayUsageEventORM.input_tokens, 0)
    + func.coalesce(GatewayUsageEventORM.output_tokens, 0)
    + func.coalesce(GatewayUsageEventORM.cache_read_tokens, 0)
    + func.coalesce(GatewayUsageEventORM.cache_write_tokens, 0)
)

__all__ = [
    "CHECK_ATTRIBUTION_MISSING",
    "CHECK_CONFIG_HASH",
    "CHECK_FRONTEND_VERSION",
    "CHECK_UNPRICED_MODELS",
    "STATUS_CHECK_INTERVAL_S",
    "STATUS_CHECK_LAST_RUN_KEY",
    "frontend_build_version",
    "make_status_check_job",
    "run_status_check",
]


def frontend_build_version(dist_dir: str | None = None) -> str | None:
    """The version the served console build declares (None when unreadable)."""
    dist = resolve_web_dist(dist_dir)
    if dist is None:
        return None
    try:
        html = (dist / "index.html").read_text(encoding="utf-8")
    except OSError:
        return None
    match = _APP_VERSION_META.search(html)
    return match.group(1) if match else None


def _latest_active_hash(session_factory: sessionmaker) -> str | None:
    """Artifact hash of the newest active config revision (None when empty)."""
    with session_factory() as session:
        row = session.scalars(
            select(ConfigRevisionORM)
            .where(ConfigRevisionORM.status == RevisionStatus.ACTIVE.value)
            .order_by(ConfigRevisionORM.created_at_ms.desc(), ConfigRevisionORM.id.desc())
            .limit(1)
        ).first()
        return row.artifact_hash if row is not None else None


class _StatusProbe(Protocol):
    """The one port this check needs; the real adapter and test fakes both fit."""

    def status(self) -> DataPlaneStatus: ...


def _check_config_hash(session_factory: sessionmaker, adapter: _StatusProbe) -> dict:
    """Applied config artifact hash vs the data plane's running hash."""
    expected = _latest_active_hash(session_factory)
    try:
        status = adapter.status()
    except Exception as exc:  # external boundary: an unreachable data plane is "unknown"
        return {
            "status": "unknown",
            "expected": expected,
            "actual": None,
            "detail": f"基座网关状态不可得：{exc}",
        }
    actual = getattr(status, "config_hash", None)
    if expected is None:
        return {
            "status": "unknown",
            "expected": None,
            "actual": actual,
            "detail": "无活跃配置版本",
        }
    if actual is None:
        detail = "基座网关运行 hash 不可得"
        if getattr(status, "detail", ""):
            detail += f"：{status.detail}"
        return {"status": "unknown", "expected": expected, "actual": None, "detail": detail}
    return {
        "status": "ok" if actual == expected else "mismatch",
        "expected": expected,
        "actual": actual,
        "detail": "",
    }


def _check_frontend_version(dist_dir: str | None) -> dict:
    """Control-plane release version vs the served web build version."""
    expected = CONTROL_PLANE_VERSION
    actual = frontend_build_version(dist_dir)
    if actual is None:
        return {
            "status": "unknown",
            "expected": expected,
            "actual": None,
            "detail": "前端构建产物不可得（未构建或缺少版本标记）",
        }
    return {
        "status": "ok" if actual == expected else "mismatch",
        "expected": expected,
        "actual": actual,
        "detail": "",
    }


def _check_attribution_missing(session_factory: sessionmaker) -> dict:
    """Usage events with tokens whose public or upstream attribution stayed blank.

    Grouped by the model-name snapshots on the event row: the public name, and
    the request upstream name (falling back to the response name for old rows).
    Only events with token usage count; zero events is an ok check, so the
    notice store stays silent on a clean book. "Model mismatch" is not this
    check.
    """
    with session_factory() as session:
        rows = session.execute(
            select(
                GatewayUsageEventORM.public_model,
                GatewayUsageEventORM.request_upstream_model,
                GatewayUsageEventORM.upstream_model,
                func.count(),
                func.coalesce(func.sum(GatewayUsageEventORM.cost_amount_micro), 0),
                func.coalesce(func.sum(GatewayUsageEventORM.charge_amount_micro), 0),
            )
            .where(
                _USAGE_TOKENS > 0,
                or_(
                    GatewayUsageEventORM.public_model_id.is_(None),
                    GatewayUsageEventORM.upstream_model_id.is_(None),
                ),
            )
            .group_by(
                GatewayUsageEventORM.public_model,
                GatewayUsageEventORM.request_upstream_model,
                GatewayUsageEventORM.upstream_model,
            )
        ).all()

    merged: dict[tuple[str, str], dict] = {}
    for public_name, request_name, response_name, count, cost, charge in rows:
        key = (public_name or "", request_name or response_name or "")
        group = merged.setdefault(
            key,
            {
                "public_model": key[0],
                "upstream_model": key[1],
                "count": 0,
                "cost_amount_micro": 0,
                "charge_amount_micro": 0,
            },
        )
        group["count"] += int(count)
        group["cost_amount_micro"] += int(cost or 0)
        group["charge_amount_micro"] += int(charge or 0)

    groups = sorted(
        merged.values(),
        key=lambda group: (
            -group["count"],
            group["public_model"],
            group["upstream_model"],
        ),
    )
    total = sum(group["count"] for group in groups)
    if total == 0:
        return {"status": "ok", "expected": 0, "actual": 0, "detail": ""}
    shown = "；".join(
        f"{group['public_model'] or '（空）'} → {group['upstream_model'] or '（空）'}："
        f"{group['count']} 条，成本合计 {group['cost_amount_micro']} 微单位、"
        f"花费合计 {group['charge_amount_micro']} 微单位"
        for group in groups[:5]
    )
    return {
        "status": "mismatch",
        "expected": 0,
        "actual": total,
        "detail": f"{total} 条有用量的用量事件未归属到公开模型或上游模型；{shown}",
        "groups": groups,
    }


def _check_unpriced_models(session_factory: sessionmaker) -> dict:
    """Upstream models missing a cost price that already served requests.

    The model row is listed with the number of usage events attributed to it.
    A model without requests is not a pending-price item yet; a fully priced
    model (including a deliberate zero price) is not listed.
    """
    with session_factory() as session:
        rows = session.execute(
            select(
                UpstreamModelORM.id,
                UpstreamModelORM.name,
                UpstreamORM.name,
                func.count(GatewayUsageEventORM.event_id),
            )
            .join(UpstreamORM, UpstreamORM.id == UpstreamModelORM.upstream_id)
            .outerjoin(
                GatewayUsageEventORM,
                GatewayUsageEventORM.upstream_model_id == UpstreamModelORM.id,
            )
            .where(
                or_(
                    UpstreamModelORM.cost_input_per_1m_micro.is_(None),
                    UpstreamModelORM.cost_output_per_1m_micro.is_(None),
                )
            )
            .group_by(UpstreamModelORM.id, UpstreamModelORM.name, UpstreamORM.name)
            .having(func.count(GatewayUsageEventORM.event_id) > 0)
            .order_by(func.count(GatewayUsageEventORM.event_id).desc(), UpstreamModelORM.name)
        ).all()

    models = [
        {
            "upstream_model_id": model_id,
            "name": name,
            "upstream_name": upstream_name,
            "request_count": int(request_count),
        }
        for model_id, name, upstream_name, request_count in rows
    ]
    if not models:
        return {"status": "ok", "expected": 0, "actual": 0, "detail": ""}
    shown = "；".join(
        f"{model['name']}（上游 {model['upstream_name']}）：{model['request_count']} 次请求"
        for model in models[:10]
    )
    return {
        "status": "mismatch",
        "expected": 0,
        "actual": len(models),
        "detail": f"{len(models)} 个模型没有价格但已有请求；{shown}",
        "models": models,
    }


def run_status_check(
    session_factory: sessionmaker,
    settings: Settings | None = None,
    *,
    adapter: _StatusProbe | None = None,
    now: int | None = None,
    dist_dir: str | None = None,
) -> dict:
    """One daily pass over both checks; persists the notices and returns the raw results.

    ``adapter`` (tests) overrides the composition-resolved driver; ``now`` and
    ``dist_dir`` are the test-injectable clock and web build location.
    """
    resolved = settings or get_settings()
    resolved_adapter = adapter if adapter is not None else make_adapter(resolved)
    stamp = now if now is not None else now_ms()
    checks = {
        CHECK_CONFIG_HASH: _check_config_hash(session_factory, resolved_adapter),
        CHECK_FRONTEND_VERSION: _check_frontend_version(dist_dir),
        CHECK_ATTRIBUTION_MISSING: _check_attribution_missing(session_factory),
        CHECK_UNPRICED_MODELS: _check_unpriced_models(session_factory),
    }
    with session_factory() as session:
        notices = apply_check_result(session, checks, stamp)
        session.commit()
    for check, notice in notices.items():
        if checks[check]["status"] == "mismatch":
            LOGGER.warning("每日状态检查推送提醒：%s %s", notice["title"], notice["detail"])
    LOGGER.info(
        "daily status check finished: %s",
        {check: result["status"] for check, result in checks.items()},
    )
    return {"checked_at_ms": stamp, "checks": checks}


def make_status_check_job(
    session_factory: sessionmaker, settings: Settings | None = None
) -> Callable[[], Awaitable[dict]]:
    """Coroutine factory registered with the JobRunner (daily cadence).

    The pass body is :func:`run_status_check`; this wrapper records the last-run
    local date under ``STATUS_CHECK_LAST_RUN_KEY`` so a restart or a second
    replica never repeats the pass inside the same local day (W6 review P1-1).
    """
    resolved = settings or get_settings()

    async def _job() -> dict:
        with session_factory() as session:
            last_run_date = job_state(session, JOB_DAILY_STATUS_CHECK).get(
                STATUS_CHECK_LAST_RUN_KEY
            )
        if last_run_date == local_today():
            LOGGER.info("daily status check already ran today (%s); skipping", last_run_date)
            return {"skipped": True}
        result = run_status_check(session_factory, resolved)
        with session_factory() as session:
            state = job_state(session, JOB_DAILY_STATUS_CHECK)
            state[STATUS_CHECK_LAST_RUN_KEY] = local_today()
            put_job_state(session, JOB_DAILY_STATUS_CHECK, state)
            session.commit()
        return result

    return _job
