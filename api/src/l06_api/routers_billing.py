"""Billing routes for the W2 event-row money model (ADR-011/020).

Cost and charge live in two column groups on gateway_usage_events; the retired
price-book and entry endpoints are gone. The pending-price worklist is the log
list filtered by `billing:unpriced` (GET /api/v1/unpriced is retired); the margin
report reads those same event columns. The pair of fx routes is the baseline
bridge: it reads/writes the settings row fx columns until the report-currency UI
ticket (68) replaces them.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from l04_repo.repository import get_settings_row
from l05_service import prices, pricing
from l06_api.deps import require, session_of, validate_window_pair
from l06_api.schemas import FxPut

router = APIRouter(tags=["billing"])


@router.get("/api/v1/reports/margin", dependencies=[Depends(require("billing:cost"))])
def margin(session: Session = Depends(session_of), from_ms: int = 0, to_ms: int = 0) -> dict:
    """Gross margin (charge - cost) per currency plus a report-currency total."""
    validate_window_pair(from_ms, to_ms)
    return prices.margin_report(session, from_ms, to_ms)


@router.get("/api/v1/fx", dependencies=[Depends(require("prices:read"))])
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


@router.put("/api/v1/fx", dependencies=[Depends(require("prices:write"))])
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


@router.get("/api/v1/prices/public-models", dependencies=[Depends(require("public_models:read"))])
def public_model_prices(session: Session = Depends(session_of)) -> list[dict]:
    """Derived, read-only public prices: weighted average of member unit prices.

    ticket 44: reading the price of a public model is part of reading the public
    model itself, so the route follows public_models:read instead of the
    operator price-book key. The cost side stays behind billing:cost (money
    filter) and the raw price-book routes keep prices:read/write.
    """
    return pricing.public_model_price_rows(session)
