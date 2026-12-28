"""Draft preview + manual-save PATCH contract for upstream model models.dev edits.

The drawer must not persist anything while previewing; only the explicit PATCH
save writes parameters, costs, params_source and the models.dev binding.
"""

from __future__ import annotations

import json
import uuid
from decimal import Decimal
from pathlib import Path

import pytest
from sqlalchemy import func, select
from tests.conftest import (
    _app_client,
    make_admin,
    new_session_token,
    seed_channel,
)

from l01_core.timeutil import now_ms
from l02_domain.models import UsageEvent
from l03_adapters.mock import MockAdapter
from l04_repo.orm import (
    AuditLogORM,
    ConfigRevisionORM,
    GatewayUsageEventORM,
    LedgerEntryORM,
    UpstreamModelORM,
    UserORM,
)
from l05_service import models_dev, usage_ingest
from l06_api.deps import SESSION_COOKIE, get_adapter

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "models_dev_api.json"
FIXTURE_PAYLOAD = json.loads(FIXTURE.read_text(encoding="utf-8"))


@pytest.fixture(autouse=True)
def _no_network(monkeypatch):
    def _boom(*_a, **_k):
        raise AssertionError("preview/PATCH must never call models.dev network")

    monkeypatch.setattr(models_dev, "fetch_snapshot", _boom)


def _create_model(client, name: str, **extra) -> dict:
    payload = {
        "upstream_id": "ups_test",
        "name": name,
        "model_type": "chat",
        "model_type_source": "default",
        "parameters": {},
        **extra,
    }
    response = client.post("/api/v1/upstream-models", json=payload)
    assert response.status_code == 201, response.text
    return response.json()


def _store_snapshot(factory) -> None:
    with factory() as session:
        models_dev.refresh_snapshot(session, FIXTURE_PAYLOAD, fetched_at_ms=now_ms())
        session.commit()


def _row_state(factory, model_id: str) -> dict:
    with factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        assert row is not None
        return {col.name: getattr(row, col.name) for col in UpstreamModelORM.__table__.columns}


def _counts(factory) -> tuple[int, int]:
    with factory() as session:
        audits = int(session.scalar(select(func.count()).select_from(AuditLogORM)) or 0)
        revisions = int(session.scalar(select(func.count()).select_from(ConfigRevisionORM)) or 0)
        return audits, revisions


def _snapshot_state() -> tuple[bytes, int]:
    path = models_dev.snapshot_path()
    return path.read_bytes(), path.stat().st_mtime_ns


def _role_client(admin_client, factory, *, name: str, permissions: list[str]):
    role_name = f"{name}-{uuid.uuid4().hex[:6]}"
    created = admin_client.post(
        "/api/v1/roles", json={"name": role_name, "permissions": permissions}
    )
    assert created.status_code == 201, created.text
    role_key = created.json()["key"]
    username = f"u-{role_key}-{uuid.uuid4().hex[:4]}"
    user_id = make_admin(factory, username=username, role=role_key)
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return client, username


def _preview_payload(preview: dict) -> dict:
    return {
        "parameters": preview["parameters"],
        "params_source": preview["params_source"],
        "modelsdev_provider": preview["modelsdev_provider"],
        "modelsdev_model": preview["modelsdev_model"],
        "cost_input_per_1m": preview["cost_input_per_1m"],
        "cost_output_per_1m": preview["cost_output_per_1m"],
        "cache_read_per_1m": preview["cache_read_per_1m"],
        "cache_write_per_1m": preview["cache_write_per_1m"],
    }


# ------------------------------------------------------------------ preview


def test_draft_preview_auto_and_explicit_are_pure_reads(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    auto_id = _create_model(client, "glm-4.6")["id"]
    explicit_id = _create_model(client, "custom-local")["id"]
    _store_snapshot(factory)
    auto_before = _row_state(factory, auto_id)
    explicit_before = _row_state(factory, explicit_id)
    snapshot_before = _snapshot_state()
    audits_before, revisions_before = _counts(factory)

    auto = client.post(f"/api/v1/upstream-models/{auto_id}/modelsdev-draft", json={})
    assert auto.status_code == 200, auto.text
    body = auto.json()
    assert body["id"] == auto_id and body["name"] == "glm-4.6"
    assert body["matched"] is True and body["status"] == "filled"
    assert body["provider"] == "zhipuai" and body["model"] == "glm-4.6"
    assert body["refreshed"] is False
    assert body["params_source"] == "models.dev"
    assert body["modelsdev_provider"] == "" and body["modelsdev_model"] == ""
    assert body["parameters"]["max_input_tokens"] == 204_800
    assert body["parameters"]["max_output_tokens"] == 131_072
    assert body["parameters"]["tool_call"] is True
    # Positive-only market medians; zero cache_write quote stays unpriced.
    assert body["cost_input_per_1m"] == "0.436987"
    assert body["cost_output_per_1m"] == "1.647948"
    assert body["cache_read_per_1m"] == "0.082397"
    assert body["cache_write_per_1m"] is None
    assert body["results"]["cache_write_per_1m_micro"] == "skipped-manual"
    assert "cost_input_per_1m_micro" in body["filled"]

    explicit = client.post(
        f"/api/v1/upstream-models/{explicit_id}/modelsdev-draft",
        json={"provider": "zhipuai", "model": "glm-4.6"},
    )
    assert explicit.status_code == 200, explicit.text
    bound = explicit.json()
    assert bound["matched"] is True and bound["status"] == "filled"
    assert bound["provider"] == "zhipuai" and bound["model"] == "glm-4.6"
    assert bound["modelsdev_provider"] == "zhipuai"
    assert bound["modelsdev_model"] == "glm-4.6"
    assert bound["params_source"] == "models.dev"
    assert bound["parameters"]["max_input_tokens"] == 204_800
    assert bound["cost_input_per_1m"] == "0.600000"
    assert bound["cost_output_per_1m"] == "2.200000"
    assert bound["cache_read_per_1m"] == "0.110000"
    assert bound["cache_write_per_1m"] is None

    # Both previews are pure reads: row columns/version/timestamp, snapshot,
    # audit log and config revisions all stay exactly as before.
    assert _row_state(factory, auto_id) == auto_before
    assert _row_state(factory, explicit_id) == explicit_before
    assert _row_state(factory, explicit_id)["modelsdev_provider"] == ""
    assert _row_state(factory, explicit_id)["modelsdev_model"] == ""
    assert _row_state(factory, auto_id)["cost_input_per_1m_micro"] is None
    assert _snapshot_state() == snapshot_before
    assert _counts(factory) == (audits_before, revisions_before)


def test_draft_preview_empty_binding_overrides_persisted_row_binding(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    model_id = _create_model(client, "claude-haiku-4-5")["id"]
    _store_snapshot(factory)
    with factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        row.modelsdev_provider = "zhipuai"
        row.modelsdev_model = "glm-4.6"
        session.commit()
    before = _row_state(factory, model_id)
    snapshot_before = _snapshot_state()

    response = client.post(
        f"/api/v1/upstream-models/{model_id}/modelsdev-draft",
        json={"provider": "", "model": ""},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    # The empty local draft binding means name matching; it does not use the
    # server row's persisted zhipuai/glm-4.6 binding.
    assert body["matched"] is True
    assert body["provider"] == "anthropic" and body["model"] == "claude-haiku-4-5"
    assert body["modelsdev_provider"] == "" and body["modelsdev_model"] == ""
    assert body["cost_input_per_1m"] == "1.000000"
    assert body["cost_output_per_1m"] == "5.000000"
    assert body["cache_read_per_1m"] == "0.100000"
    assert body["cache_write_per_1m"] == "1.250000"

    assert _row_state(factory, model_id) == before
    assert _row_state(factory, model_id)["modelsdev_provider"] == "zhipuai"
    assert _row_state(factory, model_id)["modelsdev_model"] == "glm-4.6"
    assert _snapshot_state() == snapshot_before


def test_draft_preview_validation_and_no_match_shape(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    model_id = _create_model(client, "not-in-modelsdev")["id"]
    _store_snapshot(factory)
    before = _row_state(factory, model_id)
    snapshot_before = _snapshot_state()
    audits_before, revisions_before = _counts(factory)
    url = f"/api/v1/upstream-models/{model_id}/modelsdev-draft"

    one_sided = [
        {"provider": "zhipuai"},
        {"model": "glm-4.6"},
        {"provider": "zhipuai", "model": ""},
        {"provider": "", "model": "glm-4.6"},
        {"provider": "", "model": "", "extra": 1},
        {"provider": "x" * 65, "model": "glm-4.6"},
        {"provider": "zhipuai", "model": "x" * 256},
    ]
    for payload in one_sided:
        response = client.post(url, json=payload)
        assert response.status_code == 422, (payload, response.text)

    missing = client.post(url, json={"provider": "zhipuai", "model": "nope"})
    assert missing.status_code == 404, missing.text
    assert (
        client.post("/api/v1/upstream-models/missing-id/modelsdev-draft", json={}).status_code
        == 404
    )

    no_match = client.post(url, json={})
    assert no_match.status_code == 200, no_match.text
    body = no_match.json()
    assert body["matched"] is False and body["status"] == "no-match"
    assert body["refreshed"] is False
    assert body["parameters"]["max_input_tokens"] == 0
    assert body["cost_input_per_1m"] is None
    assert body["modelsdev_provider"] == "" and body["modelsdev_model"] == ""
    assert body["params_source"] == "manual"
    assert body["results"] == {} and body["filled"] == []

    assert _row_state(factory, model_id) == before
    assert _snapshot_state() == snapshot_before
    assert _counts(factory) == (audits_before, revisions_before)


# -------------------------------------------------------------------- PATCH


def test_patch_saves_preview_params_source_binding_and_prices_atomically(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    model_id = _create_model(client, "custom-local")["id"]
    _store_snapshot(factory)
    before = _row_state(factory, model_id)
    preview = client.post(
        f"/api/v1/upstream-models/{model_id}/modelsdev-draft",
        json={"provider": "zhipuai", "model": "glm-4.6"},
    )
    assert preview.status_code == 200, preview.text
    preview_body = preview.json()
    assert _row_state(factory, model_id) == before  # preview did not save

    patch = {"version": before["version"], **_preview_payload(preview_body)}
    saved = client.patch(f"/api/v1/upstream-models/{model_id}", json=patch)
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["params_source"] == "models.dev"
    assert body["modelsdev_provider"] == "zhipuai"
    assert body["modelsdev_model"] == "glm-4.6"
    assert body["parameters"]["max_input_tokens"] == 204_800
    assert Decimal(body["cost_input_per_1m"]) == Decimal("0.6")
    assert Decimal(body["cost_output_per_1m"]) == Decimal("2.2")
    assert Decimal(body["cache_read_per_1m"]) == Decimal("0.11")
    assert body["cache_write_per_1m"] is None
    assert body["version"] == before["version"] + 1

    stored = _row_state(factory, model_id)
    assert stored["params_source"] == "models.dev"
    assert stored["modelsdev_provider"] == "zhipuai"
    assert stored["modelsdev_model"] == "glm-4.6"
    assert stored["cost_input_per_1m_micro"] == 600_000
    assert stored["cost_output_per_1m_micro"] == 2_200_000
    assert stored["cache_read_per_1m_micro"] == 110_000
    assert stored["cache_write_per_1m_micro"] is None
    assert stored["version"] == before["version"] + 1
    assert json.loads(stored["parameters_json"])["max_input_tokens"] == 204_800

    refetched = client.get(f"/api/v1/upstream-models/{model_id}").json()
    assert refetched["params_source"] == "models.dev"
    assert refetched["modelsdev_provider"] == "zhipuai"
    assert refetched["modelsdev_model"] == "glm-4.6"
    assert refetched["version"] == stored["version"]

    # Legacy manual change without params_source still reclaims manual.
    manual_params = {**refetched["parameters"], "max_output_tokens": 8_192}
    manual = client.patch(
        f"/api/v1/upstream-models/{model_id}",
        json={"version": stored["version"], "parameters": manual_params},
    )
    assert manual.status_code == 200, manual.text
    assert manual.json()["params_source"] == "manual"


def test_patch_binding_empty_or_none_explicitly_unbinds(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    model_id = _create_model(client, "glm-4.6")["id"]
    _store_snapshot(factory)
    with factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        row.modelsdev_provider = "zhipuai"
        row.modelsdev_model = "glm-4.6"
        session.commit()

    first = _row_state(factory, model_id)
    cleared = client.patch(
        f"/api/v1/upstream-models/{model_id}",
        json={
            "version": first["version"],
            "modelsdev_provider": "",
            "modelsdev_model": "",
        },
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["modelsdev_provider"] == ""
    assert cleared.json()["modelsdev_model"] == ""
    after_clear = _row_state(factory, model_id)
    assert after_clear["version"] == first["version"] + 1
    for key in (
        "parameters_json",
        "params_source",
        "cost_input_per_1m_micro",
        "cost_output_per_1m_micro",
        "cache_read_per_1m_micro",
        "cache_write_per_1m_micro",
    ):
        assert after_clear[key] == first[key]

    with factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        row.modelsdev_provider = "zhipuai"
        row.modelsdev_model = "glm-4.6"
        session.commit()
    second = _row_state(factory, model_id)
    cleared_none = client.patch(
        f"/api/v1/upstream-models/{model_id}",
        json={
            "version": second["version"],
            "modelsdev_provider": None,
            "modelsdev_model": None,
        },
    )
    assert cleared_none.status_code == 200, cleared_none.text
    assert cleared_none.json()["modelsdev_provider"] == ""
    assert cleared_none.json()["modelsdev_model"] == ""
    assert _row_state(factory, model_id)["modelsdev_provider"] == ""


def test_patch_rejects_invalid_binding_source_and_stale_version_without_partial_write(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    model_id = _create_model(client, "custom-local")["id"]
    _store_snapshot(factory)
    preview = client.post(
        f"/api/v1/upstream-models/{model_id}/modelsdev-draft",
        json={"provider": "zhipuai", "model": "glm-4.6"},
    ).json()
    before = _row_state(factory, model_id)
    audits_before, revisions_before = _counts(factory)
    url = f"/api/v1/upstream-models/{model_id}"
    v = before["version"]
    changed_params = {**preview["parameters"], "max_input_tokens": 123_456}
    common = {
        "version": v,
        "parameters": changed_params,
        "params_source": "models.dev",
        "cost_input_per_1m": "9.99",
    }

    bad_requests = [
        ({"version": v, "modelsdev_provider": "zhipuai"}, 422),
        ({"version": v, "modelsdev_model": "glm-4.6"}, 422),
        (
            {"version": v, "modelsdev_provider": "zhipuai", "modelsdev_model": ""},
            422,
        ),
        (
            {"version": v, "modelsdev_provider": "", "modelsdev_model": "glm-4.6"},
            422,
        ),
        (
            {
                **common,
                "modelsdev_provider": "zhipuai",
                "modelsdev_model": "nope",
            },
            404,
        ),
        (
            {
                **common,
                "modelsdev_provider": "zhipuai",
                "modelsdev_model": "",
            },
            422,
        ),
        (
            {
                **common,
                "params_source": "bogus",
                "modelsdev_provider": "zhipuai",
                "modelsdev_model": "glm-4.6",
            },
            422,
        ),
        (
            {
                "version": v,
                "params_source": "models.dev",
                "modelsdev_provider": "zhipuai",
                "modelsdev_model": "glm-4.6",
            },
            422,
        ),
        (
            {
                **common,
                "version": v + 5,
                "modelsdev_provider": "zhipuai",
                "modelsdev_model": "glm-4.6",
            },
            409,
        ),
    ]
    for payload, expected in bad_requests:
        response = client.patch(url, json=payload)
        assert response.status_code == expected, (payload, response.text)
        assert _row_state(factory, model_id) == before
    assert _counts(factory) == (audits_before, revisions_before)


def test_draft_preview_and_patch_permission_boundaries(
    client, engine_and_sessionmaker, anon_client
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    model_id = _create_model(client, "custom-local")["id"]
    _store_snapshot(factory)
    before = _row_state(factory, model_id)
    audits_before, revisions_before = _counts(factory)
    preview_url = f"/api/v1/upstream-models/{model_id}/modelsdev-draft"
    patch_url = f"/api/v1/upstream-models/{model_id}"
    save_body = {
        "version": before["version"],
        "params_source": "models.dev",
        "modelsdev_provider": "zhipuai",
        "modelsdev_model": "glm-4.6",
        "cost_input_per_1m": "0.6",
    }

    assert anon_client.post(preview_url, json={}).status_code == 401
    assert anon_client.patch(patch_url, json=save_body).status_code == 401

    write_only, _ = _role_client(
        client, factory, name="draft-write-only", permissions=["upstream_models:write"]
    )
    try:
        denied_preview = write_only.post(preview_url, json={})
        denied_patch = write_only.patch(patch_url, json=save_body)
    finally:
        write_only.close()
    assert denied_preview.status_code == 403, denied_preview.text
    assert denied_preview.json()["details"]["permission"] == "billing:cost"
    assert denied_patch.status_code == 403, denied_patch.text
    assert denied_patch.json()["details"]["permission"] == "billing:cost"

    cost_only, _ = _role_client(
        client, factory, name="draft-cost-only", permissions=["billing:cost"]
    )
    try:
        denied_preview = cost_only.post(preview_url, json={})
        denied_patch = cost_only.patch(patch_url, json=save_body)
    finally:
        cost_only.close()
    assert denied_preview.status_code == 403, denied_preview.text
    assert denied_preview.json()["details"]["permission"] == "upstream_models:write"
    assert denied_patch.status_code == 403, denied_patch.text
    assert denied_patch.json()["details"]["permission"] == "upstream_models:write"

    assert _row_state(factory, model_id) == before
    assert _counts(factory) == (audits_before, revisions_before)


def test_saved_costs_stay_manual_zero_and_positive_preview_does_not_overwrite(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    model_id = _create_model(client, "glm-4.6", cost_input_per_1m="0")["id"]
    _store_snapshot(factory)
    response = client.post(f"/api/v1/upstream-models/{model_id}/modelsdev-draft", json={})
    assert response.status_code == 200, response.text
    body = response.json()
    # Existing manual zero is kept in the draft preview result; other blank
    # buckets still take the market median.
    assert body["cost_input_per_1m"] == "0.000000"
    assert body["cost_output_per_1m"] == "1.647948"
    assert body["results"]["cost_input_per_1m_micro"] == "skipped-manual"
    stored = _row_state(factory, model_id)
    assert stored["cost_input_per_1m_micro"] == 0
    assert stored["cost_output_per_1m_micro"] is None


def test_draft_preview_never_reprices_pending_usage_but_patch_save_does_once(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    seed = seed_channel(engine, factory)
    # One billed-but-pending event uses input + cache_read buckets, both still
    # unpriced on the seeded glm-5.3 row (no prices set yet).
    with factory() as session:
        event = UsageEvent(
            event_id="evt_draft_pending",
            started_at_ms=now_ms(),
            http_status=200,
            requested_model="flagship",
            public_model="flagship",
            upstream_model="glm-5.3",
            provider=seed["upstream_id"],
            api_key_id=seed["key_id"],
            input_tokens=1000,
            cache_read_tokens=5000,
            total_tokens=1000,
        )
        assert usage_ingest.ingest_usage_events(session, [event]) == 1
        usage_ingest.process_billing(session)
        session.commit()
    _store_snapshot(factory)
    client.app.dependency_overrides[get_adapter] = lambda: MockAdapter()

    def _pending_state():
        with factory() as session:
            row = session.get(GatewayUsageEventORM, "evt_draft_pending")
            assert row is not None
            balance = session.get(UserORM, seed["user_id"]).balance_micro
            ledger = list(
                session.scalars(
                    select(LedgerEntryORM).where(
                        LedgerEntryORM.ref_type == "usage_event",
                        LedgerEntryORM.ref_id == "evt_draft_pending",
                    )
                ).all()
            )
            return {
                "cost_status": row.cost_status,
                "cost_amount_micro": row.cost_amount_micro,
                "charge_status": row.charge_status,
                "charge_amount_micro": row.charge_amount_micro,
                "billed_at_ms": row.billed_at_ms,
                "balance": balance,
                "ledger_count": len(ledger),
            }

    before = _pending_state()
    assert before["cost_status"] == "unpriced"
    assert before["charge_status"] == "unpriced"
    assert before["billed_at_ms"] is not None
    assert before["balance"] == 50_000_000
    assert before["ledger_count"] == 0
    model_before = _row_state(factory, "umdl_test")
    audits_before, revisions_before = _counts(factory)

    preview = client.post("/api/v1/upstream-models/umdl_test/modelsdev-draft", json={})
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["matched"] is True
    assert body["cost_input_per_1m"] == "0.119520"
    assert body["cache_read_per_1m"] == "0.034360"
    assert "reprice" not in body
    # The suggestions include the very cache prices that could settle the
    # event, yet preview must not run reprice/billing or touch ledger/balance.
    assert _pending_state() == before
    assert _row_state(factory, "umdl_test") == model_before
    assert _counts(factory) == (audits_before, revisions_before)

    saved = client.patch(
        "/api/v1/upstream-models/umdl_test",
        json={"version": model_before["version"], **_preview_payload(body)},
    )
    assert saved.status_code == 200, saved.text
    saved_body = saved.json()
    assert saved_body["reprice"]["events"] == 1
    assert saved_body["reprice"]["charge_micro"] > 0
    assert saved_body["reprice"]["free_events"] == 0
    after = _pending_state()
    assert after["cost_status"] == "ok"
    assert after["charge_status"] == "ok"
    assert after["cost_amount_micro"] > 0
    assert after["charge_amount_micro"] == saved_body["reprice"]["charge_micro"]
    assert after["billed_at_ms"] == before["billed_at_ms"]
    assert after["balance"] == before["balance"] - saved_body["reprice"]["charge_micro"]
    assert after["ledger_count"] == 1
    assert after["ledger_count"] == before["ledger_count"] + 1

    # A repeat save with price fields runs the same reprice path but finds no
    # pending event left, so the charge is deducted exactly once.
    again = client.patch(
        "/api/v1/upstream-models/umdl_test",
        json={
            "version": saved_body["version"],
            "cost_input_per_1m": saved_body["cost_input_per_1m"],
            "cache_read_per_1m": saved_body["cache_read_per_1m"],
        },
    )
    assert again.status_code == 200, again.text
    assert again.json()["reprice"] == {
        "events": 0,
        "charge_micro": 0,
        "free_events": 0,
        "suspended_user_ids": [],
    }
    assert _pending_state() == after
