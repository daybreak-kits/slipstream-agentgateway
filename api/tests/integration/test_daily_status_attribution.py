"""票 41 甲-7：每日状态检查的「归属缺失」与「有待补价」两项。

The daily pass stores its checks through apply_check_result, so the assertions
go through both the returned raw result and GET /api/v1/system-status's store.
Both checks must stay silent on a clean database (the existing daily-status
tests run on an empty schema).
"""

from __future__ import annotations

from tests.conftest import seed_channel

from l04_repo.orm import GatewayUsageEventORM, UpstreamModelORM
from l05_service.status_notice import read_status
from l07_jobs.status_notice import (
    CHECK_ATTRIBUTION_MISSING,
    CHECK_UNPRICED_MODELS,
    run_status_check,
)

T0 = 1_800_000_000_000
NO_DIST = "C:/slipstream-no-web-dist-here"


class _StubStatusAdapter:
    """Only the status port is touched by the daily check."""

    def status(self):
        return type("S", (), {"config_hash": None, "detail": "stub"})()


def _run(factory, now: int = T0) -> dict:
    return run_status_check(
        factory,
        adapter=_StubStatusAdapter(),
        now=now,
        dist_dir=NO_DIST,
    )


def _add_event(
    session,
    event_id: str,
    *,
    public_model_id: str | None = None,
    upstream_model_id: str | None = None,
    public_model: str = "flagship",
    upstream_model: str = "glm-5.3",
    input_tokens: int = 1000,
    output_tokens: int = 500,
    cost_amount_micro: int | None = None,
    charge_amount_micro: int | None = None,
) -> None:
    session.add(
        GatewayUsageEventORM(
            event_id=event_id,
            started_at_ms=T0,
            http_status=200,
            requested_model=public_model,
            public_model=public_model,
            public_model_id=public_model_id,
            request_upstream_model=upstream_model,
            upstream_model=upstream_model,
            upstream_model_id=upstream_model_id,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            total_tokens=input_tokens + output_tokens,
            cost_amount_micro=cost_amount_micro,
            charge_amount_micro=charge_amount_micro,
        )
    )


def _check_notices(factory, check: str) -> list[dict]:
    with factory() as session:
        return [notice for notice in read_status(session)["notices"] if notice["check"] == check]


def test_attribution_missing_lists_groups_and_clears_when_attributed(
    engine_and_sessionmaker,
) -> None:
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    with factory() as session:
        # Fully attributed -> never counted.
        _add_event(
            session,
            "evt_ok",
            public_model_id=seed["public_id"],
            upstream_model_id=seed["upstream_model_id"],
        )
        # Missing public attribution.
        _add_event(
            session,
            "evt_no_public",
            upstream_model_id=seed["upstream_model_id"],
            public_model="ghost-public",
            cost_amount_micro=500,
            charge_amount_micro=600,
            input_tokens=100,
            output_tokens=50,
        )
        # Missing upstream attribution.
        _add_event(
            session,
            "evt_no_upstream",
            public_model_id=seed["public_id"],
            upstream_model="ghost-upstream",
            input_tokens=50,
            output_tokens=0,
        )
        # Both missing; same name snapshots as the first ghost group.
        _add_event(
            session,
            "evt_no_both",
            public_model="ghost-public",
            cost_amount_micro=700,
            input_tokens=1000,
            output_tokens=0,
        )
        # No token usage -> not a usage event for this check.
        _add_event(
            session,
            "evt_zero",
            public_model="ghost-public",
            input_tokens=0,
            output_tokens=0,
        )
        session.commit()

    result = _run(factory)
    check = result["checks"][CHECK_ATTRIBUTION_MISSING]
    assert check["status"] == "mismatch"
    assert check["expected"] == 0
    assert check["actual"] == 3
    assert "3" in check["detail"]
    groups = {(group["public_model"], group["upstream_model"]): group for group in check["groups"]}
    ghost = groups[("ghost-public", "glm-5.3")]
    assert ghost["count"] == 2
    assert ghost["cost_amount_micro"] == 1200
    assert ghost["charge_amount_micro"] == 600
    missing_upstream = groups[("flagship", "ghost-upstream")]
    assert missing_upstream["count"] == 1
    assert missing_upstream["cost_amount_micro"] == 0

    notices = _check_notices(factory, CHECK_ATTRIBUTION_MISSING)
    assert len(notices) == 1
    assert "归属缺失" in notices[0]["title"]

    # Attribute every remaining event, then rerun: the item disappears.
    with factory() as session:
        rows = session.query(GatewayUsageEventORM).all()
        for row in rows:
            row.public_model_id = seed["public_id"]
            row.upstream_model_id = seed["upstream_model_id"]
        session.commit()

    again = _run(factory, now=T0 + 1000)
    assert again["checks"][CHECK_ATTRIBUTION_MISSING]["status"] == "ok"
    assert again["checks"][CHECK_ATTRIBUTION_MISSING]["actual"] == 0
    assert _check_notices(factory, CHECK_ATTRIBUTION_MISSING) == []


def test_unpriced_models_list_count_requests_and_clear_when_priced(
    engine_and_sessionmaker,
) -> None:
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    with factory() as session:
        session.add_all(
            [
                UpstreamModelORM(
                    id="umdl_priced",
                    upstream_id=seed["upstream_id"],
                    name="glm-priced",
                    cost_input_per_1m_micro=1_000_000,
                    cost_output_per_1m_micro=2_000_000,
                    created_at_ms=T0,
                ),
                UpstreamModelORM(
                    id="umdl_idle",
                    upstream_id=seed["upstream_id"],
                    name="glm-idle",
                    created_at_ms=T0,
                ),
            ]
        )
        for index in range(3):
            _add_event(
                session,
                f"evt_unpriced_{index}",
                upstream_model_id=seed["upstream_model_id"],
            )
        _add_event(
            session,
            "evt_priced",
            upstream_model_id="umdl_priced",
            upstream_model="glm-priced",
        )
        session.commit()

    result = _run(factory)
    check = result["checks"][CHECK_UNPRICED_MODELS]
    assert check["status"] == "mismatch"
    assert check["actual"] == 1
    models = {model["upstream_model_id"]: model for model in check["models"]}
    assert set(models) == {seed["upstream_model_id"]}
    entry = models[seed["upstream_model_id"]]
    assert entry["name"] == "glm-5.3"
    assert entry["request_count"] == 3
    assert "glm-5.3" in check["detail"] and "3" in check["detail"]

    notices = _check_notices(factory, CHECK_UNPRICED_MODELS)
    assert len(notices) == 1
    assert "补价" in notices[0]["title"]

    with factory() as session:
        model = session.get(UpstreamModelORM, seed["upstream_model_id"])
        model.cost_input_per_1m_micro = 2_500_000
        model.cost_output_per_1m_micro = 10_000_000
        session.commit()

    again = _run(factory, now=T0 + 1000)
    assert again["checks"][CHECK_UNPRICED_MODELS]["status"] == "ok"
    assert again["checks"][CHECK_UNPRICED_MODELS]["actual"] == 0
    assert _check_notices(factory, CHECK_UNPRICED_MODELS) == []


def test_clean_database_reports_both_checks_ok(engine_and_sessionmaker) -> None:
    _, factory = engine_and_sessionmaker
    result = _run(factory)
    assert result["checks"][CHECK_ATTRIBUTION_MISSING]["status"] == "ok"
    assert result["checks"][CHECK_UNPRICED_MODELS]["status"] == "ok"
    with factory() as session:
        payload = read_status(session)
    assert payload["notices"] == []
