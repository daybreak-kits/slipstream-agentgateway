"""Price-derived billing reports for the W2 event row (ADR-011 / ADR-020).

Cost and charge are two column groups on ``gateway_usage_events`` since W2, so
the reports sum those columns directly instead of joining retired books. Cache
prices moved onto the upstream model row; this module no longer writes any
price row. Amounts stay integer micro units; missing prices produce
status=unpriced with a NULL amount (never a silent 0).
"""

from __future__ import annotations

import json

from sqlalchemy import false, func, or_, select
from sqlalchemy.orm import Session

from l01_core.timeutil import now_ms
from l04_repo.orm import ApiKeyORM, GatewayUsageEventORM
from l04_repo.repository import get_settings_row
from l05_service import money
from l05_service.money import MICRO


def unpriced_lists(session: Session) -> dict[str, list[dict]]:
    """The two pending-price lists: events whose cost/charge group is unpriced."""
    cost_rows = session.scalars(
        select(GatewayUsageEventORM)
        .where(GatewayUsageEventORM.cost_status == "unpriced")
        .order_by(GatewayUsageEventORM.started_at_ms)
    ).all()
    charge_rows = session.scalars(
        select(GatewayUsageEventORM)
        .where(GatewayUsageEventORM.charge_status == "unpriced")
        .order_by(GatewayUsageEventORM.started_at_ms)
    ).all()
    return {
        "cost": [
            {
                "id": row.event_id,
                "gateway_event_id": row.event_id,
                "upstream_model_id": row.upstream_model_id,
                "input_tokens": row.input_tokens,
                "output_tokens": row.output_tokens,
                "created_at_ms": row.started_at_ms,
            }
            for row in cost_rows
        ],
        "charge": [
            {
                "id": row.event_id,
                "gateway_event_id": row.event_id,
                "public_model_id": row.public_model_id,
                "input_tokens": row.input_tokens,
                "output_tokens": row.output_tokens,
                "created_at_ms": row.started_at_ms,
            }
            for row in charge_rows
        ],
    }


def fx_rates(session: Session) -> tuple[str, dict[str, int]]:
    """Report currency plus the stored rate per currency (micro units)."""
    row = get_settings_row(session)
    report_currency = (row.report_currency or "").strip().upper() or "USD"
    rates: dict[str, int] = {report_currency: MICRO}
    try:
        stored = json.loads(row.fx_rates_json or "{}")
    except (TypeError, ValueError):
        stored = {}
    if isinstance(stored, dict):
        for code, entry in stored.items():
            try:
                rate = int(entry["rate_micro"]) if isinstance(entry, dict) else int(entry)
            except (KeyError, TypeError, ValueError):
                continue
            normalized = (code or "").strip().upper()
            if normalized:
                rates.setdefault(normalized, rate)
    return report_currency, rates


def margin_report(
    session: Session,
    from_ms: int = 0,
    to_ms: int = 0,
    visible_ids: frozenset[str] | None = None,
) -> dict:
    """Gross margin by currency: charge - cost inside [from_ms, to_ms).

    Window defaults cover everything: from_ms <= 0 means "since the beginning"
    and to_ms <= 0 means "up to now". Cross-currency totals convert into the
    report currency through the stored settings rates; a foreign currency
    without a rate keeps the converted total unknown (fx_missing).

    ``visible_ids`` is the caller's user_tree scope (W10 ticket 44): an event
    belongs to a user when it was charged to them or its client key is theirs,
    exactly like the SQL reports. None means every user.
    """
    report_currency, rates = fx_rates(session)
    effective_from = max(int(from_ms or 0), 0)
    effective_to = int(to_ms or 0) if int(to_ms or 0) > 0 else now_ms() + 1
    scope_conditions: tuple = ()
    if visible_ids is not None:
        member_ids = sorted(visible_ids)
        scope_conditions = (
            false()
            if not member_ids
            else or_(
                GatewayUsageEventORM.charge_user_id.in_(member_ids),
                GatewayUsageEventORM.api_key_id.in_(
                    select(ApiKeyORM.id).where(ApiKeyORM.user_id.in_(member_ids))
                ),
            ),
        )

    def _sums(amount_column, currency_column, *status_conditions) -> dict[str, int]:
        rows = session.execute(
            select(currency_column, func.sum(amount_column))
            .where(
                GatewayUsageEventORM.started_at_ms >= effective_from,
                GatewayUsageEventORM.started_at_ms < effective_to,
                amount_column.is_not(None),
                *status_conditions,
                *scope_conditions,
            )
            .group_by(currency_column)
        ).all()
        return {
            (currency or "").strip(): int(total)
            for currency, total in rows
            if (currency or "").strip() and total is not None
        }

    charges = _sums(
        GatewayUsageEventORM.charge_amount_micro,
        GatewayUsageEventORM.charge_currency,
        GatewayUsageEventORM.charge_status.in_(("ok", "free")),
    )
    costs = _sums(
        GatewayUsageEventORM.cost_amount_micro,
        GatewayUsageEventORM.cost_currency,
        GatewayUsageEventORM.cost_status == "ok",
    )
    currencies = sorted(set(charges) | set(costs))
    fx: dict[str, int | None] = {}
    converted_charges = 0
    converted_costs = 0
    for currency in currencies:
        rate = rates.get(currency.upper())
        fx[currency] = rate
        if rate is not None:
            converted_charges += money.round_micro(charges.get(currency, 0) * rate, MICRO)
            converted_costs += money.round_micro(costs.get(currency, 0) * rate, MICRO)
    fx_missing = sorted(currency for currency, rate in fx.items() if rate is None)
    report_currency_total = None
    report_currency_charge: int | None = 0
    report_currency_cost: int | None = 0
    if currencies and not fx_missing:
        report_currency_total = converted_charges - converted_costs
        report_currency_charge = converted_charges
        report_currency_cost = converted_costs
    elif fx_missing:
        report_currency_charge = None
        report_currency_cost = None
    return {
        "from_ms": effective_from,
        "to_ms": effective_to,
        "report_currency": report_currency,
        "by_currency": {
            currency: {
                "charge_micro": charges.get(currency, 0),
                "cost_micro": costs.get(currency, 0),
                "margin_micro": charges.get(currency, 0) - costs.get(currency, 0),
                "fx_rate_micro_to_report": fx[currency],
            }
            for currency in currencies
        },
        "report_currency_margin_micro": report_currency_total,
        "report_currency_charge_micro": report_currency_charge,
        "report_currency_cost_micro": report_currency_cost,
        "fx_missing": fx_missing,
        "estimate_note": "token amounts fold cache into input (stage B pending)",
    }


def put_fx_snapshot(
    session: Session, *, currency: str, rate_micro: int, source: str = "manual"
) -> dict:
    """Manual rate upsert into settings.fx_rates_json; never touches versions."""
    code = (currency or "").strip().upper()
    if not code:
        raise ValueError("currency must not be empty")
    row = get_settings_row(session)
    try:
        stored = json.loads(row.fx_rates_json or "{}")
    except (TypeError, ValueError):
        stored = {}
    if not isinstance(stored, dict):
        stored = {}
    entry = {"rate_micro": int(rate_micro), "as_of_ms": now_ms(), "source": source}
    stored[code] = entry
    row.fx_rates_json = json.dumps(stored, ensure_ascii=False)
    session.flush()
    return {"currency": code, **entry}
