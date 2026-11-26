"""Field-level filtering for money and upstream data (ticket 03; W10 ticket 44).

A permission gates a field, not only a page: without billing:cost the response
simply has no cost/margin keys (absence, not null), without billing:spend no
charge/spend/balance keys and without upstreams:read no upstream channel/model
keys. Filtering happens on the finished payload so query code stays untouched
and the wire contract stays easy to assert.
"""

from __future__ import annotations

from typing import Any, Literal

CostClass = Literal["cost", "spend"]

COST_FIELD_NAMES: frozenset[str] = frozenset(
    {"cost", "cost_micro", "margin", "margin_micro", "markup", "markup_ratio"}
)
# cost_center is an org field, not a price: keep it visible to every reader.
COST_PREFIX_EXCEPTIONS: frozenset[str] = frozenset({"cost_center"})
SPEND_FIELD_NAMES: frozenset[str] = frozenset(
    {
        "charge",
        "charge_micro",
        "spend",
        "spend_micro",
        "delta_micro",
        "balance_micro",
        "balance_after_micro",
    }
)
# ADR-019 注记 2026-11-24 / ADR-016 revision: a customer sees public model
# names, tokens, status codes, latency and its own spend - never which upstream
# channel or upstream model answered. Every key below is an upstream fact,
# gated by upstreams:read (the built-in admin role holds it; customer and
# reseller no longer do).
UPSTREAM_FIELD_NAMES: frozenset[str] = frozenset(
    {
        "provider",
        "target_priority",
        "channel",
        "channel_id",
        "channel_label",
        "upstream_label",
        "upstream_ref",
    }
)
# Price export is a catalog of upstream MODEL rows, not an upstream fact: the
# collection key must survive for anyone holding upstream_models:read even
# though it matches the upstream_* prefix below.
UPSTREAM_COLLECTION_KEYS: frozenset[str] = frozenset({"upstream_models"})


def is_upstream_key(key: str) -> bool:
    """True for upstream channel/model fields (provider, upstream_*, *_upstream)."""
    lowered = key.lower()
    if lowered in UPSTREAM_COLLECTION_KEYS:
        return False
    return (
        lowered in UPSTREAM_FIELD_NAMES
        or lowered.startswith("upstream_")
        or lowered.endswith("_upstream")
    )


def is_cost_key(key: str) -> bool:
    """True for cost/margin/markup money fields (not e.g. "cost_center")."""
    lowered = key.lower()
    return (
        lowered in COST_FIELD_NAMES
        or (lowered.startswith("cost_") and lowered not in COST_PREFIX_EXCEPTIONS)
        or lowered.endswith("_cost")
        or lowered.endswith("_cost_micro")
        or lowered.endswith("_margin")
        or lowered.endswith("_margin_micro")
        or lowered.endswith("_markup")
        or lowered.endswith("_markup_ratio")
    )


def is_spend_key(key: str) -> bool:
    """True for charge/spend/balance money fields."""
    lowered = key.lower()
    return (
        lowered in SPEND_FIELD_NAMES
        or lowered.endswith("_charge")
        or lowered.endswith("_charge_micro")
        or lowered.endswith("_spend")
        or lowered.endswith("_spend_micro")
    )


def sanitize(
    payload: Any,
    permissions: frozenset[str] | set[str],
    *,
    amount_micro: CostClass | None = None,
    attempt_upstream: bool = False,
) -> Any:
    """Recursively drop money/upstream keys the caller may not see.

    amount_micro names the class of a bare "amount_micro" field for routes
    (cost entries vs charge/day aggregates) where the unit depends on context.
    attempt_upstream marks the attempt-chain route, whose plain "model" field is
    the upstream model that answered (not a public model name), so it follows
    the same upstreams:read gate as the named upstream_* keys.
    """
    allow_cost = "billing:cost" in permissions
    allow_spend = "billing:spend" in permissions
    allow_upstream = "upstreams:read" in permissions
    # A caller that may edit public-model members needs the member id to name
    # the row it is patching, even when it may not see upstream names/facts.
    allow_target_ids = bool(
        {"model_targets:read", "model_targets:write"} & set(permissions)
    )

    def scrub(value: Any) -> Any:
        if isinstance(value, dict):
            cleaned: dict[str, Any] = {}
            for key, item in value.items():
                if key == "amount_micro" and amount_micro == "cost" and not allow_cost:
                    continue
                if key == "amount_micro" and amount_micro == "spend" and not allow_spend:
                    continue
                if not allow_cost and is_cost_key(key):
                    continue
                if not allow_spend and is_spend_key(key):
                    continue
                if not allow_upstream and key == "upstream_model_id" and allow_target_ids:
                    cleaned[key] = scrub(item)
                    continue
                if not allow_upstream and is_upstream_key(key):
                    continue
                if not allow_upstream and attempt_upstream and key == "model":
                    continue
                cleaned[key] = scrub(item)
            return cleaned
        if isinstance(value, list):
            return [scrub(item) for item in value]
        return value

    return scrub(payload)


def filter_payload(
    payload: Any,
    permissions: frozenset[str] | set[str],
    *,
    amount_micro: CostClass | None = None,
    attempt_upstream: bool = False,
) -> Any:
    """Central response filter; one call site (MoneyVisibilityMiddleware)."""
    return sanitize(
        payload,
        permissions,
        amount_micro=amount_micro,
        attempt_upstream=attempt_upstream,
    )
