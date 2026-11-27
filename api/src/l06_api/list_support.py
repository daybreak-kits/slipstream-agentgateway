"""Shared server-side list plumbing (W10 ticket 50, ADR-039 §列表与详情).

Every list endpoint answers the same envelope {items, total, total_capped,
next_offset}, accepts the same page_size ladder (25/50/100/200, default 50),
and does keyword search / filtering / ordering on the server. This module owns
that machinery so a router only declares:

* which columns q searches (case-insensitive, dialect-independent);
* which filters it supports;
* which sort keys are legal and what the stable tie-breaker is.

total_capped is only used by the big append-only tables (usage log, balance
ledger, audit trail): their count walks at most TOTAL_CAP + 1 rows via
l04_repo.paging.capped_count and reports 10000 / True beyond that.
Configuration tables use an exact count.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, Generic, TypeVar

from pydantic import BaseModel
from sqlalchemy import Select, func, or_, select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l04_repo.paging import CappedCount

T = TypeVar("T")


class ListEnvelope(BaseModel, Generic[T]):
    """The one wire shape every list endpoint returns (ADR-039).

    total_capped means "at least total": the big tables stop counting at 10000.
    """

    items: list[T]
    total: int
    total_capped: bool
    next_offset: int | None


def parse_sort(
    raw: str,
    *,
    allowed: Mapping[str, Any],
    default: str,
    order: str = "",
    default_descending: bool = False,
) -> tuple[str, bool]:
    """Resolve sort=column[.asc|.desc] (legacy sort=column&order=desc too).

    Unknown columns/directions are a 422 listing the legal keys; a silently
    ignored sort would make the UI look broken without an error to show.
    """
    column = (raw or "").strip()
    direction = (order or "").strip().lower()
    if direction and direction not in ("asc", "desc"):
        raise _sort_error(allowed, direction)
    descending = (direction == "desc") if direction else default_descending
    if not column:
        return default, descending
    parts = column.split(".")
    if len(parts) > 2 or not parts[0]:
        raise _sort_error(allowed, column)
    if len(parts) == 2:
        if parts[1] not in ("asc", "desc"):
            raise _sort_error(allowed, column)
        descending = parts[1] == "desc"
    if parts[0] not in allowed:
        raise _sort_error(allowed, column)
    return parts[0], descending


def _sort_error(allowed: Mapping[str, Any], value: str) -> AppError:
    keys = "、".join(allowed)
    return AppError(
        ErrorCode.VALIDATION_ERROR,
        f"sort: 只接受 {keys}（列名或「列名.asc/desc」）",
        details={"sort": value, "allowed": list(allowed)},
    )


def order_by_stable(
    statement: Select,
    *,
    column: Any,
    descending: bool,
    tiebreak: Any,
    closed_last: Any | None = None,
) -> Select:
    """Primary sort plus a unique tie-breaker (same direction).

    The ledger needs this most: many rows share one millisecond, and without
    the id tie-break balance_after_micro appears to jump between refreshes
    (research R08-011). Every list uses the same shape.

    ``closed_last`` is the optional boolean expression that marks a closed row
    (W6 票10 「关闭的行排在最后」): when given it sorts first, before the chosen
    column. Callers pass it only for the default view, so an explicit
    sort/order stays a strict column sort.
    """
    primary = column.desc() if descending else column.asc()
    tie = tiebreak.desc() if descending else tiebreak.asc()
    if closed_last is None:
        return statement.order_by(primary, tie)
    return statement.order_by(closed_last.asc(), primary, tie)


def contains_ci(column: Any, needle: str) -> Any:
    """Case-insensitive literal substring match, identical on SQLite and PostgreSQL.

    SQLAlchemy compiles ilike to lower(col) LIKE lower(?) on SQLite and ILIKE on
    PostgreSQL; the escape makes % / _ / backslash literal in the user's text.
    """
    escaped = needle.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return column.ilike(f"%{escaped}%", escape="\\")


def keyword_clause(columns: Sequence[Any], q: str) -> Any | None:
    """OR the configured search columns; None when q is blank."""
    needle = (q or "").strip()
    if not needle:
        return None
    return or_(*[contains_ci(column, needle) for column in columns])


def exact_count(session: Session, statement: Select) -> CappedCount:
    """Exact total for a small configuration table."""
    window = statement.order_by(None).limit(None).offset(None)
    total = session.scalar(select(func.count()).select_from(window.subquery("counted_rows")))
    return CappedCount(total=int(total or 0), capped=False)


def fetch_page(
    session: Session, statement: Select, *, limit: int, offset: int
) -> tuple[list[Any], bool]:
    """One page plus has_more; fetches limit+1 so no empty trailing page."""
    rows = list(session.scalars(statement.offset(offset).limit(limit + 1)).all())
    return rows[:limit], len(rows) > limit


def envelope(
    items: list[Any],
    *,
    count: CappedCount,
    has_more: bool,
    limit: int,
    offset: int,
) -> dict[str, Any]:
    """The wire dict; FastAPI validates it against ListEnvelope[...]."""
    return {
        "items": items,
        "total": count.total,
        "total_capped": count.capped,
        "next_offset": offset + limit if has_more else None,
    }
