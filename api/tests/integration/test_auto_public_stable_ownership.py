"""A14: auto public aliases keep a stable upstream-model owner across renames.

The direct-call alias is no longer identified by the mutable <upstream>/<model>
string alone. These tests use the real service + public API against SQLite and
cover rename migration, name reuse without redirecting traffic, conflict
rollback, manual/custom rows left alone, and delete/enable/version behavior.
"""

from __future__ import annotations

from sqlalchemy import select
from tests.conftest import seed_channel

from l04_repo.orm import ModelTargetORM, PublicModelORM, UpstreamModelORM, UpstreamORM
from l05_service import auto_public
from l05_service.rendering import build_render_plan


def _upstream(client, name: str, base_url: str | None = None) -> dict:
    response = client.post(
        "/api/v1/upstreams",
        json={
            "name": name,
            "base_url": base_url or f"https://{name}.example/v1",
            "api_style": "openai_chat",
            "api_key": "sk-a14-test",
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def _model(client, upstream_id: str, name: str) -> dict:
    response = client.post(
        "/api/v1/upstream-models",
        json={"upstream_id": upstream_id, "name": name},
    )
    assert response.status_code == 201, response.text
    return response.json()


def _public(factory, public_model_id: str) -> dict:
    with factory() as session:
        row = session.get(PublicModelORM, public_model_id)
        assert row is not None, f"公开模型不存在: {public_model_id}"
        targets = list(
            session.scalars(
                select(ModelTargetORM)
                .where(ModelTargetORM.public_model_id == public_model_id)
                .order_by(ModelTargetORM.id)
            ).all()
        )
        return {
            "id": row.id,
            "name": row.name,
            "auto_generated": row.auto_generated,
            # Sentinel keeps pre-fix red runs informative instead of failing
            # every test on the not-yet-added ORM attribute.
            "source": getattr(row, "auto_source_upstream_model_id", "<missing>"),
            "enabled": row.enabled,
            "disabled_by_upstream": row.disabled_by_upstream,
            "version": row.version,
            "targets": [
                {
                    "id": target.id,
                    "upstream_model_id": target.upstream_model_id,
                    "priority": target.priority,
                    "weight": target.weight,
                    "enabled": target.enabled,
                }
                for target in targets
            ],
        }


def _upstream_name(client, upstream_id: str) -> str:
    response = client.get(f"/api/v1/upstreams/{upstream_id}")
    assert response.status_code == 200, response.text
    return response.json()["name"]


def _public_state(client, upstream_model_id: str) -> str:
    response = client.get(f"/api/v1/upstream-models/{upstream_model_id}")
    assert response.status_code == 200, response.text
    return response.json()["public_state"]


def _rendered_public_models(factory) -> dict[str, list[str]]:
    with factory() as session:
        ir, _keys = build_render_plan(session, revision="rev_a14_render")
        return {
            spec.name: [target.upstream_model_id for target in spec.targets]
            for spec in ir.public_models
        }


def test_upstream_rename_migrates_every_managed_alias_and_keeps_its_owner(
    client, engine_and_sessionmaker
):
    _engine, factory = engine_and_sessionmaker
    upstream = _upstream(client, "up-alpha")
    model_x = _model(client, upstream["id"], "model-x")
    model_y = _model(client, upstream["id"], "model-y")
    alias_x_id = model_x["direct_public_model_id"]
    alias_y_id = model_y["direct_public_model_id"]
    assert alias_x_id and alias_y_id and alias_x_id != alias_y_id
    before_x = _public(factory, alias_x_id)
    before_y = _public(factory, alias_y_id)
    assert before_x["name"] == "up-alpha/model-x"
    assert before_y["name"] == "up-alpha/model-y"
    assert [t["upstream_model_id"] for t in before_x["targets"]] == [model_x["id"]]
    assert [t["upstream_model_id"] for t in before_y["targets"]] == [model_y["id"]]

    renamed = client.patch(f"/api/v1/upstreams/{upstream['id']}", json={"name": "up-beta"})
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["name"] == "up-beta"
    after_x = _public(factory, alias_x_id)
    after_y = _public(factory, alias_y_id)
    for before, after, model, new_name in (
        (before_x, after_x, model_x, "up-beta/model-x"),
        (before_y, after_y, model_y, "up-beta/model-y"),
    ):
        assert after["id"] == before["id"], "rename migrates the same row, not a replacement"
        assert after["name"] == new_name
        assert after["auto_generated"] is True
        assert after["source"] == model["id"]
        assert after["targets"] == before["targets"], "route target rows stay untouched"
        assert [t["upstream_model_id"] for t in after["targets"]] == [model["id"]]
        assert after["version"] > before["version"]
        assert _public_state(client, model["id"]) == "public"

    rendered = _rendered_public_models(factory)
    assert "up-beta/model-x" in rendered and "up-beta/model-y" in rendered
    assert len(rendered["up-beta/model-x"]) == 1
    assert len(rendered["up-beta/model-y"]) == 1
    assert "up-alpha/model-x" not in rendered and "up-alpha/model-y" not in rendered


def test_reused_upstream_name_never_redirects_or_extends_the_old_alias(
    client, engine_and_sessionmaker
):
    _engine, factory = engine_and_sessionmaker
    original_upstream = _upstream(client, "up-alpha")
    original_model = _model(client, original_upstream["id"], "model-x")
    old_alias_id = original_model["direct_public_model_id"]
    assert old_alias_id
    renamed = client.patch(f"/api/v1/upstreams/{original_upstream['id']}", json={"name": "up-beta"})
    assert renamed.status_code == 200, renamed.text

    # Reuse the freed upstream name and the same model name on a new model.
    new_upstream = _upstream(client, "up-alpha", "https://new-alpha.example/v1")
    new_model = _model(client, new_upstream["id"], "model-x")
    old_alias = _public(factory, old_alias_id)
    # Old bug: old alias kept up-alpha/model-x and gained the new model target.
    assert [t["upstream_model_id"] for t in old_alias["targets"]] == [original_model["id"]]
    new_alias_id = new_model["direct_public_model_id"]
    assert new_alias_id is not None
    new_alias = _public(factory, new_alias_id)
    assert old_alias["name"] == "up-beta/model-x"
    assert old_alias["source"] == original_model["id"]
    assert new_alias_id != old_alias_id
    assert new_alias["name"] == "up-alpha/model-x"
    assert new_alias["source"] == new_model["id"]
    assert new_alias["auto_generated"] is True
    assert [t["upstream_model_id"] for t in new_alias["targets"]] == [new_model["id"]]
    assert new_model["public_state"] == "public"
    assert _public_state(client, original_model["id"]) == "public"

    rendered = _rendered_public_models(factory)
    assert rendered["up-beta/model-x"] != rendered["up-alpha/model-x"]
    assert len(rendered["up-beta/model-x"]) == 1
    assert len(rendered["up-alpha/model-x"]) == 1

    # Repeated ensure is idempotent and never appends a target to either row.
    with factory() as session:
        original = session.get(UpstreamModelORM, original_model["id"])
        fresh = session.get(UpstreamModelORM, new_model["id"])
        assert original is not None and fresh is not None
        for _ in range(2):
            managed_old = auto_public.ensure_auto_public_model(session, original)
            managed_new = auto_public.ensure_auto_public_model(session, fresh)
            assert managed_old.id == old_alias_id
            assert managed_new.id == new_alias_id
        session.flush()
        public_rows = list(session.scalars(select(PublicModelORM)).all())
        assert sorted(row.name for row in public_rows) == [
            "up-alpha/model-x",
            "up-beta/model-x",
        ]
        targets = list(session.scalars(select(ModelTargetORM)).all())
        assert len(targets) == 2


def test_same_name_auto_alias_owned_by_another_model_fails_conflict_without_append(
    client, engine_and_sessionmaker
):
    _engine, factory = engine_and_sessionmaker
    original_upstream = _upstream(client, "up-alpha")
    original_model = _model(client, original_upstream["id"], "model-x")
    alias_id = original_model["direct_public_model_id"]
    before = _public(factory, alias_id)

    # Simulate a legacy/direct-DB upstream rename that bypassed the migration.
    # The old auto row remains enabled under 'up-alpha/model-x' while its owner
    # now lives under 'up-gamma'. Creating the same names again must not append.
    with factory() as session:
        upstream_row = session.get(UpstreamORM, original_upstream["id"])
        assert upstream_row is not None
        upstream_row.name = "up-gamma"
        session.commit()

    replacement_upstream = _upstream(client, "up-alpha", "https://replacement.example/v1")
    created = client.post(
        "/api/v1/upstream-models",
        json={"upstream_id": replacement_upstream["id"], "name": "model-x"},
    )
    assert created.status_code == 409, created.text
    assert created.json()["code"] == "CONFLICT"
    after = _public(factory, alias_id)
    assert after["targets"] == before["targets"]
    assert after["source"] == original_model["id"]
    with factory() as session:
        remaining = list(
            session.scalars(
                select(UpstreamModelORM).where(
                    UpstreamModelORM.upstream_id == replacement_upstream["id"]
                )
            ).all()
        )
        assert remaining == [], "failed auto-public ensure must roll back the new model"


def test_rename_conflict_rejects_upstream_rename_and_rolls_back_all_migrations(
    client, engine_and_sessionmaker
):
    _engine, factory = engine_and_sessionmaker
    upstream = _upstream(client, "up-alpha")
    model_x = _model(client, upstream["id"], "model-x")
    model_y = _model(client, upstream["id"], "model-y")
    alias_x_id = model_x["direct_public_model_id"]
    alias_y_id = model_y["direct_public_model_id"]
    before_x = _public(factory, alias_x_id)
    before_y = _public(factory, alias_y_id)
    manual = client.post(
        "/api/v1/public-models",
        json={
            "name": "up-beta/model-y",
            "targets": [{"upstream_model_id": model_x["id"], "priority": 1}],
        },
    )
    assert manual.status_code == 201, manual.text
    manual_before = _public(factory, manual.json()["id"])
    assert manual_before["auto_generated"] is False

    rejected = client.patch(f"/api/v1/upstreams/{upstream['id']}", json={"name": "up-beta"})
    assert rejected.status_code == 409, rejected.text
    body = rejected.json()
    assert body["code"] == "CONFLICT"
    assert body["details"]["name"] == "up-beta/model-y"
    assert _upstream_name(client, upstream["id"]) == "up-alpha"
    assert _public(factory, alias_x_id) == before_x
    assert _public(factory, alias_y_id) == before_y
    assert _public(factory, manual.json()["id"]) == manual_before
    rendered = _rendered_public_models(factory)
    assert "up-alpha/model-x" in rendered and "up-alpha/model-y" in rendered
    assert "up-beta/model-x" not in rendered
    # up-beta/model-y is the pre-existing manual row, rendered under its own
    # name; the auto alias for model-y did not sneak into that name.
    assert _public(factory, manual.json()["id"]) == manual_before


def test_manual_and_customized_public_models_are_never_migrated_by_auto_sync(
    client, engine_and_sessionmaker
):
    _engine, factory = engine_and_sessionmaker
    upstream = _upstream(client, "up-alpha")
    model_custom = _model(client, upstream["id"], "custom-renamed")
    model_combo = _model(client, upstream["id"], "custom-combo")
    model_peer = _model(client, upstream["id"], "combo-peer")
    model_follow = _model(client, upstream["id"], "follow-me")

    manual = client.post(
        "/api/v1/public-models",
        json={
            "name": "manual-route",
            "targets": [{"upstream_model_id": model_follow["id"], "priority": 1}],
        },
    )
    assert manual.status_code == 201, manual.text
    manual_before = _public(factory, manual.json()["id"])

    # Editing an auto alias into a custom-named row detaches stable ownership.
    custom_id = model_custom["direct_public_model_id"]
    custom_before = _public(factory, custom_id)
    renamed_custom = client.patch(
        f"/api/v1/public-models/{custom_id}",
        json={"name": "customer-picked-name", "version": custom_before["version"]},
    )
    assert renamed_custom.status_code == 200, renamed_custom.text
    custom_after_edit = _public(factory, custom_id)
    assert custom_after_edit["name"] == "customer-picked-name"
    assert custom_after_edit["auto_generated"] is True
    assert _public_state(client, model_custom["id"]) == "custom"

    # Editing the member list into a multi-model combination also detaches it.
    combo_id = model_combo["direct_public_model_id"]
    combo_before = _public(factory, combo_id)
    combo_targets = [
        {"upstream_model_id": model_combo["id"], "priority": 0},
        {"upstream_model_id": model_peer["id"], "priority": 1},
    ]
    changed_combo = client.patch(
        f"/api/v1/public-models/{combo_id}",
        json={"targets": combo_targets, "version": combo_before["version"]},
    )
    assert changed_combo.status_code == 200, changed_combo.text
    combo_after_edit = _public(factory, combo_id)
    assert combo_after_edit["name"] == "up-alpha/custom-combo"
    assert combo_after_edit["auto_generated"] is True
    assert {t["upstream_model_id"] for t in combo_after_edit["targets"]} == {
        model_combo["id"],
        model_peer["id"],
    }
    assert _public_state(client, model_combo["id"]) == "custom"

    follow_id = model_follow["direct_public_model_id"]
    follow_before = _public(factory, follow_id)
    assert follow_before["source"] == model_follow["id"]
    assert _public_state(client, model_follow["id"]) == "public"

    migrated = client.patch(f"/api/v1/upstreams/{upstream['id']}", json={"name": "up-beta"})
    assert migrated.status_code == 200, migrated.text
    # Custom rows keep their names, targets, versions and detached ownership.
    assert custom_after_edit["source"] is None
    assert combo_after_edit["source"] is None
    assert _public(factory, custom_id) == custom_after_edit
    assert _public(factory, combo_id) == combo_after_edit
    assert _public(factory, manual.json()["id"]) == manual_before
    # Only the still-managed alias follows the upstream rename.
    follow_after = _public(factory, follow_id)
    assert follow_after["name"] == "up-beta/follow-me"
    assert follow_after["source"] == model_follow["id"]
    assert [t["upstream_model_id"] for t in follow_after["targets"]] == [model_follow["id"]]
    assert follow_after["version"] > follow_before["version"]
    assert _public_state(client, model_follow["id"]) == "public"
    assert _public_state(client, model_custom["id"]) == "custom"
    assert _public_state(client, model_combo["id"]) == "custom"

    rendered = _rendered_public_models(factory)
    for expected in (
        "customer-picked-name",
        "up-alpha/custom-combo",
        "up-beta/follow-me",
        "manual-route",
    ):
        assert expected in rendered
    for absent in ("up-beta/custom-renamed", "up-beta/custom-combo", "up-alpha/follow-me"):
        assert absent not in rendered


def test_disable_enable_keeps_stable_owner_and_version_bumps(client, engine_and_sessionmaker):
    _engine, factory = engine_and_sessionmaker
    upstream = _upstream(client, "up-alpha")
    model = _model(client, upstream["id"], "toggle-me")
    alias_id = model["direct_public_model_id"]
    first = _public(factory, alias_id)

    disabled = client.patch(f"/api/v1/upstream-models/{model['id']}", json={"enabled": False})
    assert disabled.status_code == 200, disabled.text
    closed = _public(factory, alias_id)
    assert closed["enabled"] is False and closed["disabled_by_upstream"] is True
    assert closed["source"] == model["id"] and closed["version"] == first["version"] + 1
    assert [t["upstream_model_id"] for t in closed["targets"]] == [model["id"]]
    assert _public_state(client, model["id"]) == "internal"

    reopened = client.patch(f"/api/v1/upstream-models/{model['id']}", json={"enabled": True})
    assert reopened.status_code == 200, reopened.text
    opened = _public(factory, alias_id)
    assert opened["enabled"] is True and opened["disabled_by_upstream"] is False
    assert opened["source"] == model["id"] and opened["version"] == closed["version"] + 1
    assert _public_state(client, model["id"]) == "public"

    # Operator hides the still-managed alias: it becomes internal, not custom,
    # and the upstream enable cycle must not reopen it or lose ownership.
    hidden = client.patch(
        f"/api/v1/public-models/{alias_id}",
        json={"enabled": False, "version": opened["version"]},
    )
    assert hidden.status_code == 200, hidden.text
    manual_closed = _public(factory, alias_id)
    assert manual_closed["source"] == model["id"]
    assert manual_closed["enabled"] is False and manual_closed["disabled_by_upstream"] is False
    assert manual_closed["version"] == opened["version"] + 1
    client.patch(f"/api/v1/upstream-models/{model['id']}", json={"enabled": False})
    client.patch(f"/api/v1/upstream-models/{model['id']}", json={"enabled": True})
    still_hidden = _public(factory, alias_id)
    assert still_hidden["enabled"] is False and still_hidden["disabled_by_upstream"] is False
    assert still_hidden["source"] == model["id"]
    assert still_hidden["version"] == manual_closed["version"]
    assert _public_state(client, model["id"]) == "internal"


def test_delete_prunes_only_managed_alias_and_custom_rows_still_protect_models(
    client, engine_and_sessionmaker
):
    _engine, factory = engine_and_sessionmaker
    upstream = _upstream(client, "up-alpha")
    managed = _model(client, upstream["id"], "managed")
    custom_src = _model(client, upstream["id"], "custom-src")
    custom_other = _model(client, upstream["id"], "custom-other")
    managed_alias_id = managed["direct_public_model_id"]
    custom_id = custom_src["direct_public_model_id"]
    other_alias_id = custom_other["direct_public_model_id"]
    before_custom = _public(factory, custom_id)
    changed = client.patch(
        f"/api/v1/public-models/{custom_id}",
        json={
            "name": "custom-combo",
            "version": before_custom["version"],
            "targets": [
                {"upstream_model_id": custom_src["id"], "priority": 0},
                {"upstream_model_id": custom_other["id"], "priority": 1},
            ],
        },
    )
    assert changed.status_code == 200, changed.text
    custom_before_delete = _public(factory, custom_id)
    assert len(custom_before_delete["targets"]) == 2
    other_before = _public(factory, other_alias_id)
    managed_before = _public(factory, managed_alias_id)

    # Custom row is operator-managed now: deleting its member must be refused,
    # not silently prune the target while leaving a one-member row behind.
    blocked = client.delete(f"/api/v1/upstream-models/{custom_src['id']}")
    assert blocked.status_code == 409, blocked.text
    assert blocked.json()["code"] == "CONFLICT"
    assert client.get(f"/api/v1/upstream-models/{custom_src['id']}").status_code == 200
    assert custom_before_delete["source"] is None
    assert _public(factory, custom_id) == custom_before_delete
    assert _public(factory, other_alias_id) == other_before

    # Deleting the whole upstream is likewise blocked atomically by the custom
    # member; managed aliases removed during the attempt must roll back too.
    blocked_upstream = client.delete(f"/api/v1/upstreams/{upstream['id']}")
    assert blocked_upstream.status_code == 409, blocked_upstream.text
    assert _upstream_name(client, upstream["id"]) == "up-alpha"
    assert _public(factory, custom_id) == custom_before_delete
    assert _public(factory, other_alias_id) == other_before
    assert _public(factory, managed_alias_id) == managed_before

    # A still-managed direct alias is still owned by its model and is pruned.
    removed = client.delete(f"/api/v1/upstream-models/{managed['id']}")
    assert removed.status_code == 204, removed.text
    with factory() as session:
        assert session.get(PublicModelORM, managed_alias_id) is None
    assert _public(factory, custom_id) == custom_before_delete
    assert _public(factory, other_alias_id) == other_before


def test_seeded_manual_model_is_never_touched_by_upstream_or_model_rename(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    manual_before = _public(factory, ids["public_id"])
    assert manual_before["auto_generated"] is False
    created = _model(client, ids["upstream_id"], "auto-created")
    auto_id = created["direct_public_model_id"]
    auto_before = _public(factory, auto_id)
    assert auto_before["name"] == "upstream-example/auto-created"

    renamed_upstream = client.patch(
        f"/api/v1/upstreams/{ids['upstream_id']}", json={"name": "renamed-upstream"}
    )
    assert renamed_upstream.status_code == 200, renamed_upstream.text
    assert _public(factory, ids["public_id"]) == manual_before
    assert _public(factory, auto_id)["name"] == "renamed-upstream/auto-created"

    renamed_model = client.patch(
        f"/api/v1/upstream-models/{created['id']}", json={"name": "renamed-model"}
    )
    assert renamed_model.status_code == 200, renamed_model.text
    assert _public(factory, ids["public_id"]) == manual_before
    final = _public(factory, auto_id)
    assert final["name"] == "renamed-upstream/renamed-model"
    assert manual_before["source"] is None
    assert final["source"] == created["id"]
    assert [t["upstream_model_id"] for t in final["targets"]] == [created["id"]]
    assert _public_state(client, created["id"]) == "public"
    rendered = _rendered_public_models(factory)
    assert "renamed-upstream/renamed-model" in rendered
    assert "upstream-example/auto-created" not in rendered
