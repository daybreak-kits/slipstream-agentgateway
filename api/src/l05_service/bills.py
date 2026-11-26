"""User-level bill aggregation (ticket 17): my spend and subtree rollups.

This module is the single implementation behind 我的花费, so the page, the
settings tile and the API agree on the scope rule from `l05_service.user_tree`:
every account sees its own node; a role with `billing:subtree` sees its whole
descendant tree; an unrestricted 管理用户 sees every user.

Money is summed per native currency and converted into `report_currency` with
the latest manual fx snapshot (the same rule as `prices.margin_report`). A
missing rate keeps the converted total unknown instead of guessing; the caller
never sees a made-up number.

W10 ticket 47 (丙-2) folds the aggregation into the database: the four result
groups (summary / series / by user / by model) are each one GROUP BY over the
window, so a 30-day 100k-event range no longer materialises 100k ORM rows. The
day buckets are still computed at query time from the report timezone, exactly
like the dashboard series (`aggregates.build_timeseries`): the local wall-clock
instant is derived in SQL from the window's UTC-offset segments. One documented
approximation comes from that shared rule: a repeated local hour (DST fall-back)
lands in one bucket instead of two, while day buckets stay exact.
"""

from __future__ import annotations

import json
from collections import defaultdict
from dataclasses import dataclass, field

from sqlalchemy import and_, case, false, func, or_, select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l04_repo.orm import GatewayUsageEventORM, PublicModelORM, UserORM
from l04_repo.repository import get_settings_row
from l05_service import aggregates, money, user_tree
from l05_service.auth import Principal

MICRO = money.MICRO
SCOPE_KEYS = ("self", "subtree")


@dataclass
class _Bucket:
    """One summary / series point / dimension row: counters plus native money."""

    requests: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    unpriced: int = 0
    charges: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    costs: dict[str, int] = field(default_factory=lambda: defaultdict(int))


def _currency(value: str | None) -> str:
    return (value or "").strip().upper()


def _rates(session: Session) -> tuple[str, dict[str, int]]:
    """Report currency plus the latest fx rate per currency (report currency = 1)."""
    row = get_settings_row(session)
    report_currency = _currency(row.report_currency) or "USD"
    rates: dict[str, int] = {report_currency: MICRO}
    try:
        stored = json.loads(row.fx_rates_json or "{}")
    except (TypeError, ValueError):
        stored = {}
    for code, entry in stored.items() if isinstance(stored, dict) else ():
        try:
            rate = int(entry["rate_micro"]) if isinstance(entry, dict) else int(entry)
        except (KeyError, TypeError, ValueError):
            continue
        normalized = _currency(code)
        if normalized:
            rates.setdefault(normalized, rate)
    return report_currency, rates


def _money(bucket: _Bucket, rates: dict[str, int], report_currency: str) -> dict:
    codes = sorted(set(bucket.charges) | set(bucket.costs))
    by_currency = {
        code: {
            "charge_micro": bucket.charges.get(code, 0),
            "cost_micro": bucket.costs.get(code, 0),
        }
        for code in codes
    }
    missing = [code for code in codes if code not in rates]
    if missing:
        return {
            "currency": report_currency,
            "charge_micro": None,
            "cost_micro": None,
            "margin_micro": None,
            "by_currency": by_currency,
            "fx_missing": missing,
        }
    charge_micro = sum(
        money.convert(bucket.charges.get(code, 0), code, rates) or 0 for code in codes
    )
    cost_micro = sum(money.convert(bucket.costs.get(code, 0), code, rates) or 0 for code in codes)
    return {
        "currency": report_currency,
        "charge_micro": charge_micro,
        "cost_micro": cost_micro,
        "margin_micro": charge_micro - cost_micro,
        "by_currency": by_currency,
        "fx_missing": [],
    }


def _body(bucket: _Bucket, rates: dict[str, int], report_currency: str, **extra) -> dict:
    payload = dict(extra)
    payload.update(
        {
            "requests": bucket.requests,
            "input_tokens": bucket.input_tokens,
            "output_tokens": bucket.output_tokens,
            "unpriced": bucket.unpriced,
        }
    )
    payload.update(_money(bucket, rates, report_currency))
    return payload


# ------------------------------------------------------------ SQL aggregation
# One GROUP BY per result group. The money columns keep the per-event rule the
# old Python loop applied in _add(): a charge counts only when it carries an
# amount, a non-empty currency and an ok/free status; a cost counts only in ok
# status. Grouping by the (charge currency, cost currency) pair keeps the native
# per-currency sums the fx conversion needs: every event lands in exactly one
# group, so the counter columns add up across groups.


def _money_conditions():
    """The two SQL predicates behind _add()'s money rules."""
    event = GatewayUsageEventORM
    charge_ok = and_(
        event.charge_amount_micro.is_not(None),
        func.trim(event.charge_currency) != "",
        event.charge_status.in_(("ok", "free")),
    )
    cost_ok = and_(
        event.cost_status == "ok",
        event.cost_amount_micro.is_not(None),
        func.trim(event.cost_currency) != "",
    )
    return charge_ok, cost_ok


def _spend_rows(session: Session, clauses: list, *, key=None):
    """Rows of (optional group key + currency pair + counters) for one group shape."""
    event = GatewayUsageEventORM
    charge_ok, cost_ok = _money_conditions()
    charge_currency = case((charge_ok, func.upper(func.trim(event.charge_currency))), else_=None)
    cost_currency = case((cost_ok, func.upper(func.trim(event.cost_currency))), else_=None)
    unpriced = or_(
        event.billed_at_ms.is_(None),
        event.charge_status == "unpriced",
        event.cost_status == "unpriced",
    )
    columns = [
        func.count().label("requests"),
        func.coalesce(func.sum(event.input_tokens), 0).label("input_tokens"),
        func.coalesce(func.sum(event.output_tokens), 0).label("output_tokens"),
        func.coalesce(func.sum(case((unpriced, 1), else_=0)), 0).label("unpriced"),
        func.coalesce(func.sum(case((charge_ok, event.charge_amount_micro), else_=0)), 0).label(
            "charge_micro"
        ),
        charge_currency.label("charge_currency"),
        func.coalesce(func.sum(case((cost_ok, event.cost_amount_micro), else_=0)), 0).label(
            "cost_micro"
        ),
        cost_currency.label("cost_currency"),
    ]
    statement = select(*columns).where(*clauses).group_by(charge_currency, cost_currency)
    if key is not None:
        statement = (
            select(key.label("group_key"), *columns)
            .where(*clauses)
            .group_by(key, charge_currency, cost_currency)
        )
    return session.execute(statement).all()


def _add_rows(bucket: _Bucket, rows) -> None:
    """Fold grouped SQL rows into one bucket (counters add, money adds per code)."""
    for row in rows:
        bucket.requests += int(row.requests)
        bucket.input_tokens += int(row.input_tokens)
        bucket.output_tokens += int(row.output_tokens)
        bucket.unpriced += int(row.unpriced)
        if row.charge_currency:
            # A zero-amount currency still owns its slot: the legacy loop also
            # created the key and reported it under by_currency/fx_missing.
            bucket.charges[str(row.charge_currency)] += int(row.charge_micro)
        if row.cost_currency:
            bucket.costs[str(row.cost_currency)] += int(row.cost_micro)


def _local_bucket_key(tz, from_ms: int, to_ms: int, bucket: str):
    """SQL expression: the local wall-clock bucket number of an event."""
    event = GatewayUsageEventORM
    segments = aggregates._offset_segments(tz, from_ms, to_ms)
    if len(segments) == 1:
        local_ms = event.started_at_ms + segments[0][2]
    else:
        local_ms = event.started_at_ms + case(
            *[(event.started_at_ms >= end, offset) for _start, end, offset in segments[:-1]],
            else_=segments[-1][2],
        )
    return local_ms // aggregates._UNIT_MS[bucket]


def my_spend(
    session: Session,
    principal: Principal,
    *,
    range_key: str = "30d",
    scope: str = "self",
    user_id: str = "",
    tz_name: str | None = None,
    window: tuple[int, int] | None = None,
) -> dict:
    """Aggregate spend/cost for the caller's own node or its visible subtree."""
    scope_key = (scope or "self").strip().lower()
    if scope_key not in SCOPE_KEYS:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"scope must be one of {SCOPE_KEYS}",
            details={"scope": scope},
        )
    if scope_key == "subtree" and "billing:subtree" not in principal.permissions:
        raise AppError(
            ErrorCode.FORBIDDEN,
            "无权查看下级花费",
            details={"scope": scope_key},
        )

    tz = aggregates.resolve_timezone(tz_name) if tz_name else aggregates.report_timezone(session)
    if window is not None:
        # Explicit window (spec 93): same auto-bucket rule as /reports/timeseries.
        from_ms, to_ms = window
        range_key = "custom"
        bucket = "hour" if to_ms - from_ms <= 48 * 3_600_000 else "day"
    else:
        from_ms, to_ms, bucket = aggregates.resolve_range(range_key, tz)

    node = user_tree.principal_node(session, principal)
    selected = user_tree.get_visible(session, principal, user_id) if user_id else None
    all_users = False
    if selected is not None:
        target = selected
        ids: frozenset[str] | None = (
            frozenset(user_tree.descendant_ids(session, selected.id))
            if scope_key == "subtree"
            else frozenset({selected.id})
        )
    elif scope_key == "subtree":
        # None means "every user" for an unrestricted 管理用户; an agent gets
        # exactly its own subtree, and a plain user never reaches this branch.
        ids = user_tree.visible_ids(session, principal)
        all_users = ids is None
        target = node if ids is not None else None
    else:
        target = node
        ids = frozenset({node.id}) if node is not None else frozenset()

    clauses = [
        GatewayUsageEventORM.started_at_ms >= from_ms,
        GatewayUsageEventORM.started_at_ms < to_ms,
        GatewayUsageEventORM.charge_user_id.is_not(None),
    ]
    if ids is not None:
        # A login with no visible node reads an empty page, never an unscoped one.
        clauses.append(GatewayUsageEventORM.charge_user_id.in_(sorted(ids)) if ids else false())

    starts = aggregates.bucket_starts(from_ms, to_ms, bucket, tz)
    series = [_Bucket() for _ in starts]
    summary = _Bucket()
    by_user: dict[str, _Bucket] = {}
    by_model: dict[str, _Bucket] = {}

    _add_rows(summary, _spend_rows(session, clauses))
    for row in _spend_rows(session, clauses, key=GatewayUsageEventORM.charge_user_id):
        _add_rows(by_user.setdefault(row.group_key or "", _Bucket()), [row])
    for row in _spend_rows(session, clauses, key=GatewayUsageEventORM.public_model_id):
        _add_rows(by_model.setdefault(row.group_key or "", _Bucket()), [row])
    if starts:
        bucket_keys = aggregates._key_of_position(starts, bucket, tz)
        bucket_key = _local_bucket_key(tz, from_ms, to_ms, bucket)
        for row in _spend_rows(session, clauses, key=bucket_key):
            position = min(
                aggregates._position_of_key(bucket_keys, int(row.group_key)), len(starts) - 1
            )
            _add_rows(series[position], [row])

    user_names = {row.id: row.name for row in session.scalars(select(UserORM)).all()}
    model_names = {row.id: row.name for row in session.scalars(select(PublicModelORM)).all()}
    report_currency, rates = _rates(session)

    by_user_rows = [
        _body(
            item,
            rates,
            report_currency,
            id=user_id_key,
            name=user_names.get(user_id_key, user_id_key or "未绑定用户"),
        )
        for user_id_key, item in sorted(
            by_user.items(),
            key=lambda pair: (-sum(pair[1].charges.values()), pair[0]),
        )
    ]
    by_model_rows = [
        _body(
            item,
            rates,
            report_currency,
            id=model_id,
            name=model_names.get(model_id, model_id or "未指定模型"),
        )
        for model_id, item in sorted(
            by_model.items(),
            key=lambda pair: (-sum(pair[1].charges.values()), pair[0]),
        )
    ]
    series_rows = [
        _body(
            item,
            rates,
            report_currency,
            start_ms=start,
            label=aggregates.bucket_label(start, bucket, tz),
        )
        for start, item in zip(starts, series, strict=True)
    ]

    return {
        "range": range_key,
        "bucket": bucket,
        "timezone": str(tz),
        "from_ms": from_ms,
        "to_ms": to_ms,
        "scope": scope_key,
        "all_users": all_users,
        "user": (
            None
            if target is None or all_users
            else {"id": target.id, "name": target.name, "role": target.role}
        ),
        "summary": _body(summary, rates, report_currency),
        "series": series_rows,
        "by_user": by_user_rows,
        "by_model": by_model_rows,
    }
