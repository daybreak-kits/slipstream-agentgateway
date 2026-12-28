"""审计第 2 波 R05/R06：模型成本写入与公开模型创建成员的权限对称。

R05：models.dev 兑入/绑定、导入模型自动兑入可能写进价（只填空），除既有写权限外
必须持有 billing:cost；只有写权限的合成角色 403 且不落库/不写审计/不下发；双权
角色与内置 admin 才能填。R06：POST /api/v1/public-models 携带非空 targets 时
与 PATCH 一样另需 model_targets:write；无 targets 仍只需 public_models:write。
"""

from __future__ import annotations

import json
import uuid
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
from l04_repo.orm import (
    AuditLogORM,
    ConfigRevisionORM,
    PublicModelORM,
    UpstreamModelORM,
)
from l05_service import models_dev
from l06_api.deps import SESSION_COOKIE

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "models_dev_api.json"
FIXTURE_PAYLOAD = json.loads(FIXTURE.read_text(encoding="utf-8"))
COST_INPUT = 600_000  # exact zhipuai quote used by explicit binding
COST_OUTPUT = 2_200_000  # 2.2/1M
MARKET_COST_INPUT = 436_987  # unbound median of zhipuai 0.6 + aihubmix 0.273974
MARKET_COST_OUTPUT = 1_647_948  # unbound median of zhipuai 2.2 + aihubmix 1.095896
MANUAL_INPUT = 9_990_000  # 9.99/1M


@pytest.fixture(autouse=True)
def _offline_fetch(monkeypatch):
    monkeypatch.setattr(models_dev, "fetch_snapshot", lambda *a, **k: FIXTURE_PAYLOAD)


def _clear_snapshot() -> None:
    path = models_dev.snapshot_path()
    path.unlink(missing_ok=True)


def _store_snapshot_only(factory) -> None:
    """Write the stored snapshot file without running adopt over existing rows."""
    with factory() as session:
        models_dev.refresh_snapshot(session, FIXTURE_PAYLOAD, fetched_at_ms=now_ms())
        session.commit()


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


def _costs(factory, model_id: str) -> tuple[int | None, int | None, str, str]:
    with factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        assert row is not None
        return (
            row.cost_input_per_1m_micro,
            row.cost_output_per_1m_micro,
            row.modelsdev_provider or "",
            row.modelsdev_model or "",
        )


def _count(factory, model, *where) -> int:
    with factory() as session:
        statement = select(func.count()).select_from(model)
        if where:
            statement = statement.where(*where)
        return int(session.scalar(statement) or 0)


def _audits(factory, action: str, entity_id: str | None = None) -> list[AuditLogORM]:
    with factory() as session:
        statement = select(AuditLogORM).where(AuditLogORM.action == action)
        if entity_id is not None:
            statement = statement.where(AuditLogORM.entity_id == entity_id)
        return list(session.scalars(statement).all())


# ---------------------------------------------------------------- R05: models.dev


def test_single_adopt_requires_billing_cost_and_does_not_write(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _clear_snapshot()
    # Created before the snapshot exists: both cost columns stay NULL.
    created = _create_model(client, "glm-4.6", cost_input_per_1m=None, cost_output_per_1m=None)
    assert _costs(factory, created["id"])[:2] == (None, None)
    _store_snapshot_only(factory)
    single, single_user = _role_client(
        client, factory, name="adopt-write-only", permissions=["upstream_models:write"]
    )
    revisions_before = _count(factory, ConfigRevisionORM)
    audits_before = _count(factory, AuditLogORM, AuditLogORM.action == "adopt_modelsdev")
    url = f"/api/v1/upstream-models/{created['id']}/adopt-modelsdev"
    try:
        denied = single.post(url)
    finally:
        single.close()
    assert denied.status_code == 403, denied.text
    assert denied.json()["code"] == "FORBIDDEN"
    assert denied.json()["details"]["permission"] == "billing:cost"
    assert _costs(factory, created["id"])[:2] == (None, None)
    assert _count(factory, ConfigRevisionORM) == revisions_before
    assert _count(factory, AuditLogORM, AuditLogORM.action == "adopt_modelsdev") == audits_before
    assert _audits(factory, "adopt_modelsdev", created["id"]) == []

    both, both_user = _role_client(
        client,
        factory,
        name="adopt-both",
        permissions=["upstream_models:write", "billing:cost"],
    )
    try:
        allowed = both.post(url)
    finally:
        both.close()
    assert allowed.status_code == 200, allowed.text
    body = allowed.json()
    assert body["matched"] is True
    assert body["results"]["cost_input_per_1m_micro"] == "filled"
    assert body["results"]["cost_output_per_1m_micro"] == "filled"
    assert _costs(factory, created["id"])[:2] == (MARKET_COST_INPUT, MARKET_COST_OUTPUT)
    rows = _audits(factory, "adopt_modelsdev", created["id"])
    assert len(rows) == 1
    assert rows[0].actor == both_user
    assert rows[0].entity_type == "upstream_model"
    assert _count(factory, ConfigRevisionORM) >= revisions_before
    # 单权用户名只是说明测试用了两个独立账号，不参与响应/审计。
    assert single_user != both_user


def test_batch_adopt_requires_billing_cost_and_preserves_manual_price(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _clear_snapshot()
    blank = _create_model(client, "glm-4.6", cost_input_per_1m=None, cost_output_per_1m=None)
    # 同上游模型名唯一，用另一个可匹配 models.dev 的名字测手改进价不被覆盖。
    manual = _create_model(
        client,
        "claude-haiku-4-5",
        cost_input_per_1m="9.99",
        cost_output_per_1m=None,
    )
    assert _costs(factory, blank["id"])[:2] == (None, None)
    assert _costs(factory, manual["id"])[:2] == (MANUAL_INPUT, None)
    _store_snapshot_only(factory)
    single, _single_user = _role_client(
        client, factory, name="batch-adopt-write-only", permissions=["upstream_models:write"]
    )
    revisions_before = _count(factory, ConfigRevisionORM)
    audits_before = _count(factory, AuditLogORM, AuditLogORM.action == "adopt_modelsdev")
    try:
        denied = single.post("/api/v1/upstream-models/adopt-modelsdev")
    finally:
        single.close()
    assert denied.status_code == 403, denied.text
    assert denied.json()["details"]["permission"] == "billing:cost"
    assert _costs(factory, blank["id"])[:2] == (None, None)
    assert _costs(factory, manual["id"])[:2] == (MANUAL_INPUT, None)
    assert _count(factory, ConfigRevisionORM) == revisions_before
    assert _count(factory, AuditLogORM, AuditLogORM.action == "adopt_modelsdev") == audits_before

    both, both_user = _role_client(
        client,
        factory,
        name="batch-adopt-both",
        permissions=["upstream_models:write", "billing:cost"],
    )
    try:
        allowed = both.post("/api/v1/upstream-models/adopt-modelsdev")
    finally:
        both.close()
    assert allowed.status_code == 200, allowed.text
    assert _costs(factory, blank["id"])[:2] == (MARKET_COST_INPUT, MARKET_COST_OUTPUT)
    manual_costs = _costs(factory, manual["id"])
    assert manual_costs[0] == MANUAL_INPUT  # 手改进价不被覆盖
    assert manual_costs[1] == 5_000_000  # claude-haiku output 5/1M filled from snapshot
    audits = _audits(factory, "adopt_modelsdev", "batch")
    assert len(audits) == 1
    assert audits[0].actor == both_user
    assert "filled_models" in (audits[0].detail_json or "")
    assert _count(factory, ConfigRevisionORM) >= revisions_before


def test_bind_requires_billing_cost_and_clear_binding_stays_write_only(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _clear_snapshot()
    created = _create_model(client, "custom-bound", cost_input_per_1m=None, cost_output_per_1m=None)
    _store_snapshot_only(factory)
    url = f"/api/v1/upstream-models/{created['id']}/modelsdev-binding"
    body = {"provider": "zhipuai", "model": "glm-4.6"}
    single, single_user = _role_client(
        client, factory, name="bind-write-only", permissions=["upstream_models:write"]
    )
    revisions_before = _count(factory, ConfigRevisionORM)
    try:
        denied = single.put(url, json=body)
    finally:
        pass
    assert denied.status_code == 403, denied.text
    assert denied.json()["details"]["permission"] == "billing:cost"
    assert _costs(factory, created["id"]) == (None, None, "", "")
    assert _count(factory, ConfigRevisionORM) == revisions_before
    assert _audits(factory, "adopt_modelsdev", created["id"]) == []

    both, both_user = _role_client(
        client,
        factory,
        name="bind-both",
        permissions=["upstream_models:write", "billing:cost"],
    )
    try:
        allowed = both.put(url, json=body)
    finally:
        both.close()
    assert allowed.status_code == 200, allowed.text
    result = allowed.json()
    assert result["matched"] is True
    assert "cost_input_per_1m_micro" in result["filled"]
    assert result["results"]["cache_write_per_1m_micro"] == "skipped-manual"
    assert _costs(factory, created["id"]) == (COST_INPUT, COST_OUTPUT, "zhipuai", "glm-4.6")
    bind_audits = _audits(factory, "adopt_modelsdev", created["id"])
    assert len(bind_audits) == 1
    assert bind_audits[0].actor == both_user
    assert "zhipuai/glm-4.6" in (bind_audits[0].detail_json or "")

    # 解除绑定只清绑定列，不写成本/参数，仍只需 upstream_models:write。
    try:
        cleared = single.delete(url)
    finally:
        single.close()
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["modelsdev_provider"] == ""
    assert cleared.json()["modelsdev_model"] == ""
    assert _costs(factory, created["id"]) == (COST_INPUT, COST_OUTPUT, "", "")
    unbind = _audits(factory, "unbind_modelsdev", created["id"])
    assert len(unbind) == 1 and unbind[0].actor == single_user


def test_import_models_auto_adopt_requires_billing_cost(client, engine_and_sessionmaker) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _clear_snapshot()
    _store_snapshot_only(factory)
    single, _single_user = _role_client(
        client, factory, name="import-write-only", permissions=["upstreams:write"]
    )
    revisions_before = _count(factory, ConfigRevisionORM)
    audits_before = _count(factory, AuditLogORM, AuditLogORM.action == "import_models")
    payload = {"names": ["glm-4.6"], "model_type": "chat"}
    url = "/api/v1/upstreams/ups_test/import-models"
    try:
        denied = single.post(url, json=payload)
    finally:
        single.close()
    assert denied.status_code == 403, denied.text
    assert denied.json()["code"] == "FORBIDDEN"
    assert denied.json()["details"]["permission"] == "billing:cost"
    with factory() as session:
        assert (
            session.scalars(
                select(UpstreamModelORM).where(
                    UpstreamModelORM.upstream_id == "ups_test",
                    UpstreamModelORM.name == "glm-4.6",
                )
            ).first()
            is None
        )
    assert _count(factory, ConfigRevisionORM) == revisions_before
    assert _count(factory, AuditLogORM, AuditLogORM.action == "import_models") == audits_before

    both, _both_user = _role_client(
        client,
        factory,
        name="import-both",
        permissions=["upstreams:write", "billing:cost"],
    )
    try:
        allowed = both.post(url, json=payload)
    finally:
        both.close()
    assert allowed.status_code == 200, allowed.text
    assert "glm-4.6" in allowed.json()["created"]
    with factory() as session:
        row = session.scalars(
            select(UpstreamModelORM).where(
                UpstreamModelORM.upstream_id == "ups_test",
                UpstreamModelORM.name == "glm-4.6",
            )
        ).one()
        model_id = row.id
        assert (row.cost_input_per_1m_micro, row.cost_output_per_1m_micro) == (
            MARKET_COST_INPUT,
            MARKET_COST_OUTPUT,
        )
    imported = _audits(factory, "import_models", "ups_test")
    assert len(imported) == 1
    detail = json.loads(imported[0].detail_json or "{}")
    assert detail["created"] == 1
    assert detail["adopted_models"] >= 1
    assert _costs(factory, model_id)[:2] == (MARKET_COST_INPUT, MARKET_COST_OUTPUT)


def test_builtin_admin_still_adopts_costs(client, engine_and_sessionmaker) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _clear_snapshot()
    created = _create_model(client, "glm-4.6", cost_input_per_1m=None, cost_output_per_1m=None)
    _store_snapshot_only(factory)
    response = client.post(f"/api/v1/upstream-models/{created['id']}/adopt-modelsdev")
    assert response.status_code == 200, response.text
    assert _costs(factory, created["id"])[:2] == (MARKET_COST_INPUT, MARKET_COST_OUTPUT)


# ---------------------------------------------------------------- R06: public models


@pytest.mark.parametrize(
    ("permissions", "targets", "expected"),
    [
        (["public_models:write"], None, 201),
        (["public_models:write"], [], 201),
        (["public_models:write"], "one", 403),
        (["public_models:write", "model_targets:write"], "one", 201),
        (None, "one", 201),  # 内置 admin 全权
    ],
)
def test_create_public_model_targets_permission_matrix(
    client,
    engine_and_sessionmaker,
    permissions: list[str] | None,
    targets: object,
    expected: int,
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    name = f"pm-r06-{uuid.uuid4().hex[:8]}"
    payload: dict[str, object] = {"name": name}
    if targets == "one":
        payload["targets"] = [{"upstream_model_id": ids["upstream_model_id"], "priority": 1}]
    elif targets == []:
        payload["targets"] = []
    revisions_before = _count(factory, ConfigRevisionORM)
    audit_before = _count(factory, AuditLogORM)

    caller = client
    custom_client = None
    role_username = ""
    if permissions is not None:
        custom_client, role_username = _role_client(
            client, factory, name="pm-creator", permissions=permissions
        )
        caller = custom_client
    try:
        response = caller.post("/api/v1/public-models", json=payload)
    finally:
        if custom_client is not None:
            custom_client.close()
    assert response.status_code == expected, response.text
    with factory() as session:
        row = session.scalars(select(PublicModelORM).where(PublicModelORM.name == name)).first()
    if expected == 403:
        assert response.json()["code"] == "FORBIDDEN"
        assert response.json()["details"]["permission"] == "model_targets:write"
        assert row is None, "403 must not insert the public model"
        assert _count(factory, ConfigRevisionORM) == revisions_before
        assert _count(factory, AuditLogORM) == audit_before
        return
    assert row is not None
    body = response.json()
    assert body["name"] == name
    assert body["id"] == row.id
    expected_targets = 1 if targets == "one" else 0
    assert len(body["targets"]) == expected_targets
    actions = {item.action for item in _audits_for_entity(factory, row.id, "public_model")}
    assert "create" in actions
    if expected_targets:
        assert "replace_targets" in actions
    else:
        assert "replace_targets" not in actions
    assert _count(factory, ConfigRevisionORM) >= revisions_before
    if permissions is not None:
        assert custom_client is not None
        # 成功创建后的审计 actor 仍为操作这行的账号（响应/审计形状不改）。
        creators = [
            a for a in _audits_for_entity(factory, row.id, "public_model") if a.action == "create"
        ]
        assert creators and creators[0].actor
        # role_username 只是避免未使用变量；确保双权与单权都是真实合成账号。
        assert role_username


def _audits_for_entity(factory, entity_id: str, entity_type: str) -> list[AuditLogORM]:
    with factory() as session:
        return list(
            session.scalars(
                select(AuditLogORM).where(
                    AuditLogORM.entity_id == entity_id,
                    AuditLogORM.entity_type == entity_type,
                )
            ).all()
        )


def test_public_model_patch_and_create_permissions_are_symmetric(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    creator, _username = _role_client(
        client, factory, name="pm-patch-write-only", permissions=["public_models:write"]
    )
    try:
        basic = creator.post("/api/v1/public-models", json={"name": "pm-symmetry-basic"})
        assert basic.status_code == 201, basic.text
        public_id = basic.json()["id"]
        patched_basic = creator.patch(
            f"/api/v1/public-models/{public_id}", json={"note": "basic-only"}
        )
        assert patched_basic.status_code == 200, patched_basic.text
        revisions_before = _count(factory, ConfigRevisionORM)
        denied = creator.patch(
            f"/api/v1/public-models/{public_id}",
            json={
                "note": "should-not-land",
                "targets": [{"upstream_model_id": ids["upstream_model_id"], "priority": 1}],
            },
        )
        assert denied.status_code == 403, denied.text
        assert denied.json()["details"]["permission"] == "model_targets:write"
        assert _count(factory, ConfigRevisionORM) == revisions_before
    finally:
        creator.close()
    both, _both_user = _role_client(
        client,
        factory,
        name="pm-patch-both",
        permissions=["public_models:write", "model_targets:write"],
    )
    try:
        patched = both.patch(
            f"/api/v1/public-models/{public_id}",
            json={
                "note": "now-with-member",
                "targets": [{"upstream_model_id": ids["upstream_model_id"], "priority": 1}],
            },
        )
        assert patched.status_code == 200, patched.text
        assert patched.json()["note"] == "now-with-member"
        assert len(patched.json()["targets"]) == 1
        created = both.post(
            "/api/v1/public-models",
            json={
                "name": "pm-symmetry-both",
                "targets": [{"upstream_model_id": ids["upstream_model_id"], "priority": 1}],
            },
        )
        assert created.status_code == 201, created.text
        assert len(created.json()["targets"]) == 1
    finally:
        both.close()
    with factory() as session:
        row = session.get(PublicModelORM, public_id)
        assert row is not None and row.note == "now-with-member"
