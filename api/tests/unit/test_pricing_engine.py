"""Model-level pricing engine: integer micro, markup basis points, averages."""

from __future__ import annotations

from decimal import Decimal

import pytest

from l01_core.errors import AppError
from l04_repo.orm import ModelTargetORM, PublicModelORM, UpstreamModelORM
from l05_service import pricing


def test_cost_is_exact_integer_micro():
    # 1000 tokens @ 2.5 USD/1M and 500 @ 10 USD/1M => 2500 + 5000 micro.
    assert pricing.cost_micro(1000, 500, 2_500_000, 10_000_000) == 7500
    # 1 token @ 0.5 USD/1M = 0.5 micro -> one half-up rounding.
    assert pricing.cost_micro(1, 0, 500_000, 1_000_000) == 1
    assert pricing.cost_micro(0, 0, 2_500_000, 10_000_000) == 0


def test_missing_price_is_unpriced_never_zero():
    assert pricing.cost_micro(10, 0, None, 3_000_000) is None
    assert pricing.cost_micro(0, 10, 3_000_000, None) is None
    assert pricing.cost_micro(0, 0, None, None) is None
    # A zero bucket does not require its price: text-only request prices fine.
    assert pricing.cost_micro(10, 0, 3_000_000, None) == 30


def test_spend_and_margin_with_markup_bp():
    assert pricing.spend_micro(800, 12000) == 960
    assert pricing.spend_micro(1, 15000) == 2  # half-up once
    assert pricing.spend_micro(None, 12000) is None
    assert pricing.spend_micro(800, None) is None
    assert pricing.margin_micro(960, 800) == 160
    assert pricing.margin_micro(960, None) is None
    assert pricing.markup_ratio(960, 800) == Decimal("1.2")
    assert pricing.markup_ratio(960, 0) is None  # no divide by zero
    assert pricing.markup_ratio(960, None) is None


def test_markup_and_cost_validation():
    assert pricing.validate_markup("1.2") == 12000
    assert pricing.validate_markup("1") == 10000
    with pytest.raises(AppError):
        pricing.validate_markup("0")
    with pytest.raises(AppError):
        pricing.validate_markup("-1")
    with pytest.raises(AppError):
        pricing.validate_markup("101")
    with pytest.raises(AppError):
        pricing.validate_cost("-0.01", "cost_input_per_1m")
    assert pricing.validate_cost(None, "cost_input_per_1m") is None
    assert pricing.validate_cost("0.01", "cost_input_per_1m") == 10000


def _model(model_id: str, cost_in: int | None, cost_out: int | None, markup_bp: int):
    return UpstreamModelORM(
        id=model_id,
        upstream_id="u",
        name=model_id,
        cost_input_per_1m_micro=cost_in,
        cost_output_per_1m_micro=cost_out,
        markup_bp=markup_bp,
    )


def _target(public_id: str, model_id: str, weight: int):
    return ModelTargetORM(
        id="t-" + model_id, public_model_id=public_id, upstream_model_id=model_id, weight=weight
    )


def test_weighted_average_uses_member_weights():
    public = PublicModelORM(id="p1", name="flagship", routing_mode="weighted")
    models = {
        "m1": _model("m1", 2_000_000, 4_000_000, 15000),  # effective 3 / 6
        "m2": _model("m2", 4_000_000, 8_000_000, 15000),  # effective 6 / 12
    }
    targets = [_target("p1", "m1", 1), _target("p1", "m2", 3)]
    body = pricing.public_model_price(public, targets, models)
    assert body["available"] is True
    assert body["weight_basis"] == "weight"
    assert body["price_input_per_1m"] == "5.250000"  # (3*1 + 6*3) / 4
    assert body["price_output_per_1m"] == "10.500000"
    assert body["read_only"] is True


def test_failover_average_is_equal_weight_and_skips_unpriced_members():
    public = PublicModelORM(id="p1", name="flagship", routing_mode="failover")
    models = {
        "m1": _model("m1", 2_000_000, None, 15000),  # effective 3, no output price
        "m2": _model("m2", 4_000_000, 8_000_000, 15000),  # effective 6 / 12
        "m3": _model("m3", None, None, 15000),  # unpriced member is skipped
    }
    targets = [_target("p1", "m1", 0), _target("p1", "m2", 0), _target("p1", "m3", 0)]
    body = pricing.public_model_price(public, targets, models)
    assert body["weight_basis"] == "equal"
    assert body["priced_members"] == 2
    assert body["price_input_per_1m"] == "4.500000"  # (3 + 6) / 2
    assert body["price_output_per_1m"] == "12.000000"  # only m2 is priced on output


def test_zero_weights_and_all_unpriced_have_explicit_reasons():
    public = PublicModelORM(id="p1", name="flagship", routing_mode="weighted")
    models = {"m1": _model("m1", 2_000_000, 4_000_000, 15000)}
    zero = pricing.public_model_price(public, [_target("p1", "m1", 0)], models)
    assert zero["available"] is False
    assert zero["reason"] == "weights_zero"
    all_unpriced = pricing.public_model_price(
        PublicModelORM(id="p2", name="x", routing_mode="failover"),
        [_target("p2", "m-missing", 1)],
        models,
    )
    assert all_unpriced["available"] is False
    assert all_unpriced["reason"] == "no_priced_members"


def test_cache_buckets_use_net_input_and_round_once():
    """A02: cache read/write are separate buckets; folded input is netted."""
    # Audit example: folded 80% cache hit. Net input = 200_000, cache buckets
    # billed at their own prices, output = 0. One HALF_UP rounding at micro.
    numerator = pricing.cost_numerator(
        1_000_000,
        0,
        1_000_000,
        2_000_000,
        cache_read_tokens=600_000,
        cache_write_tokens=200_000,
        cache_read_per_1m_micro=100_000,
        cache_write_per_1m_micro=1_500_000,
    )
    assert numerator == 560_000_000_000
    assert (
        pricing.cost_micro(
            1_000_000,
            0,
            1_000_000,
            2_000_000,
            cache_read_tokens=600_000,
            cache_write_tokens=200_000,
            cache_read_per_1m_micro=100_000,
            cache_write_per_1m_micro=1_500_000,
        )
        == 560_000
    )

    # Each of the three buckets contributes 0.5 micro; the single rounding of
    # the combined 1.5 micro numerator yields 2 (rounding buckets separately
    # would produce 1 + 1 + 1 = 3).
    assert (
        pricing.cost_micro(
            3,
            0,
            500_000,
            None,
            cache_read_tokens=1,
            cache_write_tokens=1,
            cache_read_per_1m_micro=500_000,
            cache_write_per_1m_micro=500_000,
        )
        == 2
    )

    # Folded 100%: net input is zero and only cache + output remain billable.
    assert (
        pricing.cost_micro(
            1_000,
            0,
            2_500_000,
            10_000_000,
            cache_read_tokens=700,
            cache_write_tokens=300,
            cache_read_per_1m_micro=1_000_000,
            cache_write_per_1m_micro=2_000_000,
        )
        == 1_300
    )


def test_cache_parallel_buckets_do_not_subtract_input():
    """When input < cached, the vendor reported input as net already."""
    assert (
        pricing.cost_micro(
            100,
            0,
            2_500_000,
            10_000_000,
            cache_read_tokens=150,
            cache_write_tokens=100,
            cache_read_per_1m_micro=1_000_000,
            cache_write_per_1m_micro=2_000_000,
        )
        == 600
    )
    # input=0 with only cache is the same parallel branch, never negative input.
    assert (
        pricing.cost_micro(
            0,
            0,
            2_500_000,
            10_000_000,
            cache_read_tokens=200,
            cache_write_tokens=50,
            cache_read_per_1m_micro=1_000_000,
            cache_write_per_1m_micro=2_000_000,
        )
        == 300
    )


def test_missing_cache_price_is_unpriced_only_for_used_bucket():
    assert (
        pricing.cost_micro(
            1_000,
            500,
            2_500_000,
            10_000_000,
            cache_read_tokens=400,
            cache_read_per_1m_micro=None,
        )
        is None
    )
    assert (
        pricing.cost_micro(
            1_000,
            500,
            2_500_000,
            10_000_000,
            cache_write_tokens=200,
            cache_write_per_1m_micro=None,
        )
        is None
    )
    # A zero bucket does not require its cache price; the other bucket prices.
    assert (
        pricing.cost_micro(
            1_000,
            500,
            2_500_000,
            10_000_000,
            cache_write_tokens=200,
            cache_read_per_1m_micro=None,
            cache_write_per_1m_micro=2_000_000,
        )
        == 7_400
    )
    # Explicit zero is a priced free bucket, not missing.
    assert (
        pricing.cost_micro(
            1_000,
            0,
            2_500_000,
            None,
            cache_read_tokens=400,
            cache_read_per_1m_micro=0,
        )
        == 1_500
    )


def test_missing_input_or_output_price_keeps_existing_unpriced_behavior():
    assert (
        pricing.cost_micro(
            10,
            0,
            None,
            3_000_000,
            cache_read_tokens=10,
            cache_read_per_1m_micro=100,
        )
        is None
    )
    assert pricing.cost_micro(0, 10, 3_000_000, None) is None
    assert pricing.cost_micro(10, 0, 3_000_000, None) == 30
    assert pricing.cost_micro(0, 10, None, 3_000_000) == 30
