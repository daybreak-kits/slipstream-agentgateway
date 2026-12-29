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

from collections.abc import Mapping
from typing import Any, Generic, TypeVar

from pydantic import BaseModel
from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l04_repo.paging import CappedCount
from l04_repo.paging import fetch_page as fetch_page
from l04_repo.query import contains_ci, keyword_clause

# contains_ci / keyword_clause live in l04_repo.query because l05_service.list_facets
# builds the same clauses for the filter-count queries; re-exported here so the list
# endpoints keep importing their list plumbing from one module.
__all__ = [
    "CappedCount",
    "FilterCountGroupOut",
    "FilterCountsOut",
    "contains_ci",
    "fetch_page",
    "filter_counts_payload",
    "keyword_clause",
]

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
    then: Any | None = None,
    closed_last: Any | None = None,
) -> Select:
    """Primary sort plus a unique tie-breaker (same direction).

    The ledger needs this most: many rows share one millisecond, and without
    the id tie-break balance_after_micro appears to jump between refreshes
    (research R08-011). Every list uses the same shape.

    ``closed_last`` is the optional boolean expression that marks a closed row
    (W6 票10 「关闭的行排在最后」): when given it sorts first, before the chosen
    column. Callers pass it for the default view only, so an explicit sort/order
    stays a strict column sort - except the public-model list, which keeps its
    non-normal rows last under an explicit name sort as well (W16 票216).
    """
    primary = column.desc() if descending else column.asc()
    tie = tiebreak.desc() if descending else tiebreak.asc()
    tail = (tie,) if then is None else (tie, then.asc())
    if closed_last is None:
        return statement.order_by(primary, *tail)
    return statement.order_by(closed_last.asc(), primary, *tail)


def exact_count(session: Session, statement: Select) -> CappedCount:
    """Exact total for a small configuration table."""
    window = statement.order_by(None).limit(None).offset(None)
    total = session.scalar(select(func.count()).select_from(window.subquery("counted_rows")))
    return CappedCount(total=int(total or 0), capped=False)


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


#: Counts key of the "all" option of a filter dimension - the bucket that answers
#: "no condition on this dimension". This is the one definition: api/scripts/gen_ts.py
#: exports it into the web contract and lib/select-sentinels.ts reads it from there
#: (ticket 189), so wire and UI share one vocabulary, and it cannot collide with a
#: real value (statuses are words, a custom role key is a plain [a-z][a-z0-9_]* word).
FILTER_COUNT_ALL_KEY = "__all__"


def filter_counts_payload(total: int, by_option: Mapping[str, int]) -> dict[str, int]:
    """Wire counts for one filter dimension: the "all" bucket plus every option.

    l05_service.list_facets measures a dimension into FacetCounts(total, by_option)
    and deliberately keeps the "all" bucket unnamed; this is the one place the wire
    key comes from, so the list endpoints cannot invent different spellings for the
    same bucket (ADR-053 / spec 6.7). Options measured as zero stay in the dict.
    """
    return {FILTER_COUNT_ALL_KEY: total, **by_option}


class FilterCountGroupOut(BaseModel):
    """One finite-set filter dimension and its per-option hit counts.

    The key names the dimension (upstreams/keys: enabled or status; users: status
    or role; logs: status), and "counts" maps the option value the console sends
    back - the "all" entry included - to the number of rows the list returns when
    only that option is selected. Each number is measured with the list's other
    filters applied and the dimension's own condition dropped, so two dimensions
    can be read together without contradicting each other (ADR-053 / spec 6.7).
    """

    key: str
    counts: dict[str, int]


class FilterCountsOut(BaseModel):
    """Per-option hit counts for the finite-set filters of one list endpoint.

    Counts are a separate answer to a separate question ("what would each option
    give?") and are fetched apart from the page so they can never delay or
    reshape the list (W13 ticket 103, ADR-053). The log list is the exception:
    its status counts ride on the list response (ticket 147) because both used to
    pay the same capped scan. An empty groups list means the counts are unknown -
    the log list answers that way once its total hits the 10000 cap - and the
    console then hides the numbers instead of showing a zero it did not measure
    (spec 6.7).
    """

    groups: list[FilterCountGroupOut]
