"""Availability: one evaluator and one writer for bans and cooldowns (ADR-004).

The domain has exactly two measures: a permanent ban and a temporary cooldown.
A cooldown has two shapes, once and recurring (daily/weekly/monthly); both are
first-class and stay supported.

``availability_rules`` is the only write authority. A model row's
``cooldown_until_ms`` is a projection/cache maintained by
``cooldown_until_ms`` view; rendering, the API and the console read the
evaluator below instead of interpreting that column independently. The column
survives because old databases and the row-level "cooldown" action still have a
single scalar to inspect; pre-existing row deadlines were folded into rules by
future deadline into the managed rule on startup.

State vocabulary shared by the API and rendering:

- ``normal`` (active): no active measure;
- ``cooling`` (cooldown): an active cooldown, with its deadline when it has one;
- ``closed`` (disabled): the row is disabled, or an active ban applies.

``closed`` wins over ``cooling``, preserving the old console precedence.

Recurring windows carry a one-shot exception (GLOSSARY §3, 2026-11-19 ruling):
manually enabling a row while one of its own schedule rules is inside the
current window skips THAT window only — ``rule_is_active`` reads the rule's
``skip_until_ms`` (anchored to the window deadline), the rule itself stays and
the next window cools again. The exception dies with the rule row, is cleared
when the schedule is re-applied (update_rule), is written by both 启用
(``enable_model_availability``) and 解除 (``release_model_cooldown`) when they
hit an open window, and expires lazily once the window has passed.

W5 ticket 02 — mutual exclusion: a one-shot cooldown and a periodic window must
never become effective for the same scope at once. A periodic create/update is
rejected with 409 CONFLICT while a one-shot cooldown is active, and a one-shot
cooldown create/change (row 冷却 or a once rule) is rejected while a periodic
window is open; an already-skipped window no longer blocks, so 解除 → set single
is the supported order. Both directions share the helpers below; the rule table
remains the single write authority.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, tzinfo
from enum import StrEnum
from typing import Any

from sqlalchemy import Select, select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.ids import new_id
from l01_core.timeutil import now_ms as utc_now_ms
from l04_repo.orm import (
    AvailabilityRuleORM,
    ModelTargetORM,
    PublicModelORM,
    UpstreamModelORM,
    UpstreamORM,
)
from l04_repo.repository import AVAILABILITY_REPO
from l05_service.aggregates import report_timezone

SCOPE_MODEL_TARGET = "model_target"
SCOPE_UPSTREAM = "upstream"
SCOPE_UPSTREAM_MODEL = "upstream_model"
SCOPE_PUBLIC_MODEL = "public_model"
#: Scopes the evaluator can attribute to model targets.
EVALUATOR_SCOPES = (
    SCOPE_UPSTREAM,
    SCOPE_UPSTREAM_MODEL,
    SCOPE_PUBLIC_MODEL,
    SCOPE_MODEL_TARGET,
)
#: Rule kinds and recurrence options (ADR-004); the API payloads mirror these.
RULE_KINDS: tuple[str, ...] = ("ban", "cooldown")
RULE_RECURRENCES: tuple[str, ...] = ("once", "daily", "weekly", "monthly")
#: Scopes that own a ``cooldown_until_ms`` projection column.
MODEL_SCOPES = (SCOPE_UPSTREAM_MODEL, SCOPE_PUBLIC_MODEL)
#: Note used by the idempotent migration that adopts a legacy row deadline.


class AvailabilityState(StrEnum):
    """The one vocabulary the API, console and rendering share."""

    NORMAL = "normal"
    COOLING = "cooling"
    CLOSED = "closed"


@dataclass(frozen=True, slots=True)
class AvailabilityView:
    """One row's availability as the API/console see it."""

    state: AvailabilityState
    cooldown_until_ms: int = 0
    # > 0 while a schedule rule's current window was skipped by an explicit
    # 启用 (GLOSSARY §3): the row is usable now, the rule stays, the next
    # window cools again. 0 = no active window exception.
    window_skip_until_ms: int = 0

    def as_dict(self) -> dict[str, Any]:
        return {
            "state": self.state.value,
            "cooldown_until_ms": self.cooldown_until_ms,
            "window_skip_until_ms": self.window_skip_until_ms,
        }


@dataclass(frozen=True, slots=True)
class AvailabilitySnapshot:
    """The evaluator's answer at one instant; one snapshot feeds render + API."""

    now_ms: int
    blocked_target_ids: frozenset[str]
    excluded_upstream_model_ids: frozenset[str]
    excluded_public_model_ids: frozenset[str]
    rules_by_scope: Mapping[tuple[str, str], tuple[AvailabilityRuleORM, ...]]
    upstream_id_by_model: Mapping[str, str]
    # Operations timezone the recurring windows were read in (GLOSSARY §3).
    tz: tzinfo = UTC

    def upstream_model_view(self, row: UpstreamModelORM) -> AvailabilityView:
        upstream_id = self.upstream_id_by_model.get(row.id, "")
        return _row_view(
            scope=SCOPE_UPSTREAM_MODEL,
            scope_id=row.id,
            enabled=row.enabled,
            cooldown_until_ms=0,
            now_ms=self.now_ms,
            rules_by_scope=self.rules_by_scope,
            ancestor_scope=(SCOPE_UPSTREAM, upstream_id) if upstream_id else None,
            tz=self.tz,
        )

    def public_model_view(self, row: PublicModelORM) -> AvailabilityView:
        return self.public_model_state(row.id, enabled=bool(row.enabled))

    def public_model_state(self, scope_id: str, *, enabled: bool) -> AvailabilityView:
        """``public_model_view`` for a row known only by id and enabled bit.

        List ordering needs the state of every candidate row before the page is
        fetched (W16 ticket 216); reading two columns instead of whole ORM rows
        keeps that pass cheap while the criterion stays this one view.
        """
        return _row_view(
            scope=SCOPE_PUBLIC_MODEL,
            scope_id=scope_id,
            enabled=enabled,
            cooldown_until_ms=0,
            now_ms=self.now_ms,
            rules_by_scope=self.rules_by_scope,
        )


def rule_is_active(rule: AvailabilityRuleORM, now_ms: int, tz: tzinfo | None = None) -> bool:
    """Evaluate one rule against a wall-clock instant.

    A one-shot window exception (``skip_until_ms`` in the future, GLOSSARY §3)
    suppresses only that schedule rule's current window; bans are human
    decisions and can never be skipped by an enable. Recurring windows are read
    in ``tz`` (the operations timezone, GLOSSARY §3); None means UTC.
    """
    if rule.kind == "ban":
        return True
    if rule.kind != "cooldown":
        raise AppError(ErrorCode.VALIDATION_ERROR, f"未知可用性措施: {rule.kind}")
    if int(rule.skip_until_ms or 0) > now_ms:
        return False
    recurrence = rule.recurrence or "once"
    if recurrence == "once":
        if rule.expires_at_ms is None:
            return True  # a cooldown without deadline never recovers: treat as active ban-like
        return now_ms < rule.expires_at_ms
    schedule = _load_schedule(rule.schedule_json)
    windows = schedule.get("windows", [])
    return _in_any_window(windows, recurrence, now_ms, tz)


def rule_deadline_ms(rule: AvailabilityRuleORM, now_ms: int, tz: tzinfo | None = None) -> int:
    """When an active cooldown recovers (0 for bans, inactive windows and no deadline)."""
    if rule.kind != "cooldown":
        return 0
    recurrence = rule.recurrence or "once"
    if recurrence == "once":
        deadline = int(rule.expires_at_ms or 0)
        return deadline if deadline > now_ms else 0
    if not rule_is_active(rule, now_ms, tz):
        return 0
    return _window_end_ms(
        _load_schedule(rule.schedule_json).get("windows", []), recurrence, now_ms, tz
    )


# ------------------------------------------------------- W5 ticket 02: 互斥 helpers

#: 公开模型没有冷却概念（ADR-025 领域规则）；写入必须给出明确说明而不是静默放行。
PUBLIC_MODEL_COOLDOWN_MESSAGE = "公开模型不支持冷却：冷却只属于上游模型（ADR-025）"


def _owner_column(scope: str) -> Any:
    """Typed owner column for a legacy scope name (four-FK availability table)."""
    return getattr(
        AvailabilityRuleORM,
        {
            SCOPE_UPSTREAM: "upstream_id",
            SCOPE_UPSTREAM_MODEL: "upstream_model_id",
            SCOPE_PUBLIC_MODEL: "public_model_id",
            SCOPE_MODEL_TARGET: "model_target_id",
        }.get(scope, ""),
        None,
    )


def _cooldown_rules_of(session: Session, scope: str, scope_id: str) -> list[AvailabilityRuleORM]:
    """Every cooldown rule written for exactly one scope/id (bans excluded)."""
    column = _owner_column(scope)
    if column is None:
        return []
    return list(
        session.scalars(
            select(AvailabilityRuleORM).where(
                AvailabilityRuleORM.kind == "cooldown",
                column == scope_id,
            )
        ).all()
    )


def active_single_cooldown(
    session: Session,
    *,
    scope: str,
    scope_id: str,
    now_ms: int | None = None,
    tz: tzinfo | None = None,
    exclude_rule_id: str | None = None,
) -> list[AvailabilityRuleORM]:
    """One-shot cooldown rules that are effective for this scope right now."""
    moment = int(now_ms if now_ms is not None else utc_now_ms())
    zone = tz if tz is not None else report_timezone(session)
    return [
        rule
        for rule in _cooldown_rules_of(session, scope, scope_id)
        if rule.id != exclude_rule_id
        and (rule.recurrence or "once") == "once"
        and rule_is_active(rule, moment, zone)
    ]


def active_periodic_window(
    session: Session,
    *,
    scope: str,
    scope_id: str,
    now_ms: int | None = None,
    tz: tzinfo | None = None,
    exclude_rule_id: str | None = None,
) -> list[tuple[AvailabilityRuleORM, int]]:
    """Periodic cooldown rules inside their window right now, with its end.

    A window already skipped by 启用/解除 is not active (rule_is_active returns
    False while skip_until_ms is in the future), which is exactly why a single
    cooldown is allowed again after a skip.
    """
    moment = int(now_ms if now_ms is not None else utc_now_ms())
    zone = tz if tz is not None else report_timezone(session)
    windows: list[tuple[AvailabilityRuleORM, int]] = []
    for rule in _cooldown_rules_of(session, scope, scope_id):
        if rule.id == exclude_rule_id:
            continue
        if (rule.recurrence or "once") == "once":
            continue
        if not rule_is_active(rule, moment, zone):
            continue
        deadline = rule_deadline_ms(rule, moment, zone)
        if deadline > moment:
            windows.append((rule, deadline))
    return windows


def _single_conflict_details(blocking: list[AvailabilityRuleORM]) -> dict[str, Any]:
    """409 details: the blocking single rule ids and when that cooldown ends."""
    return {
        "blocking_rule_ids": [rule.id for rule in blocking],
        "cooldown_until_ms": max((int(rule.expires_at_ms or 0) for rule in blocking), default=0),
        "window_end_ms": 0,
    }


def _window_conflict_details(
    blocking: list[tuple[AvailabilityRuleORM, int]],
) -> dict[str, Any]:
    """409 details: the blocking periodic rule ids and the current window end."""
    return {
        "blocking_rule_ids": [rule.id for rule, _end in blocking],
        "cooldown_until_ms": 0,
        "window_end_ms": max((end for _rule, end in blocking), default=0),
    }


def _assert_cooldown_scope_supported(*, scope: str, kind: str) -> None:
    if kind == "cooldown" and scope == SCOPE_PUBLIC_MODEL:
        raise AppError(ErrorCode.VALIDATION_ERROR, PUBLIC_MODEL_COOLDOWN_MESSAGE)


def _reject_stacking_cooldown(
    session: Session,
    *,
    recurrence: str | None,
    scope: str,
    scope_id: str,
    exclude_rule_id: str | None = None,
    now_ms: int | None = None,
) -> None:
    """Single and periodic cooldowns never stack on the same scope.

    One entry for both directions: a one-shot cooldown refuses to open while a
    periodic window is active, and a periodic rule refuses to be created or
    rescheduled while a single cooldown is in force. Both raise 409 CONFLICT
    with the blocking rule ids and the relevant deadline.
    """
    moment = int(now_ms if now_ms is not None else utc_now_ms())
    zone = report_timezone(session)
    if (recurrence or "once") == "once":
        windows = active_periodic_window(
            session,
            scope=scope,
            scope_id=scope_id,
            now_ms=moment,
            tz=zone,
            exclude_rule_id=exclude_rule_id,
        )
        if windows:
            raise AppError(
                ErrorCode.CONFLICT,
                "周期冷却窗口生效期间不能设置单次冷却；请等窗口结束或先跳过本窗口",
                details=_window_conflict_details(windows),
            )
        return
    actives = active_single_cooldown(
        session,
        scope=scope,
        scope_id=scope_id,
        now_ms=moment,
        tz=zone,
        exclude_rule_id=exclude_rule_id,
    )
    if actives:
        raise AppError(
            ErrorCode.CONFLICT,
            "单次冷却生效期间不能创建或改期周期冷却；请先解除单次冷却",
            details=_single_conflict_details(actives),
        )


def assert_cooldown_mode_available(
    session: Session,
    *,
    kind: str,
    scope: str,
    scope_id: str,
    recurrence: str | None,
    exclude_rule_id: str | None = None,
) -> None:
    """One entry point for the mutual-exclusion gate of a cooldown write.

    Bans are a separate measure and never conflict; cooldown writes go through
    _reject_stacking_cooldown so the single/periodic rule lives in one place.
    """
    if kind != "cooldown":
        return
    _assert_cooldown_scope_supported(scope=scope, kind=kind)
    _reject_stacking_cooldown(
        session,
        recurrence=recurrence,
        scope=scope,
        scope_id=scope_id,
        exclude_rule_id=exclude_rule_id,
    )


def _skip_active_periodic_windows(
    session: Session, *, scope: str, scope_id: str, moment: int, tz: tzinfo | None
) -> tuple[list[str], int]:
    """Write a one-shot exception on every own-scope window open right now.

    Returns the skipped rule ids and the latest skipped window end (0 = none).
    """
    skipped: list[str] = []
    skip_until = 0
    for rule in _cooldown_rules_of(session, scope, scope_id):
        if (rule.recurrence or "once") == "once":
            continue
        if not rule_is_active(rule, moment, tz):
            continue
        deadline = rule_deadline_ms(rule, moment, tz)
        if deadline <= moment:
            continue
        rule.skip_until_ms = deadline
        rule.skip_set_at_ms = moment
        skipped.append(rule.id)
        skip_until = max(skip_until, deadline)
    if skipped:
        session.flush()
    return skipped, skip_until


def evaluate(session: Session, now_ms: int | None = None) -> AvailabilitySnapshot:
    """Evaluate every rule once; render and the API derive everything from this.

    Recurring windows are interpreted in the operations timezone (settings
    `timezone`, GLOSSARY §3), not UTC; the zone rides on the snapshot so every
    view built from it reads the same wall clock.
    """
    moment = int(now_ms if now_ms is not None else utc_now_ms())
    tz = report_timezone(session)
    rules = list(session.scalars(select(AvailabilityRuleORM)).all())
    active = [rule for rule in rules if rule_is_active(rule, moment, tz)]
    rules_by_scope: dict[tuple[str, str], list[AvailabilityRuleORM]] = {}
    for rule in rules:
        rules_by_scope.setdefault((rule.scope, rule.scope_id), []).append(rule)

    targets = list(session.scalars(select(ModelTargetORM)).all())
    models = list(session.scalars(select(UpstreamModelORM)).all())

    targets_by_model: dict[str, set[str]] = {}
    targets_by_public: dict[str, set[str]] = {}
    for target in targets:
        targets_by_model.setdefault(target.upstream_model_id, set()).add(target.id)
        targets_by_public.setdefault(target.public_model_id, set()).add(target.id)
    models_by_upstream: dict[str, set[str]] = {}
    upstream_id_by_model: dict[str, str] = {}
    for model in models:
        models_by_upstream.setdefault(model.upstream_id, set()).add(model.id)
        upstream_id_by_model[model.id] = model.upstream_id

    blocked: set[str] = set()
    excluded_models: set[str] = set()
    excluded_public: set[str] = set()
    for rule in active:
        if rule.scope == SCOPE_UPSTREAM:
            for model_id in models_by_upstream.get(rule.scope_id, ()):
                excluded_models.add(model_id)
                blocked.update(targets_by_model.get(model_id, ()))
        elif rule.scope == SCOPE_UPSTREAM_MODEL:
            excluded_models.add(rule.scope_id)
            blocked.update(targets_by_model.get(rule.scope_id, ()))
        elif rule.scope == SCOPE_PUBLIC_MODEL:
            excluded_public.add(rule.scope_id)
            blocked.update(targets_by_public.get(rule.scope_id, ()))
        elif rule.scope == SCOPE_MODEL_TARGET:
            blocked.add(rule.scope_id)
        else:
            raise AppError(ErrorCode.VALIDATION_ERROR, f"未知可用性 scope: {rule.scope}")

    return AvailabilitySnapshot(
        now_ms=moment,
        tz=tz,
        blocked_target_ids=frozenset(blocked),
        excluded_upstream_model_ids=frozenset(excluded_models),
        excluded_public_model_ids=frozenset(excluded_public),
        rules_by_scope={key: tuple(value) for key, value in rules_by_scope.items()},
        upstream_id_by_model=upstream_id_by_model,
    )


def blocked_target_ids(session: Session, now_ms: int) -> set[str]:
    """Compatibility wrapper; new code should keep the snapshot and use all of it."""
    return set(evaluate(session, now_ms).blocked_target_ids)


def effective_availability_state(
    session: Session, at_ms: int | None = None
) -> dict[str, list[str]]:
    """Render-relevant availability exclusions at one instant (R22).

    Uses the single evaluator for bans, one-shot cooldowns, recurring windows and
    window skips. The three sorted id sets are exactly what ``evaluate`` hands
    rendering to exclude upstream models, public models and members; deadlines
    themselves are not part of the gateway artifact. A stable digest of this
    value therefore answers "which effective availability state was last
    applied?" without relying on adjacent time samples or transition edges.
    """
    moment = int(at_ms if at_ms is not None else utc_now_ms())
    snapshot = evaluate(session, moment)
    return {
        "blocked_target_ids": sorted(snapshot.blocked_target_ids),
        "excluded_upstream_model_ids": sorted(snapshot.excluded_upstream_model_ids),
        "excluded_public_model_ids": sorted(snapshot.excluded_public_model_ids),
    }


def effective_availability_signature(session: Session, at_ms: int | None = None) -> str:
    """Deterministic signature of the effective availability state (R22)."""
    state = effective_availability_state(session, at_ms)
    canonical = json.dumps(state, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return "v1:" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def ban_closed_ids(
    snapshot: AvailabilitySnapshot,
) -> tuple[frozenset[str], frozenset[str]]:
    """Ids painted CLOSED because a ban is in effect, without touching the DB.

    Returns (upstream_model_ids, public_model_ids) under the same rule the row
    view uses: an upstream model is closed when its own row or its upstream
    carries a ban; a public model when its own row does. Cooling rows are
    deliberately absent - a cooldown is not 关闭, so closed-last ordering must
    not move cooling rows - which is why this walks rules_by_scope instead of
    the snapshot's excluded_*_ids (those also carry cooldowns).
    """
    upstream_bans = {
        scope_id
        for (scope, scope_id), rules in snapshot.rules_by_scope.items()
        if scope == SCOPE_UPSTREAM and any(rule.kind == "ban" for rule in rules)
    }
    closed_models = {
        model_id
        for model_id, upstream_id in snapshot.upstream_id_by_model.items()
        if upstream_id in upstream_bans
    }
    closed_public: set[str] = set()
    for (scope, scope_id), rules in snapshot.rules_by_scope.items():
        if not any(rule.kind == "ban" for rule in rules):
            continue
        if scope == SCOPE_UPSTREAM_MODEL:
            closed_models.add(scope_id)
        elif scope == SCOPE_PUBLIC_MODEL:
            closed_public.add(scope_id)
    return frozenset(closed_models), frozenset(closed_public)


def non_normal_enabled_public_model_ids(
    session: Session, candidates: Select, snapshot: AvailabilitySnapshot
) -> frozenset[str]:
    """Ids of the *enabled* candidate public models whose availability is not normal.

    The tail set of the public-model list when it is sorted by name (W16 ticket
    216, GLOSSARY 「可用性状态非 normal 置尾」). Unlike ``ban_closed_ids`` it is
    decided row by row through the availability view, so a cooling row is tailed
    too, and a row whose cooldown window was skipped is normal and stays in place.
    Disabled rows are left out on purpose: the list marks those by the ``enabled``
    column in SQL, which keeps this id list down to the rule-affected rows. Only
    the id and enabled columns are read - no ORM row is built for the candidate set.
    """
    rows = session.execute(
        candidates.with_only_columns(PublicModelORM.id, PublicModelORM.enabled)
    ).all()
    return frozenset(
        row.id
        for row in rows
        if row.enabled
        and snapshot.public_model_state(row.id, enabled=True).state is not AvailabilityState.NORMAL
    )


def create_rule(
    session: Session,
    *,
    kind: str,
    scope: str,
    scope_id: str,
    recurrence: str | None = None,
    expires_at_ms: int | None = None,
    schedule_json: str | None = None,
    note: str = "",
) -> AvailabilityRuleORM:
    """Validate and persist one rule, then refresh its projection."""
    validate_rule_payload(
        session,
        kind=kind,
        scope=scope,
        scope_id=scope_id,
        recurrence=recurrence,
        expires_at_ms=expires_at_ms,
        schedule_json=schedule_json,
    )
    assert_cooldown_mode_available(
        session,
        kind=kind,
        scope=scope,
        scope_id=scope_id,
        recurrence=recurrence,
    )
    rule = AvailabilityRuleORM(
        id=new_id("rule"),
        kind=kind,
        scope=scope,
        scope_id=scope_id,
        recurrence=recurrence,
        expires_at_ms=expires_at_ms,
        schedule_json=schedule_json,
        note=note or "",
        created_at_ms=utc_now_ms(),
    )
    AVAILABILITY_REPO.add(session, rule)
    session.flush()
    return rule


#: Fields whose change re-runs the mutual-exclusion gate (ticket 02: note-only 放行).
STRUCTURAL_RULE_FIELDS = (
    "kind",
    "scope",
    "scope_id",
    "recurrence",
    "expires_at_ms",
    "schedule_json",
)


def update_rule(session: Session, rule_id: str, changes: Mapping[str, Any]) -> AvailabilityRuleORM:
    """Partially update a rule; the merged row is re-validated as a whole.

    Strong conflict validation only runs when an effective field actually
    changes: a note-only edit must pass even while the row is in conflict, and
    re-sending an unchanged value is not a change.
    """
    rule = AVAILABILITY_REPO.get(session, rule_id)
    if rule is None:
        raise AppError(ErrorCode.NOT_FOUND, f"可用性规则不存在：{rule_id}")
    merged: dict[str, Any] = {
        "kind": rule.kind,
        "scope": rule.scope,
        "scope_id": rule.scope_id,
        "recurrence": rule.recurrence,
        "expires_at_ms": rule.expires_at_ms,
        "schedule_json": rule.schedule_json,
    }
    for field in STRUCTURAL_RULE_FIELDS:
        if field in changes:
            merged[field] = changes[field]
    validate_rule_payload(session, **merged)
    structural_changed = any(
        merged[field] != getattr(rule, field) for field in STRUCTURAL_RULE_FIELDS
    )
    if structural_changed:
        assert_cooldown_mode_available(
            session,
            kind=merged["kind"],
            scope=merged["scope"],
            scope_id=merged["scope_id"],
            recurrence=merged["recurrence"],
            exclude_rule_id=rule.id,
        )
    for field, value in merged.items():
        setattr(rule, field, value)
    if "note" in changes:
        rule.note = changes["note"] or ""
    if structural_changed:
        # Re-applying the rule invalidates the anchored window exception
        # (GLOSSARY §3: 重新应用规则清除例外); note-only edits keep it.
        rule.skip_until_ms = 0
        rule.skip_set_at_ms = 0
    session.flush()
    return rule


def delete_rule(session: Session, rule_id: str) -> None:
    """Delete a rule and refresh the projection of its scope."""
    rule = AVAILABILITY_REPO.get(session, rule_id)
    if rule is None:
        raise AppError(ErrorCode.NOT_FOUND, f"可用性规则不存在：{rule_id}")
    AVAILABILITY_REPO.delete(session, rule)
    session.flush()


def validate_cooldown_until(until_ms: int | None) -> int:
    """Normalize a row-cooldown deadline; a non-zero value must be in the future."""
    deadline = int(until_ms or 0)
    if deadline and deadline <= utc_now_ms():
        raise AppError(ErrorCode.VALIDATION_ERROR, "冷却截止时间必须晚于当前时间")
    return deadline


def set_model_cooldown(session: Session, *, scope: str, scope_id: str, until_ms: int | None) -> int:
    """Set/release the row-level cooldown through its single managed rule.

    This is the write path behind the model page's 冷却/解除 actions. The API
    keeps accepting ``cooldown_until_ms`` so existing clients (and the compiled
    frontend) keep working, but the value lands in the rule table, never as a
    second source of truth.
    """
    if scope not in MODEL_SCOPES:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"scope 必须是 {'/'.join(MODEL_SCOPES)}，得到 {scope!r}",
        )
    deadline = validate_cooldown_until(until_ms)
    _require_scope_id(session, scope, scope_id)
    if deadline:
        # 冷却只属于上游模型（ADR-025）; setting a row cooldown is a单次 write and
        # must not stack on an open periodic window (ticket 02). The same entry
        # also keeps the public-model scope rejection next to the write path.
        assert_cooldown_mode_available(
            session,
            kind="cooldown",
            scope=scope,
            scope_id=scope_id,
            recurrence="once",
        )
    managed_id = row_cooldown_rule_id(scope, scope_id)
    rule = session.get(AvailabilityRuleORM, managed_id)
    if deadline:
        if rule is None:
            rule = AvailabilityRuleORM(
                id=managed_id,
                kind="cooldown",
                scope=scope,
                scope_id=scope_id,
                recurrence="once",
                expires_at_ms=deadline,
                schedule_json=None,
                note="",
                created_at_ms=utc_now_ms(),
            )
            AVAILABILITY_REPO.add(session, rule)
        else:
            rule.kind = "cooldown"
            rule.recurrence = "once"
            rule.expires_at_ms = deadline
            rule.schedule_json = None
    else:
        if rule is not None:
            AVAILABILITY_REPO.delete(session, rule)
    session.flush()
    return deadline


def release_model_cooldown(
    session: Session, *, scope: str, scope_id: str, now_ms: int | None = None
) -> dict[str, Any] | None:
    """解除: clear the effective cooldown without deleting periodic rules.

    Ticket 02 semantics (ADR-027 取代 ADR-004 的叠加口径):
    the managed once-cooldown is deleted; when one of the scope's own periodic
    rules is inside its window right now, that window gets the one-shot skip
    exception instead — the rule and its schedule stay and the next window
    cools again (GLOSSARY §3). A row that was already skipped keeps its
    anchored exception. Returns the skip hint payload, or None when no window
    had to be skipped.
    """
    if scope not in MODEL_SCOPES:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"scope 必须是 {'/'.join(MODEL_SCOPES)}，得到 {scope!r}",
        )
    moment = int(now_ms if now_ms is not None else utc_now_ms())
    tz = report_timezone(session)
    skipped, skip_until = _skip_active_periodic_windows(
        session, scope=scope, scope_id=scope_id, moment=moment, tz=tz
    )
    set_model_cooldown(session, scope=scope, scope_id=scope_id, until_ms=0)
    if not skipped:
        return None
    return {
        "rule_ids": skipped,
        "skip_until_ms": skip_until,
        "message": "本次解除仅跳过当前窗口，后续窗口照常",
    }


def enable_model_availability(
    session: Session, *, scope: str, scope_id: str, now_ms: int | None = None
) -> dict[str, Any] | None:
    """Write path behind 启用: release the row cooldown + skip the current window.

    The router clears the row's ``enabled`` flag itself. Here the managed
    once-cooldown is removed (old reset semantics) and, when one of the scope's
    own schedule rules is inside its window right now, a one-shot exception
    (``skip_until_ms`` = that window's deadline) suppresses exactly that window:
    the rule stays and later windows cool again (GLOSSARY §3, 2026-11-19
    ruling). Returns the API hint payload, or None when nothing was skipped.
    """
    if scope not in MODEL_SCOPES:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"scope 必须是 {'/'.join(MODEL_SCOPES)}，得到 {scope!r}",
        )
    moment = int(now_ms if now_ms is not None else utc_now_ms())
    tz = report_timezone(session)
    skipped, skip_until = _skip_active_periodic_windows(
        session, scope=scope, scope_id=scope_id, moment=moment, tz=tz
    )
    # The projection refresh inside set_model_cooldown sees the freshly set
    # skips, so a skipped window contributes no cooldown_until_ms.
    set_model_cooldown(session, scope=scope, scope_id=scope_id, until_ms=0)
    if not skipped:
        return None
    return {
        "rule_ids": skipped,
        "skip_until_ms": skip_until,
        "message": "本次启用仅跳过当前窗口，后续窗口照常",
    }


def row_cooldown_rule_id(scope: str, scope_id: str) -> str:
    """Deterministic id for the rule that mirrors a model row's own cooldown."""
    digest = hashlib.sha256(f"{scope}:{scope_id}".encode()).hexdigest()[:32]
    return f"rule_row_{digest}"


def rules_changed_since(
    session: Session, since_ms: int, now_ms: int | None = None
) -> list[AvailabilityRuleORM]:
    """Cooldown rules whose effective state changed in (since_ms, now].

    Covers once-expiry and recurring-window boundaries, plus a window exception
    created by 启用 (skip_set_at_ms): the skip is stored state, so comparing
    stored-state activity alone would retroactively hide the transition. The
    render job uses this to know when the data plane must be refreshed.
    """
    moment = int(now_ms if now_ms is not None else utc_now_ms())
    tz = report_timezone(session)
    rules = list(
        session.scalars(
            select(AvailabilityRuleORM).where(AvailabilityRuleORM.kind == "cooldown")
        ).all()
    )
    return [
        rule
        for rule in rules
        if rule_is_active(rule, since_ms, tz) != rule_is_active(rule, moment, tz)
        or since_ms < int(rule.skip_set_at_ms or 0) <= moment
    ]


def validate_rule_payload(
    session: Session,
    *,
    kind: str,
    scope: str,
    scope_id: str,
    recurrence: str | None,
    expires_at_ms: int | None,
    schedule_json: str | None,
) -> None:
    """Structural checks at creation time; 判据 per GLOSSARY §3.

    The scope is validated here, not at render time: an unroutable rule must fail
    the create call (422 with a real message) instead of exploding when the next
    configuration is rendered.
    """
    if kind not in {"ban", "cooldown"}:
        raise AppError(ErrorCode.VALIDATION_ERROR, f"kind 只能是 ban 或 cooldown，收到 {kind!r}")
    if scope not in EVALUATOR_SCOPES:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"scope 必须是 {'/'.join(EVALUATOR_SCOPES)}，得到 {scope!r}",
        )
    if not scope_id:
        raise AppError(ErrorCode.VALIDATION_ERROR, "scope_id 不能为空（要作用到哪个模型或上游）")
    _require_scope_id(session, scope, scope_id)
    if kind == "ban":
        return
    rec = recurrence or "once"
    if rec not in {"once", "daily", "weekly", "monthly"}:
        raise AppError(
            ErrorCode.VALIDATION_ERROR, "recurrence 只能是 once / daily / weekly / monthly"
        )
    if rec == "once" and expires_at_ms is None:
        raise AppError(ErrorCode.VALIDATION_ERROR, "一次性冷却必须提供 expires_at_ms")
    if rec in {"daily", "weekly", "monthly"}:
        schedule = _load_schedule(schedule_json)
        if not schedule.get("windows"):
            raise AppError(ErrorCode.VALIDATION_ERROR, "周期冷却必须提供 schedule_json.windows")


def _row_view(
    *,
    scope: str,
    scope_id: str,
    enabled: bool,
    cooldown_until_ms: int | None,
    now_ms: int,
    rules_by_scope: Mapping[tuple[str, str], tuple[AvailabilityRuleORM, ...]],
    ancestor_scope: tuple[str, str] | None = None,
    tz: tzinfo | None = None,
) -> AvailabilityView:
    if not enabled:
        return AvailabilityView(AvailabilityState.CLOSED)
    rules = list(rules_by_scope.get((scope, scope_id), ()))
    if ancestor_scope is not None:
        rules.extend(rules_by_scope.get(ancestor_scope, ()))
    active = [rule for rule in rules if rule_is_active(rule, now_ms, tz)]
    if any(rule.kind == "ban" for rule in active):
        return AvailabilityView(AvailabilityState.CLOSED)
    deadlines = [rule_deadline_ms(rule, now_ms, tz) for rule in active if rule.kind == "cooldown"]
    skips = [
        int(rule.skip_until_ms or 0) for rule in rules if int(rule.skip_until_ms or 0) > now_ms
    ]
    window_skip = max(skips, default=0)
    if deadlines:
        return AvailabilityView(AvailabilityState.COOLING, max(deadlines), window_skip)
    return AvailabilityView(AvailabilityState.NORMAL, 0, window_skip)


def _require_scope_id(session: Session, scope: str, scope_id: str) -> None:
    """The referenced entity must exist, so a typo fails at create instead of silently no-oping."""
    models = {
        SCOPE_UPSTREAM: UpstreamORM,
        SCOPE_UPSTREAM_MODEL: UpstreamModelORM,
        SCOPE_PUBLIC_MODEL: PublicModelORM,
        SCOPE_MODEL_TARGET: ModelTargetORM,
    }
    model = models[scope]
    if session.get(model, scope_id) is None:
        raise AppError(ErrorCode.VALIDATION_ERROR, f"scope_id 指向的 {scope} 不存在：{scope_id}")


def _load_schedule(schedule_json: str | None) -> dict[str, Any]:
    if not schedule_json:
        return {}
    try:
        parsed = json.loads(schedule_json)
    except json.JSONDecodeError as exc:
        raise AppError(ErrorCode.VALIDATION_ERROR, "schedule_json 不是合法 JSON") from exc
    if not isinstance(parsed, dict):
        raise AppError(ErrorCode.VALIDATION_ERROR, "schedule_json 必须是对象")
    return parsed


def _in_any_window(
    windows: list[Any], recurrence: str, now_ms: int, tz: tzinfo | None = None
) -> bool:
    return _matching_window(windows, recurrence, now_ms, tz) is not None


def _matching_window(
    windows: list[Any], recurrence: str, now_ms: int, tz: tzinfo | None = None
) -> dict[str, Any] | None:
    moment = datetime.fromtimestamp(now_ms / 1000, tz=tz or UTC)
    minutes_now = moment.hour * 60 + moment.minute
    for window in windows:
        if not isinstance(window, dict):
            continue
        start = _parse_hhmm(window.get("start", "00:00"))
        end = _parse_hhmm(window.get("end", "23:59"))
        if not _time_in_window(minutes_now, start, end):
            continue
        # A cross-midnight window still belongs to the day it STARTED, so its
        # weekly/monthly filter is tested against yesterday after midnight.
        started = moment - timedelta(days=1) if start >= end and minutes_now < end else moment
        days = window.get("days")
        if recurrence == "weekly" and days and started.isoweekday() not in days:
            continue
        month_days = window.get("days_of_month")
        if recurrence == "monthly" and month_days and started.day not in month_days:
            continue
        return window
    return None


def _window_end_ms(
    windows: list[Any], recurrence: str, now_ms: int, tz: tzinfo | None = None
) -> int:
    """End of the window containing ``now_ms``, or 0 when no window matches.

    The end instant is built in ``tz`` (the operations timezone), so a 02:00-04:00
    window means 02:00-04:00 local time, not UTC (GLOSSARY §3).
    """
    zone = tz or UTC
    window = _matching_window(windows, recurrence, now_ms, tz)
    if window is None:
        return 0
    start = _parse_hhmm(window.get("start", "00:00"))
    end = _parse_hhmm(window.get("end", "23:59"))
    moment = datetime.fromtimestamp(now_ms / 1000, tz=zone)
    minutes_now = moment.hour * 60 + moment.minute
    # Half-open [start, end); end <= start crosses midnight (start == end is a full
    # day). A cross-midnight window that began yesterday ends TODAY, not tomorrow.
    end_minutes = end
    if start >= end:
        day_offset = 1 if minutes_now >= start else 0
    else:
        day_offset = 0
    if end_minutes >= 24 * 60:
        end_minutes = 0
        day_offset += 1
    target = (moment + timedelta(days=day_offset)).date()
    end_at = datetime(
        target.year, target.month, target.day, end_minutes // 60, end_minutes % 60, tzinfo=zone
    )
    return int(end_at.timestamp() * 1000)


def _time_in_window(minutes_now: int, start: int, end: int) -> bool:
    """Half-open [start, end) window; windows may cross midnight (end <= start)."""
    if start == end:
        return True
    if start < end:
        return start <= minutes_now < end
    return minutes_now >= start or minutes_now < end


def _parse_hhmm(text: str) -> int:
    parts = str(text).split(":")
    if len(parts) != 2:
        raise AppError(ErrorCode.VALIDATION_ERROR, f"时间必须是 HH:MM，得到 {text!r}")
    try:
        return int(parts[0]) * 60 + int(parts[1])
    except ValueError as exc:
        raise AppError(ErrorCode.VALIDATION_ERROR, f"时间必须是 HH:MM，得到 {text!r}") from exc
