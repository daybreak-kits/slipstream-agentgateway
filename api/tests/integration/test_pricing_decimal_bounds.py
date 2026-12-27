"""Round4 R10: extreme Decimal prices/markups are actionable 422s, never 500/free."""

from __future__ import annotations

from decimal import Decimal

import pytest
from sqlalchemy import select
from tests.conftest import seed_channel

from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import now_ms
from l04_repo.orm import UpstreamModelORM, UpstreamORM
from l05_service import pricing

PATCH_URL = "/api/v1/upstream-models/umdl_test"
CREATE_URL = "/api/v1/upstream-models"
IMPORT_URL = "/api/v1/prices/import"
COST_MAX_MICRO = 92_233_720_368_547_758  # floor(INT64_MAX / 100x markup)
COST_MAX_USD = "92233720368.547758"


def _snapshot(factory, model_id: str = "umdl_test") -> tuple:
    with factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        assert row is not None
        return (
            row.cost_input_per_1m_micro,
            row.cost_output_per_1m_micro,
            row.cache_read_per_1m_micro,
            row.cache_write_per_1m_micro,
            row.markup_bp,
            row.version,
            row.updated_at_ms,
        )


def _assert_validation(exc: AppError, needle: str) -> None:
    assert exc.code is ErrorCode.VALIDATION_ERROR
    assert exc.status_code == 422
    assert needle in exc.message
    assert len(exc.message) <= 300


@pytest.mark.parametrize(
    "value",
    [
        "1e1000000",
        Decimal("1e1000000"),
        "1e20",
        "999999999999999999999999999999",
        "92233720368.547759",
        "NaN",
        "Infinity",
        "-Infinity",
        Decimal("NaN"),
        Decimal("Infinity"),
        Decimal("-Infinity"),
        Decimal("sNaN"),
        float("nan"),
        float("inf"),
    ],
)
def test_validate_cost_extremes_are_actionable_validation_errors(value):
    with pytest.raises(AppError) as excinfo:
        pricing.validate_cost(value, "cost_input_per_1m")
    _assert_validation(excinfo.value, "cost_input_per_1m")


@pytest.mark.parametrize(
    "value",
    [
        "1e1000000",
        Decimal("1e1000000"),
        "1e20",
        "999999999999999999999999999999",
        "0.00004",
        "0.000049999",
        "1e-1000000",
        "0",
        "-0.0001",
        "100.0001",
        "NaN",
        "Infinity",
        "-Infinity",
        Decimal("NaN"),
        Decimal("Infinity"),
        Decimal("-Infinity"),
        Decimal("sNaN"),
        float("nan"),
        float("inf"),
    ],
)
def test_validate_markup_extremes_and_tiny_positive_are_actionable_validation_errors(value):
    with pytest.raises(AppError) as excinfo:
        pricing.validate_markup(value)
    _assert_validation(excinfo.value, "markup")


def test_decimal_bounds_accept_inclusive_valid_extremes():
    assert pricing.validate_cost(COST_MAX_USD, "cost_input_per_1m") == COST_MAX_MICRO
    assert pricing.validate_cost("0", "cost_input_per_1m") == 0
    assert pricing.validate_cost("0.000001", "cost_input_per_1m") == 1
    assert pricing.validate_cost(None, "cost_input_per_1m") is None
    assert pricing.validate_markup("0.00005") == 1
    assert pricing.validate_markup(Decimal("0.00005")) == 1
    assert pricing.validate_markup("1.2000") == 12_000
    assert pricing.validate_markup("100") == pricing.MAX_MARKUP_BP == 1_000_000


BAD_PATCH_INPUTS = [
    ("cost_input_per_1m", "1e1000000"),
    ("cost_output_per_1m", "1e1000000"),
    ("cache_read_per_1m", "1e1000000"),
    ("cache_write_per_1m", "1e1000000"),
    ("cost_input_per_1m", "92233720368.547759"),
    ("cost_input_per_1m", "1e20"),
    ("cost_input_per_1m", "NaN"),
    ("cost_output_per_1m", "Infinity"),
    ("markup", "1e1000000"),
    ("markup", "1e20"),
    ("markup", "1e-1000000"),
    ("markup", "0.00004"),
    ("markup", "0"),
    ("markup", "-0.0001"),
    ("markup", "100.0001"),
    ("markup", "NaN"),
    ("markup", "Infinity"),
    ("markup", "-Infinity"),
]


@pytest.mark.parametrize(("field", "value"), BAD_PATCH_INPUTS)
def test_patch_rejects_extreme_prices_with_422_and_no_write(
    client, engine_and_sessionmaker, field, value
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    before = _snapshot(factory)
    response = client.patch(PATCH_URL, json={field: value})
    assert response.status_code == 422, response.text
    assert field in response.text.lower()
    assert _snapshot(factory) == before, "a rejected price edit must not change the row or version"


def test_patch_accepts_exact_bound_bytes_and_keeps_zero_cost_legal(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    top = client.patch(PATCH_URL, json={"cost_input_per_1m": COST_MAX_USD, "markup": "0.00005"})
    assert top.status_code == 200, top.text
    assert top.json()["cost_input_per_1m"] == COST_MAX_USD
    assert top.json()["markup"] == "0.0001"
    assert _snapshot(factory)[:5] == (COST_MAX_MICRO, None, None, None, 1)

    # Explicit zero cost stays a legal priced-free bucket; markup=100 is inclusive.
    zero = client.patch(PATCH_URL, json={"cost_input_per_1m": "0", "markup": "100"})
    assert zero.status_code == 200, zero.text
    assert zero.json()["cost_input_per_1m"] == "0.000000"
    assert zero.json()["markup"] == "100.0000"
    assert _snapshot(factory)[:5] == (0, None, None, None, 1_000_000)


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("cost_input_per_1m", "1e1000000"),
        ("cost_output_per_1m", "92233720368.547759"),
        ("cache_read_per_1m", "1e20"),
        ("markup", "1e1000000"),
        ("markup", "1e-1000000"),
        ("markup", "0.00004"),
        ("markup", "NaN"),
        ("markup", "Infinity"),
    ],
)
def test_create_model_with_extreme_price_is_422_and_writes_nothing(
    client, engine_and_sessionmaker, field, value
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    before = _snapshot(factory)
    response = client.post(
        CREATE_URL, json={"upstream_id": "ups_test", "name": "extreme-new-model", field: value}
    )
    assert response.status_code == 422, response.text
    assert field in response.text.lower()
    with factory() as session:
        assert (
            session.scalars(
                select(UpstreamModelORM).where(UpstreamModelORM.name == "extreme-new-model")
            ).all()
            == []
        )
    assert _snapshot(factory) == before


BAD_IMPORT_INPUTS = [
    ("cost_input_per_1m", "1e1000000"),
    ("cost_output_per_1m", "1e1000000"),
    ("cache_read_per_1m", "92233720368.547759"),
    ("cache_write_per_1m", "1e20"),
    ("cost_input_per_1m", "NaN"),
    ("cost_output_per_1m", "Infinity"),
    ("markup", "1e1000000"),
    ("markup", "1e20"),
    ("markup", "1e-1000000"),
    ("markup", "0.00004"),
    ("markup", "0"),
    ("markup", "-0.0001"),
    ("markup", "100.0001"),
    ("markup", "NaN"),
    ("markup", "Infinity"),
]


@pytest.mark.parametrize(("field", "value"), BAD_IMPORT_INPUTS)
def test_import_rejects_extreme_prices_with_422_and_no_write(
    client, engine_and_sessionmaker, field, value
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    before = _snapshot(factory)
    response = client.post(
        IMPORT_URL, json={"upstream_models": [{"id": "umdl_test", field: value}]}
    )
    assert response.status_code == 422, response.text
    assert field in response.text.lower()
    assert _snapshot(factory) == before, "rejected import row must not partially apply"


def _add_second_model(factory) -> None:
    with factory() as session:
        session.add(
            UpstreamORM(
                id="ups_second",
                name="second-upstream",
                base_url="https://second.example/v1",
                created_at_ms=now_ms(),
            )
        )
        session.add(
            UpstreamModelORM(
                id="umdl_second",
                upstream_id="ups_second",
                name="second-model",
                model_type="chat",
                created_at_ms=now_ms(),
            )
        )
        session.commit()


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("cost_input_per_1m", "1e1000000"),
        ("cost_input_per_1m", "92233720368.547759"),
        ("markup", "0.00004"),
    ],
)
def test_batch_import_is_all_or_nothing_when_one_row_is_extreme(
    client, engine_and_sessionmaker, field, value
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _add_second_model(factory)
    first_before, second_before = _snapshot(factory), _snapshot(factory, "umdl_second")
    response = client.post(
        IMPORT_URL,
        json={
            "upstream_models": [
                {"id": "umdl_test", "markup": "1.5", "cost_input_per_1m": "9"},
                {"id": "umdl_second", field: value},
            ]
        },
    )
    assert response.status_code == 422, response.text
    assert _snapshot(factory) == first_before
    assert _snapshot(factory, "umdl_second") == second_before


def test_batch_import_accepts_inclusive_decimal_bounds(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    response = client.post(
        IMPORT_URL,
        json={
            "upstream_models": [
                {"id": "umdl_test", "cost_input_per_1m": COST_MAX_USD, "markup": "0.00005"}
            ]
        },
    )
    assert response.status_code == 200, response.text
    assert _snapshot(factory)[:5] == (COST_MAX_MICRO, None, None, None, 1)


def test_legacy_zero_markup_unit_price_matches_zero_settlement_and_public_display():
    model = UpstreamModelORM(
        id="m_zero",
        upstream_id="u",
        name="m_zero",
        cost_input_per_1m_micro=1_000_000,
        cost_output_per_1m_micro=2_000_000,
        markup_bp=0,
    )
    assert pricing.markup_text(model.markup_bp) == "0.0000"
    assert pricing.unit_prices(model) == (Decimal("0"), Decimal("0"))
    assert pricing.spend_micro(1_000_000, model.markup_bp) == 0
    assert pricing.spend_micro(2_000_000, model.markup_bp) == 0

    # Missing markup still renders with the house default 1.2; explicit zero stays zero.
    model.markup_bp = None
    assert pricing.markup_text(None) == "1.2000"
    assert pricing.unit_prices(model) == (Decimal("1200000.0"), Decimal("2400000.0"))
    assert pricing.spend_micro(1_000_000, 12_000) == 1_200_000


def test_persisted_zero_markup_api_display_is_free_not_1_2x(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    with factory() as session:
        model = session.get(UpstreamModelORM, "umdl_test")
        model.cost_input_per_1m_micro = 2_500_000
        model.cost_output_per_1m_micro = 10_000_000
        model.markup_bp = 0
        session.commit()
    upstream_row = next(
        row
        for row in client.get("/api/v1/upstream-models").json()["items"]
        if row["id"] == "umdl_test"
    )
    assert upstream_row["markup"] == "0.0000"
    public_row = next(
        row
        for row in client.get("/api/v1/prices/public-models").json()["items"]
        if row["public_model_id"] == "pmdl_test"
    )
    assert public_row["price_input_per_1m"] == "0.000000"
    assert public_row["price_output_per_1m"] == "0.000000"
