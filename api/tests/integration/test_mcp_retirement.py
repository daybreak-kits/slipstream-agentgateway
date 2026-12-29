"""Ticket 02: retire the legacy raw MCP path end to end.

Real FastAPI client over a throw-away SQLite database; only the data-plane
adapter is swapped where the test needs real gateway rendering or apply counts.
Legacy rows are seeded directly to mimic a database upgraded from an earlier
release that still carried raw command / env / remote target values.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from sqlalchemy import select
from tests.conftest import (
    _app_client,
    make_admin,
    new_session_token,
    seed_channel,
)

from l03_adapters.agentgateway.adapter import AgentgatewayAdapter
from l03_adapters.fake import FakeAdapter
from l03_adapters.spi import make_artifact
from l04_repo.orm import AuditLogORM, ConfigRevisionORM, SettingsORM
from l04_repo.repository import ensure_settings_row
from l06_api.deps import SESSION_COOKIE, get_adapter
from server import _check_config_consistency

CMD_MARKER = "/opt/legacy-mcp-cmd-8f31 --danger"
ARG_MARKER = "--legacy-arg-marker"
ENV_VALUE = "mcp-env-secret-4b2c"
REMOTE_HOST = "https://legacy-mcp-remote.invalid/sse"
TARGET_NAME = "legacy-stdio-marker"
MARKERS = (CMD_MARKER, ARG_MARKER, ENV_VALUE, REMOTE_HOST, TARGET_NAME, "legacy-remote-marker")

LEGACY_MCP = {
    "servers": [
        {
            "name": TARGET_NAME,
            "transport": "stdio",
            "cmd": CMD_MARKER,
            "args": [ARG_MARKER],
            "env": {"LEGACY_ENV_KEY": ENV_VALUE},
        },
        {
            "name": "legacy-remote-marker",
            "transport": "sse",
            "host": REMOTE_HOST,
        },
    ],
    "port": 6555,
}

TOP_LEVEL_MCP = re.compile(r"(?m)^mcp:")


class _RecordingAgentgatewayAdapter(AgentgatewayAdapter):
    """Real renderer/applier that records every artifact offered to the gateway."""

    def __init__(self, config_dir: str) -> None:
        super().__init__(config_dir, ag_binary="")
        self.applied: list[str] = []

    def apply(self, artifact):
        self.applied.append(artifact.content)
        return super().apply(artifact)


class _CountingFakeAdapter(FakeAdapter):
    def __init__(self) -> None:
        super().__init__(config_dir="")
        self.apply_calls = 0
        self.rollback_calls = 0

    def apply(self, artifact):
        self.apply_calls += 1
        return super().apply(artifact)

    def rollback(self, revision_id: str):
        self.rollback_calls += 1
        return super().rollback(revision_id)


def _assert_no_markers(text: str) -> None:
    for marker in MARKERS:
        assert marker not in text, f"legacy marker leaked: {marker!r}"


def _seed_legacy_mcp(factory, payload: dict | None = None) -> dict:
    with factory() as session:
        row = ensure_settings_row(session)
        row.mcp_json = json.dumps(payload or LEGACY_MCP, ensure_ascii=False)
        row.mcp_version = 7
        session.commit()
    return payload or LEGACY_MCP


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


def _audits(factory) -> list[AuditLogORM]:
    with factory() as session:
        return list(session.scalars(select(AuditLogORM).order_by(AuditLogORM.created_at_ms)).all())


def _revisions(factory) -> list[ConfigRevisionORM]:
    with factory() as session:
        return list(
            session.scalars(select(ConfigRevisionORM).order_by(ConfigRevisionORM.created_at_ms)).all()
        )


def _override(client, adapter) -> None:
    client.app.dependency_overrides[get_adapter] = lambda: adapter


def _client_with_custom_role(
    admin_client, factory, *, role_name: str, permissions: list[str], username: str
):
    created = admin_client.post(
        "/api/v1/roles", json={"name": role_name, "permissions": permissions}
    )
    assert created.status_code == 201, created.text
    role = created.json()
    assert role["permissions"] == sorted(permissions)
    user_id = make_admin(factory, username=username, role=role["key"])
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return client


def _legacy_yaml_block() -> str:
    return (
        "mcp:\n"
        "  targets:\n"
        "    - name: legacy-stdio-marker\n"
        "      stdio:\n"
        f"        cmd: \"{CMD_MARKER}\"\n"
        "        args:\n"
        f"          - \"{ARG_MARKER}\"\n"
        "        env:\n"
        f"          LEGACY_ENV_KEY: \"{ENV_VALUE}\"\n"
        "    - name: legacy-remote-marker\n"
        "      sse:\n"
        f"        host: \"{REMOTE_HOST}\"\n"
    )


def _valid_policy(timeout: str = "15s") -> dict:
    return {"config": {"timeout": {"request_timeout": timeout}}}


def _valid_guardrail(pattern: str = "secret-[0-9]+") -> dict:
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


def test_legacy_mcp_endpoints_are_retired_for_every_authenticated_role(
    client, anon_client, engine_and_sessionmaker
):
    _engine, factory = engine_and_sessionmaker
    _seed_legacy_mcp(factory)
    before = _snapshot(factory)
    audits_before = len(_audits(factory))
    revisions_before = len(_revisions(factory))
    adapter = _CountingFakeAdapter()
    _override(client, adapter)
    extra_clients = []
    try:
        roles = [
            ("admin", client),
            (
                "policies",
                _client_with_custom_role(
                    client,
                    factory,
                    role_name="旧路径普通策略写",
                    permissions=["policies:read", "policies:write"],
                    username="retired-policies-writer",
                ),
            ),
            (
                "mcp-use",
                _client_with_custom_role(
                    client,
                    factory,
                    role_name="旧路径仅使用",
                    permissions=["policies:read", "mcp:use"],
                    username="retired-mcp-user",
                ),
            ),
            (
                "mcp-manage",
                _client_with_custom_role(
                    client,
                    factory,
                    role_name="旧路径仅管理",
                    permissions=["mcp:manage"],
                    username="retired-mcp-manager",
                ),
            ),
        ]
        extra_clients = [entry[1] for entry in roles[1:]]
        payload = {
            "servers": [
                {
                    "name": "posted-marker",
                    "transport": "stdio",
                    "cmd": CMD_MARKER,
                    "args": [ARG_MARKER],
                    "env": {"POSTED_KEY": ENV_VALUE},
                }
            ],
            "port": None,
        }
        for label, actor in roles:
            for response in (
                actor.get("/api/v1/mcp-servers"),
                actor.put("/api/v1/mcp-servers", json=payload),
                actor.post("/api/v1/mcp-servers/validate", json=payload),
            ):
                assert response.status_code == 410, (label, response.status_code, response.text)
                body = response.json()
                assert body["code"] == "ENDPOINT_RETIRED", (label, body)
                assert "退场" in body["message"], (label, body["message"])
                _assert_no_markers(response.text)
                assert "posted-marker" not in response.text
        for response in (
            anon_client.get("/api/v1/mcp-servers"),
            anon_client.put("/api/v1/mcp-servers", json=payload),
            anon_client.post("/api/v1/mcp-servers/validate", json=payload),
        ):
            assert response.status_code == 401, response.text
            _assert_no_markers(response.text)
    finally:
        for extra in extra_clients:
            extra.close()
        client.app.dependency_overrides.pop(get_adapter, None)

    assert _snapshot(factory) == before, "退场接口不得改写任何持久化配置/版本"
    assert len(_revisions(factory)) == revisions_before
    assert len(_audits(factory)) == audits_before, "退场拒绝不写配置审计或新下发审计"
    assert adapter.apply_calls == 0
    assert adapter.rollback_calls == 0


@pytest.mark.parametrize(
    "mcp_member",
    [
        {"version": 1, "config": {"servers": [], "port": None}},
        {"version": 99, "config": LEGACY_MCP},
        None,
        {},
    ],
)
def test_policy_bundle_rejects_any_mcp_member_as_a_whole_batch(
    client, engine_and_sessionmaker, mcp_member
):
    _engine, factory = engine_and_sessionmaker
    _seed_legacy_mcp(factory)
    before = _snapshot(factory)
    audits_before = len(_audits(factory))
    revisions_before = len(_revisions(factory))
    adapter = _CountingFakeAdapter()
    _override(client, adapter)
    try:
        versions = {
            "policies": client.get("/api/v1/policies").json()["version"],
            "guardrails": client.get("/api/v1/guardrails").json()["version"],
        }
        payload = {
            "policies": {"version": versions["policies"], **_valid_policy()},
            "guardrails": {"version": versions["guardrails"], **_valid_guardrail()},
            "mcp": mcp_member,
        }
        response = client.put("/api/v1/policy-bundle", json=payload)
        assert response.status_code == 422, response.text
        body = response.json()
        assert body["code"] == "VALIDATION_ERROR"
        joined = " ".join(body["details"]["errors"])
        assert "MCP" in joined and "退场" in joined, body["details"]["errors"]
        _assert_no_markers(response.text)
        # 仅 MCP 的批次同样整体拒绝。
        only_mcp = client.put("/api/v1/policy-bundle", json={"mcp": mcp_member})
        assert only_mcp.status_code == 422, only_mcp.text
        _assert_no_markers(only_mcp.text)
    finally:
        client.app.dependency_overrides.pop(get_adapter, None)

    assert _snapshot(factory) == before, "混合批次不得留下任何策略/护栏/版本的部分写入"
    assert len(_revisions(factory)) == revisions_before
    assert len(_audits(factory)) == audits_before
    assert adapter.apply_calls == 0


def test_legacy_mcp_storage_never_echoes_or_renders_into_gateway_config(
    client, engine_and_sessionmaker, tmp_path: Path
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _seed_legacy_mcp(factory)
    adapter = _RecordingAgentgatewayAdapter(str(tmp_path / "ag"))
    _override(client, adapter)
    try:
        for path in (
            "/api/v1/policies",
            "/api/v1/guardrails",
            "/api/v1/settings",
            "/api/v1/config/status",
            "/api/v1/config/revisions",
        ):
            response = client.get(path)
            assert response.status_code == 200, (path, response.text)
            _assert_no_markers(response.text)
            assert '"mcp"' not in response.text, path
        assert set(client.get("/api/v1/settings").json()["versions"]) == {
            "ops",
            "policy",
            "guardrail",
        }

        saved = client.put("/api/v1/policies", json=_valid_policy("21s"))
        assert saved.status_code == 200, saved.text
        _assert_no_markers(saved.text)
        saved_guard = client.put("/api/v1/guardrails", json=_valid_guardrail())
        assert saved_guard.status_code == 200, saved_guard.text
        _assert_no_markers(saved_guard.text)

        versions = {
            "policies": client.get("/api/v1/policies").json()["version"],
            "guardrails": client.get("/api/v1/guardrails").json()["version"],
        }
        bundle = client.put(
            "/api/v1/policy-bundle",
            json={
                "policies": {"version": versions["policies"], **_valid_policy("33s")},
                "guardrails": {
                    "version": versions["guardrails"],
                    **_valid_guardrail("secret-[a-z]+"),
                },
            },
        )
        assert bundle.status_code == 200, bundle.text
        _assert_no_markers(bundle.text)
        body = bundle.json()
        assert set(body) == {"policies", "guardrails", "applied"}
        assert body["policies"]["config"]["timeout"]["request_timeout"] == "33s"
        assert body["guardrails"]["config"]["request"][0]["rules"][0]["pattern"] == "secret-[a-z]+"
        assert body["applied"]["revision_id"]

        active = [row for row in _revisions(factory) if row.status == "active"]
        assert len(active) == 1
        artifact = active[0].artifact
        assert artifact and not TOP_LEVEL_MCP.search(artifact)
        _assert_no_markers(artifact)
        disk = (tmp_path / "ag" / "config.yaml").read_text(encoding="utf-8")
        assert not TOP_LEVEL_MCP.search(disk)
        _assert_no_markers(disk)
        assert adapter.applied, "策略保存确实走了一次真实适配器下发"
        for content in adapter.applied:
            assert not TOP_LEVEL_MCP.search(content)
            _assert_no_markers(content)
        for audit in _audits(factory):
            _assert_no_markers(audit.detail_json or "")
    finally:
        client.app.dependency_overrides.pop(get_adapter, None)


def test_broken_legacy_mcp_cannot_block_or_echo_through_policy_validation(
    client, engine_and_sessionmaker
):
    _engine, factory = engine_and_sessionmaker
    broken = {
        "servers": [
            {
                "name": "legacy-broken-marker",
                "transport": "http",
                "host": REMOTE_HOST,
                "cmd": CMD_MARKER,
                "env": {"LEGACY_ENV_KEY": ENV_VALUE},
            }
        ],
        "port": 6555,
    }
    _seed_legacy_mcp(factory, broken)
    adapter = _CountingFakeAdapter()
    _override(client, adapter)
    try:
        validated = client.post("/api/v1/policies/validate", json=_valid_policy())
        assert validated.status_code == 200, validated.text
        assert validated.json()["ok"] is True, validated.json()
        _assert_no_markers(validated.text)
        invalid = client.put(
            "/api/v1/policies", json={"config": {"timeout": {"request_timeout": "60"}}}
        )
        assert invalid.status_code == 422, invalid.text
        errors = " ".join(invalid.json()["details"]["errors"])
        assert "requestTimeout" in errors or "request_timeout" in errors, errors
        assert "MCP" not in errors and "legacy-broken-marker" not in errors, errors
        _assert_no_markers(invalid.text)
        saved = client.put("/api/v1/policies", json=_valid_policy("11s"))
        assert saved.status_code == 200, saved.text
        _assert_no_markers(saved.text)
        assert adapter.apply_calls == 1
        with factory() as session:
            active = session.scalars(
                select(ConfigRevisionORM).where(ConfigRevisionORM.status == "active")
            ).all()
            assert len(active) == 1
            _assert_no_markers(active[0].artifact or "")
            assert not TOP_LEVEL_MCP.search(active[0].artifact or "")
    finally:
        client.app.dependency_overrides.pop(get_adapter, None)


def test_legacy_archived_artifact_is_scrubbed_from_diff_and_rollback(
    client, engine_and_sessionmaker, tmp_path: Path
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _RecordingAgentgatewayAdapter(str(tmp_path / "ag"))
    _override(client, adapter)
    try:
        first = client.put("/api/v1/policies", json=_valid_policy("17s"))
        assert first.status_code == 200, first.text
        active = next(row for row in _revisions(factory) if row.status == "active")
        assert not TOP_LEVEL_MCP.search(active.artifact)
        legacy_artifact = active.artifact + _legacy_yaml_block()
        assert TOP_LEVEL_MCP.search(legacy_artifact)
        with factory() as session:
            session.add(
                ConfigRevisionORM(
                    id="rev_legacy_mcp",
                    artifact=legacy_artifact,
                    artifact_hash="legacy-hash",
                    adapter_id="agentgateway",
                    operator="legacy",
                    reason="legacy seed",
                    trigger="manual",
                    status="superseded",
                    created_at_ms=1,
                )
            )
            session.commit()

        diff = client.get(
            "/api/v1/config/revisions/diff",
            params={"left": "rev_legacy_mcp", "right": active.id},
        )
        assert diff.status_code == 200, diff.text
        _assert_no_markers(diff.text)
        diff_body = diff.json()
        assert not any(
            "mcp" in line["text"] or "cmd" in line["text"] for line in diff_body["lines"]
        )
        assert diff_body["summary"] == {"same": len(diff_body["lines"]), "added": 0, "removed": 0}

        adapter.applied.clear()
        rollback = client.post("/api/v1/config/rollback/rev_legacy_mcp")
        assert rollback.status_code == 200, rollback.text
        _assert_no_markers(rollback.text)
        rolled_back_id = rollback.json()["id"]
        with factory() as session:
            new_active = session.get(ConfigRevisionORM, rolled_back_id)
            assert new_active is not None
            assert new_active.status == "active"
            assert not TOP_LEVEL_MCP.search(new_active.artifact or "")
            _assert_no_markers(new_active.artifact or "")
            _assert_no_markers(new_active.error_detail or "")
        disk = (tmp_path / "ag" / "config.yaml").read_text(encoding="utf-8")
        assert not TOP_LEVEL_MCP.search(disk)
        _assert_no_markers(disk)
        assert adapter.applied, "回滚必须经过一次真实下发"
        for content in adapter.applied:
            assert not TOP_LEVEL_MCP.search(content)
            _assert_no_markers(content)
    finally:
        client.app.dependency_overrides.pop(get_adapter, None)


def test_startup_reconcile_drops_legacy_mcp_from_the_active_archive(
    engine_and_sessionmaker, tmp_path: Path
):
    _engine, factory = engine_and_sessionmaker
    adapter = _RecordingAgentgatewayAdapter(str(tmp_path / "ag"))
    legacy = (
        "gateways:\n"
        "  default:\n"
        "    port: 3600\n"
        "llm:\n"
        "  providers: []\n"
        + _legacy_yaml_block()
    )
    applied = adapter.apply(  # disk and marker mirror the pre-upgrade active revision
        make_artifact(legacy, revision="rev_legacy_active")
    )
    assert applied.ok, applied.message
    with factory() as session:
        session.add(
            ConfigRevisionORM(
                id="rev_legacy_active",
                artifact=legacy,
                artifact_hash=applied.file_hash or applied.applied_hash or "legacy",
                adapter_id="agentgateway",
                operator="seed",
                reason="seed",
                trigger="manual",
                status="active",
                created_at_ms=1,
            )
        )
        session.commit()
    adapter.applied.clear()

    check = _check_config_consistency(factory, adapter)

    assert check.ok is True, check.detail
    disk = (tmp_path / "ag" / "config.yaml").read_text(encoding="utf-8")
    assert not TOP_LEVEL_MCP.search(disk)
    _assert_no_markers(disk)
    assert adapter.applied and all(not TOP_LEVEL_MCP.search(item) for item in adapter.applied)
    for item in adapter.applied:
        _assert_no_markers(item)
    with factory() as session:
        row = session.get(ConfigRevisionORM, "rev_legacy_active")
        assert row is not None
        assert not TOP_LEVEL_MCP.search(row.artifact or "")
        _assert_no_markers(row.artifact or "")
