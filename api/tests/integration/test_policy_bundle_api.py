"""G1（方案 A）：一次确认保存三策略分区的服务端整批入口。

用真实临时 SQLite 文件的 FastAPI `client` 驱动 `PUT /api/v1/policy-bundle`。
故障注入只替换数据面 adapter（真实 HTTP/RBAC/DB/rollout 路径不变）：
validation、版本 CAS、apply 失败/异常、网关拒绝、确认超时恢复成功/失败与重试。
"""

from __future__ import annotations

import json

import pytest
from fastapi.routing import APIRoute
from sqlalchemy import select

from l03_adapters.fake import FakeAdapter
from l03_adapters.spi import ApplyResult, RuntimeInfo
from l04_repo.orm import AuditLogORM, ConfigRevisionORM, SettingsORM
from l05_service.rollout import INCONSISTENT_CONFIG_MESSAGE
from l05_service.runtime_status import (
    SyncOutcome,
    config_state,
    last_apply_confirmed,
)
from l06_api import deps as api_deps
from l06_api import routers_policies
from l06_api.deps import get_adapter


class _ScriptedAdapter(FakeAdapter):
    """真实 FakeAdapter 的 validate/render/read-back 语义 + 可注入 apply/rollback 结果。"""

    def __init__(self) -> None:
        super().__init__(config_dir="")
        self.mode = "ok"
        self._mode_calls = 0
        self.apply_calls = 0
        self.rollback_calls = 0

    def arm(self, mode: str) -> None:
        self.mode = mode
        self._mode_calls = 0

    def apply(self, artifact):
        self.apply_calls += 1
        self._mode_calls += 1
        if self.mode == "raise":
            raise RuntimeError("injected apply exception")
        if self.mode == "fail":
            return ApplyResult(ok=False, message="基座网关拒绝下发（测试注入）", rolled_back=True)
        if self.mode == "reject":
            return ApplyResult(
                ok=False,
                message="候选配置被基座网关校验拒绝（测试注入）",
                rejected=True,
                errors=("injected gate rejection",),
                validation_note="injected validation gate",
            )
        if self.mode == "timeout_restore_fail" and self._mode_calls >= 2:
            return ApplyResult(ok=False, message="恢复上一版被网关拒绝", rolled_back=False)
        return super().apply(artifact)

    def rollback(self, revision_id: str):
        self.rollback_calls += 1
        if self.mode == "timeout_restore_fail":
            return ApplyResult(ok=False, message="rollback rejected", rolled_back=False)
        return super().rollback(revision_id)


def _versions(client) -> dict[str, int]:
    return {
        "policies": client.get("/api/v1/policies").json()["version"],
        "guardrails": client.get("/api/v1/guardrails").json()["version"],
    }


def _policy(timeout: str) -> dict:
    return {"config": {"timeout": {"request_timeout": timeout}}}


def _guardrail(pattern: str) -> dict:
    return {
        "config": {
            "streaming": "Enabled",
            "request": [
                {
                    "kind": "regex",
                    "action": "mask",
                    "rules": [{"pattern": pattern}],
                    "scope": ["messages"],
                }
            ],
            "response": [],
        }
    }


def _legacy_mcp(host: str = "https://mcp.example/sse") -> dict:
    return {
        "servers": [{"name": "search", "transport": "sse", "host": host}],
        "port": None,
    }


def _bundle(
    versions: dict[str, int],
    *,
    timeout: str = "15s",
    pattern: str = "secret-[0-9]+",
) -> dict:
    return {
        "policies": {"version": versions["policies"], **_policy(timeout)},
        "guardrails": {"version": versions["guardrails"], **_guardrail(pattern)},
    }


def _snapshot(factory) -> dict:
    with factory() as session:
        row = session.get(SettingsORM, 1)
        assert row is not None
        return {
            "policy_json": row.policy_json,
            "guardrail_json": row.guardrail_json,
            "mcp_json": row.mcp_json,
            "policy_version": int(row.policy_version),
            "guardrail_version": int(row.guardrail_version),
            "mcp_version": int(row.mcp_version),
            "ops_version": int(row.ops_version),
            "updated_at_ms": int(row.updated_at_ms or 0),
        }


def _revisions(factory) -> list[ConfigRevisionORM]:
    with factory() as session:
        return list(
            session.scalars(
                select(ConfigRevisionORM).order_by(ConfigRevisionORM.created_at_ms)
            ).all()
        )


def _audits(factory) -> list[AuditLogORM]:
    with factory() as session:
        return list(session.scalars(select(AuditLogORM).order_by(AuditLogORM.created_at_ms)).all())


def _override(client, adapter: _ScriptedAdapter) -> None:
    client.app.dependency_overrides[get_adapter] = lambda: adapter


def test_bundle_commits_two_sections_with_one_apply_and_one_revision(
    client, engine_and_sessionmaker
):
    _engine, factory = engine_and_sessionmaker
    adapter = _ScriptedAdapter()
    _override(client, adapter)
    try:
        versions = _versions(client)
        response = client.put("/api/v1/policy-bundle", json=_bundle(versions))
    finally:
        client.app.dependency_overrides.pop(get_adapter, None)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["policies"]["version"] == versions["policies"] + 1
    assert body["guardrails"]["version"] == versions["guardrails"] + 1
    assert body["policies"]["config"]["timeout"]["request_timeout"] == "15s"
    assert body["guardrails"]["config"]["request"][0]["rules"][0]["pattern"] == "secret-[0-9]+"
    assert "mcp" not in body, "旧裸 MCP 不再出现在整批回执"
    assert adapter.apply_calls == 1, "流量策略与护栏必须合并为一次渲染/下发"
    applied = body["applied"]
    assert applied["changed"] is True
    assert applied["confirmed"] is False
    assert applied["unavailable"] is True, "FakeAdapter 无管理口时只算写入成功，不得谎称已确认"
    assert applied["revision_id"]
    with factory() as session:
        row = session.get(SettingsORM, 1)
        assert row is not None
        assert int(row.policy_version) == versions["policies"] + 1
        assert int(row.guardrail_version) == versions["guardrails"] + 1
        assert int(row.ops_version) == 1
        assert json.loads(row.policy_json)["timeout"]["request_timeout"] == "15s"
        assert json.loads(row.guardrail_json)["streaming"] == "Enabled"
    revisions = _revisions(factory)
    assert len(revisions) == 1
    assert revisions[0].id == applied["revision_id"]
    assert revisions[0].status == "active"
    assert revisions[0].trigger == "manual"
    assert revisions[0].reason == "policy-bundle-save"
    assert revisions[0].operator and revisions[0].operator != "api"
    # 响应与随后的 GET 是同一份真实生效文档。
    assert client.get("/api/v1/policies").json()["config"] == body["policies"]["config"]
    assert client.get("/api/v1/guardrails").json()["config"] == body["guardrails"]["config"]
    legacy = client.get("/api/v1/mcp-servers")
    assert legacy.status_code == 410 and legacy.json()["code"] == "ENDPOINT_RETIRED"


def test_bundle_only_submitted_sections_advance_their_versions(client, engine_and_sessionmaker):
    _engine, factory = engine_and_sessionmaker
    versions = _versions(client)
    before = _snapshot(factory)
    response = client.put(
        "/api/v1/policy-bundle",
        json={"policies": {"version": versions["policies"], **_policy("12s")}},
    )
    assert response.status_code == 200, response.text
    after = _snapshot(factory)
    assert after["policy_version"] == before["policy_version"] + 1
    assert after["guardrail_version"] == before["guardrail_version"]
    assert after["mcp_version"] == before["mcp_version"]
    assert after["guardrail_json"] == before["guardrail_json"]
    assert after["mcp_json"] == before["mcp_json"]
    body = response.json()
    assert body["guardrails"]["version"] == versions["guardrails"]


_INVALID_CASES = [
    (
        "policies",
        {"policies": {"config": {"timeout": {"request_timeout": "60"}}}},
        "requestTimeout",
    ),
    (
        "guardrails",
        {"guardrails": {"config": {"request": [{"kind": "regex", "action": "mask"}]}}},
        "rules",
    ),
]


@pytest.mark.parametrize(("zone", "override", "needle"), _INVALID_CASES)
def test_bundle_validation_failure_in_any_section_writes_nothing_and_audits_nothing(
    client, engine_and_sessionmaker, zone, override, needle
):
    _engine, factory = engine_and_sessionmaker
    before = _snapshot(factory)
    audits_before = len(_audits(factory))
    revisions_before = len(_revisions(factory))
    payload = _bundle(_versions(client))
    payload[zone].update(override[zone])

    response = client.put("/api/v1/policy-bundle", json=payload)

    assert response.status_code == 422, response.text
    body = response.json()
    assert body["code"] == "VALIDATION_ERROR"
    assert body["details"]["errors"], body
    assert any(needle in error for error in body["details"]["errors"]), body["details"]["errors"]
    assert _snapshot(factory) == before, "任一分区校验失败都不得写入任何分区/推进任何版本"
    assert len(_revisions(factory)) == revisions_before, "不得产生半批配置版本"
    assert len(_audits(factory)) == audits_before, "应用层校验拒绝不写半批审计"


@pytest.mark.parametrize(
    ("stale_zone", "entity", "entity_id"),
    [
        ("policies", "策略配置", "settings/policy"),
        ("guardrails", "护栏配置", "settings/guardrail"),
    ],
)
def test_bundle_version_conflict_in_any_section_rejects_whole_batch(
    client, engine_and_sessionmaker, stale_zone, entity, entity_id
):
    _engine, factory = engine_and_sessionmaker
    before = _snapshot(factory)
    audits_before = len(_audits(factory))
    payload = _bundle(_versions(client))
    payload[stale_zone]["version"] = 99

    response = client.put("/api/v1/policy-bundle", json=payload)

    assert response.status_code == 409, response.text
    body = response.json()
    assert body["code"] == "CONFLICT"
    assert body["details"]["entity"] == entity
    assert body["details"]["id"] == entity_id
    version_key = {
        "policies": "policy_version",
        "guardrails": "guardrail_version",
    }[stale_zone]
    assert body["details"]["latest_version"] == before[version_key]
    assert _snapshot(factory) == before, "后面/前面的合法分区都不能留下半批写入或版本推进"
    assert len(_revisions(factory)) == 0
    assert len(_audits(factory)) == audits_before


def test_bundle_missing_version_or_empty_selection_is_rejected_without_writes(
    client, engine_and_sessionmaker
):
    _engine, factory = engine_and_sessionmaker
    before = _snapshot(factory)
    empty = client.put("/api/v1/policy-bundle", json={})
    assert empty.status_code == 422, empty.text
    assert empty.json()["code"] == "VALIDATION_ERROR"
    missing = client.put(
        "/api/v1/policy-bundle", json={"policies": _policy("12s")}
    )
    assert missing.status_code == 422, missing.text
    assert _snapshot(factory) == before
    assert _revisions(factory) == []


def test_bundle_apply_failure_rolls_back_all_sections_and_stays_retryable(
    client, engine_and_sessionmaker
):
    _engine, factory = engine_and_sessionmaker
    adapter = _ScriptedAdapter()
    _override(client, adapter)
    try:
        baseline = client.put(
            "/api/v1/policy-bundle",
            json=_bundle(_versions(client), timeout="5s", pattern="baseline-[0-9]+"),
        )
        assert baseline.status_code == 200, baseline.text
        baseline_body = baseline.json()
        baseline_id = baseline_body["applied"]["revision_id"]
        versions = {
            "policies": baseline_body["policies"]["version"],
            "guardrails": baseline_body["guardrails"]["version"],
        }
        before = _snapshot(factory)
        baseline_hash = adapter.status().config_hash
        assert baseline_hash
        apply_before = adapter.apply_calls

        adapter.arm("fail")
        candidate = _bundle(versions)
        failed = client.put("/api/v1/policy-bundle", json=candidate)

        assert failed.status_code == 502, failed.text
        fail_body = failed.json()
        assert fail_body["code"] == "APPLY_FAILED"
        assert "基座网关拒绝下发" in fail_body["message"]
        assert fail_body["details"]["state_inconsistent"] is False
        assert adapter.apply_calls == apply_before + 1
        assert adapter.status().config_hash == baseline_hash, "适配器明确回滚后线上仍是基线"
        assert _snapshot(factory) == before, (
            "下发失败后两分区 JSON/版本/更新时间与惰性旧列全部保持基线"
        )
        rows = _revisions(factory)
        assert [row.status for row in rows] == ["active", "failed"]
        assert rows[0].id == baseline_id
        assert rows[1].reason == "policy-bundle-save"
        assert rows[1].previous_revision_id == baseline_id
        with factory() as session:
            assert last_apply_confirmed(session) is False
        for path, check in (
            ("/api/v1/policies", lambda b: b["config"]["timeout"]["request_timeout"] == "5s"),
            (
                "/api/v1/guardrails",
                lambda b: b["config"]["request"][0]["rules"][0]["pattern"]
                == "baseline-[0-9]+",
            ),
        ):
            before_read = client.get(path).json()
            # 失败响应后的 GET 仍全部是基线；下面是重试成功后的最终一致性。
            assert check(before_read)
        assert all(a.action != "config_rejected" for a in _audits(factory))

        adapter.arm("ok")
        retried = client.put("/api/v1/policy-bundle", json=candidate)
        assert retried.status_code == 200, retried.text
        assert adapter.apply_calls == apply_before + 2
        retry_body = retried.json()
        assert retry_body["applied"]["revision_id"] != baseline_id
        assert retry_body["applied"]["changed"] is True
        assert retry_body["policies"]["config"]["timeout"]["request_timeout"] == "15s"
        guard_pattern = retry_body["guardrails"]["config"]["request"][0]["rules"][0]["pattern"]
        assert guard_pattern == "secret-[0-9]+"
        assert "mcp" not in retry_body
        after = _snapshot(factory)
        assert after["policy_version"] == versions["policies"] + 1
        assert after["guardrail_version"] == versions["guardrails"] + 1
        assert after["mcp_version"] == before["mcp_version"]
        assert after["mcp_json"] == before["mcp_json"]
        final_rows = _revisions(factory)
        assert [(row.status, row.id) for row in final_rows] == [
            ("superseded", baseline_id),
            ("failed", rows[1].id),
            ("active", retry_body["applied"]["revision_id"]),
        ]
        assert adapter.status().config_hash != baseline_hash
    finally:
        client.app.dependency_overrides.pop(get_adapter, None)


def test_bundle_apply_exception_rolls_back_all_sections(client, engine_and_sessionmaker):
    _engine, factory = engine_and_sessionmaker
    adapter = _ScriptedAdapter()
    _override(client, adapter)
    try:
        before = _snapshot(factory)
        adapter.arm("raise")
        failed = client.put("/api/v1/policy-bundle", json=_bundle(_versions(client)))
        assert failed.status_code == 502, failed.text
        assert failed.json()["code"] == "APPLY_FAILED"
        assert _snapshot(factory) == before
        rows = _revisions(factory)
        assert [row.status for row in rows] == ["failed"]
        assert rows[0].reason == "policy-bundle-save"
        adapter.arm("ok")
        retried = client.put("/api/v1/policy-bundle", json=_bundle(_versions(client)))
        assert retried.status_code == 200, retried.text
        assert retried.json()["applied"]["changed"] is True
    finally:
        client.app.dependency_overrides.pop(get_adapter, None)


def test_bundle_gateway_rejection_is_one_whole_batch_audit_and_no_version(
    client, engine_and_sessionmaker
):
    _engine, factory = engine_and_sessionmaker
    adapter = _ScriptedAdapter()
    _override(client, adapter)
    try:
        before = _snapshot(factory)
        audits_before = _audits(factory)
        adapter.arm("reject")
        response = client.put("/api/v1/policy-bundle", json=_bundle(_versions(client)))
        assert response.status_code == 422, response.text
        body = response.json()
        assert body["code"] == "VALIDATION_ERROR"
        assert "injected gate rejection" in body["details"]["errors"]
        assert _snapshot(factory) == before
        assert _revisions(factory) == [], "写盘前被拒绝不产生版本"
        audits = _audits(factory)
        assert len(audits) == len(audits_before) + 1, "整批只留一条拒绝审计，不按分区记三条"
        new_audit = audits[-1]
        assert new_audit.action == "config_rejected"
        assert new_audit.entity_type == "config"
        assert new_audit.actor and new_audit.actor != "api"
        detail = json.loads(new_audit.detail_json)
        assert detail["reason"] == "policy-bundle-save"
        assert detail["errors"] == ["injected gate rejection"]
    finally:
        client.app.dependency_overrides.pop(get_adapter, None)


def _unconfirmed(*_args, **_kwargs) -> SyncOutcome:
    return SyncOutcome(
        ok=False,
        confirmed=False,
        waited_ms=1,
        detail="测试注入：网关未报告同步",
    )


def _confirmed(*_args, **_kwargs) -> SyncOutcome:
    return SyncOutcome(ok=True, confirmed=True, waited_ms=1, detail="基座网关已确认配置同步")


def test_bundle_unconfirmed_apply_restores_previous_and_reports_not_restored_inconsistency(
    client, engine_and_sessionmaker, monkeypatch
):
    _engine, factory = engine_and_sessionmaker
    adapter = _ScriptedAdapter()
    _override(client, adapter)
    try:
        baseline = client.put(
            "/api/v1/policy-bundle",
            json=_bundle(_versions(client), timeout="5s", pattern="baseline-[0-9]+"),
        )
        assert baseline.status_code == 200, baseline.text
        baseline_body = baseline.json()
        baseline_id = baseline_body["applied"]["revision_id"]
        versions = {
            "policies": baseline_body["policies"]["version"],
            "guardrails": baseline_body["guardrails"]["version"],
        }
        before = _snapshot(factory)
        baseline_hash = adapter.status().config_hash
        monkeypatch.setattr("l05_service.runtime_status.wait_for_sync", _unconfirmed)

        # 1) 补偿成功：回滚到上一版，业务事务回滚，明确失败（state_inconsistent=false）。
        adapter.arm("ok")
        restored = client.put("/api/v1/policy-bundle", json=_bundle(versions))
        assert restored.status_code == 502, restored.text
        restored_body = restored.json()
        assert "已恢复上一版" in restored_body["message"]
        assert restored_body["details"]["restored"] is True
        assert restored_body["details"]["state_inconsistent"] is False
        assert adapter.rollback_calls == 1
        assert adapter.status().config_hash == baseline_hash
        assert _snapshot(factory) == before
        assert [row.status for row in _revisions(factory)] == ["active", "failed"]

        # 2) 补偿失败：外部网关可能仍是候选，绝不谎称“没有生效”；持久状态可恢复。
        adapter.arm("timeout_restore_fail")
        candidate = _bundle(versions)
        inconsistent = client.put("/api/v1/policy-bundle", json=candidate)
        assert inconsistent.status_code == 502, inconsistent.text
        bad = inconsistent.json()
        assert INCONSISTENT_CONFIG_MESSAGE in bad["message"]
        assert bad["details"]["restored"] is False
        assert bad["details"]["state_inconsistent"] is True
        assert adapter.rollback_calls == 2
        candidate_hash = adapter.status().config_hash
        assert candidate_hash and candidate_hash != baseline_hash, "模拟外部网关仍运行候选"
        assert _snapshot(factory) == before, "数据库仍回滚到基线，不出现半批写入"
        rows = _revisions(factory)
        assert [row.status for row in rows] == ["active", "failed", "failed"]
        uncertain_row = rows[-1]
        assert uncertain_row.previous_revision_id == baseline_id
        assert INCONSISTENT_CONFIG_MESSAGE in uncertain_row.error_detail
        assert adapter._current is not None
        assert uncertain_row.artifact == adapter._current.content, (
            "失败版本持久保存了外部网关可能正在运行的整批候选"
        )
        with factory() as session:
            confirmed = last_apply_confirmed(session)
            assert confirmed is False
            assert (
                config_state(
                    RuntimeInfo(available=True, online=True, synchronized=True, checked_at_ms=1),
                    confirmed,
                )
                == "abnormal"
            )

        # 3) 可恢复：核对后以未推进的旧版本原样重提，确认成功才归档 active。
        monkeypatch.setattr("l05_service.runtime_status.wait_for_sync", _confirmed)
        adapter.arm("ok")
        recovered = client.put("/api/v1/policy-bundle", json=candidate)
        assert recovered.status_code == 200, recovered.text
        recovered_body = recovered.json()
        assert recovered_body["applied"]["confirmed"] is True
        assert recovered_body["applied"]["unavailable"] is False
        assert recovered_body["applied"]["changed"] is True
        rows = _revisions(factory)
        assert rows[-1].status == "active"
        assert rows[-1].id == recovered_body["applied"]["revision_id"]
        with factory() as session:
            assert last_apply_confirmed(session) is True
        final = _snapshot(factory)
        assert final["policy_version"] == versions["policies"] + 1
        assert final["guardrail_version"] == versions["guardrails"] + 1
        assert final["mcp_version"] == before["mcp_version"]
        assert final["mcp_json"] == before["mcp_json"]
    finally:
        client.app.dependency_overrides.pop(get_adapter, None)


def test_bundle_requires_write_permission_and_declares_queue_dependency(
    client, login_cookies, anon_client, engine_and_sessionmaker
):
    _engine, factory = engine_and_sessionmaker
    before = _snapshot(factory)
    payload = _bundle({"policies": 1, "guardrails": 1})
    denied = client.put(
        "/api/v1/policy-bundle", json=payload, cookies=login_cookies("customer")
    )
    assert denied.status_code == 403, denied.text
    assert denied.json()["code"] == "FORBIDDEN"
    anon = anon_client.put("/api/v1/policy-bundle", json=payload)
    assert anon.status_code == 401, anon.text
    assert _snapshot(factory) == before, "权限拒绝必须整批无副作用"
    assert _revisions(factory) == []

    route = next(
        item
        for item in routers_policies.router.routes
        if isinstance(item, APIRoute)
        and item.path == "/api/v1/policy-bundle"
        and "PUT" in item.methods
    )

    def walk(dependant):
        yield dependant
        for child in dependant.dependencies:
            yield from walk(child)

    calls = [node.call for node in walk(route.dependant)]
    assert api_deps.apply_queue_turn in calls, "整批入口必须声明全局 apply 队列依赖"
    assert route.response_model is not None


@pytest.mark.parametrize("mcp_member", ["legacy", None, {}, "empty_servers"])
def test_bundle_rejects_any_mcp_member_as_a_whole_batch(
    client, engine_and_sessionmaker, mcp_member
):
    _engine, factory = engine_and_sessionmaker
    before = _snapshot(factory)
    audits_before = len(_audits(factory))
    revisions_before = len(_revisions(factory))
    payload = _bundle(_versions(client))
    payload["mcp"] = (
        {"version": 1, "config": _legacy_mcp()}
        if mcp_member == "legacy"
        else {"version": 1, "config": {"servers": [], "port": None}}
        if mcp_member == "empty_servers"
        else mcp_member
    )
    response = client.put("/api/v1/policy-bundle", json=payload)
    assert response.status_code == 422, response.text
    body = response.json()
    assert body["code"] == "VALIDATION_ERROR"
    errors = " ".join(body["details"]["errors"])
    assert "MCP" in errors and "退场" in errors
    assert "https://mcp.example" not in response.text
    assert "search" not in response.text
    assert _snapshot(factory) == before
    assert len(_revisions(factory)) == revisions_before
    assert len(_audits(factory)) == audits_before
    assert len(_revisions(factory)) == 0
