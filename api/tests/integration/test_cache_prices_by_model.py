"""缓存价按上游模型归属（W10 数据层基线）。

The cache price book (upstream_prices) is gone: cache read/write prices are
columns on the upstream model row, next to input/output cost and markup. The
model row is the only home, and billing reads those columns directly.
"""

from __future__ import annotations

from tests.conftest import seed_channel

from l02_domain.models import UsageEvent
from l04_repo.orm import GatewayUsageEventORM
from l05_service import usage_ingest

PATCH_URL = "/api/v1/upstream-models/umdl_test"
T0 = 1_800_000_000_000
PRICE = {
    "cost_input_per_1m": "2.5",
    "cost_output_per_1m": "10",
    "cache_read_per_1m": "1.0",
    "cache_write_per_1m": "0.5",
    "markup": "1.2",
}


def _patch(client, body: dict) -> dict:
    resp = client.patch(PATCH_URL, json=body)
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_cache_prices_are_written_on_the_upstream_model_row(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)

    body = _patch(client, PRICE)
    assert body["cost_input_per_1m"] == "2.500000"
    assert body["cache_read_per_1m"] == "1.000000"
    assert body["cache_write_per_1m"] == "0.500000"
    assert body["markup"] == "1.2000"

    listed = client.get("/api/v1/upstream-models").json()["items"]
    row = next(item for item in listed if item["id"] == "umdl_test")
    assert row["cache_read_per_1m"] == "1.000000"
    assert row["cache_write_per_1m"] == "0.500000"


def test_cache_billing_prices_cache_tokens_off_the_model_row(client, engine_and_sessionmaker):
    """Billing reads cache prices from the model row: cache tokens are money."""
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    _patch(client, PRICE)

    with factory() as session:
        event = UsageEvent(
            event_id="evt_cache_key",
            started_at_ms=T0,
            http_status=200,
            public_model="flagship",
            upstream_model="glm-5.3",
            provider=seed["upstream_id"],
            api_key_id=seed["key_id"],
            input_tokens=1000,
            output_tokens=2000,
            total_tokens=3000,
            cache_read_tokens=500,
        )
        usage_ingest.ingest_usage_events(session, [event])
        usage_ingest.process_billing(session)
        session.commit()
        # Folded input: net input = 1000 - 500 = 500 tokens. 500 x 2.5 +
        # output 2000 x 10 + cache_read 500 x 1.0 = 21_750 (one rounding at
        # the micro boundary).
        row = session.get(GatewayUsageEventORM, "evt_cache_key")
        assert row.cost_amount_micro == 21_750

    # Recompute is stable: the same model row keeps the same money.
    with factory() as session:
        usage_ingest.process_billing(session, recompute_event_ids=["evt_cache_key"])
        session.commit()
        row = session.get(GatewayUsageEventORM, "evt_cache_key")
        assert row.cost_amount_micro == 21_750


def test_unknown_upstream_model_id_is_not_found(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)

    resp = client.patch("/api/v1/upstream-models/umdl_missing", json=PRICE)
    assert resp.status_code == 404, resp.text
    assert resp.json()["code"] == "NOT_FOUND"
