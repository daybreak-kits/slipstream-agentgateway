"""Ticket 03: approved MCP sources and disabled admin service drafts over real HTTP/SQLite."""

from __future__ import annotations

import json

import pytest
from sqlalchemy import func, select
from tests.conftest import _app_client, make_admin, new_session_token

from l02_domain.mcp import (
    McpApprovedSource,
    McpParamKind,
    McpParamSpec,
    McpRuntimeState,
    McpSecretSlotSpec,
    McpSourceAvailability,
    McpSourceKind,
)
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime
from l04_repo.orm import (
    AuditLogORM,
    ConfigRevisionORM,
    McpServiceORM,
    McpServiceVersionORM,
    SettingsORM,
)
from l06_api.deps import SESSION_COOKIE
from l06_api.mcp_runtime_factory import get_mcp_runtime

DIGEST_A = "sha256:" + "a" * 64
DIGEST_B = "sha256:" + "b" * 64
DIGEST_C = "sha256:" + "c" * 64


def _source(
    source_id: str = "official-docs",
    version: str = "1.2.0",
    *,
    kind: McpSourceKind = McpSourceKind.MANAGED_PACKAGE,
    publisher: str = "Slipstream 官方",
    digest: str = DIGEST_A,
    protection_level: str = "container",
    availability: McpSourceAvailability = McpSourceAvailability.AVAILABLE,
    unavailable_reason: str = "",
) -> McpApprovedSource:
    if source_id == "partner-search":
        params = (
            McpParamSpec(
                key="workspace",
                label="工作区",
                kind=McpParamKind.STRING,
                required=True,
                description="检索使用的团队工作区标识",
                min_length=2,
                max_length=32,
            ),
            McpParamSpec(
                key="region",
                label="数据区域",
                kind=McpParamKind.ENUM,
                required=True,
                choices=("cn", "intl"),
                description="查询路由到的数据区域",
            ),
            McpParamSpec(
                key="timeout_seconds",
                label="超时秒数",
                kind=McpParamKind.INTEGER,
                default=30,
                minimum=1,
                maximum=120,
            ),
        )
        secrets = (
            McpSecretSlotSpec(
                key="api_key",
                label="检索 API 密钥",
                required=True,
                format="token",
                min_length=16,
                max_length=256,
            ),
        )
    else:
        params = (
            McpParamSpec(
                key="collection",
                label="知识库集合",
                kind=McpParamKind.STRING,
                required=True,
                description="要检索的集合名称",
                min_length=2,
                max_length=64,
            ),
            McpParamSpec(
                key="max_results",
                label="最大结果数",
                kind=McpParamKind.INTEGER,
                default=5,
                minimum=1,
                maximum=50,
            ),
            McpParamSpec(
                key="read_only",
                label="只读访问",
                kind=McpParamKind.BOOLEAN,
                default=True,
            ),
            McpParamSpec(
                key="scope",
                label="检索范围",
                kind=McpParamKind.ENUM,
                choices=("public", "team"),
                default="public",
            ),
        )
        secrets = (
            McpSecretSlotSpec(
                key="access_token",
                label="访问令牌",
                required=True,
                format="token",
                min_length=16,
                max_length=128,
            ),
        )
    return McpApprovedSource(
        source_id=source_id,
        version=version,
        kind=kind,
        publisher=publisher,
        digest=digest,
        protection_level=protection_level,
        param_schema=params,
        secret_slots=secrets,
        availability=availability,
        unavailable_reason=unavailable_reason,
    )


def _partner_source(**kwargs) -> McpApprovedSource:
    defaults = {
        "source_id": "partner-search",
        "version": "2026.12.1",
        "kind": McpSourceKind.MANAGED_HTTPS,
        "publisher": "Partner Search",
        "digest": DIGEST_B,
        "protection_level": "managed_remote",
    }
    defaults.update(kwargs)
    return _source(**defaults)


def _fake(*sources: McpApprovedSource, state: McpRuntimeState | None = None) -> FakeMcpRuntime:
    return FakeMcpRuntime(sources=sources or (_source(), _partner_source()), state=state)


def _use_runtime(client, runtime) -> None:
    client.app.dependency_overrides[get_mcp_runtime] = lambda: runtime


def _draft_body(**overrides):
    body = {
        "name": "文档检索",
        "description": "搜索团队知识库",
        "source_id": "official-docs",
        "source_version": "1.2.0",
        "params": {"collection": "handbook"},
    }
    body.update(overrides)
    return body


def _counts(factory) -> tuple[int, int, int]:
    with factory() as session:
        return (
            int(session.scalar(select(func.count()).select_from(McpServiceORM)) or 0),
            int(session.scalar(select(func.count()).select_from(McpServiceVersionORM)) or 0),
            int(session.scalar(select(func.count()).select_from(AuditLogORM)) or 0),
        )


def _client_with_role(
    admin_client, factory, *, role_name: str, permissions: list[str], username: str
):
    created = admin_client.post(
        "/api/v1/roles", json={"name": role_name, "permissions": permissions}
    )
    assert created.status_code == 201, created.text
    role = created.json()
    user_id = make_admin(factory, username=username, role=role["key"])
    actor = _app_client(factory)
    actor.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return actor


def _admin_username(factory) -> str:
    # conftest client creates test-admin-xxxxxx; read the single admin row.
    from l04_repo.orm import UserORM

    with factory() as session:
        row = session.scalars(select(UserORM).where(UserORM.role == "admin")).first()
        assert row is not None
        return row.username


# ------------------------------------------------------------------ runtime off


def test_default_runtime_is_unconfigured_and_never_spawns_or_pretends_to_have_sources(
    client, engine_and_sessionmaker, monkeypatch
):
    _, factory = engine_and_sessionmaker

    def _boom(*args, **kwargs):
        raise AssertionError("unconfigured MCP runtime must not execute local programs")

    monkeypatch.setattr("subprocess.Popen", _boom)
    response = client.get("/api/v1/mcp/admin/sources")
    assert response.status_code == 200, response.text
    payload = response.json()
    runtime = payload["runtime"]
    assert runtime["capability_enabled"] is False
    assert runtime["available"] is False
    assert runtime["simulated"] is False
    assert runtime["runtime_id"] == "unconfigured"
    assert "未配置" in runtime["reason"] and "未启用" in runtime["reason"]
    assert "不会启动本机程序" in runtime["reason"]
    assert payload["sources"] == []
    assert payload["total"] == 0

    rejected = client.post("/api/v1/mcp/admin/services", json=_draft_body())
    assert rejected.status_code == 422, rejected.text
    assert "source_id" in rejected.json()["details"]["field_errors"]
    assert _counts(factory) == (0, 0, 0)
    assert client.get("/api/v1/mcp/admin/services").json() == {"items": [], "total": 0}


def test_fake_runtime_requires_explicit_selection_and_unknown_adapter_stays_disabled(monkeypatch):
    from l01_core.settings import get_settings, reset_settings_cache
    from l06_api.mcp_runtime_factory import make_mcp_runtime

    monkeypatch.delenv("SLIPSTREAM_MCP_RUNTIME_ADAPTER", raising=False)
    reset_settings_cache()
    assert get_settings().mcp_runtime_adapter == "unconfigured"
    default_catalog = make_mcp_runtime(get_settings()).source_catalog()
    assert default_catalog.state.capability_enabled is False
    assert default_catalog.sources == ()

    monkeypatch.setenv("SLIPSTREAM_MCP_RUNTIME_ADAPTER", "fake")
    reset_settings_cache()
    fake_catalog = make_mcp_runtime(get_settings()).source_catalog()
    assert fake_catalog.state.capability_enabled is True
    assert fake_catalog.state.available is True
    assert fake_catalog.state.simulated is True
    assert fake_catalog.state.runtime_id == "fake-mcp-runtime"
    assert len(fake_catalog.sources) >= 1

    monkeypatch.setenv("SLIPSTREAM_MCP_RUNTIME_ADAPTER", "local-shell")
    reset_settings_cache()
    unknown_catalog = make_mcp_runtime(get_settings()).source_catalog()
    assert unknown_catalog.state.capability_enabled is False
    assert unknown_catalog.state.available is False
    assert unknown_catalog.sources == ()
    assert "不可用" in unknown_catalog.state.reason or "未启用" in unknown_catalog.state.reason
    monkeypatch.delenv("SLIPSTREAM_MCP_RUNTIME_ADAPTER", raising=False)
    reset_settings_cache()


class _ExplodingRuntime:
    def source_catalog(self):
        raise RuntimeError("INTERNAL-ADDRESS-10.0.0.9 secret=do-not-leak")


def test_runtime_port_failure_degrades_to_unavailable_without_leaking_raw_error(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    _use_runtime(client, _ExplodingRuntime())
    response = client.get("/api/v1/mcp/admin/sources")
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["runtime"]["capability_enabled"] is False
    assert payload["runtime"]["available"] is False
    assert payload["sources"] == []
    assert "INTERNAL-ADDRESS" not in response.text
    assert "do-not-leak" not in response.text
    assert "10.0.0.9" not in response.text
    rejected = client.post("/api/v1/mcp/admin/services", json=_draft_body())
    assert rejected.status_code == 422, rejected.text
    assert "source_id" in rejected.json()["details"]["field_errors"]
    assert _counts(factory) == (0, 0, 0)


# ------------------------------------------------------------------ catalog contract


def test_fake_runtime_lists_approved_sources_with_schema_slots_and_availability(client):
    doc_unavailable = _source(
        "official-docs",
        "1.3.0",
        digest=DIGEST_C,
        availability=McpSourceAvailability.UNAVAILABLE,
        unavailable_reason="执行节点尚未同步该版本",
    )
    partner = _partner_source()
    _use_runtime(client, _fake(doc_unavailable, partner))
    response = client.get("/api/v1/mcp/admin/sources")
    assert response.status_code == 200, response.text
    payload = response.json()
    runtime = payload["runtime"]
    assert runtime["capability_enabled"] is True
    assert runtime["available"] is True
    assert runtime["simulated"] is True
    assert runtime["runtime_id"] == "fake-mcp-runtime"
    assert runtime["observed_at_ms"] > 0
    assert "假运行时" in runtime["reason"]
    assert payload["total"] == 2
    by_id = {item["source_id"]: item for item in payload["sources"]}
    doc = by_id["official-docs"]
    assert doc["version"] == "1.3.0"
    assert doc["kind"] == "managed_package"
    assert doc["publisher"] == "Slipstream 官方"
    assert doc["digest"] == DIGEST_C
    assert doc["protection_level"] == "container"
    assert doc["availability"] == "unavailable"
    assert doc["unavailable_reason"] == "执行节点尚未同步该版本"
    specs = {item["key"]: item for item in doc["param_schema"]}
    assert set(specs) == {"collection", "max_results", "read_only", "scope"}
    assert specs["collection"]["kind"] == "string"
    assert specs["collection"]["required"] is True
    assert specs["collection"]["min_length"] == 2
    assert specs["max_results"]["default"] == 5
    assert specs["max_results"]["minimum"] == 1
    assert specs["read_only"]["kind"] == "boolean"
    assert specs["scope"]["choices"] == ["public", "team"]
    slots = {item["key"]: item for item in doc["secret_slots"]}
    assert slots["access_token"]["format"] == "token"
    assert slots["access_token"]["required"] is True
    assert slots["access_token"]["max_length"] == 128
    assert all("value" not in slot and "secret" not in slot for slot in doc["secret_slots"])
    partner_view = by_id["partner-search"]
    assert partner_view["kind"] == "managed_https"
    assert partner_view["protection_level"] == "managed_remote"
    assert partner_view["availability"] == "available"
    assert partner_view["secret_slots"][0]["key"] == "api_key"


# ------------------------------------------------------------------ permissions


@pytest.mark.parametrize(
    "granted",
    [
        ["mcp:use"],
        ["policies:read"],
        ["policies:write"],
        ["policies:read", "policies:write"],
        ["config:write"],
        ["settings:write"],
        ["audits:read"],
        ["policies:read", "policies:write", "config:write", "settings:write", "mcp:use"],
    ],
)
def test_only_mcp_manage_may_read_sources_or_drafts(client, engine_and_sessionmaker, granted):
    _, factory = engine_and_sessionmaker
    _use_runtime(client, _fake())
    actor = _client_with_role(
        client,
        factory,
        role_name=("非管理-" + "-".join(granted))[:60],
        permissions=granted,
        username="denied-" + str(abs(hash(tuple(granted)))),
    )
    for path in ("/api/v1/mcp/admin/sources", "/api/v1/mcp/admin/services"):
        response = actor.get(path)
        assert response.status_code == 403, (path, granted, response.text)
        assert "官方" not in response.text and "文档检索" not in response.text
    created = actor.post("/api/v1/mcp/admin/services", json=_draft_body())
    assert created.status_code == 403, (granted, created.text)
    patched = actor.patch(
        "/api/v1/mcp/admin/services/mcp_missing", json={"version": 1, "name": "x"}
    )
    assert patched.status_code == 403, (granted, patched.text)
    assert _counts(factory) == (0, 0, 0)


@pytest.mark.parametrize(
    "method,path,kwargs",
    [
        ("GET", "/api/v1/mcp/admin/sources", {}),
        ("GET", "/api/v1/mcp/admin/services", {}),
        ("POST", "/api/v1/mcp/admin/services", {"json": _draft_body()}),
        ("PATCH", "/api/v1/mcp/admin/services/mcp_missing", {"json": {"version": 1, "name": "x"}}),
    ],
)
def test_anonymous_cannot_reach_mcp_admin(anon_client, method, path, kwargs):
    response = anon_client.request(method, path, **kwargs)
    assert response.status_code == 401, response.text


def test_mcp_manage_only_custom_role_can_manage_catalog_and_drafts_without_policies(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    _use_runtime(client, _fake())
    manager = _client_with_role(
        client,
        factory,
        role_name="仅 MCP 管理",
        permissions=["mcp:manage"],
        username="mcp-manager-t03",
    )
    _use_runtime(manager, _fake())
    assert manager.get("/api/v1/policies").status_code == 403
    assert manager.get("/api/v1/mcp/admin/sources").status_code == 200
    created = manager.post("/api/v1/mcp/admin/services", json=_draft_body())
    assert created.status_code == 201, created.text
    draft_id = created.json()["id"]
    assert created.json()["created_by"] == "mcp-manager-t03"
    assert created.json()["updated_by"] == "mcp-manager-t03"
    patched = manager.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={"version": 1, "description": "仅管理角色保存"},
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["version"] == 2
    assert patched.json()["updated_by"] == "mcp-manager-t03"
    assert manager.get(f"/api/v1/mcp/admin/services/{draft_id}").status_code == 200


# ------------------------------------------------------------------ creation validation


def test_create_valid_draft_is_disabled_persisted_versioned_audited_and_outside_gateway(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    _use_runtime(client, _fake())
    with factory() as session:
        settings_before = session.get(SettingsORM, 1)
        assert settings_before is not None
        mcp_json_before = settings_before.mcp_json
        mcp_version_before = settings_before.mcp_version
        policy_before = settings_before.policy_json
        guardrail_before = settings_before.guardrail_json
        revisions_before = int(
            session.scalar(select(func.count()).select_from(ConfigRevisionORM)) or 0
        )
    marker = "ZetaDraftMarker-91ac"
    response = client.post(
        "/api/v1/mcp/admin/services",
        json=_draft_body(
            name="  " + marker + " 文档检索 ",
            description="  搜索团队知识库  ",
            params={"collection": "handbook", "max_results": 8},
        ),
    )
    assert response.status_code == 201, response.text
    draft = response.json()
    assert draft["id"].startswith("mcp_")
    assert draft["name"] == marker + " 文档检索"
    assert draft["description"] == "搜索团队知识库"
    assert draft["source_id"] == "official-docs"
    assert draft["source_version"] == "1.2.0"
    assert draft["source_kind"] == "managed_package"
    assert draft["source_publisher"] == "Slipstream 官方"
    assert draft["source_digest"] == DIGEST_A
    assert draft["source_protection_level"] == "container"
    assert draft["source_state"] == "available"
    assert draft["source_state_reason"] == ""
    assert draft["params"] == {
        "collection": "handbook",
        "max_results": 8,
        "read_only": True,
        "scope": "public",
    }
    assert draft["desired_state"] == "disabled"
    assert draft["version"] == 1
    assert draft["created_by"] == _admin_username(factory)
    assert draft["updated_by"] == draft["created_by"]
    assert draft["created_at_ms"] > 0 and draft["updated_at_ms"] == draft["created_at_ms"]
    for forbidden in ("cmd", "args", "env", "secret_values", "can_enable", "available"):
        assert forbidden not in draft
    with factory() as session:
        row = session.get(McpServiceORM, draft["id"])
        assert row is not None
        assert row.desired_state == "disabled"
        assert json.loads(row.params_json)["collection"] == "handbook"
        versions = session.scalars(
            select(McpServiceVersionORM).where(McpServiceVersionORM.service_id == draft["id"])
        ).all()
        assert len(versions) == 1
        assert versions[0].version == 1
        assert versions[0].name == draft["name"]
        assert versions[0].source_id == "official-docs"
        assert json.loads(versions[0].params_json)["max_results"] == 8
        settings_after = session.get(SettingsORM, 1)
        assert settings_after.mcp_json == mcp_json_before
        assert settings_after.mcp_version == mcp_version_before
        assert settings_after.policy_json == policy_before
        assert settings_after.guardrail_json == guardrail_before
        assert (
            int(session.scalar(select(func.count()).select_from(ConfigRevisionORM)) or 0)
            == revisions_before
        )
        audits = session.scalars(
            select(AuditLogORM).where(AuditLogORM.entity_type == "mcp_service")
        ).all()
        assert len(audits) == 1
        audit = audits[0]
        assert audit.action == "create"
        assert audit.entity_id == draft["id"]
        assert audit.actor == draft["created_by"]
        detail = json.loads(audit.detail_json)
        assert detail["result"] == "success"
        assert detail["source_id"] == "official-docs"
        assert detail["source_version"] == "1.2.0"
        assert detail["changed_fields"] == ["name", "description", "source", "params"]
        assert "handbook" not in audit.detail_json
        for leak in ("access_token", "api_key", ".venv", "subprocess"):
            assert leak not in audit.detail_json
    listing = client.get("/api/v1/mcp/admin/services")
    assert listing.status_code == 200
    assert listing.json()["total"] == 1
    # Ticket 05 adds a live runtime observation; its observed_at_ms is read-time only.
    listed = listing.json()["items"][0]
    assert listed == {
        **draft,
        "observation": {
            **draft["observation"],
            "observed_at_ms": listed["observation"]["observed_at_ms"],
        },
    }
    detail_response = client.get("/api/v1/mcp/admin/services/" + draft["id"])
    assert detail_response.status_code == 200
    detail_body = detail_response.json()
    assert detail_body == {
        **draft,
        "observation": {
            **draft["observation"],
            "observed_at_ms": detail_body["observation"]["observed_at_ms"],
        },
    }
    for path in ("/api/v1/policies", "/api/v1/guardrails", "/api/v1/config/revisions"):
        other = client.get(path)
        assert other.status_code == 200, (path, other.text)
        assert marker not in other.text, path
    legacy = client.get("/api/v1/mcp-servers")
    assert legacy.status_code == 410


@pytest.mark.parametrize(
    "extra",
    [
        {"cmd": "/opt/evil-runtime-marker"},
        {"args": ["--evil-arg-marker"]},
        {"env": {"EVIL_ENV": "evil-env-value-marker"}},
        {"desired_state": "enabled"},
        {"enabled": True},
        {"secrets": {"access_token": "evil-secret-marker"}},
        {"source_digest": "sha256:" + "f" * 64},
    ],
)
def test_create_rejects_free_execution_fields_and_unknown_top_level_fields(
    client, engine_and_sessionmaker, extra
):
    _, factory = engine_and_sessionmaker
    _use_runtime(client, _fake())
    response = client.post("/api/v1/mcp/admin/services", json=_draft_body(**extra))
    assert response.status_code == 422, response.text
    body = response.json()
    assert body["code"] == "VALIDATION_ERROR"
    key = next(iter(extra))
    assert any(line.startswith(key + "：") for line in body["details"]["errors"]), body
    for value in (
        "evil-runtime-marker",
        "evil-arg-marker",
        "evil-env-value-marker",
        "evil-secret-marker",
    ):
        assert value not in response.text
    assert _counts(factory) == (0, 0, 0)


@pytest.mark.parametrize(
    "source_id,source_version,field",
    [
        ("unknown-source", "1.0.0", "source_id"),
        ("official-docs", "9.9.9", "source_version"),
        ("partner-search", "2026.12.0", "source_version"),
    ],
)
def test_create_rejects_unknown_or_unapproved_sources_with_field_errors(
    client, engine_and_sessionmaker, source_id, source_version, field
):
    _, factory = engine_and_sessionmaker
    _use_runtime(client, _fake())
    response = client.post(
        "/api/v1/mcp/admin/services",
        json=_draft_body(source_id=source_id, source_version=source_version),
    )
    assert response.status_code == 422, response.text
    body = response.json()
    assert body["code"] == "VALIDATION_ERROR"
    assert field in body["details"]["field_errors"], body
    assert any(line.startswith(field + "：") for line in body["details"]["errors"])
    assert _counts(factory) == (0, 0, 0)


@pytest.mark.parametrize(
    "params,field",
    [
        ({"collection": "handbook", "raw_command": "evil-param-marker"}, "params.raw_command"),
        ({}, "params.collection"),
        ({"collection": "x"}, "params.collection"),
        ({"collection": 12345}, "params.collection"),
        ({"collection": "handbook", "max_results": "evil-param-marker"}, "params.max_results"),
        ({"collection": "handbook", "max_results": True}, "params.max_results"),
        ({"collection": "handbook", "max_results": 0}, "params.max_results"),
        ({"collection": "handbook", "max_results": 51}, "params.max_results"),
        ({"collection": "handbook", "read_only": "evil-param-marker"}, "params.read_only"),
        ({"collection": "handbook", "scope": "evil-param-marker"}, "params.scope"),
    ],
)
def test_create_validates_template_params_and_reports_fields_without_echoing_values(
    client, engine_and_sessionmaker, params, field
):
    _, factory = engine_and_sessionmaker
    _use_runtime(client, _fake())
    response = client.post("/api/v1/mcp/admin/services", json=_draft_body(params=params))
    assert response.status_code == 422, response.text
    body = response.json()
    assert body["code"] == "VALIDATION_ERROR"
    assert field in body["details"]["field_errors"], body
    assert any(line.startswith(field + "：") for line in body["details"]["errors"])
    assert "evil-param-marker" not in response.text
    assert _counts(factory) == (0, 0, 0)


def test_create_rejects_non_object_params_and_duplicate_names_without_partial_writes(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    _use_runtime(client, _fake())
    bad = client.post("/api/v1/mcp/admin/services", json=_draft_body(params=["handbook"]))
    assert bad.status_code == 422, bad.text
    assert "params" in bad.json()["details"]["field_errors"]
    assert _counts(factory) == (0, 0, 0)
    first = client.post("/api/v1/mcp/admin/services", json=_draft_body())
    assert first.status_code == 201, first.text
    counts_after_first = _counts(factory)
    assert counts_after_first == (1, 1, 1)
    duplicate = client.post(
        "/api/v1/mcp/admin/services",
        json=_draft_body(description="重复名称的草稿", params={"collection": "other"}),
    )
    assert duplicate.status_code == 409, duplicate.text
    body = duplicate.json()
    assert body["code"] == "CONFLICT"
    assert body["details"]["field"] == "name"
    assert body["details"]["value"] == "文档检索"
    assert _counts(factory) == counts_after_first
    assert client.get("/api/v1/mcp/admin/services").json()["total"] == 1


# ------------------------------------------------------------------ edits / conflicts


def test_update_replaces_draft_with_new_version_history_and_audit_and_rejects_duplicate_name(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    _use_runtime(client, _fake())
    created = client.post("/api/v1/mcp/admin/services", json=_draft_body())
    assert created.status_code == 201, created.text
    draft_id = created.json()["id"]
    other = client.post(
        "/api/v1/mcp/admin/services",
        json=_draft_body(
            name="合作方检索",
            source_id="partner-search",
            source_version="2026.12.1",
            params={"workspace": "alpha", "region": "cn"},
        ),
    )
    assert other.status_code == 201, other.text
    other_id = other.json()["id"]
    response = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={
            "version": 1,
            "name": "文档检索（合作方）",
            "description": "切换到受管远端来源",
            "source_id": "partner-search",
            "source_version": "2026.12.1",
            "params": {"workspace": "alpha", "region": "intl", "timeout_seconds": 45},
        },
    )
    assert response.status_code == 200, response.text
    updated = response.json()
    assert updated["id"] == draft_id
    assert updated["version"] == 2
    assert updated["name"] == "文档检索（合作方）"
    assert updated["description"] == "切换到受管远端来源"
    assert updated["source_id"] == "partner-search"
    assert updated["source_version"] == "2026.12.1"
    assert updated["source_kind"] == "managed_https"
    assert updated["source_publisher"] == "Partner Search"
    assert updated["source_digest"] == DIGEST_B
    assert updated["source_protection_level"] == "managed_remote"
    assert updated["params"] == {"workspace": "alpha", "region": "intl", "timeout_seconds": 45}
    assert updated["desired_state"] == "disabled"
    assert updated["updated_by"] == _admin_username(factory)
    assert updated["created_at_ms"] == created.json()["created_at_ms"]
    assert updated["updated_at_ms"] >= created.json()["updated_at_ms"]
    with factory() as session:
        versions = session.scalars(
            select(McpServiceVersionORM)
            .where(McpServiceVersionORM.service_id == draft_id)
            .order_by(McpServiceVersionORM.version)
        ).all()
        assert [row.version for row in versions] == [1, 2]
        assert versions[0].name == "文档检索"
        assert versions[0].source_id == "official-docs"
        assert json.loads(versions[0].params_json)["collection"] == "handbook"
        assert versions[1].name == "文档检索（合作方）"
        assert versions[1].source_id == "partner-search"
        assert json.loads(versions[1].params_json)["region"] == "intl"
        audits = session.scalars(
            select(AuditLogORM)
            .where(AuditLogORM.entity_type == "mcp_service")
            .order_by(AuditLogORM.created_at_ms, AuditLogORM.id)
        ).all()
        assert len(audits) == 3
        update_audit = [row for row in audits if row.action == "update"][0]
        assert update_audit.entity_id == draft_id
        detail = json.loads(update_audit.detail_json)
        assert detail["result"] == "success"
        assert detail["source_id"] == "partner-search"
        assert detail["source_version"] == "2026.12.1"
        assert set(detail["changed_fields"]) == {"name", "description", "source", "params"}
        assert "alpha" not in update_audit.detail_json
    duplicate = client.patch(
        f"/api/v1/mcp/admin/services/{other_id}",
        json={"version": 1, "name": updated["name"]},
    )
    assert duplicate.status_code == 409, duplicate.text
    assert duplicate.json()["details"]["field"] == "name"
    assert duplicate.json()["details"]["value"] == "文档检索（合作方）"
    untouched = client.get(f"/api/v1/mcp/admin/services/{other_id}").json()
    assert untouched["name"] == "合作方检索"
    assert untouched["version"] == 1


def test_stale_draft_version_returns_conflict_without_overwrite_or_extra_writes(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    _use_runtime(client, _fake())
    created = client.post("/api/v1/mcp/admin/services", json=_draft_body()).json()
    draft_id = created["id"]
    first = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={"version": 1, "description": "第一次修改"},
    )
    assert first.status_code == 200, first.text
    assert first.json()["version"] == 2
    counts_before = _counts(factory)
    stale = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={
            "version": 1,
            "name": "stale-overwrite-marker",
            "description": "旧版本不应覆盖",
            "params": {"collection": "other"},
        },
    )
    assert stale.status_code == 409, stale.text
    body = stale.json()
    assert body["code"] == "CONFLICT"
    assert body["details"]["latest_version"] == 2
    assert body["details"]["your_version"] == 1
    assert body["details"]["updated_at_ms"] == first.json()["updated_at_ms"]
    assert "stale-overwrite-marker" not in stale.text
    current = client.get(f"/api/v1/mcp/admin/services/{draft_id}").json()
    assert current["version"] == 2
    assert current["description"] == "第一次修改"
    assert current["name"] == "文档检索"
    assert current["params"]["collection"] == "handbook"
    assert _counts(factory) == counts_before
    missing = client.patch(f"/api/v1/mcp/admin/services/{draft_id}", json={"description": "无版本"})
    assert missing.status_code == 422, missing.text
    assert any(line.startswith("version：") for line in missing.json()["details"]["errors"])
    zero = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}", json={"version": 0, "description": "零"}
    )
    assert zero.status_code == 422, zero.text
    not_found = client.patch(
        "/api/v1/mcp/admin/services/mcp_missing", json={"version": 1, "name": "x"}
    )
    assert not_found.status_code == 404, not_found.text


def test_update_validation_failure_does_not_partially_write_or_bump_version(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    _use_runtime(client, _fake())
    created = client.post("/api/v1/mcp/admin/services", json=_draft_body()).json()
    counts_before = _counts(factory)
    bad = client.patch(
        f"/api/v1/mcp/admin/services/{created['id']}",
        json={
            "version": 1,
            "description": "不应保存",
            "params": {"collection": "handbook", "max_results": "bad-marker"},
        },
    )
    assert bad.status_code == 422, bad.text
    assert "params.max_results" in bad.json()["details"]["field_errors"]
    assert "bad-marker" not in bad.text
    current = client.get(f"/api/v1/mcp/admin/services/{created['id']}").json()
    assert current["version"] == 1
    assert current["description"] == "搜索团队知识库"
    assert current["params"]["max_results"] == 5
    assert _counts(factory) == counts_before


def test_runtime_observation_changes_do_not_conflict_with_admin_draft_edit(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    fake = _fake()
    _use_runtime(client, fake)
    created = client.post("/api/v1/mcp/admin/services", json=_draft_body()).json()
    draft_id = created["id"]
    observed_unavailable = _source(
        availability=McpSourceAvailability.UNAVAILABLE,
        unavailable_reason="执行节点正在维护",
    )
    fake.set_sources((observed_unavailable,))
    listing = client.get("/api/v1/mcp/admin/services")
    assert listing.status_code == 200
    observed = listing.json()["items"][0]
    assert observed["version"] == created["version"] == 1
    assert observed["updated_at_ms"] == created["updated_at_ms"]
    assert observed["source_state"] == "unavailable"
    assert observed["source_state_reason"] == "执行节点正在维护"
    assert _counts(factory) == (1, 1, 1)
    patched = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={"version": 1, "description": "来源维护期间仍可保存停用草稿"},
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["version"] == 2
    assert patched.json()["source_state"] == "unavailable"
    assert patched.json()["desired_state"] == "disabled"


def test_revoked_source_allows_metadata_only_edit_and_requires_reselecting_for_source_change(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    fake = _fake()
    _use_runtime(client, fake)
    created = client.post("/api/v1/mcp/admin/services", json=_draft_body()).json()
    draft_id = created["id"]
    fake.set_sources((_partner_source(),))
    stale = client.get(f"/api/v1/mcp/admin/services/{draft_id}")
    assert stale.status_code == 200
    view = stale.json()
    assert view["version"] == 1
    assert view["source_id"] == "official-docs"
    assert view["source_state"] == "unapproved"
    assert "重新选择" in view["source_state_reason"]
    assert view["source_kind"] is None
    counts_before = _counts(factory)
    saved = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={"version": 1, "description": "来源撤销后仍可保存已校验模板的说明"},
    )
    assert saved.status_code == 200, saved.text
    saved_payload = saved.json()
    assert saved_payload["version"] == 2
    assert saved_payload["source_state"] == "unapproved"
    assert saved_payload["desired_state"] == "disabled"
    assert saved_payload["usable"] is False
    assert saved_payload["params"] == created["params"]
    assert _counts(factory) == (counts_before[0], counts_before[1] + 1, counts_before[2] + 1)
    # Changing unverified parameters or selecting an unapproved version is still atomic 422.
    refused = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={
            "version": saved_payload["version"],
            "name": "不应部分写入",
            "params": {**created["params"], "collection": "changed-offline"},
        },
    )
    assert refused.status_code == 422, refused.text
    assert "params" in refused.json()["details"]["field_errors"]
    assert _counts(factory) == (counts_before[0], counts_before[1] + 1, counts_before[2] + 1)
    reselected = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={
            "version": saved_payload["version"],
            "source_id": "partner-search",
            "source_version": "2026.12.1",
            "params": {"workspace": "beta", "region": "cn"},
        },
    )
    assert reselected.status_code == 200, reselected.text
    assert reselected.json()["version"] == 3
    assert reselected.json()["source_id"] == "partner-search"
    assert reselected.json()["source_state"] == "available"
    assert reselected.json()["params"] == {
        "workspace": "beta",
        "region": "cn",
        "timeout_seconds": 30,
    }


def test_unconfigured_runtime_lists_drafts_and_allows_metadata_only_non_executing_edit(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    fake = _fake()
    _use_runtime(client, fake)
    created = client.post("/api/v1/mcp/admin/services", json=_draft_body()).json()
    _use_runtime(
        client,
        _fake(
            state=McpRuntimeState(
                False,
                False,
                "unconfigured",
                False,
                "受控运行时尚未配置：MCP 能力未启用，不会启动本机程序或使用本地模拟运行时。",
                123,
            )
        ),
    )
    response = client.get("/api/v1/mcp/admin/services")
    assert response.status_code == 200, response.text
    draft = response.json()["items"][0]
    assert draft["version"] == created["version"]
    assert draft["desired_state"] == "disabled"
    assert draft["source_state"] == "unavailable"
    assert "未配置" in draft["source_state_reason"]
    assert draft["source_kind"] is None
    catalog = client.get("/api/v1/mcp/admin/sources").json()
    assert catalog["sources"] == []
    assert catalog["runtime"]["capability_enabled"] is False
    saved = client.patch(
        f"/api/v1/mcp/admin/services/{created['id']}",
        json={"version": 1, "name": "断线时仍可整理草稿", "description": "仅改名称和说明"},
    )
    assert saved.status_code == 200, saved.text
    payload = saved.json()
    assert payload["version"] == 2
    assert payload["name"] == "断线时仍可整理草稿"
    assert payload["description"] == "仅改名称和说明"
    assert payload["params"] == created["params"]
    assert payload["source_state"] == "unavailable"
    assert payload["desired_state"] == "disabled"
    assert payload["usable"] is False


# ------------------------------------------------------------------ audit read model


def test_audit_list_shows_mcp_service_actor_label_category_and_safe_detail(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    _use_runtime(client, _fake())
    created = client.post(
        "/api/v1/mcp/admin/services", json=_draft_body(params={"collection": "audit-safe-marker"})
    ).json()
    actor_name = created["created_by"]
    client.patch(
        f"/api/v1/mcp/admin/services/{created['id']}",
        json={"version": 1, "description": "更新后描述"},
    )
    listing = client.get("/api/v1/audit-logs", params={"category": "mcp"})
    assert listing.status_code == 200, listing.text
    items = listing.json()["items"]
    assert len(items) == 2
    by_action = {item["action"]: item for item in items}
    assert set(by_action) == {"create", "update"}
    for item in by_action.values():
        assert item["actor"] == actor_name
        assert item["target"] == created["id"]
        assert item["target_name"] == created["name"]
        assert item["category"] == "mcp"
        assert "受管服务草稿" in item["action_label"]
        detail = json.loads(item["detail"])
        assert detail["result"] == "success"
        assert detail["source_id"] == "official-docs"
        assert detail["source_version"] == "1.2.0"
    assert json.loads(by_action["update"]["detail"])["changed_fields"] == ["description"]
    for item in items:
        assert "audit-safe-marker" not in item["detail"]
        assert "access_token" not in item["detail"]
        assert "secret" not in item["detail"].lower()
