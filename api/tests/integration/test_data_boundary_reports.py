"""Audit A10/A11 data-boundary regressions over the real app and SQLite.

A10: upstream cost-book fields, including cache read/write prices, are absent
for callers without billing:cost and intact for callers with it.
A11: the margin report is scoped to the caller's visible user subtree.
"""

from __future__ import annotations

from tests.conftest import (
    _app_client,
    give_funded_key,
    make_admin,
    new_session_token,
    seed_channel,
)

from l01_core.timeutil import now_ms
from l04_repo.orm import (
    GatewayUsageEventORM,
    UpstreamModelORM,
    UserORM,
)
from l04_repo.repository import ensure_settings_row
from l05_service import prices
from l06_api import field_filter
from l06_api.deps import SESSION_COOKIE

COST_KEYS = {
    "cost_input_per_1m",
    "cost_output_per_1m",
    "cache_read_per_1m",
    "cache_write_per_1m",
    "markup",
}


def _browser(factory, user_id: str):
    browser = _app_client(factory)
    browser.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return browser


def _role(client, name: str, permissions: list[str]) -> str:
    response = client.post("/api/v1/roles", json={"name": name, "permissions": permissions})
    assert response.status_code == 201, response.text
    return response.json()["key"]


def _user(factory, *, user_id: str, role: str, parent_id: str | None = None) -> str:
    make_admin(factory, username=user_id, role=role, user_id=user_id)
    if parent_id is not None:
        with factory() as session:
            row = session.get(UserORM, user_id)
            assert row is not None
            row.parent_user_id = parent_id
            session.commit()
    return user_id


def _seed_priced_catalogue(engine, factory) -> None:
    stamp = now_ms()
    seed_channel(engine, factory)
    with factory() as session:
        row = session.get(UpstreamModelORM, "umdl_test")
        assert row is not None
        row.cost_input_per_1m_micro = 1_000_000
        row.cost_output_per_1m_micro = 2_000_000
        row.cache_read_per_1m_micro = 100_000
        row.cache_write_per_1m_micro = 1_500_000
        row.markup_bp = 12_000
        row.version = 1
        row.updated_at_ms = stamp
        session.commit()


# ---------------------------------------------------------------- A10


def test_central_filter_treats_cache_prices_as_cost_but_keeps_sale_prices() -> None:
    payload = {
        "name": "boundary-model",
        "cost_input_per_1m": "1.000000",
        "cost_output_per_1m": "2.000000",
        "cache_read_per_1m": "0.100000",
        "cache_write_per_1m": "1.500000",
        "markup": "1.2000",
        "price_input_per_1m": "1.200000",
        "price_output_per_1m": "2.400000",
        "cache_read_tokens": 5,
        "cache_write_tokens": 7,
        "priced_members": 1,
        "cost_center": "ops",
    }
    cleaned = field_filter.sanitize(payload, {"upstream_models:read", "public_models:read"})
    assert cleaned == {
        "name": "boundary-model",
        "price_input_per_1m": "1.200000",
        "price_output_per_1m": "2.400000",
        "cache_read_tokens": 5,
        "cache_write_tokens": 7,
        "priced_members": 1,
        "cost_center": "ops",
    }
    assert field_filter.sanitize(payload, {"billing:cost"}) == payload


def test_declared_dto_field_permission_is_enforced_even_for_a_neutral_key() -> None:
    """Schema-declared cost fields are authoritative, not just name matching."""
    from pydantic import BaseModel, Field

    class NeutralPriceOut(BaseModel):
        name: str
        unit_rate: str | None = Field(
            default=None, json_schema_extra={"x-money-permission": "billing:cost"}
        )
        public_rate: str | None = None

    protected = field_filter.response_field_permissions(NeutralPriceOut)
    assert protected == {"unit_rate": "billing:cost"}
    payload = {"name": "m", "unit_rate": "0.100000", "public_rate": "1.200000"}
    assert field_filter.sanitize(payload, {"upstream_models:read"}, protected_fields=protected) == {
        "name": "m",
        "public_rate": "1.200000",
    }
    assert (
        field_filter.sanitize(
            payload, {"upstream_models:read", "billing:cost"}, protected_fields=protected
        )
        == payload
    )


def test_model_cost_and_cache_prices_hidden_without_billing_cost_everywhere(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    _seed_priced_catalogue(engine, factory)
    role = _role(
        client,
        "boundary-model-reader",
        ["upstream_models:read", "upstream_models:write", "public_models:read"],
    )
    user_id = _user(factory, user_id="usr_boundary_reader", role=role)
    reader = _browser(factory, user_id)

    listed = reader.get("/api/v1/upstream-models")
    assert listed.status_code == 200, listed.text
    rows = listed.json()["items"]
    assert [row["name"] for row in rows] == ["glm-5.3"]
    for row in rows:
        assert COST_KEYS.isdisjoint(row)
        for value in ("1.000000", "2.000000", "0.100000", "1.500000", "1.2000"):
            assert value not in listed.text

    detail = reader.get("/api/v1/upstream-models/umdl_test")
    assert detail.status_code == 200, detail.text
    assert detail.json()["name"] == "glm-5.3"
    assert COST_KEYS.isdisjoint(detail.json())
    for value in ("1.000000", "2.000000", "0.100000", "1.500000", "1.2000"):
        assert value not in detail.text

    exported = reader.get("/api/v1/prices/export")
    assert exported.status_code == 200, exported.text
    export_row = exported.json()["upstream_models"][0]
    assert export_row["id"] == "umdl_test"
    assert COST_KEYS.isdisjoint(export_row)
    for value in ("1.000000", "2.000000", "0.100000", "1.500000", "1.2000"):
        assert value not in exported.text

    # A write-shaped response that does not itself require billing:cost must not leak them either.
    unbound = reader.delete("/api/v1/upstream-models/umdl_test/modelsdev-binding")
    assert unbound.status_code == 200, unbound.text
    assert COST_KEYS.isdisjoint(unbound.json())

    # Public sale prices remain available; they are not upstream cost fields.
    public = reader.get("/api/v1/prices/public-models")
    assert public.status_code == 200, public.text
    public_row = public.json()["items"][0]
    assert public_row["price_input_per_1m"] == "1.200000"
    assert public_row["price_output_per_1m"] == "2.400000"
    assert COST_KEYS.isdisjoint(public_row)


def test_billing_cost_role_reads_full_cost_and_admin_can_still_update_prices(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    _seed_priced_catalogue(engine, factory)
    role = _role(
        client,
        "boundary-cost-reader",
        ["upstream_models:read", "billing:cost"],
    )
    user_id = _user(factory, user_id="usr_boundary_cost", role=role)
    cost_reader = _browser(factory, user_id)

    detail = cost_reader.get("/api/v1/upstream-models/umdl_test")
    assert detail.status_code == 200, detail.text
    row = detail.json()
    assert row["cost_input_per_1m"] == "1.000000"
    assert row["cost_output_per_1m"] == "2.000000"
    assert row["cache_read_per_1m"] == "0.100000"
    assert row["cache_write_per_1m"] == "1.500000"
    assert row["markup"] == "1.2000"

    exported = cost_reader.get("/api/v1/prices/export")
    assert exported.status_code == 200, exported.text
    export_row = exported.json()["upstream_models"][0]
    assert export_row["cache_read_per_1m"] == "0.100000"
    assert export_row["cache_write_per_1m"] == "1.500000"
    assert export_row["markup"] == "1.2000"

    # Ordinary pricing writes still work for an authorized operator.
    patched = client.patch(
        "/api/v1/upstream-models/umdl_test",
        json={"cache_read_per_1m": "0.200000", "cache_write_per_1m": "1.750000"},
    )
    assert patched.status_code == 200, patched.text
    body = patched.json()
    assert body["cache_read_per_1m"] == "0.200000"
    assert body["cache_write_per_1m"] == "1.750000"
    assert body["cost_input_per_1m"] == "1.000000"
    assert body["markup"] == "1.2000"

    with factory() as session:
        stored = session.get(UpstreamModelORM, "umdl_test")
        assert stored is not None
        assert stored.cache_read_per_1m_micro == 200_000
        assert stored.cache_write_per_1m_micro == 1_750_000

    refreshed = cost_reader.get("/api/v1/upstream-models/umdl_test").json()
    assert refreshed["cache_read_per_1m"] == "0.200000"
    assert refreshed["cache_write_per_1m"] == "1.750000"


# ---------------------------------------------------------------- A11


def _event(
    session,
    event_id: str,
    *,
    owner: str | None,
    charge_micro: int,
    cost_micro: int,
    currency: str,
    at_ms: int,
    api_key_id: str | None = None,
) -> None:
    session.add(
        GatewayUsageEventORM(
            event_id=event_id,
            started_at_ms=at_ms,
            completed_at_ms=at_ms + 120,
            duration_ms=120,
            http_status=200,
            public_model="flagship",
            upstream_model="glm-5.3",
            input_tokens=10,
            output_tokens=5,
            total_tokens=15,
            billed_at_ms=at_ms,
            cost_status="ok",
            cost_amount_micro=cost_micro,
            cost_currency=currency,
            charge_status="ok",
            charge_amount_micro=charge_micro,
            charge_currency=currency,
            charge_user_id=owner,
            api_key_id=api_key_id,
        )
    )


def _seed_margin_tree(client, factory) -> dict[str, str]:
    branch_role = _role(
        client,
        "boundary-cost-branch",
        ["reports:read", "billing:cost", "billing:spend", "billing:subtree"],
    )
    self_role = _role(
        client,
        "boundary-cost-self",
        ["reports:read", "billing:cost", "billing:spend"],
    )
    branch = _user(factory, user_id="usr_margin_branch", role=branch_role)
    child = _user(factory, user_id="usr_margin_child", role="customer", parent_id=branch)
    self_only = _user(factory, user_id="usr_margin_self", role=self_role, parent_id=branch)
    empty = _user(factory, user_id="usr_margin_empty", role=self_role, parent_id=branch)
    other = _user(factory, user_id="usr_margin_other", role="customer")
    builtin_reseller = _user(factory, user_id="usr_margin_reseller", role="reseller")
    child_key = give_funded_key(factory, child)["key_id"]

    now = now_ms()
    with factory() as session:
        prices.put_fx_snapshot(session, currency="EUR", rate_micro=1_100_000)
        ensure_settings_row(session).report_currency = "USD"
        _event(
            session,
            "evt_margin_branch",
            owner=branch,
            charge_micro=50_000,
            cost_micro=20_000,
            currency="USD",
            at_ms=now - 5000,
        )
        _event(
            session,
            "evt_margin_child",
            owner=child,
            charge_micro=200_000,
            cost_micro=80_000,
            currency="USD",
            at_ms=now - 4000,
        )
        _event(
            session,
            "evt_margin_child_key",
            owner=None,
            api_key_id=child_key,
            charge_micro=30_000,
            cost_micro=10_000,
            currency="USD",
            at_ms=now - 3500,
        )
        _event(
            session,
            "evt_margin_self",
            owner=self_only,
            charge_micro=100_000,
            cost_micro=40_000,
            currency="USD",
            at_ms=now - 3000,
        )
        _event(
            session,
            "evt_margin_other_usd",
            owner=other,
            charge_micro=11_000_000,
            cost_micro=6_000_000,
            currency="USD",
            at_ms=now - 2000,
        )
        _event(
            session,
            "evt_margin_other_eur",
            owner=other,
            charge_micro=300_000,
            cost_micro=100_000,
            currency="EUR",
            at_ms=now - 1000,
        )
        session.commit()
    return {
        "branch": branch,
        "child": child,
        "self_only": self_only,
        "empty": empty,
        "other": other,
        "builtin_reseller": builtin_reseller,
    }


def test_margin_report_is_scoped_to_the_callers_visible_subtree(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    ids = _seed_margin_tree(client, factory)

    branch = _browser(factory, ids["branch"])
    margin = branch.get("/api/v1/reports/margin")
    assert margin.status_code == 200, margin.text
    body = margin.json()
    assert body["by_currency"].keys() == {"USD"}
    assert body["by_currency"]["USD"] == {
        "charge_micro": 380_000,
        "cost_micro": 150_000,
        "margin_micro": 230_000,
        "fx_rate_micro_to_report": 1_000_000,
    }
    assert body["fx_missing"] == []
    assert body["report_currency"] == "USD"
    assert body["report_currency_charge_micro"] == 380_000
    assert body["report_currency_cost_micro"] == 150_000
    assert body["report_currency_margin_micro"] == 230_000
    assert "EUR" not in margin.text

    overview = branch.get("/api/v1/reports/overview")
    assert overview.status_code == 200, overview.text
    card = overview.json()
    assert card["charge_micro"] == 380_000
    assert card["cost_micro"] == 150_000
    assert card["margin_micro"] == 230_000

    # Custom role with billing:cost but without billing:subtree: own events only,
    # even though its user node is a child of the branch above.
    self_only = _browser(factory, ids["self_only"])
    own = self_only.get("/api/v1/reports/margin")
    assert own.status_code == 200, own.text
    own_body = own.json()
    assert own_body["by_currency"].keys() == {"USD"}
    assert own_body["by_currency"]["USD"]["charge_micro"] == 100_000
    assert own_body["by_currency"]["USD"]["cost_micro"] == 40_000
    assert own_body["by_currency"]["USD"]["margin_micro"] == 60_000
    assert own_body["report_currency_charge_micro"] == 100_000
    assert own_body["report_currency_cost_micro"] == 40_000
    assert own_body["report_currency_margin_micro"] == 60_000
    assert "EUR" not in own.text
    assert "380000" not in own.text

    own_overview = self_only.get("/api/v1/reports/overview").json()
    assert own_overview["charge_micro"] == 100_000
    assert own_overview["cost_micro"] == 40_000
    assert own_overview["margin_micro"] == 60_000


def test_margin_report_empty_scope_and_admin_global_scope(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    ids = _seed_margin_tree(client, factory)

    empty = _browser(factory, ids["empty"])
    empty_response = empty.get("/api/v1/reports/margin")
    assert empty_response.status_code == 200, empty_response.text
    empty_body = empty_response.json()
    assert empty_body["by_currency"] == {}
    assert empty_body["fx_missing"] == []
    assert empty_body["report_currency_charge_micro"] == 0
    assert empty_body["report_currency_cost_micro"] == 0
    assert empty_body["report_currency_margin_micro"] is None
    assert "USD" not in empty_body["by_currency"]

    admin = _browser(factory, make_admin(factory, username="usr_margin_admin", role="admin"))
    admin_margin = admin.get("/api/v1/reports/margin")
    assert admin_margin.status_code == 200, admin_margin.text
    body = admin_margin.json()
    assert set(body["by_currency"]) == {"USD", "EUR"}
    assert body["by_currency"]["USD"]["charge_micro"] == 11_380_000
    assert body["by_currency"]["USD"]["cost_micro"] == 6_150_000
    assert body["by_currency"]["USD"]["margin_micro"] == 5_230_000
    assert body["by_currency"]["EUR"]["charge_micro"] == 300_000
    assert body["by_currency"]["EUR"]["cost_micro"] == 100_000
    assert body["by_currency"]["EUR"]["margin_micro"] == 200_000
    assert body["fx_missing"] == []
    assert body["report_currency_charge_micro"] == 11_710_000
    assert body["report_currency_cost_micro"] == 6_260_000
    assert body["report_currency_margin_micro"] == 5_450_000

    admin_overview = admin.get("/api/v1/reports/overview").json()
    assert admin_overview["charge_micro"] == 11_710_000
    assert admin_overview["cost_micro"] == 6_260_000
    assert admin_overview["margin_micro"] == 5_450_000


def test_margin_report_keeps_403_without_billing_cost(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    ids = _seed_margin_tree(client, factory)

    for user_id in (
        ids["child"],
        ids["other"],
        ids["builtin_reseller"],
        make_admin(factory, username="usr_margin_plain", role="customer"),
    ):
        browser = _browser(factory, user_id)
        denied = browser.get("/api/v1/reports/margin")
        assert denied.status_code == 403, (user_id, denied.text)
        assert denied.json()["code"] == "FORBIDDEN"
        assert "charge_micro" not in denied.text
        assert "cost_micro" not in denied.text
