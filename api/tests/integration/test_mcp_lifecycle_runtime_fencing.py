"""Ticket 05 second-review regressions: runtime generation fencing and replayable cleanup."""

from __future__ import annotations

import json
import uuid

import pytest
from sqlalchemy import select

from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import now_ms
from l02_domain.mcp import McpInstanceSpec
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime, default_fake_sources
from l04_repo.base import init_db, make_engine, make_sessionmaker
from l04_repo.orm import AuditLogORM, McpServiceORM
from l05_service import mcp_lifecycle, mcp_services

FIRST = "tok_FENCING_FIRST_ALPHA_7f3c9a2e1b4d6f80"
SECOND = "tok_FENCING_SECOND_BETA_5e8b1c4d2a9f7063"
MASTER = "lifecycle-fencing-test-master-key-0123456789abcdef"


@pytest.fixture()
def wal_db(engine_and_sessionmaker, tmp_path):
    _ = engine_and_sessionmaker
    path = tmp_path / "lifecycle-fencing-wal.sqlite"
    engine = make_engine("sqlite:///" + path.as_posix())
    init_db(engine)
    factory = make_sessionmaker(engine)
    try:
        yield engine, factory
    finally:
        engine.dispose()


def _runtime() -> FakeMcpRuntime:
    return FakeMcpRuntime(sources=default_fake_sources())


def _db_ready(factory, runtime: FakeMcpRuntime, name: str | None = None) -> str:
    service_name = name or "栅栏服务-" + uuid.uuid4().hex[:8]
    with factory() as session:
        draft = mcp_services.create_draft(
            session,
            runtime,
            name=service_name,
            description="",
            source_id="official-docs",
            source_version="1.2.0",
            params={"collection": "handbook"},
            actor="admin-a",
        )
        service_id = draft["id"]
    with factory() as session:
        mcp_services.apply_secret_binding_changes(
            session,
            runtime,
            service_id,
            version=1,
            changes=[{"slot_key": "access_token", "action": "set", "value": FIRST}],
            actor="admin-a",
            master_key=MASTER,
        )
    return service_id


def _row(factory, service_id: str) -> dict | None:
    with factory() as session:
        row = session.get(McpServiceORM, service_id)
        if row is None:
            return None
        return {
            "desired_state": row.desired_state,
            "cleanup_state": row.cleanup_state,
            "runtime_instance_ref": row.runtime_instance_ref,
            "runtime_generation": getattr(row, "runtime_generation", ""),
            "lifecycle_token": getattr(row, "lifecycle_token", ""),
            "version": int(row.version),
        }


def _enable(factory, runtime, service_id: str, version: int, actor: str = "admin-a") -> dict:
    with factory() as session:
        return mcp_lifecycle.enable_service(
            session,
            runtime,
            service_id,
            version=version,
            actor=actor,
            master_key=MASTER,
        )


def _expire_lease(factory, service_id: str) -> None:
    with factory() as session:
        row = session.get(McpServiceORM, service_id)
        assert row is not None
        row.lifecycle_started_at_ms = now_ms() - mcp_lifecycle.MCP_LIFECYCLE_LEASE_MS - 1
        session.commit()


def _audits(factory, action: str) -> list[AuditLogORM]:
    with factory() as session:
        return list(
            session.scalars(
                select(AuditLogORM).where(
                    AuditLogORM.entity_type == "mcp_service", AuditLogORM.action == action
                )
            ).all()
        )


# ---------------------------------------------------------------- B7 P-A/P-B: late ensure


class _PausableEnsureRuntime(FakeMcpRuntime):
    def __init__(self, pause_when: str = "before"):
        super().__init__(sources=default_fake_sources())
        self.pause_when = pause_when
        self.before_create = None
        self.calls = 0

    def ensure_instance(self, spec: McpInstanceSpec):
        self.calls += 1
        hook = self.before_create
        if self.pause_when == "before" and hook is not None:
            self.before_create = None
            hook()
        receipt = super().ensure_instance(spec)
        hook = self.before_create
        if self.pause_when == "after" and hook is not None:
            self.before_create = None
            hook()
        return receipt


@pytest.mark.parametrize("pause_when", ["before", "after"])
def test_b7_p_a_cleanup_takeover_fences_late_ensure_and_leaves_no_secret_orphan(wal_db, pause_when):
    _, factory = wal_db
    runtime = _PausableEnsureRuntime(pause_when)
    service_id = _db_ready(factory, runtime)
    takeover: dict = {}

    def cleanup_during_slow_ensure():
        _expire_lease(factory, service_id)
        with factory() as session_b:
            takeover["cleanup"] = mcp_lifecycle.cleanup_service(
                session_b, runtime, service_id, version=1, actor="admin-b"
            )

    runtime.before_create = cleanup_during_slow_ensure
    with pytest.raises(AppError) as excinfo:
        _enable(factory, runtime, service_id, 1)
    assert excinfo.value.code == ErrorCode.CONFLICT
    cleaned = takeover["cleanup"]
    assert cleaned["cleanup_state"] == "none"
    assert cleaned["cleanup_complete"] is True
    assert cleaned["version"] == 2
    row = _row(factory, service_id)
    assert row is not None
    assert row["desired_state"] == "disabled"
    assert row["cleanup_state"] == "none"
    assert row["runtime_instance_ref"] == ""
    assert row["runtime_generation"] == ""
    assert row["lifecycle_token"] == ""
    assert row["version"] == 2
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}
    with factory() as session:
        draft = mcp_services.get_draft(session, runtime, service_id)
    assert draft["usable"] is False
    assert draft["cleanup_complete"] is True
    assert draft["effective_state"] == "disabled"
    assert draft["observation"]["tools"] == []
    assert draft["observation"]["definition_fingerprint"] == ""


@pytest.mark.parametrize("pause_when", ["before", "after"])
def test_b7_p_b_delete_takeover_fences_late_ensure_and_leaves_no_deleted_orphan(wal_db, pause_when):
    _, factory = wal_db
    runtime = _PausableEnsureRuntime(pause_when)
    service_id = _db_ready(factory, runtime)
    takeover: dict = {}

    def delete_during_slow_ensure():
        _expire_lease(factory, service_id)
        with factory() as session_b:
            takeover["delete"] = mcp_lifecycle.delete_service(
                session_b, runtime, service_id, version=1, actor="admin-b"
            )

    runtime.before_create = delete_during_slow_ensure
    with pytest.raises(AppError) as excinfo:
        _enable(factory, runtime, service_id, 1)
    assert excinfo.value.code in (ErrorCode.CONFLICT, ErrorCode.NOT_FOUND)
    deleted = takeover["delete"]
    assert deleted["deleted"] is True
    assert deleted["cleanup_complete"] is True
    assert deleted["already_deleted"] is False
    assert _row(factory, service_id) is None
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}
    with factory() as session:
        assert session.get(McpServiceORM, service_id) is None


# ---------------------------------------------------------------- B7 P-C: late compensation


def test_b7_late_old_ensure_return_cannot_commit_or_displace_new_winner(wal_db):
    _, factory = wal_db
    runtime = _PausableEnsureRuntime("after")
    service_id = _db_ready(factory, runtime)
    takeover: dict = {}

    def cleanup_rotate_reenable_while_old_ensure_return_is_paused():
        _expire_lease(factory, service_id)
        with factory() as session_b:
            takeover["cleanup"] = mcp_lifecycle.cleanup_service(
                session_b, runtime, service_id, version=1, actor="admin-b"
            )
        with factory() as session_b:
            mcp_services.apply_secret_binding_changes(
                session_b,
                runtime,
                service_id,
                version=2,
                changes=[
                    {
                        "slot_key": "access_token",
                        "action": "replace",
                        "value": SECOND,
                        "expected_binding_version": 1,
                    }
                ],
                actor="admin-b",
                master_key=MASTER,
            )
        with factory() as session_b:
            takeover["winner"] = mcp_lifecycle.enable_service(
                session_b,
                runtime,
                service_id,
                version=2,
                actor="admin-b",
                master_key=MASTER,
            )

    runtime.before_create = cleanup_rotate_reenable_while_old_ensure_return_is_paused
    with pytest.raises(AppError) as excinfo:
        _enable(factory, runtime, service_id, 1)
    assert excinfo.value.code == ErrorCode.CONFLICT
    assert takeover["cleanup"]["cleanup_complete"] is True
    assert takeover["winner"]["usable"] is True
    assert takeover["winner"]["version"] == 3
    row = _row(factory, service_id)
    assert row is not None
    assert row["desired_state"] == "enabled"
    assert row["cleanup_state"] == "none"
    assert row["version"] == 3
    assert runtime.active_instance_count(service_id) == 1
    observed = runtime.observe_service(service_id)
    assert row["runtime_instance_ref"] == observed.instance_id
    assert runtime.delivered_secrets(service_id) == {"access_token": SECOND}
    with factory() as session:
        draft = mcp_services.get_draft(session, runtime, service_id)
    assert draft["usable"] is True
    assert draft["effective_state"] == "enabled_ready"


class _PausedCompensationRuntime(FakeMcpRuntime):
    def __init__(self, factory):
        super().__init__(sources=default_fake_sources())
        self._factory = factory
        self.pause_next_recycle = False
        self.paused_hook = None
        self.hook_result: dict = {}
        self.hook_error: BaseException | None = None

    def recycle_instance(self, service_id: str, *args, **kwargs):
        if self.pause_next_recycle:
            self.pause_next_recycle = False
            hook = self.paused_hook
            self.paused_hook = None
            if hook is not None:
                try:
                    hook()
                except BaseException as exc:  # noqa: BLE001 - probe records takeover outcome
                    self.hook_error = exc
        return super().recycle_instance(service_id, *args, **kwargs)


def test_b7_p_c_late_old_compensation_cannot_delete_new_generation_winner(wal_db, monkeypatch):
    _, factory = wal_db
    runtime = _PausedCompensationRuntime(factory)
    service_id = _db_ready(factory, runtime)

    def takeover_and_new_winner():
        _expire_lease(factory, service_id)
        with factory() as session_b:
            runtime.hook_result["cleanup"] = mcp_lifecycle.cleanup_service(
                session_b, runtime, service_id, version=1, actor="admin-b"
            )
        with factory() as session_b:
            mcp_services.apply_secret_binding_changes(
                session_b,
                runtime,
                service_id,
                version=2,
                changes=[
                    {
                        "slot_key": "access_token",
                        "action": "replace",
                        "value": SECOND,
                        "expected_binding_version": 1,
                    }
                ],
                actor="admin-b",
                master_key=MASTER,
            )
        with factory() as session_b:
            runtime.hook_result["winner"] = mcp_lifecycle.enable_service(
                session_b,
                runtime,
                service_id,
                version=2,
                actor="admin-b",
                master_key=MASTER,
            )

    original_audit = mcp_lifecycle._write_lifecycle_audit
    fired = {"done": False}

    def fail_first_enable_success(*args, **kwargs):
        if (
            not fired["done"]
            and kwargs.get("action") == "enable_service"
            and kwargs.get("result") == "success"
        ):
            fired["done"] = True
            raise RuntimeError("inject first enable success audit failure")
        return original_audit(*args, **kwargs)

    monkeypatch.setattr(mcp_lifecycle, "_write_lifecycle_audit", fail_first_enable_success)
    runtime.pause_next_recycle = True
    runtime.paused_hook = takeover_and_new_winner
    with pytest.raises(AppError) as excinfo:
        _enable(factory, runtime, service_id, 1)
    assert excinfo.value.code == ErrorCode.CONFLICT
    assert runtime.hook_error is None, runtime.hook_error
    assert runtime.hook_result["cleanup"]["cleanup_complete"] is True
    winner = runtime.hook_result["winner"]
    assert winner["usable"] is True
    assert winner["desired_state"] == "enabled"
    assert winner["cleanup_state"] == "none"
    assert winner["version"] == 3
    row = _row(factory, service_id)
    assert row is not None
    assert row["desired_state"] == "enabled"
    assert row["cleanup_state"] == "none"
    assert row["version"] == 3
    assert row["runtime_generation"] != ""
    assert runtime.active_instance_count(service_id) == 1
    observed = runtime.observe_service(service_id)
    assert observed.ready is True
    assert row["runtime_instance_ref"] == observed.instance_id
    assert runtime.delivered_secrets(service_id) == {"access_token": SECOND}
    with factory() as session:
        draft = mcp_services.get_draft(session, runtime, service_id)
    assert draft["usable"] is True
    names = [tool["name"] for tool in draft["observation"]["tools"]]
    assert "search_docs" in names


# ---------------------------------------------------------------- B8 local finalization retries


def _fail_snapshot_once(monkeypatch, *, fail_at: int):
    original = mcp_lifecycle._add_versioned_snapshot
    state = {"calls": 0}

    def wrapper(*args, **kwargs):
        state["calls"] += 1
        if state["calls"] == fail_at:
            raise RuntimeError("injected snapshot finalization failure")
        return original(*args, **kwargs)

    monkeypatch.setattr(mcp_lifecycle, "_add_versioned_snapshot", wrapper)
    return original, state


def test_b8_disable_finalize_failure_retry_cleanup_succeeds(wal_db, monkeypatch):
    _, factory = wal_db
    runtime = _runtime()
    service_id = _db_ready(factory, runtime)
    enabled = _enable(factory, runtime, service_id, 1)
    assert enabled["usable"] is True
    original_ref = _row(factory, service_id)["runtime_instance_ref"]
    assert original_ref
    original_snapshot, state = _fail_snapshot_once(monkeypatch, fail_at=2)
    with factory() as session:
        disabled = mcp_lifecycle.disable_service(
            session, runtime, service_id, version=2, actor="admin-a"
        )
    assert state["calls"] == 2
    assert disabled["cleanup_state"] == "pending_recycle"
    assert disabled["cleanup_complete"] is False
    assert disabled["usable"] is False
    row = _row(factory, service_id)
    assert row is not None
    assert row["desired_state"] == "disabled"
    assert row["cleanup_state"] == "pending_recycle"
    assert row["runtime_instance_ref"] == original_ref
    assert row["runtime_generation"] != ""
    assert row["version"] == 3
    # Runtime already removed the instance on the first confirmed recycle.
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}
    monkeypatch.setattr(mcp_lifecycle, "_add_versioned_snapshot", original_snapshot)
    with factory() as session:
        cleaned = mcp_lifecycle.cleanup_service(
            session, runtime, service_id, version=3, actor="admin-a"
        )
    assert cleaned["cleanup_state"] == "none"
    assert cleaned["cleanup_complete"] is True
    assert cleaned["version"] == 4
    row = _row(factory, service_id)
    assert row is not None
    assert row["cleanup_state"] == "none"
    assert row["runtime_instance_ref"] == ""
    assert row["runtime_generation"] == ""
    assert row["lifecycle_token"] == ""
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}
    with factory() as session:
        draft = mcp_services.get_draft(session, runtime, service_id)
    assert draft["usable"] is False
    assert draft["effective_state"] == "disabled"
    assert draft["cleanup_complete"] is True


def test_b8_disable_finalize_failure_delete_retry_succeeds(wal_db, monkeypatch):
    _, factory = wal_db
    runtime = _runtime()
    service_id = _db_ready(factory, runtime)
    assert _enable(factory, runtime, service_id, 1)["usable"] is True
    original_snapshot, _ = _fail_snapshot_once(monkeypatch, fail_at=2)
    with factory() as session:
        disabled = mcp_lifecycle.disable_service(
            session, runtime, service_id, version=2, actor="admin-a"
        )
    assert disabled["cleanup_state"] == "pending_recycle"
    assert runtime.active_instance_count(service_id) == 0
    monkeypatch.setattr(mcp_lifecycle, "_add_versioned_snapshot", original_snapshot)
    with factory() as session:
        deleted = mcp_lifecycle.delete_service(
            session, runtime, service_id, version=3, actor="admin-a"
        )
    assert deleted["deleted"] is True
    assert deleted["cleanup_complete"] is True
    assert deleted["already_deleted"] is False
    assert _row(factory, service_id) is None
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}
    with factory() as session:
        assert session.get(McpServiceORM, service_id) is None


def test_b8_delete_finalize_failure_leaves_pending_delete_then_retry_purges(wal_db, monkeypatch):
    _, factory = wal_db
    runtime = _runtime()
    service_id = _db_ready(factory, runtime)
    assert _enable(factory, runtime, service_id, 1)["usable"] is True
    runtime.set_recycle_behavior("pending")
    with factory() as session:
        disabled = mcp_lifecycle.disable_service(
            session, runtime, service_id, version=2, actor="admin-a"
        )
    assert disabled["cleanup_state"] == "pending_recycle"
    assert disabled["cleanup_complete"] is False
    assert runtime.active_instance_count(service_id) == 1
    runtime.set_recycle_behavior("reclaimed")
    original_ref = _row(factory, service_id)["runtime_instance_ref"]
    original_purge = mcp_lifecycle._purge_service
    purge_calls = {"n": 0}

    def fail_first_purge(*args, **kwargs):
        purge_calls["n"] += 1
        if purge_calls["n"] == 1:
            raise RuntimeError("injected purge failure after runtime confirmation")
        return original_purge(*args, **kwargs)

    monkeypatch.setattr(mcp_lifecycle, "_purge_service", fail_first_purge)
    with factory() as session:
        pending = mcp_lifecycle.delete_service(
            session, runtime, service_id, version=3, actor="admin-a"
        )
    assert pending["deleted"] is False
    assert pending["cleanup_complete"] is False
    assert pending["already_deleted"] is False
    row = _row(factory, service_id)
    assert row is not None
    assert row["desired_state"] == "disabled"
    assert row["cleanup_state"] == "pending_delete"
    assert row["runtime_instance_ref"] == original_ref
    assert row["runtime_generation"] != ""
    assert row["version"] == 4
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}
    with factory() as session:
        draft = mcp_services.get_draft(session, runtime, service_id)
    assert draft["usable"] is False
    assert draft["effective_state"] == "pending_delete"
    assert draft["secret_bindings"] == []
    monkeypatch.setattr(mcp_lifecycle, "_purge_service", original_purge)
    with factory() as session:
        done = mcp_lifecycle.delete_service(
            session, runtime, service_id, version=4, actor="admin-a"
        )
    assert done["deleted"] is True
    assert done["cleanup_complete"] is True
    assert done["already_deleted"] is False
    assert _row(factory, service_id) is None
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}
    audits = _audits(factory, "delete_service")
    assert any(json.loads(audit.detail_json).get("result") == "success" for audit in audits)


def test_b8_cleanup_finalize_failure_after_confirmation_is_retryable(wal_db, monkeypatch):
    _, factory = wal_db
    runtime = _runtime()
    service_id = _db_ready(factory, runtime)
    assert _enable(factory, runtime, service_id, 1)["usable"] is True
    runtime.set_recycle_behavior("pending")
    with factory() as session:
        disabled = mcp_lifecycle.disable_service(
            session, runtime, service_id, version=2, actor="admin-a"
        )
    assert disabled["cleanup_state"] == "pending_recycle"
    assert disabled["cleanup_complete"] is False
    assert runtime.active_instance_count(service_id) == 1
    runtime.set_recycle_behavior("reclaimed")
    original_snapshot = mcp_lifecycle._add_versioned_snapshot
    failed = {"once": True}

    def fail_next_snapshot(*args, **kwargs):
        if failed["once"]:
            failed["once"] = False
            raise RuntimeError("injected cleanup snapshot failure after recycle confirmation")
        return original_snapshot(*args, **kwargs)

    monkeypatch.setattr(mcp_lifecycle, "_add_versioned_snapshot", fail_next_snapshot)
    with pytest.raises(AppError) as excinfo:
        with factory() as session:
            mcp_lifecycle.cleanup_service(session, runtime, service_id, version=3, actor="admin-a")
    assert excinfo.value.code == ErrorCode.CONFLICT
    assert excinfo.value.details["reason"] == "cleanup_incomplete"
    assert excinfo.value.details["cleanup_complete"] is False
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}

    row = _row(factory, service_id)
    assert row is not None
    assert row["cleanup_state"] == "pending_recycle"
    assert row["version"] == 3
    assert row["runtime_generation"] != ""
    assert row["runtime_instance_ref"] != ""
    # Runtime already fired on the first retry attempt; a fresh idempotent replay
    # receipt repeats the reclaimed ID and lets local finalization converge.
    assert failed["once"] is False
    monkeypatch.setattr(mcp_lifecycle, "_add_versioned_snapshot", original_snapshot)
    with factory() as session:
        cleaned = mcp_lifecycle.cleanup_service(
            session, runtime, service_id, version=3, actor="admin-a"
        )
    assert cleaned["cleanup_state"] == "none"
    assert cleaned["cleanup_complete"] is True
    assert cleaned["version"] == 4
    row = _row(factory, service_id)
    assert row is not None
    assert row["cleanup_state"] == "none"
    assert row["runtime_instance_ref"] == ""
    assert row["runtime_generation"] == ""
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}


def test_b8_clean_disabled_delete_finalize_failure_replays_fence_token(wal_db, monkeypatch):
    _, factory = wal_db
    runtime = _runtime()
    service_id = _db_ready(factory, runtime)
    assert _enable(factory, runtime, service_id, 1)["usable"] is True
    with factory() as session:
        disabled = mcp_lifecycle.disable_service(
            session, runtime, service_id, version=2, actor="admin-a"
        )
    assert disabled["cleanup_state"] == "none"
    assert disabled["version"] == 4
    row = _row(factory, service_id)
    assert row is not None
    assert row["runtime_generation"] == ""
    assert row["runtime_instance_ref"] == ""
    assert runtime.active_instance_count(service_id) == 0
    original_purge = mcp_lifecycle._purge_service
    purge_calls = {"n": 0}

    def fail_first_purge(*args, **kwargs):
        purge_calls["n"] += 1
        if purge_calls["n"] == 1:
            raise RuntimeError("injected purge failure for fence-only delete")
        return original_purge(*args, **kwargs)

    monkeypatch.setattr(mcp_lifecycle, "_purge_service", fail_first_purge)
    with factory() as session:
        pending = mcp_lifecycle.delete_service(
            session, runtime, service_id, version=4, actor="admin-a"
        )
    assert pending["deleted"] is False
    assert pending["cleanup_complete"] is False
    row = _row(factory, service_id)
    assert row is not None
    assert row["cleanup_state"] == "pending_delete"
    assert row["version"] == 5
    assert row["runtime_generation"].startswith("fence-")
    assert len(row["runtime_generation"]) == 64
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}
    monkeypatch.setattr(mcp_lifecycle, "_purge_service", original_purge)
    with factory() as session:
        done = mcp_lifecycle.delete_service(
            session, runtime, service_id, version=5, actor="admin-a"
        )
    assert done["deleted"] is True
    assert done["cleanup_complete"] is True
    assert done["already_deleted"] is False
    assert _row(factory, service_id) is None
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}
