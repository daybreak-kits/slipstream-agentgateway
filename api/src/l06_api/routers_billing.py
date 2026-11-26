"""Billing routes for the W2 event-row money model (ADR-011/020).

Cost and charge live in two column groups on gateway_usage_events; the retired
price-book and entry endpoints are gone. The pending-price worklist is the log
list filtered by `billing:unpriced` (GET /api/v1/unpriced is retired); the margin
report reads those same event columns. The pair of fx routes is the baseline
bridge: it reads/writes the settings row fx columns until the report-currency UI
ticket (68) replaces them.
"""

from __future__ import annotations

from decimal import Decimal

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l04_repo.paging import CappedCount
from l04_repo.repository import get_settings_row
from l05_service import prices, pricing
from l06_api.deps import ensure_window_pair, page_params, require, session_of
from l06_api.list_models import PublicModelPriceOut
from l06_api.list_support import ListEnvelope, envelope, parse_sort
from l06_api.schemas import FxPut

router = APIRouter(tags=["billing"])

#: Sort keys the derived public-price page accepts (numeric ones sort by value).
PUBLIC_PRICE_SORTS = {
    "name": None,
    "public_model_id": None,
    "price_input_per_1m": None,
    "price_output_per_1m": None,
    "priced_members": None,
    "total_members": None,
}
#: The price page asks for its current public-model page in one ids= batch.
MAX_PUBLIC_PRICE_IDS = 200


@router.get("/api/v1/reports/margin", dependencies=[Depends(require("billing:cost"))])
def margin(session: Session = Depends(session_of), from_ms: int = 0, to_ms: int = 0) -> dict:
    """Gross margin (charge - cost) per currency plus a report-currency total."""
    ensure_window_pair(from_ms, to_ms)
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


def _public_price_ids(raw: str) -> list[str] | None:
    """Parse ids=a,b,c; more than MAX_PUBLIC_PRICE_IDS is a 422, not a silent cut."""
    if not (raw or "").strip():
        return None
    values = [item.strip() for item in raw.split(",") if item.strip()]
    unique = list(dict.fromkeys(values))
    if len(unique) > MAX_PUBLIC_PRICE_IDS:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"ids: 最多 {MAX_PUBLIC_PRICE_IDS} 个",
            details={"ids": len(unique), "max": MAX_PUBLIC_PRICE_IDS},
        )
    return unique


def _sort_public_prices(rows: list[dict], key: str, descending: bool) -> list[dict]:
    """Stable sort on a derived row; null prices stay last in both directions."""
    present = [row for row in rows if row.get(key) is not None]
    missing = [row for row in rows if row.get(key) is None]

    def value(row: dict):
        raw = row[key]
        return Decimal(raw) if key.startswith("price_") else raw

    present.sort(key=value, reverse=descending)
    return present + missing


@router.get(
    "/api/v1/prices/public-models",
    response_model=ListEnvelope[PublicModelPriceOut],
    dependencies=[Depends(require("public_models:read"))],
)
def public_model_prices(
    session: Session = Depends(session_of),
    page_size: int = 50,
    offset: int = 0,
    q: str = "",
    sort: str = "",
    order: str = "",
    ids: str = "",
) -> ListEnvelope[PublicModelPriceOut]:
    """Derived, read-only public prices: weighted average of member unit prices.

    ticket 44: reading the price of a public model is part of reading the public
    model itself, so the route follows public_models:read instead of the
    operator price-book key. The cost side stays behind billing:cost (money
    filter) and the raw price-book routes keep prices:read/write.

    W3 票53: unified list envelope. The derived rows are computed from the
    bounded public-model catalog and paged in memory; ids= lets the price page
    fetch only the public models it is showing (at most 200 per call).
    """
    limit, off = page_params(page_size, offset)
    key, descending = parse_sort(sort, allowed=PUBLIC_PRICE_SORTS, default="name", order=order)
    rows = pricing.public_model_price_rows(session)
    wanted = _public_price_ids(ids)
    if wanted is not None:
        allowed = set(wanted)
        rows = [row for row in rows if row["public_model_id"] in allowed]
    needle = q.strip().lower()
    if needle:
        rows = [row for row in rows if needle in row["name"].lower()]
    total = len(rows)
    rows = _sort_public_prices(rows, key, descending)
    page = rows[off : off + limit]
    return ListEnvelope(
        **envelope(
            page,
            count=CappedCount(total, False),
            has_more=off + limit < total,
            limit=limit,
            offset=off,
        )
    )
