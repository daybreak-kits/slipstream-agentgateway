"""票 41 甲-3：余额原子加减、并发不丢更新、每日核对与版本号。

Two regressions are pinned here:

* a stale user object (loaded before another session's deduction) must not
  write its old balance back -- the balance moves with one atomic
  UPDATE ... RETURNING and the ledger row carries the returned value;
* five parallel deductions of 100000 from 1000000 end at exactly 500000 with
  five ledger rows whose balance-after values step 900000 -> 500000. The
  threaded case runs on PostgreSQL (row locks); SQLite's test file has no busy
  wait, so the deterministic stale-object case covers the same code path there.

The daily reconcile must restore balance_micro to the ledger sum (no extra
adjustment row, because that would make the ledger and the balance disagree
again) and log a warning.
"""

from __future__ import annotations

import logging
import threading

import pytest
from sqlalchemy import func, select, text

from dialect import postgres_mode
from l04_repo.orm import LedgerEntryORM, UserORM
from l05_service import balances

T0 = 1_800_000_000_000


def _make_user(factory, *, balance_micro: int = 1_000_000, version: int = 7) -> str:
    user_id = "usr_atomic"
    with factory() as session:
        session.add(
            UserORM(
                id=user_id,
                name="atomic",
                balance_micro=balance_micro,
                version=version,
                created_at_ms=T0,
            )
        )
        session.commit()
    return user_id


def test_stale_user_object_does_not_lose_a_deduction(engine_and_sessionmaker) -> None:
    _, factory = engine_and_sessionmaker
    user_id = _make_user(factory)

    first = factory()
    second = factory()
    try:
        stale = second.get(UserORM, user_id)
        assert stale is not None and stale.balance_micro == 1_000_000

        moved = first.get(UserORM, user_id)
        assert moved is not None
        balances.deduct_for_charge(
            first,
            user=moved,
            amount_micro=100_000,
            currency="USD",
            event_id="evt_first",
        )
        first.commit()

        # stale still carries 1_000_000; the old read-modify-write code would
        # write 900_000 here and swallow the first deduction.
        assert stale.balance_micro == 1_000_000
        balances.deduct_for_charge(
            second,
            user=stale,
            amount_micro=100_000,
            currency="USD",
            event_id="evt_second",
        )
        second.commit()
    finally:
        first.close()
        second.close()

    with factory() as session:
        user = session.get(UserORM, user_id)
        assert user is not None
        assert user.balance_micro == 800_000
        assert user.version == 7, "扣余额不得改 users.version"
        rows = session.scalars(
            select(LedgerEntryORM).order_by(LedgerEntryORM.balance_after_micro)
        ).all()
        assert [row.delta_micro for row in rows] == [-100_000, -100_000]
        assert [row.balance_after_micro for row in rows] == [800_000, 900_000]


@pytest.mark.skipif(
    not postgres_mode(),
    reason="并发扣款需要 PostgreSQL 行锁；SQLite 测试文件未安装忙等 pragma",
)
def test_five_concurrent_deductions_keep_every_cent(engine_and_sessionmaker) -> None:
    _, factory = engine_and_sessionmaker
    user_id = _make_user(factory, balance_micro=1_000_000)
    count = 5
    barrier = threading.Barrier(count)
    errors: list[BaseException] = []

    def _worker(index: int) -> None:
        try:
            with factory() as session:
                user = session.get(UserORM, user_id)
                assert user is not None
                barrier.wait(timeout=15)
                balances.deduct_for_charge(
                    session,
                    user=user,
                    amount_micro=100_000,
                    currency="USD",
                    event_id=f"evt_concurrent_{index}",
                )
                session.commit()
        except BaseException as exc:  # noqa: BLE001 - surfaced by the assertion below
            errors.append(exc)

    threads = [threading.Thread(target=_worker, args=(index,)) for index in range(count)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)

    assert errors == []
    assert all(not thread.is_alive() for thread in threads)

    with factory() as session:
        user = session.get(UserORM, user_id)
        assert user is not None
        assert user.balance_micro == 500_000
        assert user.version == 7
        rows = session.scalars(
            select(LedgerEntryORM).order_by(LedgerEntryORM.balance_after_micro.desc())
        ).all()
        assert [row.balance_after_micro for row in rows] == [
            900_000,
            800_000,
            700_000,
            600_000,
            500_000,
        ]
        assert all(row.delta_micro == -100_000 for row in rows)


def test_reconcile_restores_balance_from_ledger_and_warns(engine_and_sessionmaker, caplog) -> None:
    _, factory = engine_and_sessionmaker
    user_id = _make_user(factory, balance_micro=0)
    with factory() as session:
        balances.record_topup(
            session,
            user_id=user_id,
            amount_micro=1_000_000,
            currency="USD",
            created_by="test",
        )
        session.commit()

    # Simulate an out-of-band balance edit: the ledger still sums to 1_000_000.
    with factory() as session:
        session.execute(
            text("UPDATE users SET balance_micro = 12345 WHERE id = :user_id"),
            {"user_id": user_id},
        )
        session.commit()

    with caplog.at_level(logging.WARNING, logger="slipstream.balances"):
        with factory() as session:
            changed = balances.reconcile_balances(session)
            session.commit()

    assert changed == [user_id]
    with factory() as session:
        user = session.get(UserORM, user_id)
        assert user is not None
        assert user.balance_micro == 1_000_000
        assert user.version == 7
        ledger_sum = session.scalar(
            select(func.coalesce(func.sum(LedgerEntryORM.delta_micro), 0)).where(
                LedgerEntryORM.user_id == user_id
            )
        )
        assert ledger_sum == user.balance_micro
        assert session.query(LedgerEntryORM).count() == 1, (
            "核对只把余额改回流水合计，不再写一条矛盾的新流水"
        )

    warnings = [record.getMessage() for record in caplog.records]
    assert any(user_id in message and "流水" in message for message in warnings), warnings


def test_reconcile_is_idempotent(engine_and_sessionmaker) -> None:
    _, factory = engine_and_sessionmaker
    user_id = _make_user(factory, balance_micro=0)
    with factory() as session:
        balances.record_topup(
            session,
            user_id=user_id,
            amount_micro=500_000,
            currency="USD",
            created_by="test",
        )
        session.commit()

    with factory() as session:
        assert balances.reconcile_balances(session) == []
        session.commit()
    with factory() as session:
        assert balances.reconcile_balances(session) == []
        session.commit()
        user = session.get(UserORM, user_id)
        assert user is not None and user.balance_micro == 500_000


def test_reconcile_interval_is_daily() -> None:
    from l07_jobs.reconcile import RECONCILE_INTERVAL_S

    assert RECONCILE_INTERVAL_S == 24 * 3600
