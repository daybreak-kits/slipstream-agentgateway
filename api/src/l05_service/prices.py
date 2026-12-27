"""Price-derived billing reports for the W2 event row (ADR-011 / ADR-020).

Cost and charge are two column groups on ``gateway_usage_events`` since W2, so
the reports sum those columns directly instead of joining retired books. Cache
prices moved onto the upstream model row; this module no longer writes any
price row. Amounts stay integer micro units; missing prices produce
status=unpriced with a NULL amount (never a silent 0).

The fx table lives on the single settings row (``fx_rates_json``) and quotes
every currency against the base currency (USD): one entry says how many USD
micro one unit of that currency is worth. The report currency is a display
choice, so converting into it crosses through the base --
``factor(X -> R) = rate_usd(X) * MICRO / rate_usd(R)`` -- and switching the
report currency never re-interprets the saved table. W10 ticket 68 folds the
three former copies of this rule (bills._rates, aggregates._fx_rates and this
module) into the single implementation below.
"""

from __future__ import annotations

import json
from collections.abc import Mapping

from sqlalchemy import false, func, or_, select
from sqlalchemy.orm import Session

from l01_core.timeutil import now_ms
from l04_repo.orm import ApiKeyORM, GatewayUsageEventORM
from l04_repo.repository import get_settings_row
from l05_service import money, report_cache
from l05_service.money import MICRO

#: The wallet/ledger base currency: one stored rate says "how many USD micro
#: is one unit of this currency", so USD is always exactly MICRO.
BASE_CURRENCY = "USD"

#: Settings column holding the current rates (one entry per currency).
FX_RATES_COLUMN = "fx_rates_json"


def report_currency_of(row) -> str:
    """The report currency from the settings row, upper-cased with a USD default."""
    return (getattr(row, "report_currency", "") or "").strip().upper() or BASE_CURRENCY


def fx_entries(row) -> dict[str, dict]:
    """Decoded ``settings.fx_rates_json``: currency -> {rate_micro, as_of_ms, source}.

    The stored rate is quoted against the base currency (USD), not against the
    report currency: switching the report currency must not silently
    re-interpret the saved table, and the console can ask for one rate per
    currency ("1 单位该币种折合多少美元"). Malformed rows are skipped, never
    guessed.
    """
    try:
        stored = json.loads(getattr(row, FX_RATES_COLUMN, "") or "{}")
    except (TypeError, ValueError):
        return {}
    if not isinstance(stored, dict):
        return {}
    entries: dict[str, dict] = {}
    for code, entry in stored.items():
        normalized = (code or "").strip().upper()
        if not normalized:
            continue
        try:
            rate = int(entry["rate_micro"]) if isinstance(entry, dict) else int(entry)
        except (KeyError, TypeError, ValueError):
            continue
        if rate <= 0:
            continue
        detail = entry if isinstance(entry, dict) else {}
        entries[normalized] = {
            "rate_micro": rate,
            "as_of_ms": int(detail.get("as_of_ms") or 0),
            "source": str(detail.get("source") or ""),
        }
    return entries


def usd_rates(row) -> dict[str, int]:
    """1 unit of a currency in micro-USD, USD included as exactly MICRO."""
    rates = {BASE_CURRENCY: MICRO}
    for code, entry in fx_entries(row).items():
        rates[code] = int(entry["rate_micro"])
    return rates


def report_factors(report_currency: str, usd: Mapping[str, int]) -> dict[str, int]:
    """Multiplier turning an amount in a currency into the report currency.

    Stored rates are USD quotes, so a conversion crosses through the base:
    ``factor(X -> R) = rate_usd(X) * MICRO / rate_usd(R)``. The report currency
    itself is exactly MICRO (its own amounts need no rate); every other
    currency is left out of the table when either quote is missing, which the
    reports surface as fx_missing instead of inventing a number.
    """
    report = (report_currency or "").strip().upper() or BASE_CURRENCY
    base = usd.get(report)
    factors: dict[str, int] = {report: MICRO}
    if base is None or base <= 0:
        return factors
    for code, rate in usd.items():
        if code == report:
            continue
        factors[code] = round(rate * MICRO / base)
    return factors


def fx_rates(session: Session) -> tuple[str, dict[str, int]]:
    """Report currency plus the multiplier into it, for every quoted currency."""
    row = get_settings_row(session)
    report = report_currency_of(row)
    return report, report_factors(report, usd_rates(row))


def has_rate(session: Session, currency: str) -> bool:
    """Whether one unit of ``currency`` has a rate on file (USD always does)."""
    code = (currency or "").strip().upper()
    if not code:
        return False
    return usd_rates(get_settings_row(session)).get(code) is not None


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
    exactly like the SQL reports. None means every user and is reserved for a
    caller whose principal was resolved as global by user_tree.visible_ids;
    every principal-scoped route (including /reports/margin) must pass the
    computed scope rather than relying on the default.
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
    """Upsert one currency's USD quote into settings.fx_rates_json.

    Written by the manual editor and by the fx sync job; never touches a
    settings version (spec §机器写入不改版本号). ``rate_micro`` is micro-USD
    per one unit of ``currency``.
    """
    code = (currency or "").strip().upper()
    if not code:
        raise ValueError("currency must not be empty")
    row = get_settings_row(session)
    entries = fx_entries(row)
    previous = entries.get(code)
    old_rate = int(previous["rate_micro"]) if previous is not None else None
    entry = {"rate_micro": int(rate_micro), "as_of_ms": now_ms(), "source": source}
    entries[code] = entry
    _store_entries(row, entries)
    session.flush()
    if old_rate != int(rate_micro):
        # R07: every live report converted with the old quote is now stale.
        report_cache.clear_report_cache()
    return {"currency": code, **entry}


def set_fx_rates(session: Session, rates: Mapping[str, int], source: str = "manual") -> dict:
    """Bulk upsert of USD quotes (one flush); returns the applied entries."""
    row = get_settings_row(session)
    entries = fx_entries(row)
    before = {code: int(detail["rate_micro"]) for code, detail in entries.items()}
    stamp = now_ms()
    applied: dict[str, dict] = {}
    for code, rate in rates.items():
        normalized = (code or "").strip().upper()
        if not normalized or int(rate) <= 0:
            continue
        entry = {"rate_micro": int(rate), "as_of_ms": stamp, "source": source}
        entries[normalized] = entry
        applied[normalized] = entry
    _store_entries(row, entries)
    session.flush()
    after = {code: int(detail["rate_micro"]) for code, detail in entries.items()}
    if after != before:
        # R07: covers PUT /settings/fx, immediate sync and the background job;
        # unchanged rates only refresh metadata and must not evict cached money.
        report_cache.clear_report_cache()
    return applied


def _store_entries(row, entries: Mapping[str, dict]) -> None:
    setattr(
        row,
        FX_RATES_COLUMN,
        json.dumps(dict(sorted(entries.items())), ensure_ascii=False),
    )


def fx_payload(row) -> dict:
    """The console's fx section: report currency plus every stored quote.

    ``rates`` keeps insertion order by code and carries the facts the table
    shows (rate, when, source); the report currency is echoed so the page can
    label "1 unit = ? USD" without a second request.
    """
    entries = fx_entries(row)
    return {
        "report_currency": report_currency_of(row),
        "base_currency": BASE_CURRENCY,
        "rates": [
            {
                "currency": code,
                "rate_micro": entry["rate_micro"],
                "as_of_ms": entry["as_of_ms"],
                "source": entry["source"],
            }
            for code, entry in sorted(entries.items())
        ],
    }
