"""The one prepaid-balance suspension line (ADR-040 item 3, W10 ticket 42).

A user whose balance is at or below 0.01 USD (10_000 micro) contributes no
client key to the rendered data-plane configuration; the stored key status is
never changed. The same threshold decides when a billing or re-pricing pass must
ask for a rollout: only a user who actually crosses the line in that pass counts,
so a quiet pass never re-applies the configuration.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass

#: 0.01 USD in micro-currency; exactly at the line means suspended ("含").
SUSPEND_THRESHOLD_MICRO = 10_000


def is_suspended(balance_micro: int | None) -> bool:
    """True when the balance is at or below the suspension line."""
    return int(balance_micro or 0) <= SUSPEND_THRESHOLD_MICRO


def is_balance_usable(balance_micro: int | None) -> bool:
    """True when the balance is above the line, so a call can still be paid for.

    The one non-negated way to ask the question: callers must not write
    `balance > SUSPEND_THRESHOLD_MICRO` themselves, or the predicate and its
    hand-written negation drift apart.
    """
    return not is_suspended(balance_micro)


def is_key_entitled(
    *, key_status: str | None, user_status: str | None, balance_micro: int | None
) -> bool:
    """The single data-plane entitlement predicate for a client key (ADR-076).

    A key is rendered only when the key itself is active, its owning user is
    active (disabled and soft-deleted users contribute nothing), and the
    owner's balance is strictly above the suspension line. The user's role and
    position in the user tree never participate in data-plane entitlement.
    """
    return key_status == "active" and user_status == "active" and is_balance_usable(balance_micro)


@dataclass(frozen=True, slots=True)
class BalanceCrossings:
    """Users that crossed the line during one billing/re-pricing pass."""

    suspended: tuple[str, ...] = ()
    resumed: tuple[str, ...] = ()

    def __bool__(self) -> bool:
        return bool(self.suspended or self.resumed)

    def merge(self, other: BalanceCrossings) -> BalanceCrossings:
        return BalanceCrossings(
            suspended=tuple(sorted(set(self.suspended) | set(other.suspended))),
            resumed=tuple(sorted(set(self.resumed) | set(other.resumed))),
        )

    def reason(self) -> str:
        """Rollout reason for this crossing set (merged passes use one reason)."""
        if self.suspended and self.resumed:
            return "balance-threshold"
        return "balance-suspend" if self.suspended else "balance-resume"


def crossings_from_balances(
    before: Mapping[str, int], after: Mapping[str, int]
) -> BalanceCrossings:
    """Compare one pass's per-user balances; only users that moved across count.

    A missing after-value means the user was not touched and cannot have moved;
    such ids are ignored rather than guessed.
    """
    suspended: list[str] = []
    resumed: list[str] = []
    for user_id, before_balance in before.items():
        if user_id not in after:
            continue
        was_suspended = is_suspended(before_balance)
        now_suspended = is_suspended(after[user_id])
        if was_suspended == now_suspended:
            continue
        if now_suspended:
            suspended.append(user_id)
        else:
            resumed.append(user_id)
    return BalanceCrossings(suspended=tuple(sorted(suspended)), resumed=tuple(sorted(resumed)))
