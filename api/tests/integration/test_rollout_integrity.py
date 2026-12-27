"""Audit wave 2 integrity: clearing the last route (R15) and manual saves (N03)."""

from __future__ import annotations

import asyncio
from pathlib import Path

from tests.conftest import seed_channel

from l01_core.settings import get_settings
from l01_core.timeutil import now_ms
from l03_adapters.agentgateway.adapter import AgentgatewayAdapter
from l03_adapters.fake import FakeAdapter
from l04_repo.orm import ConfigRevisionORM, PublicModelORM
from l05_service.rollout import TriggerKind, save_and_apply

FULL_DAY = '{"windows": [{"start": "00:00", "end": "00:00"}]}'


def _config_path() -> Path:
    return Path(get_settings().data_plane_config_dir) / "config.yaml"


def _key_file_path() -> Path:
    return Path(get_settings().data_plane_config_dir) / "keys" / "ups_test#1.key"


def _assert_cleared(text: str, ids: dict) -> None:
    """The cleared artifact keeps no old model, provider, route or client key hash."""
    for stale in (
        "flagship",
        "umdl_test#k1",
        "glm-5.3",
        "upstream.example",
        "ups_test#1",
        str(ids["key_hash"]),
    ):
        assert stale not in text, f"cleared config still contains {stale!r}"
    assert "providers: []" in text
    assert "models: []" in text
    assert "virtualModels: []" in text
    # strict apiKey with zero keys is a deny-all policy, not anonymous access.
    assert "apiKey:" in text
    assert "keys: []" in text


def _revisions(client) -> list[dict]:
    response = client.get("/api/v1/config/revisions", params={"page_size": 50})
    assert response.status_code == 200, response.text
    return response.json()["items"]


def _active(client) -> dict:
    active = [row for row in _revisions(client) if row["status"] == "active"]
    assert len(active) == 1
    return active[0]


def _start_applied(client, engine, factory) -> dict:
    ids = seed_channel(engine, factory)
    applied = client.post("/api/v1/config/apply", json={"reason": "initial"})
    assert applied.status_code == 200, applied.text
    assert applied.json()["trigger"] == "manual"
    text = _config_path().read_text(encoding="utf-8")
    assert "flagship" in text and ids["key_hash"] in text
    assert _key_file_path().exists()
    return ids


# ---------------------------------------------------------------- R15: empty routes


def test_disabling_last_public_model_clears_routes_and_reenable_restores(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = _start_applied(client, engine, factory)

    disabled = client.patch(f"/api/v1/public-models/{ids['public_id']}", json={"enabled": False})
    assert disabled.status_code == 200, disabled.text
    text = _config_path().read_text(encoding="utf-8")
    _assert_cleared(text, ids)
    assert not _key_file_path().exists(), "cleared routes must prune stale upstream key files"
    active = _active(client)
    assert active["trigger"] == "manual"
    assert active["reason"] == "model-disable"
    status = client.get("/api/v1/config/status").json()
    assert status["active_revision"]["id"] == active["id"]
    assert status["config_hash"] is not None

    enabled = client.patch(f"/api/v1/public-models/{ids['public_id']}", json={"enabled": True})
    assert enabled.status_code == 200, enabled.text
    restored = _config_path().read_text(encoding="utf-8")
    assert "flagship" in restored
    assert ids["key_hash"] in restored
    assert "ups_test#1" in restored
    assert _key_file_path().exists()
    assert _active(client)["reason"] == "model-enable"
    assert "keys: []" not in restored


def test_deleting_last_public_model_clears_routes_and_new_model_restores(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = _start_applied(client, engine, factory)

    deleted = client.delete(f"/api/v1/public-models/{ids['public_id']}")
    assert deleted.status_code in (200, 204), deleted.text
    text = _config_path().read_text(encoding="utf-8")
    _assert_cleared(text, ids)
    active = _active(client)
    assert active["trigger"] == "manual"
    assert active["reason"] == "public-model-delete"

    created = client.post(
        "/api/v1/public-models",
        json={
            "name": "restored-flagship",
            "targets": [{"upstream_model_id": ids["upstream_model_id"], "priority": 0}],
        },
    )
    assert created.status_code == 201, created.text
    restored = _config_path().read_text(encoding="utf-8")
    assert "restored-flagship" in restored
    assert ids["key_hash"] in restored
    assert _key_file_path().exists()
    assert _active(client)["reason"] == "public-model-create"


def test_disabling_last_upstream_clears_routes_and_reenable_restores(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = _start_applied(client, engine, factory)

    disabled = client.patch(f"/api/v1/upstreams/{ids['upstream_id']}", json={"enabled": False})
    assert disabled.status_code == 200, disabled.text
    _assert_cleared(_config_path().read_text(encoding="utf-8"), ids)
    assert _active(client)["trigger"] == "manual"

    enabled = client.patch(f"/api/v1/upstreams/{ids['upstream_id']}", json={"enabled": True})
    assert enabled.status_code == 200, enabled.text
    restored = _config_path().read_text(encoding="utf-8")
    assert "flagship" in restored and ids["key_hash"] in restored
    assert _key_file_path().exists()


def test_cooling_the_only_upstream_model_clears_routes_and_release_restores(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = _start_applied(client, engine, factory)
    model_id = ids["upstream_model_id"]

    cooled = client.patch(
        f"/api/v1/upstream-models/{model_id}",
        json={"cooldown_until_ms": now_ms() + 3_600_000},
    )
    assert cooled.status_code == 200, cooled.text
    _assert_cleared(_config_path().read_text(encoding="utf-8"), ids)
    assert _active(client)["trigger"] == "manual"

    released = client.patch(f"/api/v1/upstream-models/{model_id}", json={"cooldown_until_ms": 0})
    assert released.status_code == 200, released.text
    restored = _config_path().read_text(encoding="utf-8")
    assert "flagship" in restored and ids["key_hash"] in restored
    assert _key_file_path().exists()


def test_active_periodic_rule_clears_routes_and_deleting_it_restores(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = _start_applied(client, engine, factory)

    created = client.post(
        "/api/v1/availability-rules",
        json={
            "kind": "cooldown",
            "scope": "upstream_model",
            "scope_id": ids["upstream_model_id"],
            "recurrence": "daily",
            "schedule_json": FULL_DAY,
            "note": "full-day cooldown clears the last route",
        },
    )
    assert created.status_code == 201, created.text
    _assert_cleared(_config_path().read_text(encoding="utf-8"), ids)
    assert _active(client)["trigger"] == "manual"

    deleted = client.delete(f"/api/v1/availability-rules/{created.json()['id']}")
    assert deleted.status_code == 204, deleted.text
    restored = _config_path().read_text(encoding="utf-8")
    assert "flagship" in restored and ids["key_hash"] in restored
    assert _key_file_path().exists()


def test_first_apply_without_a_renderable_model_clears_routes_then_recovers(
    engine_and_sessionmaker, tmp_path
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    with factory() as session:
        public = session.get(PublicModelORM, "pmdl_test")
        assert public is not None
        public.enabled = False
        session.commit()
    adapter = FakeAdapter(config_dir=str(tmp_path / "fake-ag"))
    config_file = tmp_path / "fake-ag" / "config.yaml"

    with factory() as session:
        outcome = save_and_apply(session, adapter, "tester", reason="first-empty")
    assert outcome.revision is not None, "an empty desired state must be archived and applied"
    assert outcome.revision.trigger == "manual"
    assert outcome.revision.status == "active"
    assert outcome.changed is True
    assert config_file.exists()
    text = config_file.read_text(encoding="utf-8")
    for stale in ("flagship", "umdl_test#k1", str(ids["key_id"])):
        assert stale not in text
    assert "providers: []" in text and "publicModels: []" in text
    assert adapter.status().config_hash == outcome.revision.artifact_hash

    with factory() as session:
        public = session.get(PublicModelORM, "pmdl_test")
        assert public is not None
        public.enabled = True
        recovery = save_and_apply(session, adapter, "tester", reason="recover")
    assert recovery.changed is True and recovery.revision is not None
    assert recovery.revision.id != outcome.revision.id
    assert recovery.revision.trigger == "manual"
    restored = config_file.read_text(encoding="utf-8")
    assert "flagship" in restored and str(ids["key_id"]) in restored


def test_background_trigger_clears_routes_when_no_public_model_is_renderable(
    engine_and_sessionmaker, tmp_path
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    adapter = FakeAdapter(config_dir=str(tmp_path / "fake-ag"))
    config_file = tmp_path / "fake-ag" / "config.yaml"
    with factory() as session:
        initial = save_and_apply(session, adapter, "tester", reason="initial")
    assert initial.revision is not None and initial.revision.trigger == "manual"
    assert "flagship" in config_file.read_text(encoding="utf-8")

    with factory() as session:
        public = session.get(PublicModelORM, "pmdl_test")
        assert public is not None
        public.enabled = False
        session.commit()
    with factory() as session:
        auto = save_and_apply(
            session,
            adapter,
            "billing",
            reason="balance-suspend",
            trigger=TriggerKind.AUTO,
        )
    assert auto.revision is not None and auto.revision.trigger == "auto"
    assert auto.revision.status == "active"
    text = config_file.read_text(encoding="utf-8")
    for stale in ("flagship", "umdl_test#k1", str(ids["key_id"])):
        assert stale not in text
    with factory() as session:
        old = session.get(ConfigRevisionORM, initial.revision.id)
        assert old is not None and old.status == "superseded"


# ---------------------------------------------------------------- N03: manual saves


def test_admin_saves_are_manual_and_public_api_rolls_back_to_a(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)

    first = client.patch("/api/v1/public-models/pmdl_test", json={"name": "flagship-a"})
    assert first.status_code == 200, first.text
    second = client.patch("/api/v1/public-models/pmdl_test", json={"name": "flagship-b"})
    assert second.status_code == 200, second.text

    manual = client.get("/api/v1/config/revisions", params={"trigger": "manual", "page_size": 50})
    assert manual.status_code == 200, manual.text
    items = manual.json()["items"]
    assert len(items) >= 2, "normal admin saves must produce rollback-eligible manual versions"
    assert all(row["trigger"] == "manual" for row in items)
    auto = client.get("/api/v1/config/revisions", params={"trigger": "auto", "page_size": 50})
    assert auto.json()["items"] == []
    active = _active(client)
    assert active["id"] == items[0]["id"] and active["trigger"] == "manual"
    b_id = items[0]["id"]
    a_id = items[1]["id"]
    assert "flagship-b" in _config_path().read_text(encoding="utf-8")

    rolled = client.post(f"/api/v1/config/rollback/{a_id}")
    assert rolled.status_code == 200, rolled.text
    body = rolled.json()
    assert body["status"] == "active" and body["trigger"] == "rollback"
    text = _config_path().read_text(encoding="utf-8")
    assert "flagship-a" in text and "flagship-b" not in text
    status = client.get("/api/v1/config/status").json()
    assert status["active_revision"]["id"] == body["id"]
    assert status["active_revision"]["previous_revision_id"] == b_id
    assert status["detail"] == "config file matches last applied hash"


def test_explicit_apply_after_auto_only_history_leaves_a_manual_checkpoint(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = AgentgatewayAdapter(str(get_settings().data_plane_config_dir), ag_binary="")
    with factory() as session:
        auto = save_and_apply(
            session,
            adapter,
            "billing",
            reason="balance-suspend",
            trigger=TriggerKind.AUTO,
        )
    assert auto.revision is not None and auto.revision.trigger == "auto"
    before = _config_path().read_text(encoding="utf-8")
    assert "flagship" in before

    applied = client.post("/api/v1/config/apply", json={"reason": "manual-checkpoint"})
    assert applied.status_code == 200, applied.text
    body = applied.json()
    assert body["trigger"] == "manual"
    assert body["status"] == "active"
    assert body["id"] != auto.revision.id
    assert _config_path().read_text(encoding="utf-8") == before
    listed = client.get(
        "/api/v1/config/revisions", params={"trigger": "manual", "page_size": 50}
    ).json()["items"]
    assert [row["id"] for row in listed] == [body["id"]]


def test_reconcile_job_writes_auto_and_auto_is_not_a_rollback_target(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    initial = client.post("/api/v1/config/apply", json={"reason": "initial"})
    assert initial.status_code == 200, initial.text

    from l07_jobs.reconcile import reconcile_job

    changed = asyncio.run(reconcile_job(factory))
    assert changed >= 1
    active = _active(client)
    assert active["trigger"] == "auto"
    assert active["reason"] == "balance-reconciled"

    refused = client.post(f"/api/v1/config/rollback/{active['id']}")
    assert refused.status_code == 422, refused.text
    body = refused.json()
    assert body["code"] == "VALIDATION_ERROR"
    assert "自动调整的版本不作为回滚目标" in body["message"]
    assert _active(client)["id"] == active["id"]
