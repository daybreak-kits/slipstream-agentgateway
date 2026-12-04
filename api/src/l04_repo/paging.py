"""Capped list totals for the big append-only tables (W10 ticket 47 丙-3).

The W3 list contract (docs/plans/w10-w3-api-contract.md) answers
``{items, total, total_capped, next_offset}``. For the usage log, the attempt
chain and the balance ledger an exact count is a full scan of a table that
holds a million rows at the reference volume, and nobody reads a precise number
there: the count stops at 10 000 and the API reports "at least 10 000"
(``total = 10_000, total_capped = true``).

The stop-at-cap property is the LIMIT inside the derived table: the database
walks at most ``cap + 1`` rows and returns, whatever the table size, so the
cost of a list page does not grow with the table.
"""

from __future__ import annotations

from typing import Any, NamedTuple

from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

#: Totals above this many rows are reported as exactly this many with
#: ``capped = True``. Same number as the W3 list contract.
TOTAL_CAP = 10_000


class CappedCount(NamedTuple):
    """A list total: ``total`` rows, or ``cap`` when ``capped`` is set."""

    total: int
    capped: bool


def capped_count(
    session: Session,
    statement: Select,
    *,
    cap: int = TOTAL_CAP,
) -> CappedCount:
    """Count the rows ``statement`` matches, walking at most ``cap + 1`` of them.

    ``statement`` may carry the page window (ordering/limit/offset); they are
    dropped here because the total describes the whole filtered list. The count
    runs as ``SELECT count(*) FROM (<statement> LIMIT cap + 1)``.
    """
    if cap < 0:
        raise ValueError(f"cap must not be negative: {cap}")
    window = statement.order_by(None).limit(None).offset(None).limit(cap + 1)
    counted = session.scalar(select(func.count()).select_from(window.subquery("capped_rows")))
    total = int(counted or 0)
    if total > cap:
        return CappedCount(total=cap, capped=True)
    return CappedCount(total=total, capped=False)


def fetch_page(
    session: Session, statement: Select, *, limit: int, offset: int
) -> tuple[list[Any], bool]:
    """One page plus has_more; fetches limit+1 so no empty trailing page."""
    rows = list(session.scalars(statement.offset(offset).limit(limit + 1)).all())
    return rows[:limit], len(rows) > limit
