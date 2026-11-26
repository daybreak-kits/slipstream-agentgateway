"""票47 丙-2 对等测试：「我的花费」的 SQL 聚合与旧 Python 循环逐字段一致。

旧实现（票 47 开工时的 bills.my_spend：把区间明细整段读进内存再逐行累加）以
`_legacy_my_spend` 的形式原样保留在本文件里，只用于对照；每条用例让两版实现跑同一
份夹具并断言 payload 完全相等。另一个用例锁定「改在数据库里聚合」这件事本身：命中
gateway_usage_events 的每条语句都必须带 GROUP BY，不能把明细行拉回 Python。
"""

from __future__ import annotations

import json
from bisect import bisect_right
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from l04_repo.orm import GatewayUsageEventORM, PublicModelORM, UserORM
from l04_repo.repository import ensure_settings_row, get_settings_row
from l05_service import aggregates, bills, money, rbac, user_tree
from l05_service.auth import Principal

TZ = ZoneInfo("Asia/Shanghai")
AT = int(datetime(2026, 3, 10, 12, 0, tzinfo=TZ).timestamp() * 1000)
MICRO = money.MICRO


def _local_ms(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> int:
    return int(datetime(year, month, day, hour, minute, tzinfo=TZ).timestamp() * 1000)


# ---------------------------------------------------------- legacy copy (票47 前)
# Verbatim transcription of bills.my_spend before the SQL rewrite; kept ONLY for
# this parity suite (same convention as test_reports_sql_parity.py).


@dataclass
class _LegacyBucket:
    requests: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    unpriced: int = 0
    charges: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    costs: dict[str, int] = field(default_factory=lambda: defaultdict(int))


def _legacy_currency(value: str | None) -> str:
    return (value or "").strip().upper()


def _legacy_rates(session: Session) -> tuple[str, dict[str, int]]:
    row = get_settings_row(session)
    report_currency = _legacy_currency(row.report_currency) or "USD"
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
        normalized = _legacy_currency(code)
        if normalized:
            rates.setdefault(normalized, rate)
    return report_currency, rates


def _legacy_money(bucket: _LegacyBucket, rates: dict[str, int], report_currency: str) -> dict:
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


def _legacy_body(
    bucket: _LegacyBucket, rates: dict[str, int], report_currency: str, **extra
) -> dict:
    payload = dict(extra)
    payload.update(
        {
            "requests": bucket.requests,
            "input_tokens": bucket.input_tokens,
            "output_tokens": bucket.output_tokens,
            "unpriced": bucket.unpriced,
        }
    )
    payload.update(_legacy_money(bucket, rates, report_currency))
    return payload


def _legacy_add(bucket: _LegacyBucket, row: GatewayUsageEventORM) -> None:
    bucket.requests += 1
    bucket.input_tokens += int(row.input_tokens or 0)
    bucket.output_tokens += int(row.output_tokens or 0)
    charge_currency = _legacy_currency(row.charge_currency)
    if (
        row.charge_amount_micro is not None
        and charge_currency
        and row.charge_status
        in (
            "ok",
            "free",
        )
    ):
        bucket.charges[charge_currency] += int(row.charge_amount_micro)
    if row.cost_status == "ok" and row.cost_amount_micro is not None:
        cost_currency = _legacy_currency(row.cost_currency)
        if cost_currency:
            bucket.costs[cost_currency] += int(row.cost_amount_micro)
    if row.billed_at_ms is None or row.charge_status == "unpriced" or row.cost_status == "unpriced":
        bucket.unpriced += 1


def _legacy_my_spend(
    session: Session,
    principal: Principal,
    *,
    range_key: str = "30d",
    scope: str = "self",
    user_id: str = "",
    tz_name: str | None = None,
) -> dict:
    scope_key = (scope or "self").strip().lower()
    tz = aggregates.resolve_timezone(tz_name) if tz_name else aggregates.report_timezone(session)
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
        ids = user_tree.visible_ids(session, principal)
        all_users = ids is None
        target = node if ids is not None else None
    else:
        target = node
        ids = frozenset({node.id}) if node is not None else frozenset()

    charges = list(
        session.scalars(
            select(GatewayUsageEventORM)
            .where(
                GatewayUsageEventORM.started_at_ms >= from_ms,
                GatewayUsageEventORM.started_at_ms < to_ms,
                GatewayUsageEventORM.charge_user_id.is_not(None),
            )
            .order_by(GatewayUsageEventORM.started_at_ms, GatewayUsageEventORM.event_id)
        ).all()
    )
    if ids is not None:
        charges = [row for row in charges if row.charge_user_id in ids]
    starts = aggregates.bucket_starts(from_ms, to_ms, bucket, tz)
    series = [_LegacyBucket() for _ in starts]
    summary = _LegacyBucket()
    by_user: dict[str, _LegacyBucket] = {}
    by_model: dict[str, _LegacyBucket] = {}

    for charge in charges:
        position = bisect_right(starts, charge.started_at_ms) - 1
        targets = [
            summary,
            by_user.setdefault(charge.charge_user_id or "", _LegacyBucket()),
            by_model.setdefault(charge.public_model_id or "", _LegacyBucket()),
        ]
        if 0 <= position < len(series):
            targets.append(series[position])
        for item in targets:
            _legacy_add(item, charge)

    user_names = {row.id: row.name for row in session.scalars(select(UserORM)).all()}
    model_names = {row.id: row.name for row in session.scalars(select(PublicModelORM)).all()}
    report_currency, rates = _legacy_rates(session)

    by_user_rows = [
        _legacy_body(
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
        _legacy_body(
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
        _legacy_body(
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
        "summary": _legacy_body(summary, rates, report_currency),
        "series": series_rows,
        "by_user": by_user_rows,
        "by_model": by_model_rows,
    }


# ------------------------------------------------------------------ fixture


def _principal(user_id: str, permissions) -> Principal:
    return Principal(
        admin_id=user_id,
        username=user_id,
        name=user_id,
        role=rbac.BUILTIN_ROLE_ADMIN,
        session_id="test-session",
        expires_at_ms=AT + 3_600_000,
        permissions=frozenset(permissions),
    )


RESELLER = _principal("usr_res", {"billing:spend", "billing:subtree", "billing:cost"})
CUSTOMER = _principal("usr_b", {"billing:spend", "billing:cost"})
ADMIN = _principal("usr_root", rbac.PERMISSION_KEYS)


@pytest.fixture()
def seeded(engine_and_sessionmaker, monkeypatch):
    """Mixed dataset: currencies with/without fx, three price statuses, NULLs."""
    monkeypatch.setattr(aggregates, "now_ms", lambda: AT)
    engine, factory = engine_and_sessionmaker
    with factory() as session:
        session.add(UserORM(id="usr_root", name="D", role=None, created_at_ms=AT))
        session.add(
            UserORM(id="usr_res", name="分销商", parent_user_id="usr_root", created_at_ms=AT)
        )
        session.add(UserORM(id="usr_b", name="客户乙", parent_user_id="usr_res", created_at_ms=AT))
        session.add(UserORM(id="usr_c", name="客户丙", parent_user_id="usr_res", created_at_ms=AT))
        session.add(
            UserORM(
                id="usr_outside",
                name="旁支",
                parent_user_id="usr_root",
                created_at_ms=AT,
            )
        )
        session.add(PublicModelORM(id="pm_a", name="flagship", created_at_ms=AT))
        session.add(PublicModelORM(id="pm_b", name="economy", created_at_ms=AT))
        settings_row = ensure_settings_row(session)
        settings_row.report_currency = "USD"
        settings_row.timezone = "Asia/Shanghai"
        settings_row.fx_rates_json = json.dumps({"CNY": {"rate_micro": 140_000}})

        rows = [
            dict(event_id="evt_1", at=_local_ms(2026, 3, 2, 9), user="usr_b", model="pm_a"),
            dict(event_id="evt_2", at=_local_ms(2026, 3, 2, 23, 59), user="usr_b", model="pm_b"),
            dict(event_id="evt_3", at=_local_ms(2026, 3, 3, 0), user="usr_c", model="pm_a"),
            dict(event_id="evt_4", at=_local_ms(2026, 3, 9, 23, 59), user="usr_c", model=None),
            dict(event_id="evt_5", at=_local_ms(2026, 3, 10, 0), user="usr_res", model="pm_a"),
            dict(event_id="evt_6", at=_local_ms(2026, 3, 10, 11, 59), user="usr_b", model="pm_b"),
            dict(event_id="evt_7", at=_local_ms(2026, 3, 10, 11, 59), user="usr_outside"),
            dict(
                event_id="evt_cny",
                at=_local_ms(2026, 3, 5, 8),
                user="usr_c",
                model="pm_a",
                charge=(123_457, " cny "),
                cost=(99_999, "CNY"),
            ),
            dict(
                event_id="evt_eur_zero",
                at=_local_ms(2026, 3, 5, 9),
                user="usr_c",
                model="pm_a",
                charge=(0, "EUR"),
            ),
            dict(
                event_id="evt_free",
                at=_local_ms(2026, 3, 6, 10),
                user="usr_b",
                model="pm_b",
                charge=(0, "USD"),
                charge_status="free",
            ),
            dict(
                event_id="evt_unpriced",
                at=_local_ms(2026, 3, 6, 11),
                user="usr_b",
                model="pm_b",
                charge=(None, ""),
                cost=(None, ""),
                charge_status="unpriced",
                cost_status="unpriced",
                billed=None,
            ),
            dict(
                event_id="evt_unbilled",
                at=_local_ms(2026, 3, 7, 12),
                user="usr_b",
                model=None,
                billed=None,
            ),
            dict(
                event_id="evt_failed",
                at=_local_ms(2026, 3, 7, 13),
                user="usr_b",
                model="pm_b",
                charge=(777_777, "USD"),
                charge_status="failed",
                cost=(500_000, "USD"),
            ),
            dict(
                event_id="evt_null_tokens",
                at=_local_ms(2026, 3, 8, 14),
                user="usr_c",
                model="pm_a",
                tokens=(None, None),
            ),
            dict(event_id="evt_old", at=_local_ms(2026, 2, 1, 12), user="usr_b", model="pm_a"),
            dict(event_id="evt_nouser", at=_local_ms(2026, 3, 4, 12), user=None, model="pm_a"),
            dict(
                event_id="evt_sibling",
                at=_local_ms(2026, 3, 4, 13),
                user="usr_outside",
                model="pm_b",
            ),
        ]
        for index, spec in enumerate(rows):
            charge_amount, charge_currency = spec.get("charge", (1_000 + index, "USD"))
            cost_amount, cost_currency = spec.get("cost", (600 + index, "USD"))
            input_tokens, output_tokens = spec.get("tokens", (100 + index, 40 + index))
            session.add(
                GatewayUsageEventORM(
                    event_id=spec["event_id"],
                    started_at_ms=spec["at"],
                    completed_at_ms=spec["at"] + 500,
                    duration_ms=500,
                    http_status=200,
                    public_model_id=spec.get("model"),
                    public_model=spec.get("model") or "",
                    input_tokens=input_tokens,
                    output_tokens=output_tokens,
                    billed_at_ms=spec.get("billed", spec["at"] + 1_000),
                    cost_status=spec.get("cost_status", "ok"),
                    cost_amount_micro=cost_amount,
                    cost_currency=cost_currency,
                    charge_status=spec.get("charge_status", "ok"),
                    charge_amount_micro=charge_amount,
                    charge_currency=charge_currency,
                    charge_user_id=spec.get("user"),
                )
            )
        session.commit()
    return engine, factory


PARITY_CASES = [
    ("30d", "self", "", "", CUSTOMER),
    ("30d", "self", "usr_b", "", RESELLER),
    ("30d", "subtree", "", "", RESELLER),
    ("30d", "subtree", "", "", ADMIN),
    ("30d", "subtree", "usr_b", "", RESELLER),
    ("7d", "self", "", "", RESELLER),
    ("365d", "subtree", "", "", ADMIN),
    ("today", "self", "", "", RESELLER),
    ("24h", "subtree", "", "", RESELLER),
    ("30d", "self", "", "Europe/Berlin", CUSTOMER),
    ("today", "self", "", "Europe/Berlin", CUSTOMER),
]


@pytest.mark.parametrize(("range_key", "scope", "user_id", "tz_name", "principal"), PARITY_CASES)
def test_my_spend_matches_the_legacy_python_loop(
    seeded, range_key: str, scope: str, user_id: str, tz_name: str, principal: Principal
) -> None:
    _engine, factory = seeded
    with factory() as session:
        expected = _legacy_my_spend(
            session,
            principal,
            range_key=range_key,
            scope=scope,
            user_id=user_id,
            tz_name=tz_name or None,
        )
        actual = bills.my_spend(
            session,
            principal,
            range_key=range_key,
            scope=scope,
            user_id=user_id,
            tz_name=tz_name or None,
        )
    assert actual == expected


def test_my_spend_aggregates_in_sql(seeded) -> None:
    """Red line of 票47 丙-2: no per-event rows may cross into Python."""
    engine, factory = seeded
    statements: list[str] = []

    def listener(conn, cursor, statement, parameters, context, executemany):
        statements.append(" ".join(statement.split()))

    event.listen(engine, "before_cursor_execute", listener)
    try:
        with factory() as session:
            bills.my_spend(session, ADMIN, range_key="30d", scope="subtree")
    finally:
        event.remove(engine, "before_cursor_execute", listener)

    scans = [sql for sql in statements if " FROM gateway_usage_events " in sql]
    assert scans, "the spend aggregation must read gateway_usage_events"
    for sql in scans:
        assert "GROUP BY" in sql.upper(), sql


def test_my_spend_series_uses_the_report_timezone_boundary(seeded) -> None:
    """A day bucket starts at local midnight, not at a UTC boundary."""
    _engine, factory = seeded
    with factory() as session:
        payload = bills.my_spend(
            session, CUSTOMER, range_key="7d", scope="self", tz_name="Europe/Berlin"
        )
    local_midnight = int(datetime(2026, 3, 4, tzinfo=ZoneInfo("Europe/Berlin")).timestamp() * 1000)
    assert payload["series"][0]["start_ms"] == local_midnight
    assert payload["series"][0]["label"] == "2026-03-04"
