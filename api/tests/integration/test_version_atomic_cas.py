"""审计第 2 波 R20（D10）：带 version 的保存必须真正原子比较并交换。

这些用例用独立 SQLite 文件 + 两个独立连接（两个线程各自的 Session），
先让两边都加载同一旧版本，再在同一屏障后执行真实路由/服务写路径：
旧实现只比较内存旧值并做局部 +1 / 普通 ORM UPDATE，因此两边都会成功且后者覆盖前者；
修复后数据库条件 UPDATE 恰让一边成功，另一边重读最新值并返回既有 409 契约。
"""

from __future__ import annotations

import json
import threading
import time
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from tests.conftest import make_admin, new_session_token, seed_channel

from l01_core.crypto import AesGcmBox
from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import now_ms
from l03_adapters.fake import FakeAdapter
from l04_repo.base import init_db, make_engine, make_sessionmaker
from l04_repo.orm import (
    AdminRoleORM,
    ApiKeyORM,
    AuditLogORM,
    AvailabilityRuleORM,
    ConfigRevisionORM,
    PublicModelORM,
    SettingsORM,
    UpstreamModelORM,
    UpstreamORM,
    UserORM,
)
from l04_repo.repository import ensure_settings_row
from l05_service import auth, availability, client_keys, rbac, roles
from l06_api import (
    routers_apikeys,
    routers_availability,
    routers_meta,
    routers_models,
    routers_policies,
    routers_upstreams,
)
from l06_api.app import create_app
from l06_api.deps import SESSION_COOKIE, get_adapter
from l06_api.schemas import (
    ApiKeyRename,
    ApiKeyStatusPatch,
    GuardrailConfig,
    GuardrailConfigIn,
    McpConfig,
    PublicModelPatch,
    RulePatch,
    UpstreamModelPatch,
    UpstreamPatch,
    UserUpdate,
)


@pytest.fixture()
def cas_db(engine_and_sessionmaker, tmp_path):
    """独立 SQLite 文件数据库与真实连接工厂（WAL + busy_timeout 35s）。"""
    _ = engine_and_sessionmaker  # 复用 conftest 的环境/密钥/临时目录隔离
    path: Path = tmp_path / "cas.sqlite"
    engine = make_engine("sqlite:///" + path.as_posix())
    init_db(engine)
    factory = make_sessionmaker(engine)
    try:
        yield engine, factory, path
    finally:
        engine.dispose()


def _principal(factory, *, permissions=None) -> auth.Principal:
    uid = make_admin(factory, username="cas-admin-" + uuid.uuid4().hex[:8])
    with factory() as session:
        row = session.get(UserORM, uid)
        assert row is not None
        username = row.username or ""
        name = row.name
    return auth.Principal(
        admin_id=uid,
        username=username,
        name=name,
        role="admin",
        session_id="sess-cas-" + uuid.uuid4().hex[:8],
        expires_at_ms=now_ms() + 3_600_000,
        permissions=frozenset(rbac.PERMISSION_KEYS if permissions is None else permissions),
    )


def _adapter(path: Path) -> FakeAdapter:
    base = path if path.is_dir() else path.parent
    return FakeAdapter(config_dir=str(base / ("ag-" + uuid.uuid4().hex[:8])))


def _race(
    factory,
    preload,
    actions,
    *,
    timeout_ms: int = 30_000,
) -> list[tuple[str, object]]:
    """两个独立 Session 先加载同一版本，再在屏障后并发执行两个真实写操作。"""
    barrier = threading.Barrier(2)
    results: list[tuple[str, object] | None] = [None, None]

    def worker(index: int) -> None:
        try:
            with factory() as session:
                preload(session, index)
                barrier.wait(timeout=15)
                try:
                    payload = actions[index](session, index)
                except AppError as exc:
                    session.rollback()
                    results[index] = ("conflict", exc)
                except BaseException as exc:  # noqa: BLE001 - 交由断言报告
                    session.rollback()
                    results[index] = ("error", exc)
                else:
                    results[index] = ("ok", payload)
        except BaseException as exc:  # noqa: BLE001 - 屏障/预加载阶段失败
            results[index] = ("error", exc)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(2)]
    for thread in threads:
        thread.start()
    deadline = time.monotonic() + timeout_ms / 1000
    for thread in threads:
        thread.join(timeout=max(0.1, deadline - time.monotonic()))
    assert all(not thread.is_alive() for thread in threads), "并发写线程未在截止时间内结束"
    return [
        item if item is not None else ("error", AssertionError("no result")) for item in results
    ]


def _assert_one_winner(
    results: list[tuple[str, object]],
    *,
    entity: str,
    entity_id: str,
    old_version: int,
) -> int:
    kinds = sorted(kind for kind, _ in results)
    assert kinds == ["conflict", "ok"], [(kind, repr(payload)) for kind, payload in results]
    winner = next(i for i, (kind, _) in enumerate(results) if kind == "ok")
    loser = 1 - winner
    exc = results[loser][1]
    assert isinstance(exc, AppError)
    assert exc.code == ErrorCode.CONFLICT
    assert exc.message == "别人已经改过，这次没有生效"
    details = exc.details or {}
    assert details["entity"] == entity
    assert details["id"] == entity_id
    assert details["your_version"] == old_version
    assert details["latest_version"] == old_version + 1
    assert isinstance(details["updated_at_ms"], int) and details["updated_at_ms"] > 0
    return winner


# ---------------------------------------------------------------- 1) 角色


def test_role_patch_same_version_is_atomic_cas(cas_db) -> None:
    _engine, factory, _path = cas_db
    with factory() as session:
        created = roles.create_role(
            session, name="并发角色", permissions=["reports:read"], description="old"
        )
    role_id = created["id"]
    old_version = int(created["version"])
    old_updated = int(created["updated_at_ms"])
    payloads = [
        {"name": "并发角色-A", "permissions": ["reports:read"]},
        {"name": "并发角色-B", "permissions": ["logs:read"]},
    ]

    def preload(session: Session, _index: int) -> None:
        row = session.get(AdminRoleORM, role_id)
        assert row is not None and int(row.version) == old_version

    def action(session: Session, i: int):
        return roles.update_role(
            session,
            role_id,
            name=payloads[i]["name"],
            permissions=payloads[i]["permissions"],
            version=old_version,
        )

    results = _race(factory, preload, [action, action])
    winner = _assert_one_winner(
        results, entity="后台角色", entity_id=role_id, old_version=old_version
    )
    with factory() as session:
        row = session.get(AdminRoleORM, role_id)
        assert row is not None
        assert int(row.version) == old_version + 1
        assert int(row.updated_at_ms) >= old_updated
        assert row.name == payloads[winner]["name"]
        assert json.loads(row.permissions_json) == sorted(payloads[winner]["permissions"])


def test_role_without_version_keeps_last_write_compat_and_increments_atomically(cas_db) -> None:
    """浏览器不传 version 的旧调用仍可保存，但版本号不能被两次局部 +1 吞掉。"""
    _engine, factory, _path = cas_db
    with factory() as session:
        created = roles.create_role(session, name="无版本角色", permissions=["reports:read"])
    role_id = created["id"]
    old_version = int(created["version"])

    def preload(session: Session, _index: int) -> None:
        row = session.get(AdminRoleORM, role_id)
        assert row is not None and int(row.version) == old_version

    def action(session: Session, i: int):
        return roles.update_role(
            session,
            role_id,
            name=f"无版本-{i}",
            permissions=["reports:read"],
            version=None,
        )

    results = _race(factory, preload, [action, action])
    assert [kind for kind, _ in results] == ["ok", "ok"], results
    with factory() as session:
        row = session.get(AdminRoleORM, role_id)
        assert row is not None
        assert int(row.version) == old_version + 2
        assert row.name in {"无版本-0", "无版本-1"}


# ---------------------------------------------------------------- 2) 用户


def test_user_patch_same_version_is_atomic_and_keeps_a03_session_semantics(cas_db) -> None:
    _engine, factory, _path = cas_db
    principal = _principal(factory)
    target_id = make_admin(factory, username="cas-target-" + uuid.uuid4().hex[:8], role="customer")
    old_token = new_session_token(factory, target_id)
    with factory() as session:
        row = session.get(UserORM, target_id)
        assert row is not None
        old_version = int(row.version)
        old_updated = int(row.updated_at_ms)
    payloads = [
        UserUpdate(version=old_version, name="用户-A", role="reseller", status="active"),
        UserUpdate(version=old_version, name="用户-B", role="customer", status="disabled"),
    ]

    def preload(session: Session, _index: int) -> None:
        row = session.get(UserORM, target_id)
        assert row is not None and int(row.version) == old_version

    def action(session: Session, i: int):
        return routers_apikeys.update_user(
            target_id,
            payloads[i],
            session=session,
            adapter=_adapter(cas_db[2]),
            principal=principal,
        )

    results = _race(factory, preload, [action, action])
    winner = _assert_one_winner(
        results, entity="用户", entity_id=target_id, old_version=old_version
    )
    with factory() as session:
        row = session.get(UserORM, target_id)
        assert row is not None
        assert int(row.version) == old_version + 1
        assert int(row.updated_at_ms) >= old_updated
        assert row.name == payloads[winner].name
        assert row.role == payloads[winner].role
        assert row.status == payloads[winner].status
    # A03：赢家若停用，同一事务撤销了旧会话；旧 cookie 不因后续重新启用而复活。
    with factory() as session:
        token = auth.resolve_session(session, old_token)
        # 直接查会话表核对撤销事实，不依赖内部函数名字。
        from l04_repo.orm import AdminSessionORM

        sess = session.scalars(
            select(AdminSessionORM).where(AdminSessionORM.admin_id == target_id)
        ).first()
        assert sess is not None
        if payloads[winner].status == "disabled":
            assert sess.revoked_at_ms is not None
            assert token is None
        else:
            assert sess.revoked_at_ms is None
            assert token is not None
    if payloads[winner].status == "disabled":
        with factory() as session:
            row = session.get(UserORM, target_id)
            assert row is not None
            v = int(row.version)
        with factory() as session:
            updated = routers_apikeys.update_user(
                target_id,
                UserUpdate(version=v, name="用户-重新启用", status="active"),
                session=session,
                adapter=_adapter(cas_db[2]),
                principal=principal,
            )
        assert updated["status"] == "active"
        assert updated["version"] == v + 1
        with factory() as session:
            from l04_repo.orm import AdminSessionORM

            sess = session.scalars(
                select(AdminSessionORM).where(AdminSessionORM.admin_id == target_id)
            ).first()
            assert sess is not None and sess.revoked_at_ms is not None
        # 重新启用后可签发新会话，旧会话不会被复活。
        with factory() as session:
            assert auth.resolve_session(session, old_token) is None
        fresh = new_session_token(factory, target_id)
        with factory() as session:
            assert auth.resolve_session(session, fresh) is not None


# ---------------------------------------------------------------- 3) settings sections


def _seed_settings(factory, stamp: int = 1_700_000_000_000) -> int:
    with factory() as session:
        row = ensure_settings_row(session)
        row.updated_at_ms = stamp
        row.ops_version = 1
        row.policy_version = 1
        row.guardrail_version = 1
        row.mcp_version = 1
        session.commit()
        return stamp


def test_fx_section_same_ops_version_is_atomic_cas(cas_db) -> None:
    _engine, factory, _path = cas_db
    principal = _principal(factory)
    old_stamp = _seed_settings(factory)
    rates = [{"CNY": 138889}, {"CNY": 147777}]

    def preload(session: Session, _index: int) -> None:
        row = session.get(SettingsORM, 1)
        assert row is not None and int(row.ops_version) == 1

    def action(session: Session, i: int):
        return routers_meta.put_fx_settings(
            {"values": {}, "rates": rates[i], "version": 1},
            session=session,
            principal=principal,
        )

    results = _race(factory, preload, [action, action])
    winner = _assert_one_winner(results, entity="运营设置", entity_id="settings/ops", old_version=1)
    with factory() as session:
        row = session.get(SettingsORM, 1)
        assert row is not None
        assert int(row.ops_version) == 2
        assert int(row.policy_version) == 1
        assert int(row.updated_at_ms) > old_stamp
        stored = json.loads(row.fx_rates_json)
        code = next(iter(rates[winner]))
        assert stored[code]["rate_micro"] == rates[winner][code]
    payload = results[winner][1]
    assert isinstance(payload, dict)
    assert payload["versions"]["ops"] == 2
    assert payload["rates"][0]["rate_micro"] == rates[winner]["CNY"]


def test_ops_section_same_ops_version_is_atomic_cas(cas_db) -> None:
    _engine, factory, path = cas_db
    principal = _principal(factory)
    old_stamp = _seed_settings(factory)
    values = [{"audit_retention_days": 181}, {"audit_retention_days": 182}]

    def preload(session: Session, _index: int) -> None:
        row = session.get(SettingsORM, 1)
        assert row is not None and int(row.ops_version) == 1

    def action(session: Session, i: int):
        return routers_meta.put_settings(
            None,
            {"values": values[i], "version": 1},
            session=session,
            adapter=_adapter(path),
            principal=principal,
        )

    results = _race(factory, preload, [action, action])
    winner = _assert_one_winner(results, entity="运营设置", entity_id="settings/ops", old_version=1)
    with factory() as session:
        row = session.get(SettingsORM, 1)
        assert row is not None
        assert int(row.ops_version) == 2
        assert int(row.policy_version) == 1
        assert int(row.updated_at_ms) > old_stamp
        assert row.audit_retention_days == values[winner]["audit_retention_days"]
        revs = session.scalars(select(ConfigRevisionORM)).all()
        assert len(revs) == 1 and revs[0].status == "active"
    payload = results[winner][1]
    assert isinstance(payload, dict)
    assert payload["versions"]["ops"] == 2


def _policy_payload(timeout: str):
    from l06_api.schemas import PolicyConfig, PolicyConfigIn, TimeoutConfig

    return PolicyConfigIn(config=PolicyConfig(timeout=TimeoutConfig(request_timeout=timeout)))


def test_policy_section_same_version_is_atomic_cas(cas_db) -> None:
    _engine, factory, path = cas_db
    principal = _principal(factory)
    old_stamp = _seed_settings(factory)
    timeouts = ["5s", "7s"]

    def preload(session: Session, _index: int) -> None:
        row = session.get(SettingsORM, 1)
        assert row is not None and int(row.policy_version) == 1

    def action(session: Session, i: int):
        return routers_policies.update_policies(
            _policy_payload(timeouts[i]),
            session=session,
            adapter=_adapter(path),
            principal=principal,
            version=1,
        )

    results = _race(factory, preload, [action, action])
    winner = _assert_one_winner(
        results, entity="策略配置", entity_id="settings/policy", old_version=1
    )
    with factory() as session:
        row = session.get(SettingsORM, 1)
        assert row is not None
        assert int(row.policy_version) == 2
        assert int(row.ops_version) == 1
        assert int(row.guardrail_version) == 1
        assert int(row.mcp_version) == 1
        assert int(row.updated_at_ms) > old_stamp
        stored = json.loads(row.policy_json)
        assert stored["timeout"]["request_timeout"] == timeouts[winner]
        revs = session.scalars(select(ConfigRevisionORM)).all()
        assert len(revs) == 1 and revs[0].status == "active"
    payload = results[winner][1]
    assert isinstance(payload, dict)
    assert payload["version"] == 2
    assert payload["config"]["timeout"]["request_timeout"] == timeouts[winner]


def test_different_settings_sections_do_not_reject_each_other(cas_db) -> None:
    _engine, factory, _path = cas_db
    principal = _principal(factory)
    _seed_settings(factory)
    barrier = threading.Barrier(2)
    results: list[object] = [None, None]
    errors: list[BaseException] = []

    def fx_worker() -> None:
        try:
            with factory() as session:
                row = session.get(SettingsORM, 1)
                assert row is not None
                barrier.wait(timeout=15)
                results[0] = routers_meta.put_fx_settings(
                    {"values": {}, "rates": {"CNY": 138889}, "version": 1},
                    session=session,
                    principal=principal,
                )
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    def policy_worker(factory=factory, principal=principal) -> None:
        try:
            with factory() as session:
                row = session.get(SettingsORM, 1)
                assert row is not None
                barrier.wait(timeout=15)
                results[1] = routers_policies.update_policies(
                    _policy_payload("9s"),
                    session=session,
                    adapter=_adapter(cas_db[2]),
                    principal=principal,
                    version=1,
                )
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [
        threading.Thread(target=fx_worker),
        threading.Thread(target=policy_worker),
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)
    assert all(not thread.is_alive() for thread in threads)
    assert errors == [], [repr(exc) for exc in errors]
    assert all(isinstance(item, dict) for item in results)
    with factory() as session:
        row = session.get(SettingsORM, 1)
        assert row is not None
        assert int(row.ops_version) == 2
        assert int(row.policy_version) == 2
        assert json.loads(row.fx_rates_json)["CNY"]["rate_micro"] == 138889
        assert json.loads(row.policy_json)["timeout"]["request_timeout"] == "9s"


def test_fx_without_version_keeps_compat_and_increments_atomically(cas_db) -> None:
    _engine, factory, _path = cas_db
    principal = _principal(factory)
    _seed_settings(factory)
    rates = [{"CNY": 138889}, {"CNY": 147777}]

    def preload(session: Session, _index: int) -> None:
        row = session.get(SettingsORM, 1)
        assert row is not None and int(row.ops_version) == 1

    def action(session: Session, i: int):
        return routers_meta.put_fx_settings(
            {"values": {}, "rates": rates[i]}, session=session, principal=principal
        )

    results = _race(factory, preload, [action, action])
    assert [kind for kind, _ in results] == ["ok", "ok"], results
    with factory() as session:
        row = session.get(SettingsORM, 1)
        assert row is not None
        assert int(row.ops_version) == 3
        stored = json.loads(row.fx_rates_json)
        assert stored["CNY"]["rate_micro"] in {138889, 147777}


@pytest.mark.parametrize(
    ("operation", "entity", "entity_id", "column"),
    [
        ("policy_reset", "策略配置", "settings/policy", "policy_version"),
        ("guardrail_save", "护栏配置", "settings/guardrail", "guardrail_version"),
        ("guardrail_reset", "护栏配置", "settings/guardrail", "guardrail_version"),
        ("mcp_save", "MCP 配置", "settings/mcp", "mcp_version"),
    ],
)
def test_all_policy_section_write_paths_are_atomic_cas(
    cas_db, operation: str, entity: str, entity_id: str, column: str
) -> None:
    _engine, factory, path = cas_db
    principal = _principal(factory)
    _seed_settings(factory)

    def preload(session: Session, _index: int) -> None:
        row = session.get(SettingsORM, 1)
        assert row is not None and int(getattr(row, column)) == 1

    def action(session: Session, _i: int):
        adapter = _adapter(path)
        if operation == "policy_reset":
            return routers_policies.reset_policies(
                session=session, adapter=adapter, principal=principal, version=1
            )
        if operation == "guardrail_save":
            return routers_policies.update_guardrails(
                GuardrailConfigIn(config=GuardrailConfig()),
                session=session,
                adapter=adapter,
                principal=principal,
                version=1,
            )
        if operation == "guardrail_reset":
            return routers_policies.reset_guardrails(
                session=session, adapter=adapter, principal=principal, version=1
            )
        return routers_policies.replace_mcp_servers(
            McpConfig(),
            session=session,
            adapter=adapter,
            principal=principal,
            version=1,
        )

    results = _race(factory, preload, [action, action])
    _assert_one_winner(results, entity=entity, entity_id=entity_id, old_version=1)
    with factory() as session:
        row = session.get(SettingsORM, 1)
        assert row is not None
        assert int(getattr(row, column)) == 2
        for other in ("ops_version", "policy_version", "guardrail_version", "mcp_version"):
            if other != column:
                assert int(getattr(row, other)) == 1


# ---------------------------------------------------------------- 4) API key rename / status


def _seed_key(factory, *, name: str = "cas-key") -> tuple[str, str]:
    owner = make_admin(factory, username="key-owner-" + uuid.uuid4().hex[:8], role="customer")
    with factory() as session:
        issued = client_keys.issue_client_key(
            session, user_id=owner, box=AesGcmBox("test-secret"), name=name
        )
        session.commit()
        return issued.key_id, owner


def test_api_key_rename_same_version_is_atomic_cas(cas_db) -> None:
    _engine, factory, _path = cas_db
    principal = _principal(factory)
    key_id, _owner = _seed_key(factory)
    with factory() as session:
        row = session.get(ApiKeyORM, key_id)
        assert row is not None
        old_version = int(row.version)
    names = ["改名-A", "改名-B"]

    def preload(session: Session, _index: int) -> None:
        row = session.get(ApiKeyORM, key_id)
        assert row is not None and int(row.version) == old_version

    def action(session: Session, i: int):
        return routers_apikeys.rename_key(
            key_id,
            ApiKeyRename(version=old_version, name=names[i]),
            session=session,
            principal=principal,
        )

    results = _race(factory, preload, [action, action])
    winner = _assert_one_winner(
        results, entity="连接密钥", entity_id=key_id, old_version=old_version
    )
    with factory() as session:
        row = session.get(ApiKeyORM, key_id)
        assert row is not None
        assert int(row.version) == old_version + 1
        assert row.name == names[winner]
        audits = session.scalars(
            select(AuditLogORM).where(
                AuditLogORM.entity_type == "api_key",
                AuditLogORM.entity_id == key_id,
                AuditLogORM.action == "rename_key",
            )
        ).all()
        assert len(audits) == 1
        assert audits[0].detail_json == names[winner]


def test_api_key_status_same_version_is_atomic_cas(cas_db) -> None:
    _engine, factory, path = cas_db
    principal = _principal(factory)
    key_id, _owner = _seed_key(factory, name="status-key")
    _engine2, _factory2, _ = cas_db
    # 造一个上游/模型种子，确保 save_and_apply 能渲染出有效配置。
    seed_channel(cas_db[0], factory)
    with factory() as session:
        row = session.get(ApiKeyORM, key_id)
        assert row is not None
        old_version = int(row.version)
    statuses = ["disabled", "active"]

    def preload(session: Session, _index: int) -> None:
        row = session.get(ApiKeyORM, key_id)
        assert row is not None and int(row.version) == old_version

    def action(session: Session, i: int):
        return routers_apikeys.patch_key_status(
            key_id,
            ApiKeyStatusPatch(version=old_version, status=statuses[i]),
            session=session,
            adapter=_adapter(path),
            principal=principal,
        )

    results = _race(factory, preload, [action, action])
    # 两个状态里初始 key 是 active：worker1 请求 active 也产生变更（旧实现同样会 bump）。
    winner = _assert_one_winner(
        results, entity="连接密钥", entity_id=key_id, old_version=old_version
    )
    with factory() as session:
        row = session.get(ApiKeyORM, key_id)
        assert row is not None
        assert int(row.version) == old_version + 1
        assert row.status == statuses[winner]


# ---------------------------------------------------------------- 5) 其他 require_version 写路径


def test_availability_rule_patch_same_version_is_atomic_cas(cas_db) -> None:
    _engine, factory, path = cas_db
    principal = _principal(factory)
    seed_channel(cas_db[0], factory)
    with factory() as session:
        rule = availability.create_rule(
            session, kind="ban", scope="upstream", scope_id="ups_test", note="old"
        )
        session.commit()
        rule_id = rule.id
        old_version = int(rule.version)
    notes = ["note-A", "note-B"]

    def preload(session: Session, _index: int) -> None:
        row = session.get(AvailabilityRuleORM, rule_id)
        assert row is not None and int(row.version) == old_version

    def action(session: Session, i: int):
        return routers_availability.update_rule(
            rule_id,
            RulePatch(version=old_version, note=notes[i]),
            session=session,
            adapter=_adapter(path),
            principal=principal,
        )

    results = _race(factory, preload, [action, action])
    winner = _assert_one_winner(
        results, entity="可用性规则", entity_id=rule_id, old_version=old_version
    )
    with factory() as session:
        row = session.get(AvailabilityRuleORM, rule_id)
        assert row is not None
        assert int(row.version) == old_version + 1
        assert row.note == notes[winner]


def test_upstream_patch_same_version_is_atomic_cas(cas_db) -> None:
    _engine, factory, path = cas_db
    principal = _principal(factory)
    seed_channel(cas_db[0], factory)
    with factory() as session:
        row = session.get(UpstreamORM, "ups_test")
        assert row is not None
        old_version = int(row.version)
    aliases = ["alias-A", "alias-B"]

    def preload(session: Session, _index: int) -> None:
        row = session.get(UpstreamORM, "ups_test")
        assert row is not None and int(row.version) == old_version

    def action(session: Session, i: int):
        return routers_upstreams.patch_upstream(
            "ups_test",
            UpstreamPatch(version=old_version, alias=aliases[i]),
            session=session,
            adapter=_adapter(path),
            principal=principal,
        )

    results = _race(factory, preload, [action, action])
    winner = _assert_one_winner(
        results, entity="上游", entity_id="ups_test", old_version=old_version
    )
    with factory() as session:
        row = session.get(UpstreamORM, "ups_test")
        assert row is not None
        assert int(row.version) == old_version + 1
        assert row.alias == aliases[winner]


def test_upstream_transforms_same_version_is_atomic_cas(cas_db) -> None:
    _engine, factory, path = cas_db
    principal = _principal(factory)
    seed_channel(cas_db[0], factory)
    with factory() as session:
        row = session.get(UpstreamORM, "ups_test")
        assert row is not None
        old_version = int(row.version)
    transforms = [
        {"request_headers": [{"op": "update", "name": "x-trace", "value": "A"}]},
        {"request_headers": [{"op": "update", "name": "x-trace", "value": "B"}]},
    ]

    def preload(session: Session, _index: int) -> None:
        row = session.get(UpstreamORM, "ups_test")
        assert row is not None and int(row.version) == old_version

    def action(session: Session, i: int):
        return routers_upstreams.put_transforms(
            "ups_test",
            transforms[i],
            session=session,
            adapter=_adapter(path),
            principal=principal,
            version=old_version,
        )

    results = _race(factory, preload, [action, action])
    winner = _assert_one_winner(
        results, entity="上游", entity_id="ups_test", old_version=old_version
    )
    with factory() as session:
        row = session.get(UpstreamORM, "ups_test")
        assert row is not None
        assert int(row.version) == old_version + 1
        stored = json.loads(row.transforms_json)
        assert stored["request_headers"][0]["value"] == ("A" if winner == 0 else "B")


def test_public_model_patch_same_version_is_atomic_cas(cas_db) -> None:
    _engine, factory, path = cas_db
    principal = _principal(factory)
    seed_channel(cas_db[0], factory)
    with factory() as session:
        row = session.get(PublicModelORM, "pmdl_test")
        assert row is not None
        old_version = int(row.version)
    notes = ["pm-note-A", "pm-note-B"]

    def preload(session: Session, _index: int) -> None:
        row = session.get(PublicModelORM, "pmdl_test")
        assert row is not None and int(row.version) == old_version

    def action(session: Session, i: int):
        return routers_models.update_public_model(
            "pmdl_test",
            PublicModelPatch(version=old_version, note=notes[i]),
            session=session,
            adapter=_adapter(path),
            principal=principal,
        )

    results = _race(factory, preload, [action, action])
    winner = _assert_one_winner(
        results, entity="公开模型", entity_id="pmdl_test", old_version=old_version
    )
    with factory() as session:
        row = session.get(PublicModelORM, "pmdl_test")
        assert row is not None
        assert int(row.version) == old_version + 1
        assert row.note == notes[winner]


def test_upstream_model_patch_same_version_is_atomic_cas(cas_db) -> None:
    _engine, factory, path = cas_db
    principal = _principal(factory)
    seed_channel(cas_db[0], factory)
    with factory() as session:
        row = session.get(UpstreamModelORM, "umdl_test")
        assert row is not None
        old_version = int(row.version)
    names = ["glm-cas-A", "glm-cas-B"]

    def preload(session: Session, _index: int) -> None:
        row = session.get(UpstreamModelORM, "umdl_test")
        assert row is not None and int(row.version) == old_version

    def action(session: Session, i: int):
        return routers_models.update_upstream_model(
            "umdl_test",
            UpstreamModelPatch(version=old_version, name=names[i]),
            session=session,
            adapter=_adapter(path),
            principal=principal,
        )

    results = _race(factory, preload, [action, action])
    winner = _assert_one_winner(
        results, entity="上游模型", entity_id="umdl_test", old_version=old_version
    )
    with factory() as session:
        row = session.get(UpstreamModelORM, "umdl_test")
        assert row is not None
        assert int(row.version) == old_version + 1
        assert row.name == names[winner]


# ------------------------------------------------ 6/7) 顺序旧版本、正常保存与下发


def test_sequential_stale_version_returns_409_contract_and_normal_save_works(
    cas_db, monkeypatch
) -> None:
    engine, factory, path = cas_db
    fake = _adapter(path)
    app = create_app(session_factory=factory, init_tables=False)
    app.dependency_overrides[get_adapter] = lambda: fake
    admin_id = make_admin(factory, username="http-admin-" + uuid.uuid4().hex[:8])
    token = new_session_token(factory, admin_id)
    client = TestClient(app)
    client.cookies.set(SESSION_COOKIE, token)
    try:
        # 正常创建后 PATCH 成功，版本 +1。
        created = client.post(
            "/api/v1/upstreams",
            json={
                "base_url": "https://cas.example/v1",
                "api_style": "openai_chat",
                "api_key": "sk-cas-upstream",
                "name": "cas-upstream",
            },
        )
        assert created.status_code == 201, created.text
        upstream = created.json()
        upstream_id = upstream["id"]
        v1 = int(upstream["version"])
        ok = client.patch(
            f"/api/v1/upstreams/{upstream_id}",
            json={"alias": "normal-save", "version": v1},
        )
        assert ok.status_code == 200, ok.text
        assert ok.json()["version"] == v1 + 1
        assert ok.json()["alias"] == "normal-save"
        # 保存即下发：active revision + adapter 收到 artifact。
        with factory() as session:
            revs = session.scalars(select(ConfigRevisionORM)).all()
            assert revs and any(row.status == "active" for row in revs)
            audits = session.scalars(
                select(AuditLogORM).where(AuditLogORM.entity_id == upstream_id)
            ).all()
            assert audits, "上游正常保存应写审计"
        assert fake._current is not None
        # 通知中心仍可读（保存路径清理通知缓存，不因 CAS 提交失败）。
        notes = client.get("/api/v1/notifications")
        assert notes.status_code == 200, notes.text

        # 顺序旧版本：前一个写已提交，再拿旧 version 必须 409 且 details 结构不变。
        stale = client.patch(
            f"/api/v1/upstreams/{upstream_id}",
            json={"alias": "stale-save", "version": v1},
        )
        assert stale.status_code == 409, stale.text
        body = stale.json()
        assert body["code"] == "CONFLICT"
        assert body["message"] == "别人已经改过，这次没有生效"
        details = body["details"]
        assert details["entity"] == "上游"
        assert details["id"] == upstream_id
        assert details["your_version"] == v1
        assert details["latest_version"] == v1 + 1
        assert isinstance(details["updated_at_ms"], int) and details["updated_at_ms"] > 0
        with factory() as session:
            row = session.get(UpstreamORM, upstream_id)
            assert row is not None
            assert int(row.version) == v1 + 1
            assert row.alias == "normal-save"
    finally:
        client.close()


def test_role_sequential_stale_version_raises_contract(cas_db) -> None:
    _engine, factory, _path = cas_db
    with factory() as session:
        created = roles.create_role(session, name="顺序角色", permissions=["reports:read"])
    role_id = created["id"]
    v = int(created["version"])
    with factory() as session:
        first = roles.update_role(session, role_id, name="顺序角色-2", version=v)
    assert first["version"] == v + 1
    with factory() as session:
        with pytest.raises(AppError) as raised:
            roles.update_role(session, role_id, name="顺序角色-3", version=v)
    exc = raised.value
    assert exc.code == ErrorCode.CONFLICT
    assert exc.details["latest_version"] == v + 1
    assert exc.details["your_version"] == v
    assert exc.details["entity"] == "后台角色"
    with factory() as session:
        row = session.get(AdminRoleORM, role_id)
        assert row is not None
        assert row.name == "顺序角色-2"
        assert int(row.version) == v + 1
