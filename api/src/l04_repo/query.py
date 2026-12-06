"""SQL predicates shared by the list endpoints (W13 ticket 103).

Every configuration list offers the same keyword search: a literal,
case-insensitive substring match OR-ed over the columns the endpoint declares.
It has to behave identically on SQLite (development and tests) and PostgreSQL
(production), so the escaping and the dialect-independent compilation live in one
place instead of being re-typed in each router.

Kept at the repo layer because both l05_service.list_facets (filter counts) and
l06_api.list_support (list pages) build these clauses: a service may not import a
router layer, and duplicating the escaping would let the list and its counts
disagree about what a keyword means.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from sqlalchemy import or_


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
