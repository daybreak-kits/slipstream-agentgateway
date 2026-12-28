"""Round6 残留整改：上游/模型管理审计 actor 归责（R23 相邻，D14）。

两个不同的内置管理员分别通过 HTTP 执行上游 create / patch / transforms /
discover-models / import-models / batch enable/disable/delete / 单删，以及
上游模型与公开模型的 create / 成员替换 / delete / batch delete；每条审计的
actor 必须是各自的 username（不是 admin_id、不是空串）。服务层所有相关
actor 为必填非空关键字，空/纯空白在任何写入、审计或网络探测前拒绝。
"""

from __future__ import annotations

import inspect
import json

import pytest
from sqlalchemy import func, select
from tests.conftest import _app_client, make_admin, new_session_token, seed_channel

from l01_core.crypto import SecretBox
from l01_core.timeutil import now_ms
from l04_repo.orm import (
    AuditLogORM,
    AvailabilityRuleORM,
    ModelTargetORM,
    PublicModelORM,
    UpstreamModelORM,
    UpstreamORM,
    UserORM,
)
from l04_repo.repository import PUBLIC_MODEL_REPO, UPSTREAM_MODEL_REPO
from l05_service import crud, model_batch, models_dev, upstream_ops
from l06_api.deps import SESSION_COOKIE

SECRET_KEY = "test-secret"


def _admin_client(factory, username: str):
    user_id = make_admin(factory, username=username, role="admin")
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return client, user_id


def _audit_rows(
    factory, *, action: str, entity_type: str, entity_id: str | None = None
) -> list[AuditLogORM]:
    with factory() as session:
        statement = (
            select(AuditLogORM)
            .where(AuditLogORM.action == action, AuditLogORM.entity_type == entity_type)
            .order_by(AuditLogORM.created_at_ms, AuditLogORM.id)
        )
        if entity_id is not None:
            statement = statement.where(AuditLogORM.entity_id == entity_id)
        return list(session.scalars(statement).all())


def _one_audit(
    factory,
    *,
    action: str,
    entity_type: str,
    entity_id: str,
    actor: str,
) -> AuditLogORM:
    rows = _audit_rows(factory, action=action, entity_type=entity_type, entity_id=entity_id)
    assert len(rows) == 1, [(r.action, r.entity_type, r.entity_id, r.actor) for r in rows]
    row = rows[0]
    assert row.actor == actor
    assert row.detail_json == "{}"
    return row


def _upstream_payload(name: str, api_key: str) -> dict:
    return {
        "name": name,
        "base_url": f"https://{name}.example/v1",
        "api_style": "openai_chat",
        "api_key": api_key,
    }


def _create_upstream(client, name: str, api_key: str) -> dict:
    response = client.post("/api/v1/upstreams", json=_upstream_payload(name, api_key))
    assert response.status_code == 201, response.text
    return response.json()


def _create_public(client, name: str, targets: list[dict] | None = None) -> dict:
    response = client.post("/api/v1/public-models", json={"name": name, "targets": targets or []})
    assert response.status_code == 201, response.text
    return response.json()


def _create_model(client, name: str, upstream_id: str = "ups_test") -> dict:
    response = client.post(
        "/api/v1/upstream-models",
        json={"upstream_id": upstream_id, "name": name, "model_type": "chat"},
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_upstream_admin_actions_record_principal_username_for_two_admins(
    client, engine_and_sessionmaker, monkeypatch
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    fetch_calls: list[str] = []

    def fake_fetch_models(*, base_url, api_style, api_key, timeout_s=8.0):
        fetch_calls.append(api_key)
        return 200, ["catalog-model"], 1

    monkeypatch.setattr(upstream_ops, "fetch_models", fake_fetch_models)
    clients: list = []
    try:
        for slug in ("audit-admin-a", "audit-admin-b"):
            actor = f"{slug}-user"
            admin, user_id = _admin_client(factory, actor)
            clients.append(admin)
            assert user_id != actor

            # create
            primary = _create_upstream(admin, f"{slug}-primary", f"sk-{slug}-0001")
            pid = primary["id"]
            _one_audit(factory, action="create", entity_type="upstream", entity_id=pid, actor=actor)

            # patch
            patched = admin.patch(f"/api/v1/upstreams/{pid}", json={"alias": f"{slug}-alias"})
            assert patched.status_code == 200, patched.text
            assert patched.json()["alias"] == f"{slug}-alias"
            _one_audit(factory, action="update", entity_type="upstream", entity_id=pid, actor=actor)

            # transforms
            saved = admin.put(
                f"/api/v1/upstreams/{pid}/transforms",
                json={"request_headers": [{"op": "update", "name": "x-audit", "value": slug}]},
            )
            assert saved.status_code == 200, saved.text
            _one_audit(
                factory, action="set_transforms", entity_type="upstream", entity_id=pid, actor=actor
            )

            # discover-models（对应 upstream_ops.probe(kind="discover")）
            discovered = admin.post(f"/api/v1/upstreams/{pid}/discover-models")
            assert discovered.status_code == 200, discovered.text
            assert discovered.json()["status"] == "ok"
            probe_audit = _audit_rows(
                factory, action="probe_discover", entity_type="upstream", entity_id=pid
            )
            assert len(probe_audit) == 1 and probe_audit[0].actor == actor
            assert json.loads(probe_audit[0].detail_json) == {"status": "ok", "model_count": 1}
            assert len(fetch_calls) == (1 if slug.endswith("-a") else 2)

            # import-models（创建缺失模型并记 import_models 审计）
            imported = admin.post(
                f"/api/v1/upstreams/{pid}/import-models",
                json={"names": [f"{slug}-imported"], "model_type": "chat"},
            )
            assert imported.status_code == 200, imported.text
            assert f"{slug}-imported" in imported.json()["created"]
            imp = _audit_rows(
                factory, action="import_models", entity_type="upstream", entity_id=pid
            )
            assert len(imp) == 1 and imp[0].actor == actor
            detail = json.loads(imp[0].detail_json)
            assert detail == {"created": 1, "skipped": 0, "adopted_models": 0, "adopted_keys": 0}

            # batch disable / enable
            disabled = admin.patch(
                "/api/v1/upstreams/batch", json={"ids": [pid], "action": "disable"}
            )
            assert disabled.status_code == 200 and disabled.json()["changed"] == [pid]
            _one_audit(
                factory, action="disable", entity_type="upstream", entity_id=pid, actor=actor
            )
            enabled = admin.patch(
                "/api/v1/upstreams/batch", json={"ids": [pid], "action": "enable"}
            )
            assert enabled.status_code == 200 and enabled.json()["changed"] == [pid]
            _one_audit(factory, action="enable", entity_type="upstream", entity_id=pid, actor=actor)

            # 单删
            single = _create_upstream(admin, f"{slug}-single-del", f"sk-{slug}-single")
            deleted = admin.delete(f"/api/v1/upstreams/{single['id']}")
            assert deleted.status_code == 200, deleted.text
            _one_audit(
                factory,
                action="delete",
                entity_type="upstream",
                entity_id=single["id"],
                actor=actor,
            )
            # 批量删（内部 delete_upstream 同样带 actor）
            batch_del = _create_upstream(admin, f"{slug}-batch-del", f"sk-{slug}-batch")
            batch_deleted = admin.patch(
                "/api/v1/upstreams/batch", json={"ids": [batch_del["id"]], "action": "delete"}
            )
            assert batch_deleted.status_code == 200, batch_deleted.text
            assert batch_deleted.json()["changed"] == [batch_del["id"]]
            _one_audit(
                factory,
                action="delete",
                entity_type="upstream",
                entity_id=batch_del["id"],
                actor=actor,
            )
    finally:
        for admin in clients:
            admin.close()


def test_model_and_public_admin_actions_record_principal_username(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    clients: list = []
    try:
        for slug in ("model-admin-a", "model-admin-b"):
            actor = f"{slug}-user"
            admin, _user_id = _admin_client(factory, actor)
            clients.append(admin)

            model = _create_model(admin, f"{slug}-model")
            model_id = model["id"]
            _one_audit(
                factory,
                action="create",
                entity_type="upstream_model",
                entity_id=model_id,
                actor=actor,
            )

            # clear binding 的审计 actor 也取 username
            cleared = admin.delete(f"/api/v1/upstream-models/{model_id}/modelsdev-binding")
            assert cleared.status_code == 200, cleared.text
            unbind = _audit_rows(
                factory,
                action="unbind_modelsdev",
                entity_type="upstream_model",
                entity_id=model_id,
            )
            assert len(unbind) == 1 and unbind[0].actor == actor
            assert json.loads(unbind[0].detail_json) == {"model": "", "provider": ""}

            public = _create_public(
                admin,
                f"{slug}-public",
                [{"upstream_model_id": model_id, "priority": 1}],
            )
            public_id = public["id"]
            _one_audit(
                factory,
                action="create",
                entity_type="public_model",
                entity_id=public_id,
                actor=actor,
            )
            replace_rows = _audit_rows(
                factory,
                action="replace_targets",
                entity_type="public_model",
                entity_id=public_id,
            )
            assert len(replace_rows) == 1 and replace_rows[0].actor == actor
            assert replace_rows[0].detail_json == "{}"

            patched = admin.patch(
                f"/api/v1/public-models/{public_id}",
                json={
                    "version": public["version"],
                    "note": f"{slug}-note",
                    "targets": [{"upstream_model_id": model_id, "priority": 1}],
                },
            )
            assert patched.status_code == 200, patched.text
            replace_rows = _audit_rows(
                factory,
                action="replace_targets",
                entity_type="public_model",
                entity_id=public_id,
            )
            assert len(replace_rows) == 2
            assert [row.actor for row in replace_rows] == [actor, actor]
            assert all(row.detail_json == "{}" for row in replace_rows)

            # 单删公开模型
            removed_public = admin.delete(f"/api/v1/public-models/{public_id}")
            assert removed_public.status_code == 204, removed_public.text
            _one_audit(
                factory,
                action="delete",
                entity_type="public_model",
                entity_id=public_id,
                actor=actor,
            )

            # 批量删公开模型（model_batch -> crud.delete_public_model）
            batch_public = _create_public(admin, f"{slug}-batch-public")
            batch_pub_deleted = admin.patch(
                "/api/v1/public-models/batch",
                json={"ids": [batch_public["id"]], "action": "delete"},
            )
            assert batch_pub_deleted.status_code == 200, batch_pub_deleted.text
            _one_audit(
                factory,
                action="delete",
                entity_type="public_model",
                entity_id=batch_public["id"],
                actor=actor,
            )

            # 单删上游模型
            removed_model = admin.delete(f"/api/v1/upstream-models/{model_id}")
            assert removed_model.status_code == 204, removed_model.text
            _one_audit(
                factory,
                action="delete",
                entity_type="upstream_model",
                entity_id=model_id,
                actor=actor,
            )

            # 批量删上游模型（model_batch -> crud.delete_upstream_model）
            batch_model = _create_model(admin, f"{slug}-batch-model")
            batch_model_deleted = admin.patch(
                "/api/v1/upstream-models/batch",
                json={"ids": [batch_model["id"]], "action": "delete"},
            )
            assert batch_model_deleted.status_code == 200, batch_model_deleted.text
            _one_audit(
                factory,
                action="delete",
                entity_type="upstream_model",
                entity_id=batch_model["id"],
                actor=actor,
            )
    finally:
        for admin in clients:
            admin.close()


def test_failed_admin_requests_add_no_audit_or_side_effects(
    client, engine_and_sessionmaker, monkeypatch
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    fetch_calls: list[str] = []

    def fake_fetch_models(*, base_url, api_style, api_key, timeout_s=8.0):
        fetch_calls.append(api_key)
        return 200, ["catalog-model"], 1

    monkeypatch.setattr(upstream_ops, "fetch_models", fake_fetch_models)
    admin, _user_id = _admin_client(factory, "audit-failure-admin")
    try:
        with factory() as session:
            audits_before = int(session.scalar(select(func.count()).select_from(AuditLogORM)) or 0)
            up = session.get(UpstreamORM, "ups_test")
            assert up is not None
            upstream_state = (up.alias, up.enabled, up.version, up.transforms_json, up.keys_json)
            model_count = int(
                session.scalar(select(func.count()).select_from(UpstreamModelORM)) or 0
            )
            public_count = int(
                session.scalar(select(func.count()).select_from(PublicModelORM)) or 0
            )

        failed = [
            admin.post(
                "/api/v1/upstreams",
                json=_upstream_payload("upstream-example", "sk-duplicate-name"),
            ),
            admin.patch("/api/v1/upstreams/ups_test", json={"version": 999, "alias": "stale"}),
            admin.patch("/api/v1/upstreams/ups_missing", json={"alias": "missing"}),
            admin.post(
                "/api/v1/upstreams/ups_test/discover-models", json={"api_style": "not-a-style"}
            ),
            admin.post(
                "/api/v1/upstreams/ups_test/import-models",
                json={"names": ["bad-type-model"], "model_type": "not-a-type"},
            ),
            admin.delete("/api/v1/upstreams/ups_test"),
            admin.patch("/api/v1/upstreams/batch", json={"ids": ["ups_test"], "action": "delete"}),
            admin.patch("/api/v1/upstreams/ups_test", json={"version": 999, "note": "stale"}),
        ]
        assert failed[0].status_code in (409, 422), failed[0].text
        assert failed[1].status_code == 409, failed[1].text
        assert failed[2].status_code == 404, failed[2].text
        assert failed[3].status_code == 422, failed[3].text
        assert failed[4].status_code == 422, failed[4].text
        assert failed[5].status_code == 409, failed[5].text
        assert failed[6].status_code == 409, failed[6].text
        assert failed[7].status_code == 409, failed[7].text
        assert fetch_calls == []
        with factory() as session:
            assert (
                int(session.scalar(select(func.count()).select_from(AuditLogORM)) or 0)
                == audits_before
            )
            up = session.get(UpstreamORM, "ups_test")
            assert up is not None
            assert (
                up.alias,
                up.enabled,
                up.version,
                up.transforms_json,
                up.keys_json,
            ) == upstream_state
            assert (
                int(session.scalar(select(func.count()).select_from(UpstreamModelORM)) or 0)
                == model_count
            )
            assert (
                int(session.scalar(select(func.count()).select_from(PublicModelORM)) or 0)
                == public_count
            )
    finally:
        admin.close()


def test_probe_kind_test_with_explicit_actor_records_actor(
    engine_and_sessionmaker, monkeypatch
) -> None:
    """test-connection 旧 HTTP 路由已在 W10 删除；服务 probe(kind="test") 仍可用，
    显式 actor 同样必须落到 probe_test 审计。"""
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    fetch_calls: list[str] = []

    def fake_fetch_models(*, base_url, api_style, api_key, timeout_s=8.0):
        fetch_calls.append(api_key)
        return 200, ["m1"], 1

    monkeypatch.setattr(upstream_ops, "fetch_models", fake_fetch_models)
    with factory() as session:
        upstream = session.get(UpstreamORM, "ups_test")
        assert upstream is not None
        for actor in ("probe-admin-a", "probe-admin-b"):
            result = upstream_ops.probe(
                session,
                upstream,
                kind="test",
                key_id=None,
                secret_box=SecretBox(SECRET_KEY),
                actor=actor,
            )
            assert result["kind"] == "test" and result["status"] == "ok"
            session.flush()
        session.commit()
    rows = _audit_rows(factory, action="probe_test", entity_type="upstream", entity_id="ups_test")
    assert [row.actor for row in rows] == ["probe-admin-a", "probe-admin-b"]
    assert all(json.loads(row.detail_json) == {"status": "ok", "model_count": 1} for row in rows)
    assert len(fetch_calls) == 2


ACTOR_REQUIRED_FUNCTIONS = (
    crud.create_upstream,
    crud.update_upstream,
    crud.set_upstream_transforms,
    crud.create_upstream_model,
    crud.create_public_model,
    crud.replace_public_model_targets,
    crud.delete_upstream_model,
    crud.delete_public_model,
    upstream_ops.probe,
    upstream_ops.import_models,
    upstream_ops.delete_upstream,
    upstream_ops.batch_upstreams,
    model_batch.apply_model_batch,
    models_dev.adopt_all,
    crud.create_user,
    crud.create_availability_rule,
)


@pytest.mark.parametrize("function", ACTOR_REQUIRED_FUNCTIONS, ids=lambda f: f.__name__)
def test_admin_audit_functions_require_keyword_only_actor(function) -> None:
    signature = inspect.signature(function)
    actor = signature.parameters.get("actor")
    assert actor is not None
    assert actor.kind is inspect.Parameter.KEYWORD_ONLY
    assert actor.default is inspect.Parameter.empty


def _snapshot(factory) -> dict:
    with factory() as session:
        up = session.get(UpstreamORM, "ups_test")
        assert up is not None
        return {
            "counts": {
                model.__name__: int(session.scalar(select(func.count()).select_from(model)) or 0)
                for model in (
                    AuditLogORM,
                    UpstreamORM,
                    UpstreamModelORM,
                    PublicModelORM,
                    ModelTargetORM,
                )
            },
            "upstream": (
                up.alias,
                up.enabled,
                up.version,
                up.transforms_json,
                up.keys_json,
            ),
        }


def test_audit_actor_services_reject_blank_before_any_write_or_fetch(
    engine_and_sessionmaker, monkeypatch
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    with factory() as session:
        session.add(
            UpstreamORM(
                id="ups_guard",
                name="guard-upstream",
                base_url="https://guard.example/v1",
                api_style="openai_chat",
                keys_json="[]",
                created_at_ms=now_ms(),
            )
        )
        session.add(
            UpstreamModelORM(
                id="umdl_guard",
                upstream_id="ups_test",
                name="guard-model",
                model_type="chat",
                created_at_ms=now_ms(),
            )
        )
        session.add(PublicModelORM(id="pmdl_guard", name="guard-public", created_at_ms=now_ms()))
        session.commit()
    box = SecretBox(SECRET_KEY)
    fetch_calls: list[str] = []
    detect_calls: list[str] = []

    def fake_fetch_models(*, base_url, api_style, api_key, timeout_s=8.0):
        fetch_calls.append(api_key)
        return 200, ["m1"], 1

    def fake_detect(*, base_url, api_key):
        detect_calls.append(api_key)
        return {"protocol": "openai_chat", "steps": [], "message": ""}

    def fake_adopt_fetch():
        fetch_calls.append("adopt-all")
        return {}

    monkeypatch.setattr(upstream_ops, "fetch_models", fake_fetch_models)
    monkeypatch.setattr(upstream_ops, "detect_api_style", fake_detect)
    before = _snapshot(factory)

    with factory() as session:
        upstream = session.get(UpstreamORM, "ups_test")
        assert upstream is not None
        calls = [
            (
                "crud.create_upstream",
                lambda: crud.create_upstream(
                    session,
                    base_url="https://guard-create.example/v1",
                    api_style="openai_chat",
                    api_key="sk-guard-create",
                    secret_box=box,
                    actor="",
                ),
            ),
            (
                "crud.update_upstream",
                lambda: crud.update_upstream(
                    session, "ups_test", fields={"alias": "guarded"}, secret_box=box, actor="   "
                ),
            ),
            (
                "crud.set_upstream_transforms",
                lambda: crud.set_upstream_transforms(
                    session, "ups_test", transforms=None, actor=""
                ),
            ),
            (
                "crud.create_upstream_model",
                lambda: crud.create_upstream_model(
                    session,
                    upstream_id="ups_test",
                    name="guard-new-model",
                    model_type="chat",
                    actor="",
                ),
            ),
            (
                "crud.create_public_model",
                lambda: crud.create_public_model(session, name="guard-new-public", actor=" "),
            ),
            (
                "crud.replace_public_model_targets",
                lambda: crud.replace_public_model_targets(
                    session,
                    "pmdl_guard",
                    [{"upstream_model_id": "umdl_test", "priority": 1}],
                    actor="",
                ),
            ),
            (
                "crud.delete_upstream_model",
                lambda: crud.delete_upstream_model(session, "umdl_guard", actor=""),
            ),
            (
                "crud.delete_public_model",
                lambda: crud.delete_public_model(session, "pmdl_guard", actor="   "),
            ),
            (
                "upstream_ops.probe(discover)",
                lambda: upstream_ops.probe(
                    session,
                    upstream,
                    kind="discover",
                    key_id=None,
                    secret_box=box,
                    actor="",
                ),
            ),
            (
                "upstream_ops.probe(test)",
                lambda: upstream_ops.probe(
                    session,
                    upstream,
                    kind="test",
                    key_id=None,
                    secret_box=box,
                    actor=" ",
                ),
            ),
            (
                "upstream_ops.probe(auto)",
                lambda: upstream_ops.probe(
                    session,
                    upstream,
                    kind="discover",
                    key_id=None,
                    secret_box=box,
                    actor="",
                    api_style_override="auto",
                ),
            ),
            (
                "upstream_ops.import_models",
                lambda: upstream_ops.import_models(
                    session,
                    upstream,
                    names=["guarded-import"],
                    model_type="chat",
                    actor="   ",
                ),
            ),
            (
                "upstream_ops.delete_upstream",
                lambda: upstream_ops.delete_upstream(session, "ups_guard", actor=""),
            ),
            (
                "upstream_ops.batch_upstreams(disable)",
                lambda: upstream_ops.batch_upstreams(
                    session, ids=["ups_test"], action="disable", actor=""
                ),
            ),
            (
                "upstream_ops.batch_upstreams(delete)",
                lambda: upstream_ops.batch_upstreams(
                    session, ids=["ups_guard"], action="delete", actor="  "
                ),
            ),
            (
                "model_batch.apply_model_batch(delete)",
                lambda: model_batch.apply_model_batch(
                    session,
                    UPSTREAM_MODEL_REPO,
                    kind="上游模型",
                    ids=["umdl_guard"],
                    action="delete",
                    actor="",
                ),
            ),
            (
                "model_batch.apply_model_batch(disable)",
                lambda: model_batch.apply_model_batch(
                    session,
                    UPSTREAM_MODEL_REPO,
                    kind="上游模型",
                    ids=["umdl_test"],
                    action="disable",
                    actor="   ",
                ),
            ),
            (
                "model_batch.apply_model_batch(public delete)",
                lambda: model_batch.apply_model_batch(
                    session,
                    PUBLIC_MODEL_REPO,
                    kind="公开模型",
                    ids=["pmdl_guard"],
                    action="delete",
                    actor="",
                ),
            ),
            (
                "models_dev.adopt_all",
                lambda: models_dev.adopt_all(session, fetch=fake_adopt_fetch, actor=""),
            ),
        ]
        for name, call in calls:
            session.rollback()
            upstream = session.get(UpstreamORM, "ups_test")
            assert upstream is not None
            with pytest.raises(ValueError):
                call()
            session.rollback()
            assert _snapshot(factory) == before, name
        assert fetch_calls == []
        assert detect_calls == []


def test_user_and_availability_actor_required_before_writes(engine_and_sessionmaker) -> None:
    """ADR-104：用户与可用性规则是最后两个默认 actor 写审计入口；空白先在入口拒绝。"""
    _, factory = engine_and_sessionmaker
    with factory() as session:
        session.add(
            UpstreamORM(
                id="ups_actor_rule",
                name="actor-rule-upstream",
                base_url="https://actor-rule.example/v1",
                api_style="openai_chat",
                keys_json="[]",
                created_at_ms=now_ms(),
            )
        )
        session.commit()

    def counts() -> tuple[int, int, int]:
        with factory() as session:
            return tuple(
                int(session.scalar(select(func.count()).select_from(model)) or 0)
                for model in (UserORM, AvailabilityRuleORM, AuditLogORM)
            )

    before = counts()
    for blank in ("", "   ", "\t\n"):
        with factory() as session:
            with pytest.raises(ValueError, match="创建用户"):
                crud.create_user(
                    session,
                    name="缺署名人",
                    username="missing-actor",
                    password_hash="hash",
                    actor=blank,
                )
            session.rollback()
            with pytest.raises(ValueError, match="创建可用性规则"):
                crud.create_availability_rule(
                    session,
                    kind="ban",
                    scope="upstream",
                    scope_id="ups_actor_rule",
                    actor=blank,
                )
            session.rollback()
    assert counts() == before

    with factory() as session:
        user = crud.create_user(
            session,
            name="有署名人",
            username="explicit-actor",
            password_hash="hash",
            actor="pytest-admin",
        )
        session.flush()
        rule = crud.create_availability_rule(
            session,
            kind="ban",
            scope="upstream",
            scope_id="ups_actor_rule",
            actor="pytest-admin",
        )
        session.commit()
    with factory() as session:
        user_row = _audit_rows(factory, action="create", entity_type="user", entity_id=user.id)
        rule_row = _audit_rows(
            factory, action="create", entity_type="availability_rule", entity_id=rule.id
        )
    assert [row.actor for row in user_row] == ["pytest-admin"]
    assert [row.actor for row in rule_row] == ["pytest-admin"]
