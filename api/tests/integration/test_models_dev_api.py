"""W4-H: adopt endpoints + GET /api/v1/my/models over HTTP.

Covers the ticket's verified surface: the single/batch 兑入 endpoints (only
blank keys filled, per-key results, params_source badge), the RBAC gate
(upstream_models:write for adoption; bare login session for /api/v1/my/models),
offline degradation (a broken fetch answers 200 from the stored snapshot /
no-match instead of erroring) and the user-facing parameter shape with no
money keys anywhere.
"""

from __future__ import annotations

import json
from decimal import Decimal
from pathlib import Path

import pytest
from tests.conftest import seed_channel

from l01_core.timeutil import now_ms
from l04_repo.repository import ensure_settings_row
from l05_service import models_dev

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "models_dev_api.json"


@pytest.fixture(autouse=True)
def _offline_fetch(monkeypatch):
    """Every HTTP adopt must be hermetic: the "network" returns the fixture."""
    payload = json.loads(FIXTURE.read_text(encoding="utf-8"))
    monkeypatch.setattr(models_dev, "fetch_snapshot", lambda *a, **k: payload)


@pytest.fixture()
def seeded_ids(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    with factory() as session:
        # W9: cost adoption stores USD directly, so this rate must be IGNORED
        # (it stays here to prove no fx conversion happens any more).
        ensure_settings_row(session).fx_rates_json = json.dumps(
            {"USD": {"rate_micro": 7_200_000, "as_of_ms": now_ms(), "source": "test"}}
        )
        session.commit()
    return ids


def _add_member(
    client, upstream_model_id: str, priority: int, public_id: str = "pmdl_test"
) -> None:
    """票 54：成员随公开模型整页保存（逐行 POST /model-targets 已删除）。"""
    current = client.get(f"/api/v1/public-models/{public_id}")
    assert current.status_code == 200, current.text
    body = current.json()
    targets = [
        {
            "upstream_model_id": target["upstream_model_id"],
            "priority": target["priority"],
            "weight": target.get("weight", 100),
        }
        for target in body.get("targets") or []
    ]
    targets.append({"upstream_model_id": upstream_model_id, "priority": priority})
    patched = client.patch(
        f"/api/v1/public-models/{public_id}",
        json={"targets": targets, "version": body["version"]},
    )
    assert patched.status_code == 200, patched.text


def _create_model(client, name: str = "glm-4.6", **extra) -> dict:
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


# ------------------------------------------------------------------- adoption


def test_adopt_single_fills_blank_and_reports_keys(client, seeded_ids):
    created = _create_model(client, cost_input_per_1m=None, cost_output_per_1m=None)
    response = client.post(f"/api/v1/upstream-models/{created['id']}/adopt-modelsdev")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["matched"] is True and body["provider"] == "zhipuai"
    assert body["params_source"] == "models.dev"
    assert body["results"]["parameters.max_input_tokens"] == "filled"
    assert body["results"]["cost_input_per_1m_micro"] == "filled"
    # models.dev only quotes cache_write=0 here: auto fill leaves it NULL.
    assert body["results"]["cache_write_per_1m_micro"] == "skipped-manual"

    listed = client.get("/api/v1/upstream-models?page_size=200").json()["items"]
    row = next(item for item in listed if item["id"] == created["id"])
    assert row["params_source"] == "models.dev"
    assert row["parameters"]["max_input_tokens"] == 204_800
    # Unbound market median across zhipuai (0.6/2.2) and aihubmix
    # (0.273974/1.095896); USD stored directly (seeded 7.2 fx rate ignored).
    assert Decimal(row["cost_input_per_1m"]) == Decimal("0.436987")
    assert Decimal(row["cost_output_per_1m"]) == Decimal("1.647948")


def test_adopt_manual_edit_flips_source_back(client, seeded_ids):
    created = _create_model(client)
    assert (
        client.post(f"/api/v1/upstream-models/{created['id']}/adopt-modelsdev").status_code == 200
    )
    listed = client.get("/api/v1/upstream-models?page_size=200").json()["items"]
    adopted = next(item for item in listed if item["id"] == created["id"])
    # A no-op save keeps the badge; a real change reclaims it for manual.
    patch = client.patch(
        f"/api/v1/upstream-models/{created['id']}",
        json={"parameters": adopted["parameters"]},
    )
    assert patch.status_code == 200, patch.text
    assert patch.json()["params_source"] == "models.dev"  # nothing changed
    changed = client.patch(
        f"/api/v1/upstream-models/{created['id']}",
        json={"parameters": {**adopted["parameters"], "max_output_tokens": 8192}},
    )
    assert changed.json()["params_source"] == "manual"


def test_adopt_batch_summarizes(client, seeded_ids):
    _create_model(client, "glm-4.6")
    _create_model(client, "not-in-modelsdev")
    response = client.post("/api/v1/upstream-models/adopt-modelsdev")
    assert response.status_code == 200, response.text
    body = response.json()
    # seed_channel's glm-5.3 row matches glm-5.3-flash via delimiter-bounded
    # forward prefix family fallback; glm-4.6 is an exact normalized match.
    assert body["total"] == 3
    assert body["matched"] == 2
    assert body["no_match"] == 1
    assert body["filled_models"] == 2
    assert body["refreshed"] is True
    assert body["snapshot"]["models"] == 5


def test_modelsdev_status_empty_before_any_sync(client, seeded_ids):
    response = client.get("/api/v1/upstream-models/modelsdev-status")
    assert response.status_code == 200, response.text
    assert response.json() == {"models": 0, "providers": 0, "fetched_at_ms": 0}


def test_modelsdev_status_reports_stored_snapshot(client, seeded_ids):
    _create_model(client)
    assert client.post("/api/v1/upstream-models/adopt-modelsdev").status_code == 200
    response = client.get("/api/v1/upstream-models/modelsdev-status")
    assert response.status_code == 200, response.text
    body = response.json()
    # The fixture snapshot has 5 models across providers; no network call here.
    assert body["models"] == 5
    assert body["providers"] >= 1
    assert body["fetched_at_ms"] > 0


def test_modelsdev_status_requires_login(client, anon_client):
    assert client.get("/api/v1/upstream-models/modelsdev-status").status_code == 200
    assert anon_client.get("/api/v1/upstream-models/modelsdev-status").status_code == 401


def test_adopt_requires_write_permission(client, seeded_ids, login_cookies, anon_client):
    _create_model(client)
    # The customer role has no upstream_models:write.
    forbidden = client.post(
        "/api/v1/upstream-models/adopt-modelsdev", cookies=login_cookies("customer")
    )
    assert forbidden.status_code == 403
    assert anon_client.post("/api/v1/upstream-models/adopt-modelsdev").status_code == 401


def test_adopt_degrades_when_offline(client, seeded_ids, monkeypatch):
    def _broken(*_a, **_k):
        raise models_dev.ModelsDevError("网络不可用")

    monkeypatch.setattr(models_dev, "fetch_snapshot", _broken)
    created = _create_model(client)
    # No stored snapshot: the row is no-match but the endpoint still answers 200.
    response = client.post(f"/api/v1/upstream-models/{created['id']}/adopt-modelsdev")
    assert response.status_code == 200, response.text
    assert response.json()["matched"] is False
    assert response.json()["status"] == "no-match"


# ------------------------------------------------------------- GET /api/v1/my/models


def test_my_models_shape_and_no_money_keys(client, seeded_ids):
    response = client.get("/api/v1/my/models")
    assert response.status_code == 200, response.text
    items = response.json()["items"]
    assert [item["name"] for item in items] == ["flagship"]
    item = items[0]
    assert set(item) == {"name", "model_type", "parameters", "sources"}
    assert item["model_type"] == "chat"
    assert item["sources"] == ["glm-5.3"]
    parameters = item["parameters"]
    assert set(parameters) == {
        "max_input_tokens",
        "max_output_tokens",
        "reasoning_level",
        "reasoning_levels",
        "default_reasoning_level",
        "input_types",
        "output_types",
        "tool_call",
        "reasoning",
        "attachment",
        "structured_output",
    }
    blob = json.dumps(items)
    for money_key in ("cost", "markup", "price", "micro", "balance"):
        assert money_key not in blob


def test_my_models_merges_members_fill_blanks(client, seeded_ids):
    richer = _create_model(
        client,
        "claude-sonnet-4-5",
        parameters={
            "max_input_tokens": 200_000,
            "max_output_tokens": 64_000,
            "tool_call": True,
        },
    )
    _add_member(client, richer["id"], 2)
    items = client.get("/api/v1/my/models").json()["items"]
    flagship = next(item for item in items if item["name"] == "flagship")
    # glm-5.3 (priority 1) seeds, the richer member fills only its blanks.
    assert flagship["sources"] == ["glm-5.3", "claude-sonnet-4-5"]
    assert flagship["parameters"]["max_input_tokens"] == 200_000
    assert flagship["parameters"]["tool_call"] is True


def test_my_models_carries_reasoning_declaration_and_merge_fills_blanks(client, seeded_ids):
    """Ticket 18: 声明集合与默认档进 /api/v1/my/models；成员合并沿用只填空语义。"""
    undeclared = _create_model(client, "glm-4.6")
    _add_member(client, undeclared["id"], 2)
    items = client.get("/api/v1/my/models").json()["items"]
    flagship = next(item for item in items if item["name"] == "flagship")
    # glm-5.3（priority 1）没有声明 → 空集合与空串原样透出。
    assert flagship["parameters"]["reasoning_levels"] == []
    assert flagship["parameters"]["default_reasoning_level"] == ""

    declared = _create_model(
        client,
        "reasoning-rich",
        parameters={
            "reasoning_levels": ["default", "none", "high", "xhigh"],
            "default_reasoning_level": "high",
        },
    )
    _add_member(client, declared["id"], 3)
    items = client.get("/api/v1/my/models").json()["items"]
    flagship = next(item for item in items if item["name"] == "flagship")
    # 后位成员只填空：空声明被补齐，非空声明不被覆盖。
    assert flagship["parameters"]["reasoning_levels"] == ["default", "none", "high", "xhigh"]
    assert flagship["parameters"]["default_reasoning_level"] == "high"


def test_my_models_excludes_disabled(client, seeded_ids):
    created = _create_model(client, "glm-4.6")
    _add_member(client, created["id"], 2)
    patched = client.patch("/api/v1/upstream-models/" + created["id"], json={"enabled": False})
    assert patched.status_code == 200
    items = client.get("/api/v1/my/models").json()["items"]
    flagship = next(item for item in items if item["name"] == "flagship")
    assert flagship["sources"] == ["glm-5.3"]  # disabled member skipped


def test_my_models_login_only(client, seeded_ids, login_cookies, anon_client):
    # Reseller and customer sessions both read the same public catalog.
    for role in ("reseller", "customer"):
        response = client.get("/api/v1/my/models", cookies=login_cookies(role))
        assert response.status_code == 200, response.text
        body = response.json()
        assert set(body) == {"items", "total", "total_capped", "next_offset"}
        assert isinstance(body["items"], list)
    assert anon_client.get("/api/v1/my/models").status_code == 401


# ------------------------------------------- cache-first adoption (W11 feedback)


def test_single_adopt_reuses_stored_snapshot_without_network(client, seeded_ids, monkeypatch):
    """After one sync the console button must fill from disk, not refetch."""
    assert client.post("/api/v1/upstream-models/adopt-modelsdev").status_code == 200

    def _boom(*_a, **_k):
        raise models_dev.ModelsDevError("网络不可用")

    monkeypatch.setattr(models_dev, "fetch_snapshot", _boom)
    created = _create_model(client, "claude-haiku-4-5")
    response = client.post(f"/api/v1/upstream-models/{created['id']}/adopt-modelsdev")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["matched"] is True
    assert body["refreshed"] is False
    assert body["filled"]


def test_new_model_auto_adopts_from_stored_snapshot(client, seeded_ids):
    """A model added after a sync is filled from the snapshot on creation."""
    assert client.post("/api/v1/upstream-models/adopt-modelsdev").status_code == 200
    created = _create_model(client, "glm-4.6", cost_input_per_1m=None, cost_output_per_1m=None)
    assert created["params_source"] == "models.dev"
    assert created["parameters"]["max_input_tokens"] == 204_800
    assert Decimal(created["cost_input_per_1m"]) == Decimal("0.436987")


def test_imported_models_auto_adopt_from_stored_snapshot(client, seeded_ids):
    """Importing names (discovery flow) fills blanks without a network round trip."""
    assert client.post("/api/v1/upstream-models/adopt-modelsdev").status_code == 200
    imported = client.post(
        "/api/v1/upstreams/ups_test/import-models",
        json={"names": ["glm-4.6"], "model_type": "chat"},
    )
    assert imported.status_code == 200, imported.text
    listed = client.get("/api/v1/upstream-models?page_size=200").json()["items"]
    row = next(item for item in listed if item["name"] == "glm-4.6")
    assert row["params_source"] == "models.dev"
    assert row["parameters"]["max_input_tokens"] == 204_800


# --------------------------------------- W11 manual models.dev binding (HTTP)


def _store_snapshot(client) -> None:
    """One batch adopt stores the fixture snapshot (offline, from the fixture)."""
    response = client.post("/api/v1/upstream-models/adopt-modelsdev")
    assert response.status_code == 200, response.text
    assert response.json()["snapshot"]["models"] == 5


def test_candidates_search_reads_stored_snapshot(client, seeded_ids, anon_client):
    empty = client.get("/api/v1/upstream-models/modelsdev-candidates", params={"q": "glm"})
    assert empty.status_code == 200, empty.text
    assert empty.json() == {"items": [], "total": 0, "fetched_at_ms": 0}

    _store_snapshot(client)
    found = client.get("/api/v1/upstream-models/modelsdev-candidates", params={"q": "glm"})
    body = found.json()
    assert body["total"] == 3
    assert body["fetched_at_ms"] > 0
    assert body["items"][0]["provider"] == "zhipuai"
    assert body["items"][0]["model"] == "glm-4.6"
    assert body["items"][0]["max_input_tokens"] == 204_800
    assert body["items"][0]["cost_input_usd"] == "0.6"

    limited = client.get(
        "/api/v1/upstream-models/modelsdev-candidates",
        params={"q": "claude", "limit": 1},
    ).json()
    assert len(limited["items"]) == 1 and limited["total"] == 2
    # Empty keyword never dumps the thousands of snapshot rows.
    assert client.get("/api/v1/upstream-models/modelsdev-candidates").json()["items"] == []
    assert (
        anon_client.get("/api/v1/upstream-models/modelsdev-candidates", params={"q": "glm"})
    ).status_code == 401


def test_manual_binding_adopts_chosen_entry_and_unbinds(client, seeded_ids):
    created = _create_model(client, "nvidia/nemotron-3.5-embed-8b")
    _store_snapshot(client)
    unbound = client.get(f"/api/v1/upstream-models/{created['id']}").json()
    assert unbound["modelsdev_provider"] == ""
    assert unbound["modelsdev_model"] == ""

    bound = client.put(
        f"/api/v1/upstream-models/{created['id']}/modelsdev-binding",
        json={"provider": "zhipuai", "model": "glm-4.6"},
    )
    assert bound.status_code == 200, bound.text
    body = bound.json()
    assert body["matched"] is True
    assert body["status"] == "filled"
    assert body["provider"] == "zhipuai" and body["model"] == "glm-4.6"
    assert body["params_source"] == "models.dev"
    # Explicit binding auto adoption also ignores zero quotes.
    assert body["results"]["cache_write_per_1m_micro"] == "skipped-manual"

    row = client.get(f"/api/v1/upstream-models/{created['id']}").json()
    assert row["modelsdev_provider"] == "zhipuai"
    assert row["modelsdev_model"] == "glm-4.6"
    assert row["parameters"]["max_input_tokens"] == 204_800
    assert Decimal(row["cost_input_per_1m"]) == Decimal("0.6")
    assert Decimal(row["cost_output_per_1m"]) == Decimal("2.2")

    cleared = client.delete(f"/api/v1/upstream-models/{created['id']}/modelsdev-binding")
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["modelsdev_provider"] == ""
    assert cleared.json()["modelsdev_model"] == ""
    assert client.get(f"/api/v1/upstream-models/{created['id']}").json()["modelsdev_model"] == ""


def test_manual_binding_validates_entry(client, seeded_ids):
    created = _create_model(client, "glm-4.6")
    _store_snapshot(client)
    url = f"/api/v1/upstream-models/{created['id']}/modelsdev-binding"

    unknown = client.put(url, json={"provider": "zhipuai", "model": "nope"})
    assert unknown.status_code == 404, unknown.text
    assert "models.dev" in unknown.json()["message"]
    assert client.get(f"/api/v1/upstream-models/{created['id']}").json()["modelsdev_model"] == ""

    assert client.put(url, json={"model": "glm-4.6"}).status_code == 422
    assert client.put(url, json={"provider": "", "model": "glm-4.6"}).status_code == 422


def test_binding_missing_is_visible_after_snapshot_loses_the_entry(client, seeded_ids, monkeypatch):
    created = _create_model(client, "nvidia/nemotron-3.5-embed-8b")
    _store_snapshot(client)
    url = f"/api/v1/upstream-models/{created['id']}/modelsdev-binding"
    assert client.put(url, json={"provider": "zhipuai", "model": "glm-4.6"}).status_code == 200
    before = client.get(f"/api/v1/upstream-models/{created['id']}").json()

    # Next sync publishes an empty snapshot: the bound entry is gone.
    monkeypatch.setattr(models_dev, "fetch_snapshot", lambda *a, **k: {})
    summary = client.post("/api/v1/upstream-models/adopt-modelsdev").json()
    item = next(row for row in summary["items"] if row["id"] == created["id"])
    assert item["matched"] is False
    assert item["status"] == "binding-missing"
    assert item["provider"] == "zhipuai" and item["model"] == "glm-4.6"

    after = client.get(f"/api/v1/upstream-models/{created['id']}").json()
    assert after["modelsdev_model"] == "glm-4.6"  # binding kept for a re-bind
    assert after["parameters"] == before["parameters"]


def test_binding_routes_require_write_permission(client, seeded_ids, login_cookies, anon_client):
    created = _create_model(client, "glm-4.6")
    _store_snapshot(client)
    url = f"/api/v1/upstream-models/{created['id']}/modelsdev-binding"
    body = {"provider": "zhipuai", "model": "glm-4.6"}
    assert client.put(url, json=body, cookies=login_cookies("customer")).status_code == 403
    assert client.delete(url, cookies=login_cookies("customer")).status_code == 403
    assert anon_client.put(url, json=body).status_code == 401
    assert anon_client.delete(url).status_code == 401
