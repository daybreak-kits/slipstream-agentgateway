"""Ticket 04: write-only encrypted MCP secret bindings over real HTTP/SQLite."""

from __future__ import annotations

import json
import logging
import re
from dataclasses import replace as dataclass_replace

import pytest
from sqlalchemy import func, select, text
from tests.conftest import _app_client, make_admin, new_session_token

from l01_core.crypto import AesGcmBox
from l01_core.errors import AppError, ErrorCode
from l02_domain.mcp import (
    McpApprovedSource,
    McpParamKind,
    McpParamSpec,
    McpRuntimeState,
    McpSecretSlotSpec,
    McpSourceAvailability,
    McpSourceKind,
)
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime, default_fake_sources
from l03_adapters.mcp_runtime import UnconfiguredMcpRuntime
from l04_repo.orm import (
    AuditLogORM,
    ConfigRevisionORM,
    McpSecretBindingORM,
    McpServiceORM,
    McpServiceVersionORM,
    SettingsORM,
    UserORM,
)
from l05_service import mcp_secrets
from l06_api.deps import SESSION_COOKIE
from l06_api.mcp_runtime_factory import get_mcp_runtime

FIRST = "tok_MARKER_FIRST_7f3c9a2e1b4d6f80_ALPHA"
SECOND = "tok_MARKER_SECOND_5e8b1c4d2a9f7063_BETA"
THIRD = "tok_MARKER_THIRD_0a1b2c3d4e5f6071_GAMMA"
FOURTH = "tok_MARKER_FOURTH_9182736455aabbcc_DELTA"
BAD = "BAD_REJECTED_INPUT_MARKER_4e5f60718293"


def _doc_source() -> McpApprovedSource:
    return next(s for s in default_fake_sources() if s.source_id == "official-docs")


def _multi_source() -> McpApprovedSource:
    return McpApprovedSource(
        source_id="multi-secret",
        version="2.0.0",
        kind=McpSourceKind.MANAGED_PACKAGE,
        publisher="Slipstream 官方",
        digest="sha256:" + "d" * 64,
        protection_level="container",
        param_schema=(
            McpParamSpec(
                key="collection",
                label="知识库集合",
                kind=McpParamKind.STRING,
                required=True,
                min_length=2,
                max_length=64,
            ),
        ),
        secret_slots=(
            McpSecretSlotSpec(
                key="access_token",
                label="访问令牌",
                format="token",
                min_length=16,
                max_length=128,
            ),
            McpSecretSlotSpec(
                key="refresh_token",
                label="刷新令牌",
                format="token",
                min_length=16,
                max_length=128,
            ),
        ),
        availability=McpSourceAvailability.AVAILABLE,
    )


def _text_source() -> McpApprovedSource:
    return McpApprovedSource(
        source_id="free-text-secret",
        version="1.0.0",
        kind=McpSourceKind.MANAGED_HTTPS,
        publisher="Partner Search",
        digest="sha256:" + "e" * 64,
        protection_level="managed_remote",
        secret_slots=(McpSecretSlotSpec(key="credential", label="长凭据", format="text"),),
        availability=McpSourceAvailability.AVAILABLE,
    )


def _fake(*sources: McpApprovedSource, state: McpRuntimeState | None = None) -> FakeMcpRuntime:
    return FakeMcpRuntime(sources=sources or default_fake_sources(), state=state)


def _use_runtime(client, runtime) -> None:
    client.app.dependency_overrides[get_mcp_runtime] = lambda: runtime


def _draft_body(
    *,
    name: str = "文档检索",
    source_id: str = "official-docs",
    source_version: str = "1.2.0",
    params: dict | None = None,
) -> dict:
    return {
        "name": name,
        "description": "搜索团队知识库",
        "source_id": source_id,
        "source_version": source_version,
        "params": params if params is not None else {"collection": "handbook"},
    }


def _create(client, runtime: FakeMcpRuntime | None = None, **overrides) -> dict:
    if runtime is not None:
        _use_runtime(client, runtime)
    response = client.post("/api/v1/mcp/admin/services", json=_draft_body(**overrides))
    assert response.status_code == 201, response.text
    return response.json()


def _put(client, draft_id: str, version: int, changes: list[dict]):
    return client.put(
        f"/api/v1/mcp/admin/services/{draft_id}/secret-bindings",
        json={"version": version, "changes": changes},
    )


def _set(client, draft_id: str, slot_key: str, value: str, version: int = 1):
    return _put(
        client,
        draft_id,
        version,
        [{"slot_key": slot_key, "action": "set", "value": value}],
    )


def _replace(
    client, draft_id: str, slot_key: str, value: str, expected: int | None, version: int = 1
):
    item: dict = {"slot_key": slot_key, "action": "replace", "value": value}
    if expected is not None:
        item["expected_binding_version"] = expected
    return _put(client, draft_id, version, [item])


def _revoke(client, draft_id: str, slot_key: str, expected: int | None, version: int = 1):
    item: dict = {"slot_key": slot_key, "action": "revoke"}
    if expected is not None:
        item["expected_binding_version"] = expected
    return _put(client, draft_id, version, [item])


def _binding_rows(factory, service_id: str | None = None) -> list[dict]:
    with factory() as session:
        statement = select(McpSecretBindingORM).order_by(
            McpSecretBindingORM.service_id, McpSecretBindingORM.slot_key
        )
        if service_id is not None:
            statement = statement.where(McpSecretBindingORM.service_id == service_id)
        rows = session.scalars(statement).all()
        return [
            {
                "id": row.id,
                "service_id": row.service_id,
                "service_version": row.service_version,
                "slot_key": row.slot_key,
                "source_id": row.source_id,
                "source_version": row.source_version,
                "ciphertext": row.ciphertext,
                "crypto_version": row.crypto_version,
                "version": row.version,
                "version_id": row.version_id,
                "revoked_at_ms": row.revoked_at_ms,
                "created_by": row.created_by,
                "updated_by": row.updated_by,
                "created_at_ms": row.created_at_ms,
                "updated_at_ms": row.updated_at_ms,
            }
            for row in rows
        ]


def _active_rows(factory, service_id: str | None = None) -> list[dict]:
    return [row for row in _binding_rows(factory, service_id) if row["revoked_at_ms"] is None]


def _secret_audits(factory, service_id: str) -> list[dict]:
    with factory() as session:
        rows = session.scalars(
            select(AuditLogORM)
            .where(
                AuditLogORM.entity_type == "mcp_service",
                AuditLogORM.entity_id == service_id,
                AuditLogORM.action.in_(["set_secret", "replace_secret", "revoke_secret"]),
            )
            .order_by(AuditLogORM.created_at_ms, AuditLogORM.id)
        ).all()
        return [
            {
                "actor": row.actor,
                "action": row.action,
                "detail_json": row.detail_json,
                "detail": json.loads(row.detail_json or "{}"),
                "created_at_ms": row.created_at_ms,
            }
            for row in rows
        ]


def _audit_total(factory) -> int:
    with factory() as session:
        return int(session.scalar(select(func.count()).select_from(AuditLogORM)) or 0)


def _resolve(factory, service_id: str, source: McpApprovedSource, master_key: str = "test-secret"):
    with factory() as session:
        return mcp_secrets.resolve_service_secrets(
            session, service_id=service_id, approved_source=source, master_key=master_key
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
    with factory() as session:
        row = session.scalars(select(UserORM).where(UserORM.role == "admin")).first()
        assert row is not None
        return row.username


def test_set_binding_is_write_only_encrypted_domain_separated_and_metadata_only(
    client, engine_and_sessionmaker, caplog, capsys
):
    _, factory = engine_and_sessionmaker
    runtime = _fake()
    caplog.set_level(logging.DEBUG)
    draft = _create(client, runtime)
    draft_id = draft["id"]
    assert draft["secret_bindings"] == []

    before = None
    with factory() as session:
        settings_before = session.get(SettingsORM, 1)
        before = {
            "mcp_json": settings_before.mcp_json,
            "mcp_version": settings_before.mcp_version,
            "policy_json": settings_before.policy_json,
            "guardrail_json": settings_before.guardrail_json,
            "revisions": int(
                session.scalar(select(func.count()).select_from(ConfigRevisionORM)) or 0
            ),
        }

    response = _set(client, draft_id, "access_token", FIRST)
    assert response.status_code == 200, response.text
    assert FIRST not in response.text
    body = response.json()
    assert body["id"] == draft_id
    assert body["version"] == 1, "writing a secret must not advance or replace the draft version"
    assert body["desired_state"] == "disabled"
    assert len(body["secret_bindings"]) == 1
    binding = body["secret_bindings"][0]
    assert binding["slot_key"] == "access_token"
    assert binding["binding_version"] == 1
    assert re.fullmatch(r"v1_[0-9a-f]{64}", binding["version_id"]), binding["version_id"]
    assert binding["updated_at_ms"] > 0
    assert set(binding) == {"slot_key", "binding_version", "version_id", "updated_at_ms"}
    assert FIRST not in json.dumps(body, ensure_ascii=False)

    # Every management read gets the same redacted metadata only; no plaintext or ciphertext.
    for detail in (
        client.get(f"/api/v1/mcp/admin/services/{draft_id}"),
        client.get("/api/v1/mcp/admin/services"),
        client.get("/api/v1/mcp/admin/sources"),
    ):
        assert detail.status_code == 200, detail.text
        assert FIRST not in detail.text
        assert binding["version_id"] in detail.text or detail.request.url.path.endswith("/sources")

    rows = _binding_rows(factory, draft_id)
    assert len(rows) == 1
    row = rows[0]
    assert row["service_id"] == draft_id
    assert row["service_version"] == 1
    assert row["slot_key"] == "access_token"
    assert row["source_id"] == "official-docs"
    assert row["source_version"] == "1.2.0"
    assert row["crypto_version"] == "v1"
    assert row["version"] == 1
    assert row["version_id"] == binding["version_id"]
    assert row["revoked_at_ms"] is None
    assert row["created_by"] == _admin_username(factory)
    assert row["updated_by"] == row["created_by"]
    assert row["ciphertext"] != FIRST
    assert FIRST not in row["ciphertext"]
    assert len(row["ciphertext"]) > len(FIRST)
    for column, value in row.items():
        if isinstance(value, str):
            assert FIRST not in value, f"plaintext leaked into mcp_secret_bindings.{column}"
            assert value != "v1_" + FIRST
    assert row["ciphertext"] not in response.text
    with factory() as session:
        persisted = session.get(McpServiceORM, draft_id)
        assert persisted is not None
        assert FIRST not in (persisted.params_json or "")
        assert FIRST not in (persisted.description or "")
        versions = session.scalars(
            select(McpServiceVersionORM).where(McpServiceVersionORM.service_id == draft_id)
        ).all()
        assert len(versions) == 1
        for version_row in versions:
            for column in (
                version_row.name,
                version_row.description,
                version_row.params_json,
                version_row.source_id,
                version_row.source_version,
            ):
                assert FIRST not in (column or "")

    # Project existing authenticated encryption with its own domain key + row AAD.
    assert mcp_secrets.ENCRYPTION_KEY_LABEL != "oidc:v1"
    for wrong_box in (
        AesGcmBox("test-secret"),
        AesGcmBox("test-secret:oidc:v1"),
        AesGcmBox("test-secret:" + mcp_secrets.ENCRYPTION_KEY_LABEL),
    ):
        with pytest.raises(AppError) as caught:
            wrong_box.decrypt(row["ciphertext"])
        assert FIRST not in caught.value.message

    source = _doc_source()
    with factory() as session:
        resolved = mcp_secrets.resolve_service_secrets(
            session, service_id=draft_id, approved_source=source, master_key="test-secret"
        )
    assert resolved == {"access_token": FIRST}
    with factory() as session:
        with pytest.raises(AppError) as caught:
            mcp_secrets.resolve_service_secrets(
                session, service_id=draft_id, approved_source=source, master_key="wrong-master"
            )
    assert caught.value.code == ErrorCode.CRYPTO_FAILED
    assert FIRST not in caught.value.message

    # Successful changes are audited without the value; failures below never echo it.
    audits = _secret_audits(factory, draft_id)
    assert len(audits) == 1
    audit = audits[0]
    assert audit["actor"] == _admin_username(factory)
    assert audit["action"] == "set_secret"
    assert FIRST not in audit["detail_json"]
    assert audit["detail"]["result"] == "success"
    assert audit["detail"]["slot_key"] == "access_token"
    assert audit["detail"]["operation"] == "set"
    assert audit["detail"]["binding_version"] == 1
    assert audit["detail"]["version_id"] == binding["version_id"]
    assert audit["detail"]["updated_at_ms"] == binding["updated_at_ms"]
    assert "ciphertext" not in audit["detail_json"].lower()
    audit_list = client.get("/api/v1/audit-logs", params={"action": "set_secret"})
    assert audit_list.status_code == 200, audit_list.text
    assert FIRST not in audit_list.text
    items = [item for item in audit_list.json()["items"] if item["target"] == draft_id]
    assert len(items) == 1
    assert items[0]["action_label"] == "设置服务秘密"
    assert items[0]["category"] == "mcp"

    # Normal configuration, settings, revisions and retired routes never receive the secret.
    with factory() as session:
        settings_after = session.get(SettingsORM, 1)
        assert settings_after.mcp_json == before["mcp_json"]
        assert settings_after.mcp_version == before["mcp_version"]
        assert settings_after.policy_json == before["policy_json"]
        assert settings_after.guardrail_json == before["guardrail_json"]
        assert (
            int(session.scalar(select(func.count()).select_from(ConfigRevisionORM)) or 0)
            == before["revisions"]
        )
    for path in (
        "/api/v1/settings",
        "/api/v1/policies",
        "/api/v1/mcp-servers",
    ):
        legacy = client.get(path)
        assert FIRST not in legacy.text
    assert client.get("/api/v1/mcp-servers").status_code == 410
    assert not any(
        FIRST in str(value)
        for record in caplog.records
        for value in (record.getMessage(), record.msg, record.args)
    )
    captured = capsys.readouterr()
    assert FIRST not in captured.out and FIRST not in captured.err


@pytest.mark.parametrize(
    "granted",
    [
        ["mcp:use"],
        ["audits:read"],
        ["policies:read"],
        ["policies:read", "policies:write", "config:read", "config:write"],
        ["settings:read", "settings:write", "audits:read", "mcp:use"],
    ],
)
def test_only_mcp_manage_can_write_or_read_secret_metadata(
    client, engine_and_sessionmaker, granted
):
    _, factory = engine_and_sessionmaker
    runtime = _fake()
    _use_runtime(client, runtime)
    draft = _create(client, runtime)
    draft_id = draft["id"]
    assert _set(client, draft_id, "access_token", FIRST).status_code == 200
    binding = client.get(f"/api/v1/mcp/admin/services/{draft_id}").json()["secret_bindings"][0]
    audits_before = _audit_total(factory)

    slug = "-".join(granted).replace(":", "_").replace("*", "all")
    actor = _client_with_role(
        client,
        factory,
        role_name=("Deny-" + slug)[:60],
        permissions=granted,
        username="denied-" + slug[:40],
    )
    _use_runtime(actor, runtime)
    for path in (
        f"/api/v1/mcp/admin/services/{draft_id}",
        "/api/v1/mcp/admin/services",
    ):
        read = actor.get(path)
        assert read.status_code == 403, (path, read.text)
        assert FIRST not in read.text
        assert binding["version_id"] not in read.text
        assert "secret_bindings" not in read.text
    attempts = [
        _set(actor, draft_id, "access_token", SECOND),
        _replace(actor, draft_id, "access_token", SECOND, 1),
        _revoke(actor, draft_id, "access_token", 1),
    ]
    for attempt in attempts:
        assert attempt.status_code == 403, attempt.text
        assert FIRST not in attempt.text and SECOND not in attempt.text
        assert binding["version_id"] not in attempt.text
        assert "secret_bindings" not in attempt.text
    assert _audit_total(factory) == audits_before
    assert _resolve(factory, draft_id, _doc_source()) == {"access_token": FIRST}
    row = _active_rows(factory, draft_id)[0]
    assert row["version_id"] == binding["version_id"]
    assert row["version"] == 1


def test_anonymous_and_only_mcp_manage_boundaries(client, engine_and_sessionmaker, anon_client):
    _, factory = engine_and_sessionmaker
    runtime = _fake()
    _use_runtime(client, runtime)
    _use_runtime(anon_client, runtime)
    draft = _create(client, runtime)
    draft_id = draft["id"]
    body = {
        "version": 1,
        "changes": [{"slot_key": "access_token", "action": "set", "value": FIRST}],
    }
    for client_obj in (anon_client,):
        response = client_obj.put(
            f"/api/v1/mcp/admin/services/{draft_id}/secret-bindings", json=body
        )
        assert response.status_code == 401, response.text
        assert FIRST not in response.text
    assert _binding_rows(factory, draft_id) == []

    manager = _client_with_role(
        client,
        factory,
        role_name="OnlyMcpManage",
        permissions=["mcp:manage"],
        username="only-mcp-manage",
    )
    _use_runtime(manager, runtime)
    assert manager.get("/api/v1/policies").status_code == 403
    allowed = _set(manager, draft_id, "access_token", FIRST)
    assert allowed.status_code == 200, allowed.text
    assert FIRST not in allowed.text
    assert allowed.json()["secret_bindings"][0]["slot_key"] == "access_token"
    assert manager.get(f"/api/v1/mcp/admin/services/{draft_id}").status_code == 200


def test_unconfigured_runtime_rejects_set_or_replace_but_still_allows_explicit_revoke(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = _fake()
    _use_runtime(client, runtime)
    draft = _create(client, runtime)
    draft_id = draft["id"]
    assert _set(client, draft_id, "access_token", FIRST).status_code == 200
    metadata = client.get(f"/api/v1/mcp/admin/services/{draft_id}").json()["secret_bindings"][0]

    _use_runtime(client, UnconfiguredMcpRuntime())
    listing = client.get("/api/v1/mcp/admin/services")
    assert listing.status_code == 200, listing.text
    assert FIRST not in listing.text
    item = next(row for row in listing.json()["items"] if row["id"] == draft_id)
    assert item["source_state"] == "unavailable"
    assert item["secret_bindings"] == [metadata], (
        "metadata stays visible while source is unavailable"
    )

    denied_set = _set(client, draft_id, "access_token", SECOND)
    assert denied_set.status_code == 422, denied_set.text
    assert "source_id" in denied_set.json()["details"]["field_errors"]
    assert FIRST not in denied_set.text and SECOND not in denied_set.text
    denied_replace = _replace(client, draft_id, "access_token", SECOND, 1)
    assert denied_replace.status_code == 422, denied_replace.text
    assert FIRST not in denied_replace.text and SECOND not in denied_replace.text
    assert _resolve(factory, draft_id, _doc_source()) == {"access_token": FIRST}

    revoked = _revoke(client, draft_id, "access_token", 1)
    assert revoked.status_code == 200, revoked.text
    assert FIRST not in revoked.text
    assert revoked.json()["secret_bindings"] == []
    assert _resolve(factory, draft_id, _doc_source()) == {}


def test_replace_is_explicit_version_guarded_and_changes_only_the_target_binding(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = _fake()
    _use_runtime(client, runtime)
    first = _create(client, runtime, name="服务甲")
    second = _create(client, runtime, name="服务乙")
    first_id, second_id = first["id"], second["id"]
    assert _set(client, first_id, "access_token", FIRST).status_code == 200
    assert _set(client, second_id, "access_token", SECOND).status_code == 200
    first_meta = _active_rows(factory, first_id)[0]
    second_meta = _active_rows(factory, second_id)[0]
    original_ciphertext = first_meta["ciphertext"]
    initial_audits = _audit_total(factory)
    out_of_scope_marker = "tok_SHOULD_NOT_BE_WRITTEN_1234567890"

    # Explicit action: "set" never silently overwrites an existing binding.
    already = _set(client, first_id, "access_token", THIRD)
    assert already.status_code == 409, already.text
    assert already.json()["code"] == "CONFLICT"
    details = already.json()["details"]
    assert details["entity"] == "MCP 服务秘密绑定"
    assert details["reason"] == "already_set"
    assert details["latest_binding_version"] == 1
    assert all(marker not in already.text for marker in (FIRST, THIRD))

    # Replace carries both the current draft version and the current binding version.
    for response in (
        _replace(client, first_id, "access_token", THIRD, None),
        _revoke(client, first_id, "access_token", None),
    ):
        assert response.status_code == 422, response.text
        assert "expected_binding_version" in response.text
        assert all(marker not in response.text for marker in (FIRST, THIRD))
    stale_replace = _replace(client, first_id, "access_token", THIRD, 2)
    assert stale_replace.status_code == 409, stale_replace.text
    assert stale_replace.json()["details"]["reason"] == "version_mismatch"
    assert stale_replace.json()["details"]["latest_binding_version"] == 1
    assert all(marker not in stale_replace.text for marker in (FIRST, THIRD))
    stale_revoke = _revoke(client, first_id, "access_token", 2)
    assert stale_revoke.status_code == 409, stale_revoke.text
    assert all(marker not in stale_revoke.text for marker in (FIRST, THIRD))
    assert _audit_total(factory) == initial_audits
    assert _active_rows(factory, first_id)[0]["ciphertext"] == original_ciphertext
    assert _resolve(factory, first_id, _doc_source()) == {"access_token": FIRST}
    assert _resolve(factory, second_id, _doc_source()) == {"access_token": SECOND}

    # A proper replace rotates only the target service/slot and creates a new irreversible tag.
    replaced = _replace(client, first_id, "access_token", THIRD, 1)
    assert replaced.status_code == 200, replaced.text
    assert all(marker not in replaced.text for marker in (FIRST, THIRD))
    assert replaced.json()["version"] == 1
    new_meta = replaced.json()["secret_bindings"][0]
    assert new_meta["binding_version"] == 2
    assert new_meta["version_id"] != first_meta["version_id"]
    assert new_meta["updated_at_ms"] >= first_meta["updated_at_ms"]
    assert re.fullmatch(r"v1_[0-9a-f]{64}", new_meta["version_id"])
    first_row = _active_rows(factory, first_id)[0]
    assert first_row["version"] == 2
    assert first_row["ciphertext"] != original_ciphertext
    assert FIRST not in first_row["ciphertext"] and THIRD not in first_row["ciphertext"]
    assert first_row["version_id"] == new_meta["version_id"]
    second_row = _active_rows(factory, second_id)[0]
    assert second_row["ciphertext"] == second_meta["ciphertext"]
    assert second_row["version_id"] == second_meta["version_id"]
    assert second_row["version"] == 1
    assert _resolve(factory, first_id, _doc_source()) == {"access_token": THIRD}
    assert _resolve(factory, second_id, _doc_source()) == {"access_token": SECOND}
    read = client.get(f"/api/v1/mcp/admin/services/{first_id}")
    assert read.status_code == 200
    assert FIRST not in read.text and THIRD not in read.text
    assert read.json()["secret_bindings"] == [new_meta]
    assert client.get(f"/api/v1/mcp/admin/services/{second_id}").json()["secret_bindings"] == [
        {
            "slot_key": "access_token",
            "binding_version": 1,
            "version_id": second_meta["version_id"],
            "updated_at_ms": second_meta["updated_at_ms"],
        }
    ]

    # Same plaintext still yields a new version/tag; stale v1 cannot overwrite.
    again = _replace(client, first_id, "access_token", THIRD, 2)
    assert again.status_code == 200, again.text
    again_meta = again.json()["secret_bindings"][0]
    assert again_meta["binding_version"] == 3
    assert again_meta["version_id"] != new_meta["version_id"]
    assert THIRD not in again.text
    old_again = _replace(client, first_id, "access_token", FOURTH, 1)
    assert old_again.status_code == 409, old_again.text
    assert FOURTH not in old_again.text
    assert _resolve(factory, first_id, _doc_source()) == {"access_token": THIRD}
    assert out_of_scope_marker not in client.get("/api/v1/mcp/admin/services").text

    audits = _secret_audits(factory, first_id)
    assert [item["action"] for item in audits] == ["set_secret", "replace_secret", "replace_secret"]
    assert [item["detail"]["binding_version"] for item in audits] == [1, 2, 3]
    assert [item["detail"]["version_id"] for item in audits] == [
        first_meta["version_id"],
        new_meta["version_id"],
        again_meta["version_id"],
    ]
    for item in audits:
        assert item["detail"]["result"] == "success"
        assert all(marker not in item["detail_json"] for marker in (FIRST, THIRD, FOURTH))


def test_revoke_erases_material_blocks_stale_versions_and_allows_clean_reset(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = _fake()
    _use_runtime(client, runtime)
    draft = _create(client, runtime)
    draft_id = draft["id"]
    unbound_replace = _replace(client, draft_id, "access_token", FIRST, 1)
    assert unbound_replace.status_code == 409, unbound_replace.text
    assert unbound_replace.json()["details"]["reason"] == "not_set"
    assert FIRST not in unbound_replace.text
    unbound_revoke = _revoke(client, draft_id, "access_token", 1)
    assert unbound_revoke.status_code == 409, unbound_revoke.text
    assert _binding_rows(factory, draft_id) == []
    assert _secret_audits(factory, draft_id) == []

    assert _set(client, draft_id, "access_token", FIRST).status_code == 200
    old = _active_rows(factory, draft_id)[0]
    revoked = _revoke(client, draft_id, "access_token", 1)
    assert revoked.status_code == 200, revoked.text
    assert FIRST not in revoked.text
    assert revoked.json()["secret_bindings"] == []
    read = client.get(f"/api/v1/mcp/admin/services/{draft_id}")
    assert read.status_code == 200 and FIRST not in read.text
    assert read.json()["secret_bindings"] == []
    assert _resolve(factory, draft_id, _doc_source()) == {}

    # Revocation removes the credential material; only a non-sensitive revision floor remains.
    rows = _binding_rows(factory, draft_id)
    assert len(rows) == 1
    tombstone = rows[0]
    assert tombstone["revoked_at_ms"] is not None
    assert tombstone["ciphertext"] == ""
    assert tombstone["version_id"] == ""
    assert tombstone["version"] == old["version"] == 1
    for value in tombstone.values():
        if isinstance(value, str):
            assert FIRST not in value
            assert old["ciphertext"] not in value
    assert _active_rows(factory, draft_id) == []

    # Stale v1 revoke/replace stay stale after re-set; versions never reuse v1.
    reset = _set(client, draft_id, "access_token", FOURTH)
    assert reset.status_code == 200, reset.text
    assert FOURTH not in reset.text
    reset_meta = reset.json()["secret_bindings"][0]
    assert reset_meta["binding_version"] == 2
    assert reset_meta["version_id"] != old["version_id"]
    assert _resolve(factory, draft_id, _doc_source()) == {"access_token": FOURTH}
    for response in (
        _replace(client, draft_id, "access_token", THIRD, 1),
        _revoke(client, draft_id, "access_token", 1),
    ):
        assert response.status_code == 409, response.text
        assert THIRD not in response.text and FOURTH not in response.text
    assert _resolve(factory, draft_id, _doc_source()) == {"access_token": FOURTH}

    final_revoke = _revoke(client, draft_id, "access_token", 2)
    assert final_revoke.status_code == 200, final_revoke.text
    assert final_revoke.json()["secret_bindings"] == []
    audits = _secret_audits(factory, draft_id)
    assert [item["action"] for item in audits] == [
        "set_secret",
        "revoke_secret",
        "set_secret",
        "revoke_secret",
    ]
    assert [item["detail"]["binding_version"] for item in audits] == [1, 1, 2, 2]
    assert audits[1]["detail"]["version_id"] == old["version_id"]
    assert audits[2]["detail"]["version_id"] == reset_meta["version_id"]
    for item in audits:
        assert all(marker not in item["detail_json"] for marker in (FIRST, FOURTH, THIRD))
    audit_list = client.get("/api/v1/audit-logs", params={"action": "revoke_secret"})
    assert audit_list.status_code == 200
    assert audit_list.text.count("撤销服务秘密") >= 2
    assert FIRST not in audit_list.text and FOURTH not in audit_list.text

    # The database cascades binding rows (including tombstones) when the service row is deleted.
    with factory() as session:
        if session.bind is not None and session.bind.dialect.name == "sqlite":
            session.execute(text("PRAGMA foreign_keys=ON"))
        service = session.get(McpServiceORM, draft_id)
        assert service is not None
        session.delete(service)
        session.commit()
    assert _binding_rows(factory, draft_id) == []


def test_invalid_values_actions_and_versions_never_echo_input_or_change_state(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = _fake(_doc_source(), _text_source())
    _use_runtime(client, runtime)
    draft = _create(client, runtime)
    draft_id = draft["id"]
    assert _set(client, draft_id, "access_token", FIRST).status_code == 200
    before_row = _active_rows(factory, draft_id)[0]
    before_audits = _audit_total(factory)
    before_meta = client.get(f"/api/v1/mcp/admin/services/{draft_id}").json()["secret_bindings"]

    invalid_values: list[object] = [
        None,
        "",
        "   ",
        12345,
        True,
        {"nested": BAD},
        [BAD],
        BAD + " " + "space",
        BAD + "\nnext-line",
        BAD + "中文",
        BAD + "x" * 5000,
        "x" * 5000 + BAD,
    ]
    for value in invalid_values:
        response = _replace(client, draft_id, "access_token", value, 1)  # type: ignore[arg-type]
        assert response.status_code == 422, (value, response.text)
        body = response.json()
        assert body["code"] == "VALIDATION_ERROR"
        assert BAD not in response.text, "rejected input must never be echoed"
        assert FIRST not in response.text, "old stored value must never be echoed by errors"
        assert body["details"]["field_errors"], body
    # Missing value field as well.
    missing = _put(
        client,
        draft_id,
        1,
        [{"slot_key": "access_token", "action": "replace", "expected_binding_version": 1}],
    )
    assert missing.status_code == 422 and BAD not in missing.text and FIRST not in missing.text
    short_rejected = "SHORT_REJECT_12"
    short = _replace(client, draft_id, "access_token", short_rejected, 1)
    assert short.status_code == 422, short.text
    assert short_rejected not in short.text and FIRST not in short.text

    # Overlong is also capped for templates that declare no max_length.
    text_draft = _create(
        client,
        runtime,
        name="自由文本凭据",
        source_id="free-text-secret",
        source_version="1.0.0",
        params={},
    )
    too_long = BAD + "z" * 5000
    over = _set(client, text_draft["id"], "credential", too_long)
    assert over.status_code == 422, over.text
    assert BAD not in over.text
    assert _binding_rows(factory, text_draft["id"]) == []
    before_audits = _audit_total(factory)

    # Unknown slots, duplicates, wrong actions, extra fields and forbidden payloads.
    unknown = _put(
        client,
        draft_id,
        1,
        [
            {
                "slot_key": "unknown_" + BAD,
                "action": "replace",
                "value": THIRD,
                "expected_binding_version": 1,
            }
        ],
    )
    assert unknown.status_code == 422, unknown.text
    assert all(marker not in unknown.text for marker in (BAD, THIRD, FIRST))

    duplicate = _put(
        client,
        draft_id,
        1,
        [
            {
                "slot_key": "access_token",
                "action": "replace",
                "value": BAD + "_1",
                "expected_binding_version": 1,
            },
            {"slot_key": "access_token", "action": "revoke", "expected_binding_version": 1},
        ],
    )
    assert duplicate.status_code == 422, duplicate.text
    assert BAD not in duplicate.text and FIRST not in duplicate.text

    for raw_body in (
        {"version": 1, "changes": [{"slot_key": "access_token", "action": "upsert", "value": BAD}]},
        {
            "version": 1,
            "changes": [
                {
                    "slot_key": "access_token",
                    "action": "replace",
                    "value": BAD,
                    "expected_binding_version": 1,
                    "mask": BAD,
                }
            ],
        },
        {
            "version": True,
            "changes": [
                {
                    "slot_key": "access_token",
                    "action": "replace",
                    "value": BAD,
                    "expected_binding_version": 1,
                }
            ],
        },
        {"version": 1, "changes": []},
        {
            "version": 1,
            "changes": [
                {
                    "slot_key": "access_token",
                    "action": "revoke",
                    "value": BAD,
                    "expected_binding_version": 1,
                }
            ],
        },
        {
            "version": 1,
            "changes": [
                {
                    "slot_key": "access_token",
                    "action": "set",
                    "value": SECOND,
                    "expected_binding_version": 1,
                }
            ],
        },
        {
            "version": 1,
            "changes": [
                {
                    "slot_key": "access_token",
                    "action": "replace",
                    "value": SECOND,
                    "expected_binding_version": True,
                }
            ],
        },
        {
            "version": 1,
            "changes": [
                {"slot_key": "access_token", "action": "revoke", "expected_binding_version": 0}
            ],
        },
    ):
        raw = client.put(f"/api/v1/mcp/admin/services/{draft_id}/secret-bindings", json=raw_body)
        assert raw.status_code == 422, (raw_body, raw.text)
        assert BAD not in raw.text and FIRST not in raw.text and SECOND not in raw.text

    # Direct service invocation with non-list/empty changes stays closed too.
    with factory() as session:
        with pytest.raises(AppError) as caught:
            from l05_service import mcp_services

            mcp_services.apply_secret_binding_changes(
                session, runtime, draft_id, version=1, changes=[], actor="admin"
            )
        assert caught.value.code == ErrorCode.VALIDATION_ERROR

    assert _audit_total(factory) == before_audits
    after_row = _active_rows(factory, draft_id)[0]
    assert after_row["ciphertext"] == before_row["ciphertext"]
    assert after_row["version_id"] == before_row["version_id"]
    assert after_row["version"] == 1
    assert _resolve(factory, draft_id, _doc_source()) == {"access_token": FIRST}
    assert (
        client.get(f"/api/v1/mcp/admin/services/{draft_id}").json()["secret_bindings"]
        == before_meta
    )


def test_multi_slot_writes_are_atomic_on_validation_and_version_conflict(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = _fake(_multi_source())
    _use_runtime(client, runtime)
    draft = _create(
        client,
        runtime,
        name="多秘密服务",
        source_id="multi-secret",
        source_version="2.0.0",
    )
    draft_id = draft["id"]

    # One good slot plus one invalid slot: no half-written set and no audit.
    bad_set = _put(
        client,
        draft_id,
        1,
        [
            {"slot_key": "access_token", "action": "set", "value": FIRST},
            {"slot_key": "refresh_token", "action": "set", "value": "too-short"},
        ],
    )
    assert bad_set.status_code == 422, bad_set.text
    assert FIRST not in bad_set.text
    assert _binding_rows(factory, draft_id) == []
    assert _secret_audits(factory, draft_id) == []
    assert _resolve(factory, draft_id, _multi_source()) == {}

    created = _put(
        client,
        draft_id,
        1,
        [
            {"slot_key": "access_token", "action": "set", "value": FIRST},
            {"slot_key": "refresh_token", "action": "set", "value": SECOND},
        ],
    )
    assert created.status_code == 200, created.text
    assert FIRST not in created.text and SECOND not in created.text
    metas = {item["slot_key"]: item for item in created.json()["secret_bindings"]}
    assert set(metas) == {"access_token", "refresh_token"}
    assert metas["access_token"]["binding_version"] == 1
    assert metas["refresh_token"]["binding_version"] == 1
    assert metas["access_token"]["version_id"] != metas["refresh_token"]["version_id"]
    assert _resolve(factory, draft_id, _multi_source()) == {
        "access_token": FIRST,
        "refresh_token": SECOND,
    }
    before_rows = {row["slot_key"]: row for row in _active_rows(factory, draft_id)}
    audits_before = _audit_total(factory)
    assert len(_secret_audits(factory, draft_id)) == 2

    # First operation is valid, second is stale: neither applies.
    stale_mixed = _put(
        client,
        draft_id,
        1,
        [
            {
                "slot_key": "access_token",
                "action": "replace",
                "value": THIRD,
                "expected_binding_version": 1,
            },
            {
                "slot_key": "refresh_token",
                "action": "replace",
                "value": FOURTH,
                "expected_binding_version": 9,
            },
        ],
    )
    assert stale_mixed.status_code == 409, stale_mixed.text
    assert all(marker not in stale_mixed.text for marker in (FIRST, SECOND, THIRD, FOURTH))
    for row in _active_rows(factory, draft_id):
        assert row["ciphertext"] == before_rows[row["slot_key"]]["ciphertext"]
        assert row["version_id"] == before_rows[row["slot_key"]]["version_id"]
        assert row["version"] == 1
    assert _audit_total(factory) == audits_before
    assert _resolve(factory, draft_id, _multi_source()) == {
        "access_token": FIRST,
        "refresh_token": SECOND,
    }

    # First replace is valid, second is invalid-shaped: neither applies.
    invalid_mixed = _put(
        client,
        draft_id,
        1,
        [
            {
                "slot_key": "access_token",
                "action": "replace",
                "value": THIRD,
                "expected_binding_version": 1,
            },
            {
                "slot_key": "refresh_token",
                "action": "revoke",
                "expected_binding_version": 1,
                "value": FOURTH,
            },
        ],
    )
    assert invalid_mixed.status_code == 422, invalid_mixed.text
    assert all(marker not in invalid_mixed.text for marker in (FIRST, SECOND, THIRD, FOURTH))
    assert _audit_total(factory) == audits_before
    assert _resolve(factory, draft_id, _multi_source()) == {
        "access_token": FIRST,
        "refresh_token": SECOND,
    }

    # A valid mixed transaction replaces target slot and explicitly revokes the other together.
    mixed = _put(
        client,
        draft_id,
        1,
        [
            {
                "slot_key": "access_token",
                "action": "replace",
                "value": THIRD,
                "expected_binding_version": 1,
            },
            {"slot_key": "refresh_token", "action": "revoke", "expected_binding_version": 1},
        ],
    )
    assert mixed.status_code == 200, mixed.text
    assert all(marker not in mixed.text for marker in (FIRST, SECOND, THIRD))
    final_meta = mixed.json()["secret_bindings"]
    assert len(final_meta) == 1
    assert final_meta[0]["slot_key"] == "access_token"
    assert final_meta[0]["binding_version"] == 2
    assert _resolve(factory, draft_id, _multi_source()) == {"access_token": THIRD}
    rows = {row["slot_key"]: row for row in _binding_rows(factory, draft_id)}
    assert rows["refresh_token"]["revoked_at_ms"] is not None
    assert rows["refresh_token"]["ciphertext"] == "" and rows["refresh_token"]["version_id"] == ""
    actions = [item["action"] for item in _secret_audits(factory, draft_id)]
    assert actions == ["set_secret", "set_secret", "replace_secret", "revoke_secret"]


def test_draft_patch_carries_same_source_bindings_and_source_change_never_reuses_them(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    source_old = _doc_source()
    source_new = dataclass_replace(source_old, version="1.3.0")
    runtime = _fake(source_old, source_new)
    _use_runtime(client, runtime)
    draft = _create(client, runtime)
    draft_id = draft["id"]
    created = _set(client, draft_id, "access_token", FIRST)
    assert created.status_code == 200, created.text
    meta = created.json()["secret_bindings"][0]
    row_before = _active_rows(factory, draft_id)[0]

    # Same-source edit advances the draft snapshot but carries the binding unchanged.
    patched = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={"version": 1, "description": "修改说明", "params": {"collection": "other"}},
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["version"] == 2
    assert FIRST not in patched.text
    assert patched.json()["secret_bindings"] == [meta]
    row_after_patch = _active_rows(factory, draft_id)[0]
    assert row_after_patch["service_version"] == 2
    assert row_after_patch["version"] == 1
    assert row_after_patch["version_id"] == row_before["version_id"]
    assert row_after_patch["ciphertext"] == row_before["ciphertext"]
    assert row_after_patch["updated_at_ms"] == row_before["updated_at_ms"]
    assert row_after_patch["updated_by"] == row_before["updated_by"]
    assert _resolve(factory, draft_id, source_old) == {"access_token": FIRST}
    assert [a["action"] for a in _secret_audits(factory, draft_id)] == ["set_secret"]

    # Old draft version can no longer mutate secrets, even with otherwise valid binding version.
    stale_secret = _replace(client, draft_id, "access_token", SECOND, 1, version=1)
    assert stale_secret.status_code == 409, stale_secret.text
    assert "latest_version" in stale_secret.json()["details"]
    assert SECOND not in stale_secret.text and FIRST not in stale_secret.text
    assert _resolve(factory, draft_id, source_old) == {"access_token": FIRST}

    # Correct draft version still checks the independent binding version.
    replaced = _replace(client, draft_id, "access_token", SECOND, 1, version=2)
    assert replaced.status_code == 200, replaced.text
    assert replaced.json()["version"] == 2
    assert replaced.json()["secret_bindings"][0]["binding_version"] == 2
    assert _resolve(factory, draft_id, source_old) == {"access_token": SECOND}

    # Changing source coordinates creates a new draft snapshot with no inherited credential.
    moved = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={"version": 2, "source_version": "1.3.0"},
    )
    assert moved.status_code == 200, moved.text
    assert moved.json()["version"] == 3
    assert moved.json()["source_version"] == "1.3.0"
    assert moved.json()["secret_bindings"] == []
    assert SECOND not in moved.text and FIRST not in moved.text
    for row in _binding_rows(factory, draft_id):
        assert row["service_version"] == 2
        assert row["source_version"] == "1.2.0"
    assert _resolve(factory, draft_id, source_new) == {}
    with factory() as session, pytest.raises(AppError) as caught:
        mcp_secrets.resolve_service_secrets(
            session, service_id=draft_id, approved_source=source_old, master_key="test-secret"
        )
    assert caught.value.code == ErrorCode.CONFLICT
    assert SECOND not in caught.value.message

    # New source coordinate can bind fresh; unique slot identity per snapshot is preserved.
    new_bind = _set(client, draft_id, "access_token", THIRD, version=3)
    assert new_bind.status_code == 200, new_bind.text
    assert new_bind.json()["secret_bindings"][0]["binding_version"] == 1
    assert _resolve(factory, draft_id, source_new) == {"access_token": THIRD}

    # Stale draft edits cannot overwrite; bindings stay attached to the current snapshot.
    stale_patch = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}", json={"version": 2, "name": "过期覆盖"}
    )
    assert stale_patch.status_code == 409, stale_patch.text
    assert _resolve(factory, draft_id, source_new) == {"access_token": THIRD}


def test_internal_resolver_is_target_scoped_source_bound_and_tamper_evident(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = _fake()
    _use_runtime(client, runtime)
    first = _create(client, runtime, name="解析服务甲")
    second = _create(client, runtime, name="解析服务乙")
    first_id, second_id = first["id"], second["id"]
    assert _set(client, first_id, "access_token", FIRST).status_code == 200
    assert _set(client, second_id, "access_token", SECOND).status_code == 200
    source = _doc_source()
    assert _resolve(factory, first_id, source) == {"access_token": FIRST}
    assert _resolve(factory, second_id, source) == {"access_token": SECOND}

    wrong_source = dataclass_replace(source, version="9.9.9")
    with factory() as session, pytest.raises(AppError) as caught:
        mcp_secrets.resolve_service_secrets(
            session, service_id=first_id, approved_source=wrong_source, master_key="test-secret"
        )
    assert caught.value.code == ErrorCode.CONFLICT
    assert FIRST not in caught.value.message and SECOND not in caught.value.message

    no_slots = dataclass_replace(source, secret_slots=())
    assert _resolve(factory, first_id, no_slots) == {}
    with factory() as session:
        with pytest.raises(AppError) as caught_missing:
            mcp_secrets.resolve_service_secrets(
                session, service_id="mcp_missing", approved_source=source, master_key="test-secret"
            )
    assert caught_missing.value.code == ErrorCode.NOT_FOUND

    row_first = _active_rows(factory, first_id)[0]
    row_second = _active_rows(factory, second_id)[0]
    # Ciphertext from another service must not decrypt under this service's AAD.
    with factory() as session:
        row = session.scalars(
            select(McpSecretBindingORM).where(McpSecretBindingORM.service_id == second_id)
        ).one()
        original = row.ciphertext
        row.ciphertext = row_first["ciphertext"]
        session.commit()
    with factory() as session, pytest.raises(AppError) as transplant:
        mcp_secrets.resolve_service_secrets(
            session, service_id=second_id, approved_source=source, master_key="test-secret"
        )
    assert transplant.value.code == ErrorCode.CRYPTO_FAILED
    assert FIRST not in transplant.value.message and SECOND not in transplant.value.message
    with factory() as session:
        row = session.scalars(
            select(McpSecretBindingORM).where(McpSecretBindingORM.service_id == second_id)
        ).one()
        row.ciphertext = original
        session.commit()
    assert _resolve(factory, second_id, source) == {"access_token": SECOND}

    # Tampered ciphertext or version tag fails closed without echoing either value.
    with factory() as session:
        row = session.scalars(
            select(McpSecretBindingORM).where(McpSecretBindingORM.service_id == first_id)
        ).one()
        saved_cipher, saved_tag = row.ciphertext, row.version_id
        row.ciphertext = saved_cipher[:-2] + ("AA" if not saved_cipher.endswith("AA") else "BB")
        session.commit()
    with factory() as session, pytest.raises(AppError) as tampered:
        mcp_secrets.resolve_service_secrets(
            session, service_id=first_id, approved_source=source, master_key="test-secret"
        )
    assert tampered.value.code == ErrorCode.CRYPTO_FAILED
    assert FIRST not in tampered.value.message
    with factory() as session:
        row = session.scalars(
            select(McpSecretBindingORM).where(McpSecretBindingORM.service_id == first_id)
        ).one()
        row.ciphertext = saved_cipher
        row.version_id = "v1_" + "0" * 64
        session.commit()
    with factory() as session, pytest.raises(AppError) as tampered_tag:
        mcp_secrets.resolve_service_secrets(
            session, service_id=first_id, approved_source=source, master_key="test-secret"
        )
    assert tampered_tag.value.code == ErrorCode.CRYPTO_FAILED
    assert FIRST not in tampered_tag.value.message
    with factory() as session:
        row = session.scalars(
            select(McpSecretBindingORM).where(McpSecretBindingORM.service_id == first_id)
        ).one()
        row.version_id = saved_tag
        session.commit()
    assert _resolve(factory, first_id, source) == {"access_token": FIRST}
    assert row_second["ciphertext"] != row_first["ciphertext"]
