"""W10 ticket 47 丙-3: the list total that stops at the cap (10 000).

The W3 list contract (docs/plans/w10-w3-api-contract.md) answers
{items, total, total_capped, next_offset}. Counting a usage log / ledger with a
million rows exactly is a scan nobody reads, so the count walks at most
TOTAL_CAP + 1 rows: `total = 10_000, total_capped = true` means "at least
10 000". These tests pin that contract on both dialects (tests/dialect.py).
"""

from __future__ import annotations

import pytest
from sqlalchemy import event, select

from l04_repo.orm import UserORM
from l04_repo.paging import CappedCount, capped_count

AT = 1_735_000_000_000
ROWS = 12


@pytest.fixture()
def seeded(engine_and_sessionmaker):
    """A small table; the cap is exercised by passing a small `cap`."""
    _engine, factory = engine_and_sessionmaker
    with factory() as session:
        for index in range(ROWS):
            session.add(
                UserORM(
                    id=f"usr_{index:02d}",
                    name=f"用户{index}",
                    created_at_ms=AT + index,
                )
            )
        session.commit()
    return factory


def test_below_the_cap_reports_the_exact_total(seeded) -> None:
    with seeded() as session:
        result = capped_count(session, select(UserORM.id))
    assert result == CappedCount(total=ROWS, capped=False)
    total, capped = result
    assert (total, capped) == (ROWS, False)


def test_a_filtered_statement_counts_only_its_rows(seeded) -> None:
    with seeded() as session:
        result = capped_count(session, select(UserORM.id).where(UserORM.id < "usr_05"))
    assert result == CappedCount(total=5, capped=False)


def test_exactly_at_the_cap_is_not_capped(seeded) -> None:
    with seeded() as session:
        result = capped_count(session, select(UserORM.id), cap=ROWS)
    assert result == CappedCount(total=ROWS, capped=False)


def test_above_the_cap_stops_and_flags_the_total(seeded) -> None:
    with seeded() as session:
        result = capped_count(session, select(UserORM.id), cap=ROWS - 1)
    assert result == CappedCount(total=ROWS - 1, capped=True)


def test_the_page_window_is_ignored(seeded) -> None:
    """total describes the whole filtered list, not the page on screen."""
    with seeded() as session:
        statement = select(UserORM.id).order_by(UserORM.id).limit(3).offset(2)
        result = capped_count(session, statement)
    assert result == CappedCount(total=ROWS, capped=False)


def test_empty_list_counts_zero(seeded) -> None:
    with seeded() as session:
        result = capped_count(session, select(UserORM.id).where(UserORM.id == "nobody"))
    assert result == CappedCount(total=0, capped=False)


def test_negative_cap_is_rejected(seeded) -> None:
    with seeded() as session, pytest.raises(ValueError):
        capped_count(session, select(UserORM.id), cap=-1)


def test_the_count_statement_carries_the_cap_and_drops_ordering(seeded) -> None:
    """The stop-at-cap property is the LIMIT; ordering is wasted work for a count."""
    with seeded() as session:
        engine = session.get_bind()
    assert engine.dialect.name in ("sqlite", "postgresql")
    statements: list[str] = []

    def listener(conn, cursor, statement, parameters, context, executemany):
        statements.append(" ".join(statement.split()))

    event.listen(engine, "before_cursor_execute", listener)
    try:
        with seeded() as session:
            capped_count(session, select(UserORM.id).order_by(UserORM.id), cap=7)
    finally:
        event.remove(engine, "before_cursor_execute", listener)

    counts = [sql for sql in statements if "count(" in sql.lower()]
    assert counts, statements
    for sql in counts:
        lowered = sql.lower()
        assert "limit" in lowered, sql
        assert "order by" not in lowered, sql
