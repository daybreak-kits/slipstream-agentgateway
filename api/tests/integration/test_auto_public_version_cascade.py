"""审计 A16（v4.5 flow D12）：上游模型开关连带修改自动公开模型 enabled 时，
公开模型的 version 必须一起推进，持旧 version 的公开模型 PATCH 必须 409。

R20 已在 auto_public.sync_upstream_model_enabled 里 bump(public)。这些回归
把单条开关、批量开关、手动关闭不随上游同步、custom 别名不受连带四条路径锁死。
"""

from __future__ import annotations

from sqlalchemy import select
from tests.conftest import seed_channel

from l04_repo.orm import ModelTargetORM, PublicModelORM
from l05_service.rendering import build_render_plan


def _model(client, name: str) -> dict:
    response = client.post(
        "/api/v1/upstream-models",
        json={"upstream_id": "ups_test", "name": name, "model_type": "chat"},
    )
    assert response.status_code == 201, response.text
    return response.json()


def _public(factory, public_id: str) -> dict:
    with factory() as session:
        row = session.get(PublicModelORM, public_id)
        assert row is not None, public_id
        targets = list(
            session.scalars(
                select(ModelTargetORM)
                .where(ModelTargetORM.public_model_id == public_id)
                .order_by(ModelTargetORM.priority, ModelTargetORM.id)
            ).all()
        )
        return {
            "id": row.id,
            "name": row.name,
            "enabled": row.enabled,
            "disabled_by_upstream": row.disabled_by_upstream,
            "version": row.version,
            "note": row.note,
            "source": row.auto_source_upstream_model_id,
            "targets": [target.upstream_model_id for target in targets],
        }


def _public_api(client, public_id: str) -> dict:
    response = client.get(f"/api/v1/public-models/{public_id}")
    assert response.status_code == 200, response.text
    return response.json()


def _stale_patch(client, public_id: str, old_version: int, **fields) -> None:
    body = {"version": old_version, "note": "stale-page-must-not-land", **fields}
    response = client.patch(f"/api/v1/public-models/{public_id}", json=body)
    assert response.status_code == 409, response.text
    error = response.json()
    assert error["code"] == "CONFLICT"
    assert error["details"]["entity"] == "公开模型"
    assert error["details"]["id"] == public_id
    assert error["details"]["your_version"] == old_version
    assert error["details"]["latest_version"] == old_version + 1


def _rendered_names(factory) -> set[str]:
    with factory() as session:
        ir, _keys = build_render_plan(session, revision="rev_a16_cascade")
        return {spec.name for spec in ir.public_models}


def test_single_toggle_bumps_public_version_and_stale_patch_returns_409(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    model = _model(client, "cascade-single")
    alias_id = model["direct_public_model_id"]
    assert alias_id
    initial = _public(factory, alias_id)
    assert initial["enabled"] is True and initial["disabled_by_upstream"] is False
    assert initial["name"] == "upstream-example/cascade-single"
    assert "upstream-example/cascade-single" in _rendered_names(factory)

    # 关闭上游模型：受管直连别名跟着关闭并 bump version。
    disabled = client.patch(f"/api/v1/upstream-models/{model['id']}", json={"enabled": False})
    assert disabled.status_code == 200, disabled.text
    closed = _public(factory, alias_id)
    assert closed["enabled"] is False and closed["disabled_by_upstream"] is True
    assert closed["version"] == initial["version"] + 1
    assert _public_api(client, alias_id)["version"] == closed["version"]
    assert "upstream-example/cascade-single" not in _rendered_names(factory)

    # 旧页面持有的开关前版本不能把 enabled 写回 True 或覆盖 note。
    _stale_patch(client, alias_id, initial["version"], enabled=True)
    still_closed = _public(factory, alias_id)
    assert still_closed == closed
    assert "upstream-example/cascade-single" not in _rendered_names(factory)

    # 用当前版本保存其他字段仍成功，且不误改 enabled。
    fresh_note = client.patch(
        f"/api/v1/public-models/{alias_id}",
        json={"version": closed["version"], "note": "fresh-before-reopen"},
    )
    assert fresh_note.status_code == 200, fresh_note.text
    noted = _public(factory, alias_id)
    assert noted["note"] == "fresh-before-reopen"
    assert noted["enabled"] is False and noted["disabled_by_upstream"] is True
    assert noted["version"] == closed["version"] + 1

    # 重新启用上游模型：只恢复被上游连带关闭的公开行，并再次 bump version。
    reopened = client.patch(f"/api/v1/upstream-models/{model['id']}", json={"enabled": True})
    assert reopened.status_code == 200, reopened.text
    opened = _public(factory, alias_id)
    assert opened["enabled"] is True and opened["disabled_by_upstream"] is False
    assert opened["version"] == noted["version"] + 1
    assert _public_api(client, alias_id)["version"] == opened["version"]
    assert "upstream-example/cascade-single" in _rendered_names(factory)

    # 持关闭态时的版本 PATCH 必须 409，数据库保持重新启用后的状态/版本。
    _stale_patch(client, alias_id, noted["version"], enabled=False)
    still_open = _public(factory, alias_id)
    assert still_open == opened
    assert "upstream-example/cascade-single" in _rendered_names(factory)

    # 最新版本可以正常保存，证明上面 409 是真实版本门槛而非永久拒绝。
    latest = client.patch(
        f"/api/v1/public-models/{alias_id}",
        json={"version": opened["version"], "note": "fresh-after-reopen"},
    )
    assert latest.status_code == 200, latest.text
    final = _public(factory, alias_id)
    assert final["note"] == "fresh-after-reopen"
    assert final["version"] == opened["version"] + 1
    assert final["enabled"] is True


def test_batch_toggle_also_bumps_public_version(client, engine_and_sessionmaker) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    model = _model(client, "cascade-batch")
    alias_id = model["direct_public_model_id"]
    initial = _public(factory, alias_id)

    off = client.patch(
        "/api/v1/upstream-models/batch", json={"ids": [model["id"]], "action": "disable"}
    )
    assert off.status_code == 200, off.text
    assert off.json()["changed"] == [model["id"]]
    closed = _public(factory, alias_id)
    assert closed["enabled"] is False and closed["disabled_by_upstream"] is True
    assert closed["version"] == initial["version"] + 1
    _stale_patch(client, alias_id, initial["version"], enabled=True)
    assert _public(factory, alias_id) == closed

    on = client.patch(
        "/api/v1/upstream-models/batch", json={"ids": [model["id"]], "action": "enable"}
    )
    assert on.status_code == 200, on.text
    opened = _public(factory, alias_id)
    assert opened["enabled"] is True and opened["disabled_by_upstream"] is False
    assert opened["version"] == closed["version"] + 1
    _stale_patch(client, alias_id, closed["version"], enabled=False)
    still = _public(factory, alias_id)
    assert still == opened
    assert "upstream-example/cascade-batch" in _rendered_names(factory)


def test_manual_close_is_not_synced_or_bumped_by_upstream_toggle(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    model = _model(client, "manual-closed")
    alias_id = model["direct_public_model_id"]
    initial = _public(factory, alias_id)

    # 操作员自己关闭：清掉连带标记，并且自身写推进一次 version。
    manual = client.patch(
        f"/api/v1/public-models/{alias_id}",
        json={"version": initial["version"], "enabled": False},
    )
    assert manual.status_code == 200, manual.text
    hidden = _public(factory, alias_id)
    assert hidden["enabled"] is False and hidden["disabled_by_upstream"] is False
    assert hidden["source"] == model["id"]  # 仍是受管直连，公开状态为 internal
    assert hidden["version"] == initial["version"] + 1
    _stale_patch(client, alias_id, initial["version"], enabled=True)
    assert _public(factory, alias_id) == hidden

    # 上游关闭再启用：不重新打开手动关闭的公开模型，也不做无变化的版本推进。
    for enabled in (False, True):
        response = client.patch(f"/api/v1/upstream-models/{model['id']}", json={"enabled": enabled})
        assert response.status_code == 200, response.text
        current = _public(factory, alias_id)
        assert current == hidden
        assert current["version"] == manual.json()["version"]
    assert "upstream-example/manual-closed" not in _rendered_names(factory)

    # 因为上游往返没有 bump，当前版本（manual 的版本）仍可直接保存；旧版本仍 409。
    fresh = client.patch(
        f"/api/v1/public-models/{alias_id}",
        json={"version": hidden["version"], "note": "manual-close-note"},
    )
    assert fresh.status_code == 200, fresh.text
    after = _public(factory, alias_id)
    assert after["enabled"] is False and after["disabled_by_upstream"] is False
    assert after["version"] == hidden["version"] + 1


def test_customized_alias_is_not_cascaded_or_bumped_by_upstream_toggle(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    first = _model(client, "custom-source")
    second = _model(client, "custom-other")
    alias_id = first["direct_public_model_id"]
    before = _public(factory, alias_id)

    # 手动改成两成员组合：不再是受管直连别名（ownership detach）。
    changed = client.patch(
        f"/api/v1/public-models/{alias_id}",
        json={
            "version": before["version"],
            "targets": [
                {"upstream_model_id": first["id"], "priority": 0},
                {"upstream_model_id": second["id"], "priority": 1},
            ],
        },
    )
    assert changed.status_code == 200, changed.text
    custom = _public(factory, alias_id)
    assert custom["source"] is None
    assert custom["enabled"] is True
    assert len(custom["targets"]) == 2
    assert custom["version"] == before["version"] + 1

    for enabled in (False, True):
        response = client.patch(f"/api/v1/upstream-models/{first['id']}", json={"enabled": enabled})
        assert response.status_code == 200, response.text
        assert _public(factory, alias_id) == custom
    assert "upstream-example/custom-source" in _rendered_names(factory)
