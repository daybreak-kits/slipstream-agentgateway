"""AD-02: source-coordinate changes tombstone old MCP secret bindings atomically.

Real SQLite temp databases, HTTP routers and the fake runtime port only; no real
runtime credentials or PostgreSQL instance participate in these tests.
"""

from __future__ import annotations

from dataclasses import replace as dataclass_replace

import pytest
from sqlalchemy import select
from test_mcp_secret_bindings import (
    FIRST,
    FOURTH,
    SECOND,
    THIRD,
    _active_rows,
    _audit_total,
    _binding_rows,
    _create,
    _fake,
    _multi_source,
    _put,
    _replace,
    _resolve,
    _revoke,
    _secret_audits,
    _set,
    _use_runtime,
)

from l01_core.errors import AppError, ErrorCode
from l04_repo.orm import McpSecretBindingORM, McpServiceORM
from l05_service import mcp_secrets, mcp_services


def _source_pair():
    old_source = _multi_source()
    new_source = dataclass_replace(old_source, source_id="multi-secret-next", version="2.1.0")
    return old_source, new_source


def _service_binding_state(factory, service_id: str) -> dict:
    with factory() as session:
        row = session.get(McpServiceORM, service_id)
        assert row is not None
        return {
            "version": int(row.version),
            "source_id": row.source_id,
            "source_version": row.source_version,
            "binding_revision": int(row.binding_revision or 0),
            "updated_by": row.updated_by,
            "updated_at_ms": int(row.updated_at_ms),
        }


def _source_changed_revoke_audits(factory, service_id: str) -> list[dict]:
    return [
        audit
        for audit in _secret_audits(factory, service_id)
        if audit["action"] == "revoke_secret" and audit["detail"].get("reason") == "source_changed"
    ]


def _create_with_two_secrets(client, runtime, old_source, name: str) -> str:
    draft = _create(
        client,
        runtime,
        name=name,
        source_id=old_source.source_id,
        source_version=old_source.version,
    )
    draft_id = draft["id"]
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
    return draft_id


def test_source_change_tombstones_all_old_bindings_and_new_source_lifecycle_is_independent(
    client, engine_and_sessionmaker
):
    """The source-switch PATCH retires every active old-snapshot secret in its transaction."""
    _, factory = engine_and_sessionmaker
    old_source, new_source = _source_pair()
    runtime = _fake(old_source, new_source)
    _use_runtime(client, runtime)
    draft_id = _create_with_two_secrets(client, runtime, old_source, "换来源秘密服务")
    before_state = _service_binding_state(factory, draft_id)
    assert before_state["version"] == 1
    assert before_state["binding_revision"] == 1
    before_rows = {row["slot_key"]: row for row in _binding_rows(factory, draft_id)}
    assert set(before_rows) == {"access_token", "refresh_token"}
    assert all(row["revoked_at_ms"] is None and row["ciphertext"] for row in before_rows.values())
    audit_before = _audit_total(factory)

    moved = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={
            "version": 1,
            "source_id": new_source.source_id,
            "source_version": new_source.version,
        },
    )
    assert moved.status_code == 200, moved.text
    assert moved.json()["version"] == 2
    assert moved.json()["source_id"] == new_source.source_id
    assert moved.json()["source_version"] == new_source.version
    assert moved.json()["secret_bindings"] == []
    for marker in (FIRST, SECOND, *(row["ciphertext"] for row in before_rows.values())):
        assert marker not in moved.text

    after_state = _service_binding_state(factory, draft_id)
    assert after_state["version"] == 2
    assert moved.json()["updated_by"] == after_state["updated_by"]
    tombstones = {row["slot_key"]: row for row in _binding_rows(factory, draft_id)}
    assert set(tombstones) == {"access_token", "refresh_token"}
    for slot_key, tombstone in tombstones.items():
        old = before_rows[slot_key]
        assert tombstone["id"] == old["id"]
        assert tombstone["service_version"] == 1
        assert tombstone["source_id"] == old_source.source_id
        assert tombstone["source_version"] == old_source.version
        assert tombstone["slot_key"] == slot_key
        assert tombstone["revoked_at_ms"] is not None
        assert tombstone["ciphertext"] == ""
        assert tombstone["version_id"] == ""
        assert tombstone["crypto_version"] == old["crypto_version"]
        assert tombstone["version"] == old["version"] == 1
        assert tombstone["updated_by"] == after_state["updated_by"]
        assert tombstone["updated_at_ms"] >= old["updated_at_ms"]
        assert all(
            marker not in str(value) for marker in (FIRST, SECOND) for value in tombstone.values()
        )

    assert after_state["binding_revision"] == before_state["binding_revision"] + 1
    revoke_audits = _source_changed_revoke_audits(factory, draft_id)
    assert len(revoke_audits) == 2
    by_slot = {audit["detail"]["slot_key"]: audit for audit in revoke_audits}
    assert set(by_slot) == set(before_rows)
    for slot_key, audit in by_slot.items():
        old = before_rows[slot_key]
        tombstone = tombstones[slot_key]
        assert audit["actor"] == after_state["updated_by"]
        assert audit["action"] == "revoke_secret"
        detail = audit["detail"]
        assert detail["result"] == "success"
        assert detail["operation"] == "revoke"
        assert detail["reason"] == "source_changed"
        assert detail["binding_version"] == old["version"] == 1
        assert detail["version_id"] == old["version_id"]
        assert detail["updated_at_ms"] == tombstone["updated_at_ms"]
        assert FIRST not in audit["detail_json"] and SECOND not in audit["detail_json"]
        assert old["ciphertext"] not in audit["detail_json"]
    assert _audit_total(factory) == audit_before + 3
    assert _resolve(factory, draft_id, new_source) == {}
    with factory() as session, pytest.raises(AppError) as old_source_unavailable:
        mcp_secrets.resolve_service_secrets(
            session,
            service_id=draft_id,
            approved_source=old_source,
            master_key="test-secret",
        )
    assert old_source_unavailable.value.code == ErrorCode.CONFLICT
    for response in (
        client.get(f"/api/v1/mcp/admin/services/{draft_id}"),
        client.get("/api/v1/mcp/admin/services"),
    ):
        assert response.status_code == 200
        assert response.json()
        for secret in (FIRST, SECOND, *(row["ciphertext"] for row in before_rows.values())):
            assert secret not in response.text
    detail = client.get(f"/api/v1/mcp/admin/services/{draft_id}")
    assert detail.json()["secret_bindings"] == []
    for tombstone in tombstones.values():
        assert tombstone["id"] not in detail.text

    # The new source binds independently with fresh identity and version.
    new_set = _set(client, draft_id, "access_token", THIRD, version=2)
    assert new_set.status_code == 200, new_set.text
    new_meta = new_set.json()["secret_bindings"][0]
    assert new_meta["slot_key"] == "access_token"
    assert new_meta["binding_version"] == 1
    assert new_meta["version_id"] != before_rows["access_token"]["version_id"]
    rows_after_new = {row["id"]: row for row in _binding_rows(factory, draft_id)}
    for tombstone in tombstones.values():
        assert rows_after_new[tombstone["id"]] == tombstone
    tombstone_ids = {tombstone["id"] for tombstone in tombstones.values()}
    new_rows = [row for row in rows_after_new.values() if row["id"] not in tombstone_ids]
    assert len(new_rows) == 1
    new_row = new_rows[0]
    assert new_row["slot_key"] == "access_token"
    assert new_row["service_version"] == 2
    assert new_row["source_id"] == new_source.source_id
    assert new_row["source_version"] == new_source.version
    assert new_row["version"] == 1
    assert new_row["revoked_at_ms"] is None
    assert new_row["ciphertext"] and new_row["version_id"] == new_meta["version_id"]
    assert _service_binding_state(factory, draft_id)["binding_revision"] == 3
    assert _resolve(factory, draft_id, new_source) == {"access_token": THIRD}

    # Same-source metadata edit carries only the new active binding, never old tombstones.
    edited = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={"version": 2, "description": "同来源编辑", "params": {"collection": "other"}},
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["version"] == 3
    assert edited.json()["secret_bindings"] == [new_meta]
    carried = {row["id"]: row for row in _binding_rows(factory, draft_id)}
    assert carried[new_row["id"]]["service_version"] == 3
    assert carried[new_row["id"]]["ciphertext"] == new_row["ciphertext"]
    assert carried[new_row["id"]]["version_id"] == new_row["version_id"]
    assert carried[new_row["id"]]["version"] == 1
    for tombstone in tombstones.values():
        assert carried[tombstone["id"]] == tombstone
    assert _service_binding_state(factory, draft_id)["binding_revision"] == 3
    assert _resolve(factory, draft_id, new_source) == {"access_token": THIRD}

    # Audience saves carry snapshots too; they must not resurrect or disturb old tombstones.
    audience = client.put(
        f"/api/v1/mcp/admin/services/{draft_id}/audience",
        json={"version": 3, "mode": "all_active_users"},
    )
    assert audience.status_code == 200, audience.text
    assert audience.json()["version"] == 4
    assert audience.json()["secret_bindings"] == [new_meta]
    after_audience = {row["id"]: row for row in _binding_rows(factory, draft_id)}
    assert after_audience[new_row["id"]]["service_version"] == 4
    assert after_audience[new_row["id"]]["ciphertext"] == new_row["ciphertext"]
    assert after_audience[new_row["id"]]["version_id"] == new_row["version_id"]
    for tombstone in tombstones.values():
        assert after_audience[tombstone["id"]] == tombstone
    assert _service_binding_state(factory, draft_id)["binding_revision"] == 3

    # Replace, revoke and reset on the new snapshot keep old tombstones untouched.
    replaced = _replace(client, draft_id, "access_token", FOURTH, 1, version=4)
    assert replaced.status_code == 200, replaced.text
    assert replaced.json()["secret_bindings"][0]["binding_version"] == 2
    assert _service_binding_state(factory, draft_id)["binding_revision"] == 4
    assert _resolve(factory, draft_id, new_source) == {"access_token": FOURTH}
    revoked = _revoke(client, draft_id, "access_token", 2, version=4)
    assert revoked.status_code == 200, revoked.text
    assert revoked.json()["secret_bindings"] == []
    assert _service_binding_state(factory, draft_id)["binding_revision"] == 5
    assert _resolve(factory, draft_id, new_source) == {}
    reset = _set(client, draft_id, "access_token", THIRD, version=4)
    assert reset.status_code == 200, reset.text
    assert reset.json()["secret_bindings"][0]["binding_version"] == 3
    assert _service_binding_state(factory, draft_id)["binding_revision"] == 6
    assert _resolve(factory, draft_id, new_source) == {"access_token": THIRD}
    final_rows = {row["id"]: row for row in _binding_rows(factory, draft_id)}
    for tombstone in tombstones.values():
        assert final_rows[tombstone["id"]] == tombstone
    assert len(_source_changed_revoke_audits(factory, draft_id)) == 2

    # Successful deletion still purges every row, including historical source-change tombstones.
    deleted = client.request(
        "DELETE",
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={"version": 4},
    )
    assert deleted.status_code == 200, deleted.text
    assert deleted.json()["deleted"] is True
    assert _binding_rows(factory, draft_id) == []


def test_source_return_requires_reentry_and_failed_switch_leaves_no_half_revocation(
    client, engine_and_sessionmaker, monkeypatch
):
    """Old-source return never restores material; failure rolls back all revocations."""
    _, factory = engine_and_sessionmaker
    old_source, new_source = _source_pair()
    runtime = _fake(old_source, new_source)
    _use_runtime(client, runtime)
    draft_id = _create_with_two_secrets(client, runtime, old_source, "切回来源秘密服务")
    before_state = _service_binding_state(factory, draft_id)
    before_rows = {row["slot_key"]: row for row in _binding_rows(factory, draft_id)}
    audits_before = _audit_total(factory)

    # Stale draft version and invalid new-source params reject before any binding mutation.
    stale = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={
            "version": 9,
            "source_id": new_source.source_id,
            "source_version": new_source.version,
        },
    )
    assert stale.status_code == 409, stale.text
    invalid = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={
            "version": 1,
            "source_id": new_source.source_id,
            "source_version": new_source.version,
            "params": {"collection": "x"},
        },
    )
    assert invalid.status_code == 422, invalid.text
    assert {row["slot_key"]: row for row in _binding_rows(factory, draft_id)} == before_rows
    assert _service_binding_state(factory, draft_id) == before_state
    assert _audit_total(factory) == audits_before
    assert _resolve(factory, draft_id, old_source) == {
        "access_token": FIRST,
        "refresh_token": SECOND,
    }

    # Inject a failure after the first old binding was tombstoned and audited: nothing may commit.
    original_audit = mcp_services._write_secret_audit
    attempts = {"count": 0}

    def fail_second_source_revoke(*args, **kwargs):
        if kwargs.get("reason") == "source_changed":
            attempts["count"] += 1
            if attempts["count"] == 2:
                raise RuntimeError("synthetic source-change audit failure")
        return original_audit(*args, **kwargs)

    monkeypatch.setattr(mcp_services, "_write_secret_audit", fail_second_source_revoke)
    with (
        factory() as session,
        pytest.raises(RuntimeError, match="synthetic source-change audit failure"),
    ):
        mcp_services.update_draft(
            session,
            runtime,
            draft_id,
            version=1,
            source_id=new_source.source_id,
            source_version=new_source.version,
            actor="synthetic-actor",
        )
    assert attempts["count"] == 2
    monkeypatch.setattr(mcp_services, "_write_secret_audit", original_audit)
    assert {row["slot_key"]: row for row in _binding_rows(factory, draft_id)} == before_rows
    assert _service_binding_state(factory, draft_id) == before_state
    assert _audit_total(factory) == audits_before
    assert _source_changed_revoke_audits(factory, draft_id) == []
    assert _resolve(factory, draft_id, old_source) == {
        "access_token": FIRST,
        "refresh_token": SECOND,
    }

    moved = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={
            "version": 1,
            "source_id": new_source.source_id,
            "source_version": new_source.version,
        },
    )
    assert moved.status_code == 200, moved.text
    old_tombstones = {row["id"]: row for row in _binding_rows(factory, draft_id)}
    assert len(old_tombstones) == 2
    assert all(
        row["revoked_at_ms"] is not None and row["ciphertext"] == ""
        for row in old_tombstones.values()
    )

    # Bind fresh on the new source, then return to the old coordinates.
    new_set = _set(client, draft_id, "access_token", THIRD, version=2)
    assert new_set.status_code == 200, new_set.text
    new_row = next(
        row for row in _binding_rows(factory, draft_id) if row["id"] not in old_tombstones
    )
    assert new_row["ciphertext"] and new_row["version_id"]
    returned = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={
            "version": 2,
            "source_id": old_source.source_id,
            "source_version": old_source.version,
        },
    )
    assert returned.status_code == 200, returned.text
    assert returned.json()["version"] == 3
    assert returned.json()["secret_bindings"] == []
    for marker in (FIRST, SECOND, THIRD, new_row["ciphertext"], new_row["version_id"]):
        assert marker not in returned.text
    rows_on_return = {row["id"]: row for row in _binding_rows(factory, draft_id)}
    for tombstone in old_tombstones.values():
        assert rows_on_return[tombstone["id"]] == tombstone
    returned_new_tombstone = rows_on_return[new_row["id"]]
    assert returned_new_tombstone["service_version"] == 2
    assert returned_new_tombstone["source_id"] == new_source.source_id
    assert returned_new_tombstone["revoked_at_ms"] is not None
    assert returned_new_tombstone["ciphertext"] == ""
    assert returned_new_tombstone["version_id"] == ""
    assert returned_new_tombstone["version"] == new_row["version"] == 1
    assert _service_binding_state(factory, draft_id)["binding_revision"] == 4
    assert _resolve(factory, draft_id, old_source) == {}
    changed_audits = _source_changed_revoke_audits(factory, draft_id)
    assert len(changed_audits) == 3
    assert sorted(audit["detail"]["slot_key"] for audit in changed_audits) == [
        "access_token",
        "access_token",
        "refresh_token",
    ]
    assert all(THIRD not in audit["detail_json"] for audit in changed_audits)
    assert all(new_row["ciphertext"] not in audit["detail_json"] for audit in changed_audits)

    # Old tombstones are not current bindings: explicit replace/revoke answer not_set.
    for response in (
        _replace(client, draft_id, "access_token", FOURTH, 1, version=3),
        _revoke(client, draft_id, "access_token", 1, version=3),
    ):
        assert response.status_code == 409, response.text
        assert response.json()["details"]["reason"] == "not_set"
        assert response.json()["details"]["latest_binding_version"] is None

    # Re-entering a secret is required and creates a new active row on the returned snapshot.
    reentered = _set(client, draft_id, "access_token", FIRST, version=3)
    assert reentered.status_code == 200, reentered.text
    reentered_meta = reentered.json()["secret_bindings"][0]
    assert reentered_meta["binding_version"] == 1
    active_now = _active_rows(factory, draft_id)
    assert len(active_now) == 1
    active = active_now[0]
    assert active["id"] not in {row["id"] for row in old_tombstones.values()}
    assert active["service_version"] == 3
    assert active["source_id"] == old_source.source_id
    assert active["source_version"] == old_source.version
    assert active["ciphertext"] and active["version_id"] == reentered_meta["version_id"]
    old_access = next(row for row in old_tombstones.values() if row["slot_key"] == "access_token")
    assert active["version_id"] != old_access["version_id"]
    assert _resolve(factory, draft_id, old_source) == {"access_token": FIRST}
    rows_final = {row["id"]: row for row in _binding_rows(factory, draft_id)}
    for tombstone in old_tombstones.values():
        assert rows_final[tombstone["id"]] == tombstone
    assert rows_final[new_row["id"]] == returned_new_tombstone


def test_source_change_cleans_all_active_legacy_orphans_across_snapshots_once(
    client, engine_and_sessionmaker
):
    """Legacy DBs can hold active rows on several old snapshots while the current one is empty."""
    _, factory = engine_and_sessionmaker
    old_source, new_source = _source_pair()
    runtime = _fake(old_source, new_source)
    _use_runtime(client, runtime)
    draft_id = _create_with_two_secrets(client, runtime, old_source, "历史多快照孤儿服务")

    carried = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={"version": 1, "description": "同来源快照二"},
    )
    assert carried.status_code == 200, carried.text
    for slot_key, value in (("access_token", THIRD), ("refresh_token", FOURTH)):
        replaced = _replace(client, draft_id, slot_key, value, 1, version=2)
        assert replaced.status_code == 200, replaced.text
    carried_again = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={"version": 2, "description": "当前空快照三"},
    )
    assert carried_again.status_code == 200, carried_again.text
    assert carried_again.json()["version"] == 3
    assert len(carried_again.json()["secret_bindings"]) == 2

    # Recreate the pre-fix history without weakening encryption: both rows were sealed
    # with their current ids/tags, then left active on older snapshots while v3 is empty.
    with factory() as session:
        rows = {
            row.slot_key: row
            for row in session.scalars(
                select(McpSecretBindingORM).where(McpSecretBindingORM.service_id == draft_id)
            ).all()
        }
        assert set(rows) == {"access_token", "refresh_token"}
        rows["access_token"].service_version = 1
        rows["refresh_token"].service_version = 2
        session.commit()
    before_state = _service_binding_state(factory, draft_id)
    assert before_state["version"] == 3
    assert before_state["binding_revision"] == 3
    orphans_before = {row["id"]: row for row in _binding_rows(factory, draft_id)}
    assert {row["slot_key"]: row["service_version"] for row in orphans_before.values()} == {
        "access_token": 1,
        "refresh_token": 2,
    }
    assert all(
        row["revoked_at_ms"] is None and row["ciphertext"] and row["version_id"]
        for row in orphans_before.values()
    )
    assert _resolve(factory, draft_id, old_source) == {}
    visible = client.get(f"/api/v1/mcp/admin/services/{draft_id}")
    assert visible.status_code == 200 and visible.json()["secret_bindings"] == []
    audit_before = _audit_total(factory)

    moved = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={
            "version": 3,
            "source_id": new_source.source_id,
            "source_version": new_source.version,
        },
    )
    assert moved.status_code == 200, moved.text
    assert moved.json()["version"] == 4 and moved.json()["secret_bindings"] == []
    after_state = _service_binding_state(factory, draft_id)
    for marker in (FIRST, SECOND, THIRD, FOURTH):
        assert marker not in moved.text
    orphans_after = {row["id"]: row for row in _binding_rows(factory, draft_id)}
    assert set(orphans_after) == set(orphans_before)
    for row_id, old in orphans_before.items():
        tombstone = orphans_after[row_id]
        assert tombstone["service_version"] == old["service_version"]
        assert tombstone["slot_key"] == old["slot_key"]
        assert tombstone["source_id"] == old["source_id"] == old_source.source_id
        assert tombstone["source_version"] == old["source_version"] == old_source.version
        assert tombstone["version"] == old["version"] == 2
        assert tombstone["revoked_at_ms"] is not None
        assert tombstone["ciphertext"] == ""
        assert tombstone["version_id"] == ""
        assert tombstone["updated_by"] == after_state["updated_by"]
        assert old["ciphertext"] not in moved.text

    assert after_state["binding_revision"] == before_state["binding_revision"] + 1
    revoke_audits = _source_changed_revoke_audits(factory, draft_id)
    assert len(revoke_audits) == 2
    assert _audit_total(factory) == audit_before + 3
    by_slot = {audit["detail"]["slot_key"]: audit for audit in revoke_audits}
    for slot_key, audit in by_slot.items():
        old = next(row for row in orphans_before.values() if row["slot_key"] == slot_key)
        detail = audit["detail"]
        assert audit["actor"] == after_state["updated_by"]
        assert detail["service_version"] == old["service_version"]
        assert detail["source_id"] == old["source_id"]
        assert detail["source_version"] == old["source_version"]
        assert detail["binding_version"] == old["version"] == 2
        assert detail["version_id"] == old["version_id"]
        assert detail["reason"] == "source_changed"
        assert old["ciphertext"] not in audit["detail_json"]
        for value in (FIRST, SECOND, THIRD, FOURTH):
            assert value not in audit["detail_json"]
    assert _resolve(factory, draft_id, new_source) == {}

    # Returning to the old coordinates restores nothing and triggers no second fence bump.
    returned = client.patch(
        f"/api/v1/mcp/admin/services/{draft_id}",
        json={
            "version": 4,
            "source_id": old_source.source_id,
            "source_version": old_source.version,
        },
    )
    assert returned.status_code == 200, returned.text
    assert returned.json()["version"] == 5 and returned.json()["secret_bindings"] == []
    assert _service_binding_state(factory, draft_id)["binding_revision"] == 4
    assert len(_source_changed_revoke_audits(factory, draft_id)) == 2
    assert _binding_rows(factory, draft_id) == list(orphans_after.values())
    assert _resolve(factory, draft_id, old_source) == {}
    stale = _replace(client, draft_id, "access_token", FIRST, 2, version=5)
    assert stale.status_code == 409 and stale.json()["details"]["reason"] == "not_set"
    fresh = _set(client, draft_id, "access_token", FIRST, version=5)
    assert fresh.status_code == 200, fresh.text
    assert fresh.json()["secret_bindings"][0]["binding_version"] == 1
    assert _resolve(factory, draft_id, old_source) == {"access_token": FIRST}
    final_rows = {row["id"]: row for row in _binding_rows(factory, draft_id)}
    for row_id, tombstone in orphans_after.items():
        assert final_rows[row_id] == tombstone
