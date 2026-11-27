"""厂商维度彻底删除（W7 t03 / ADR-030，W10 数据层基线）。

从 API 与 DB 边界断言：旧 vendors 路由 404、上游/用量事件不再有 vendor 字段、
旧价目/成本日聚合表已不存在、缓存价只按上游模型行归属、vendors 权限键退场。
"""

from __future__ import annotations

from sqlalchemy import inspect
from tests.conftest import seed_channel

from l02_domain.models import UsageEvent
from l04_repo.orm import GatewayUsageEventORM, UpstreamModelORM
from l05_service import rbac, usage_ingest

T0 = 1_800_000_000_000


def _columns(engine, table: str) -> set[str]:
    inspector = inspect(engine)
    if not inspector.has_table(table):
        return set()
    return {column["name"] for column in inspector.get_columns(table)}


def test_db_schema_has_no_vendor_tables_or_columns(engine_and_sessionmaker) -> None:
    engine, _factory = engine_and_sessionmaker
    tables = set(inspect(engine).get_table_names())
    assert "vendors" not in tables
    # Retired tables from the old price/cost books.
    retired = ("upstream_prices", "cost_entries", "charge_entries", "cost_daily", "user_daily")
    for table in retired:
        assert table not in tables
    assert "vendor_id" not in _columns(engine, "upstreams")
    assert "vendor_id" not in _columns(engine, "upstream_models")
    event_columns = _columns(engine, "gateway_usage_events")
    assert "vendor_id" not in event_columns
    assert {"cost_amount_micro", "charge_amount_micro"} <= event_columns


def test_vendors_routes_are_gone(client) -> None:
    """旧厂商路由删除后按项目路由策略返回 404（GET 落 SPA 兜底）；POST 无路由。

    结果随部署形态不同而不同：API-only（未构建 web/dist）是 404；挂载了构建产物时
    SPA 兜底只有 GET，Starlette 对 POST 报 405。两者都证明没有 POST 处理器。
    """
    assert client.get("/api/v1/vendors").status_code == 404
    assert client.post("/api/v1/vendors", json={"name": "x", "slug": "x"}).status_code in (404, 405)


def test_vendor_permission_keys_are_retired() -> None:
    assert "vendors:read" not in rbac.PERMISSION_KEYS
    assert "vendors:write" not in rbac.PERMISSION_KEYS


def test_upstream_api_never_returns_vendor_fields(client, engine_and_sessionmaker) -> None:
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)

    created = client.post(
        "/api/v1/upstreams",
        json={
            "base_url": "https://another.example/v1",
            "api_style": "openai_chat",
            "api_key": "sk-no-vendor-1",
        },
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert "vendor_id" not in body
    assert body["name"] == "another-example"

    for item in client.get("/api/v1/upstreams").json()["items"]:
        assert "vendor_id" not in item
    detail = client.get("/api/v1/upstreams/" + seed["upstream_id"]).json()
    assert "vendor_id" not in detail


def test_cache_price_is_resolved_per_upstream_model(client, engine_and_sessionmaker) -> None:
    """两个上游模型各自的缓存价：计费必须取事件实际命中的模型行，不会串价。"""
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    other = client.post(
        "/api/v1/upstreams",
        json={
            "base_url": "https://backup.example/v1",
            "api_style": "openai_chat",
            "api_key": "sk-backup-1",
        },
    )
    assert other.status_code == 201, other.text
    other_upstream_id = other.json()["id"]
    created = client.post(
        "/api/v1/upstream-models",
        json={"upstream_id": other_upstream_id, "name": "backup-chat"},
    )
    assert created.status_code == 201, created.text
    other_model_id = created.json()["id"]

    for model_id, micro in ((seed["upstream_model_id"], "1.0"), (other_model_id, "3.0")):
        priced = client.patch(
            "/api/v1/upstream-models/" + model_id,
            json={
                "cost_input_per_1m": "0",
                "cost_output_per_1m": "0",
                "cache_read_per_1m": micro,
            },
        )
        assert priced.status_code == 200, priced.text

    with factory() as session:
        events = [
            UsageEvent(
                event_id="evt_model_key_a",
                started_at_ms=T0,
                http_status=200,
                public_model="flagship",
                upstream_model="glm-5.3",
                provider=seed["upstream_id"],
                api_key_id=seed["key_id"],
                input_tokens=1000,
                output_tokens=0,
                total_tokens=1000,
                cache_read_tokens=1000,
            ),
            UsageEvent(
                event_id="evt_model_key_b",
                started_at_ms=T0,
                http_status=200,
                public_model="flagship",
                upstream_model="backup-chat",
                provider=other_upstream_id,
                api_key_id=seed["key_id"],
                input_tokens=1000,
                output_tokens=0,
                total_tokens=1000,
                cache_read_tokens=1000,
            ),
        ]
        usage_ingest.ingest_usage_events(session, events)
        usage_ingest.process_billing(session)
        session.commit()

    with factory() as session:
        # cache_read 1000 tokens × 每 1M 单价 → 1_000 与 3_000；两行互不串价。
        assert session.get(GatewayUsageEventORM, "evt_model_key_a").cost_amount_micro == 1_000
        assert session.get(GatewayUsageEventORM, "evt_model_key_b").cost_amount_micro == 3_000
        # Both events still point at their own upstream model row.
        assert (
            session.get(GatewayUsageEventORM, "evt_model_key_a").upstream_model_id
            == (seed["upstream_model_id"])
        )
        assert session.get(GatewayUsageEventORM, "evt_model_key_b").upstream_model_id == (
            other_model_id
        )
        assert session.get(UpstreamModelORM, other_model_id).cache_read_per_1m_micro == 3_000_000
