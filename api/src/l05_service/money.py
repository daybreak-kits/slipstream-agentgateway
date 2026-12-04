"""Money primitives: one integer rounding rule and one fx rule.

ADR-011 says unpriced is not zero; ADR-017 says charge = cost x markup.
The rounding rule lives here once (billing.md 5.5), and converting to the
report currency returns None when an fx rate is missing, so callers cannot
silently turn "unknown" into 0.

Per-request pricing is not here: model rows carry the prices and
l05_service/pricing.py computes the token-bucket numerator from them.
"""

from __future__ import annotations

from collections.abc import Mapping

MICRO = 1_000_000


def round_micro(numerator: int, denominator: int = MICRO) -> int:
    """Integer round-half-up division; the one rounding rule for money."""
    if denominator <= 0:
        raise ValueError("denominator must be positive")
    if numerator >= 0:
        return (numerator + denominator // 2) // denominator
    return -((-numerator + denominator // 2) // denominator)


def convert(amount_micro: int | None, currency: str | None, rates: Mapping[str, int]) -> int | None:
    """Convert micro units into the report currency; None means fx is unknown.

    An empty currency is also unknown: guessing the report currency would hide a
    data-quality bug. A rate of exactly MICRO means the currency is the report
    currency and needs no arithmetic.
    """
    if amount_micro is None:
        return None
    code = (currency or "").strip().upper()
    if not code:
        return None
    rate = rates.get(code)
    if rate is None:
        return None
    if rate == MICRO:
        return int(amount_micro)
    return round_micro(int(amount_micro) * rate, MICRO)
