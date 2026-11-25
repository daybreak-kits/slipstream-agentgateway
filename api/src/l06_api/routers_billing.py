"""Billing routes for the W2 event-row money model (ADR-011/020).

Cost and charge live in two column groups on gateway_usage_events; the retired
price-book and entry endpoints are gone. The pending-price worklist and the
margin report read those event columns. The pair of fx routes is the baseline
bridge: it reads/writes the settings row fx columns until the report-currency UI
ticket (68) replaces them.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from l04_repo.orm import GatewayUsageEventORM
from l04_repo.repository import get_settings_row
from l05_service import auth, prices, pricing, user_tree
from l06_api.deps import page_params, require, session_of, validate_window_pair
from l06_api.schemas import FxPut

router = APIRouter(tags=["billing"])


@router.get("/admin/unpriced", dependencies=[Depends(require("billing:cost"))])
def unpriced(session: Session = Depends(session_of)) -> dict:
    """The operator pending-price worklist: events whose cost/charge group is unpriced."""
    return prices.unpriced_lists(session)


@router.get("/admin/reports/margin", dependencies=[Depends(require("billing:cost"))])
def margin(session: Session = Depends(session_of), from_ms: int = 0, to_ms: int = 0) -> dict:
    """Gross margin (charge - cost) per currency plus a report-currency total."""
    validate_window_pair(from_ms, to_ms)
    return prices.margin_report(session, from_ms, to_ms)


@router.get("/admin/fx", dependencies=[Depends(require("prices:read"))])
def list_fx(session: Session = Depends(session_of)) -> list[dict]:
    """Stored manual rates from the settings row (currency, time, rate, source)."""
    row = get_settings_row(session)
    try:
        import json

        stored = json.loads(row.fx_rates_json or "{}")
    except (TypeError, ValueError):
        stored = {}
    if not isinstance(stored, dict):
        return []
    items: list[dict] = []
    for currency, entry in sorted(stored.items()):
        if not isinstance(entry, dict):
            continue
        items.append(
            {
                "currency": str(currency).upper(),
                "as_of_ms": int(entry.get("as_of_ms") or 0),
                "rate_micro": int(entry.get("rate_micro") or 0),
                "source": str(entry.get("source") or "manual"),
            }
        )
    return items


@router.put("/admin/fx", dependencies=[Depends(require("prices:write"))])
def put_fx(payload: FxPut, session: Session = Depends(session_of)) -> dict:
    """Manual rate upsert into settings.fx_rates_json; the newest write wins."""
    entry = prices.put_fx_snapshot(
        session, currency=payload.currency, rate_micro=payload.rate_micro, source=payload.source
    )
    session.commit()
    return {
        "currency": entry["currency"],
        "as_of_ms": entry["as_of_ms"],
        "rate_micro": entry["rate_micro"],
    }


@router.get("/admin/prices/public-models", dependencies=[Depends(require("public_models:read"))])
def public_model_prices(session: Session = Depends(session_of)) -> list[dict]:
    """Derived, read-only public prices: weighted average of member unit prices.

    ticket 44: reading the price of a public model is part of reading the public
    model itself, so the route follows public_models:read instead of the
    operator price-book key. The cost side stays behind billing:cost (money
    filter) and the raw price-book routes keep prices:read/write.
    """
    return pricing.public_model_price_rows(session)


@router.get("/admin/billing/ledger")
def billing_ledger(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("ledger:read")),
    page_size: int = 50,
    offset: int = 0,
) -> list[dict]:
    """Per-event money ledger: cost / spend / margin, field-filtered by permission.

    cost and spend are the two column groups on the event row; margin = spend -
    cost and markup = spend / cost (None when cost is 0 or unpriced). Without
    billing:cost the cost/margin keys are stripped by the money filter.
    """
    limit, off = page_params(page_size, offset)
    scope = user_tree.event_scope_condition(user_tree.visible_ids(session, principal))
    amounts = (GatewayUsageEventORM.cost_amount_micro.is_not(None)) | (
        GatewayUsageEventORM.charge_amount_micro.is_not(None)
    )
    if scope is not None:
        amounts = amounts & scope
    rows = session.scalars(
        select(GatewayUsageEventORM)
        .where(amounts)
        .order_by(
            GatewayUsageEventORM.started_at_ms.desc(),
            GatewayUsageEventORM.event_id.desc(),
        )
        .offset(off)
        .limit(limit)
    ).all()
    items: list[dict] = []
    for row in rows:
        cost_amount = row.cost_amount_micro
        spend_amount = row.charge_amount_micro
        items.append(
            {
                "id": row.event_id,
                "gateway_event_id": row.event_id,
                "cost_micro": cost_amount,
                "spend_micro": spend_amount,
                "margin_micro": pricing.margin_micro(spend_amount, cost_amount),
                "markup": pricing.decimal_text(
                    pricing.markup_ratio(spend_amount, cost_amount), pricing.Decimal("0.0001")
                ),
                "currency": (row.charge_currency or row.cost_currency or ""),
                "cost_status": row.cost_status,
                "spend_status": row.charge_status,
                "created_at_ms": row.started_at_ms,
            }
        )
    return items
