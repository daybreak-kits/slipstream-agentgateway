"""Ticket 05 final-review regressions: B9 stale ORM flush, N1, N2 and recovery ambiguity."""

from __future__ import annotations

import json
import threading
import uuid

import pytest
from sqlalchemy import event, select, update
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import now_ms
from l02_domain.mcp import McpInstanceSpec, McpRecycleReceipt
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime, default_fake_sources
from l04_repo.base import init_db, make_engine, make_sessionmaker
from l04_repo.orm import AuditLogORM, McpServiceORM
from l05_service import mcp_lifecycle, mcp_services

FIRST = "tok_STALE_FIRST_ALPHA_7f3c9a2e1b4d6f80"
SECOND = "tok_STALE_SECOND_BETA_5e8b1c4d2a9f7063"
MASTER = "lifecycle-stale-test-master-key-0123456789abcdef"


@pytest.fixture()
def wal_db(engine_and_sessionmaker, tmp_path):
    _ = engine_and_sessionmaker
    path = tmp_path / "lifecycle-stale-wal.sqlite"
    engine = make_engine("sqlite:///" + path.as_posix())
    init_db(engine)
    factory = make_sessionmaker(engine)
    try:
        yield engine, factory
    finally:
        engine.dispose()


class _OrchestratedRuntime(FakeMcpRuntime):
    def __init__(self):
        super().__init__(sources=default_fake_sources())
        self.ensure_calls = 0
        self.block_second_ensure = False
        self.second_entered = threading.Event()
        self.second_release = threading.Event()
        self.on_confirmed_recycle = None
        self.recycle_calls: list[tuple] = []

    def ensure_instance(self, spec: McpInstanceSpec):
        self.ensure_calls += 1
        if self.block_second_ensure and self.ensure_calls == 2:
            self.second_entered.set()
            if not self.second_release.wait(20):
                raise RuntimeError("timed out waiting for second ensure release")
        return super().ensure_instance(spec)

    def recycle_instance(self, service_id: str, *args, **kwargs):
        receipt = super().recycle_instance(service_id, *args, **kwargs)
        self.recycle_calls.append(
            (
                service_id,
                kwargs.get("ownership_token", ""),
                receipt.confirmed_no_active_instances,
                receipt.reclaimed_instance_id,
                receipt.already_reclaimed,
            )
        )
        hook = self.on_confirmed_recycle
        if hook is not None and receipt.confirmed_no_active_instances is True:
            hook(receipt)
        return receipt


class _NonAsciiReceiptRuntime(_OrchestratedRuntime):
    def __init__(self):
        super().__init__()
        self.forge_non_ascii = False

    def recycle_instance(self, service_id: str, *args, **kwargs):
        if self.forge_non_ascii:
            return McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=True,
                active_instances=0,
                reclaimed_instance_id=kwargs.get("expected_instance_id", ""),
                observed_at_ms=now_ms(),
                ownership_token="é" * 32,
            )
        return super().recycle_instance(service_id, *args, **kwargs)


def _db_ready(factory, runtime: FakeMcpRuntime, name: str | None = None) -> str:
    service_name = name or "陈旧收尾服务-" + uuid.uuid4().hex[:8]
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
            "lifecycle_started_at_ms": getattr(row, "lifecycle_started_at_ms", 0),
            "version": int(row.version),
            "binding_revision": int(row.binding_revision),
        }


def _expire_lease(factory, service_id: str) -> None:
    with factory() as session:
        row = session.get(McpServiceORM, service_id)
        assert row is not None
        row.lifecycle_started_at_ms = now_ms() - mcp_lifecycle.MCP_LIFECYCLE_LEASE_MS - 1
        session.commit()


def _fail_first_enable_success_audit(monkeypatch) -> dict:
    original = mcp_lifecycle._write_lifecycle_audit
    fired = {"done": False}

    def wrapper(*args, **kwargs):
        if (
            not fired["done"]
            and kwargs.get("action") == "enable_service"
            and kwargs.get("result") == "success"
        ):
            fired["done"] = True
            raise RuntimeError("inject first enable success audit failure")
        return original(*args, **kwargs)

    monkeypatch.setattr(mcp_lifecycle, "_write_lifecycle_audit", wrapper)
    return fired


def _rotate_second(factory, runtime, service_id: str, version: int, actor: str) -> None:
    with factory() as session:
        mcp_services.apply_secret_binding_changes(
            session,
            runtime,
            service_id,
            version=version,
            changes=[
                {
                    "slot_key": "access_token",
                    "action": "replace",
                    "value": SECOND,
                    "expected_binding_version": 1,
                }
            ],
            actor=actor,
            master_key=MASTER,
        )


def _start_thread(factory, holder: dict, fn) -> tuple[threading.Thread, dict]:
    result: dict = {}

    def runner():
        holder["ident"] = threading.get_ident()
        try:
            with factory() as session:
                result["value"] = fn(session)
        except BaseException as exc:  # noqa: BLE001 - probes assert the exact outcome
            result["error"] = exc

    thread = threading.Thread(target=runner, daemon=True)
    thread.start()
    return thread, result


def _seed_pending_owned_snapshot(factory, service_id: str, owner: str, generation: str) -> None:
    with factory() as session:
        result = session.execute(
            update(McpServiceORM)
            .where(
                McpServiceORM.id == service_id,
                McpServiceORM.version == 2,
                McpServiceORM.desired_state == "enabled",
                McpServiceORM.cleanup_state == "none",
                McpServiceORM.runtime_generation == generation,
                McpServiceORM.runtime_instance_ref == owner,
            )
            .values(
                desired_state="disabled",
                cleanup_state="pending_recycle",
                lifecycle_token=generation,
                lifecycle_started_at_ms=now_ms() - mcp_lifecycle.MCP_LIFECYCLE_LEASE_MS - 1,
            )
            .execution_options(synchronize_session=False)
        )
        assert result.rowcount == 1
        session.commit()


def _simulate_recovery_clear(factory, service_id: str, generation: str) -> None:
    with factory() as session:
        result = session.execute(
            update(McpServiceORM)
            .where(
                McpServiceORM.id == service_id,
                McpServiceORM.version == 2,
                McpServiceORM.desired_state == "disabled",
                McpServiceORM.cleanup_state == "pending_recycle",
                McpServiceORM.lifecycle_token == generation,
                McpServiceORM.runtime_generation == generation,
            )
            .values(
                cleanup_state="none",
                lifecycle_token="",
                lifecycle_started_at_ms=0,
                runtime_instance_ref="",
                runtime_generation="",
            )
            .execution_options(synchronize_session=False)
        )
        assert result.rowcount == 1
        session.commit()


def _assert_winner_usable_and_cleanly_disableable(factory, runtime, service_id: str) -> None:
    row = _row(factory, service_id)
    assert row is not None
    assert row["desired_state"] == "enabled"
    assert row["cleanup_state"] == "none"
    assert row["version"] == 3
    assert row["runtime_generation"] != ""
    assert row["lifecycle_token"] == ""
    assert runtime.active_instance_count(service_id) == 1
    observed = runtime.observe_service(service_id)
    assert observed.ready is True
    assert row["runtime_instance_ref"] == observed.instance_id
    assert runtime.delivered_secrets(service_id) == {"access_token": SECOND}
    with factory() as session:
        draft = mcp_services.get_draft(session, runtime, service_id)
    assert draft["usable"] is True
    assert draft["effective_state"] == "enabled_ready"
    assert draft["cleanup_complete"] is True
    # The surviving generation token must be the real winner token: disable fences
    # and removes the SECOND instance rather than generating an unrelated token.
    with factory() as session:
        disabled = mcp_lifecycle.disable_service(
            session, runtime, service_id, version=3, actor="admin-b"
        )
    assert disabled["cleanup_state"] == "none"
    assert disabled["cleanup_complete"] is True
    assert disabled["version"] == 5
    assert disabled["usable"] is False
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}
    final_row = _row(factory, service_id)
    assert final_row is not None
    assert final_row["desired_state"] == "disabled"
    assert final_row["cleanup_state"] == "none"
    assert final_row["runtime_generation"] == ""
    assert final_row["runtime_instance_ref"] == ""


# ---------------------------------------------------------------- B9: stale recovery clear


def test_b9_stale_recovery_clear_after_full_new_winner_cannot_clobber(wal_db, monkeypatch):
    engine, factory = wal_db
    runtime = _OrchestratedRuntime()
    service_id = _db_ready(factory, runtime)
    _fail_first_enable_success_audit(monkeypatch)
    takeover: dict = {}
    state = {"armed": False, "fired": False}

    runtime.on_confirmed_recycle = lambda receipt: state.update(armed=True)

    def before_cursor_execute(conn, cursor, statement, parameters, context, executemany):
        if state["fired"] or not state["armed"]:
            return
        if not statement.lstrip().upper().startswith("UPDATE MCP_SERVICES"):
            return
        state["fired"] = True
        # Pause exactly after A's runtime confirmation and before its ownership-clear
        # write. B takes over, rotates SECOND and wins enabled v3 with generation T2.
        _expire_lease(factory, service_id)
        with factory() as session_b:
            takeover["cleanup"] = mcp_lifecycle.cleanup_service(
                session_b, runtime, service_id, version=1, actor="admin-b"
            )
        _rotate_second(factory, runtime, service_id, 2, "admin-b")
        with factory() as session_b:
            takeover["winner"] = mcp_lifecycle.enable_service(
                session_b,
                runtime,
                service_id,
                version=2,
                actor="admin-b",
                master_key=MASTER,
            )
        row_after_b = _row(factory, service_id)
        assert row_after_b is not None
        takeover["generation"] = row_after_b["runtime_generation"]
        takeover["ref"] = row_after_b["runtime_instance_ref"]
        assert takeover["generation"] != ""

    event.listen(engine, "before_cursor_execute", before_cursor_execute)
    try:
        with pytest.raises(AppError) as excinfo:
            _enable(factory, runtime, service_id, 1)
    finally:
        event.remove(engine, "before_cursor_execute", before_cursor_execute)
    assert state["fired"] is True
    assert excinfo.value.code == ErrorCode.CONFLICT
    assert excinfo.value.details["cleanup_complete"] is False
    assert excinfo.value.details["cleanup_state"] == "none"
    assert excinfo.value.details["latest_version"] == 3
    assert takeover["cleanup"]["cleanup_complete"] is True
    assert takeover["cleanup"]["version"] == 2
    assert takeover["winner"]["usable"] is True
    assert takeover["winner"]["version"] == 3
    row = _row(factory, service_id)
    assert row is not None
    assert row["desired_state"] == "enabled"
    assert row["cleanup_state"] == "none"
    assert row["version"] == 3
    assert row["runtime_generation"] == takeover["generation"]
    assert row["runtime_generation"] != ""
    assert row["lifecycle_token"] == ""
    assert row["runtime_instance_ref"] == takeover["ref"]
    assert row["binding_revision"] == 2
    assert runtime.active_instance_count(service_id) == 1
    observed = runtime.observe_service(service_id)
    assert observed.ready is True
    assert observed.instance_id == takeover["ref"]
    assert runtime.delivered_secrets(service_id) == {"access_token": SECOND}
    with factory() as session:
        draft = mcp_services.get_draft(session, runtime, service_id)
    assert draft["usable"] is True
    assert draft["effective_state"] == "enabled_ready"
    assert draft["cleanup_complete"] is True
    _assert_winner_usable_and_cleanly_disableable(factory, runtime, service_id)
    with factory() as session:
        deleted = mcp_lifecycle.delete_service(
            session, runtime, service_id, version=5, actor="admin-b"
        )
    assert deleted["deleted"] is True
    assert _row(factory, service_id) is None


def test_b9_stale_recovery_clear_after_cleanup_finalize_reports_ownership_lost(wal_db, monkeypatch):
    engine, factory = wal_db
    runtime = _OrchestratedRuntime()
    service_id = _db_ready(factory, runtime)
    _fail_first_enable_success_audit(monkeypatch)
    takeover: dict = {}
    state = {"armed": False, "fired": False}
    runtime.on_confirmed_recycle = lambda receipt: state.update(armed=True)

    def before_cursor_execute(conn, cursor, statement, parameters, context, executemany):
        if state["fired"] or not state["armed"]:
            return
        if not statement.lstrip().upper().startswith("UPDATE MCP_SERVICES"):
            return
        state["fired"] = True
        _expire_lease(factory, service_id)
        with factory() as session_b:
            takeover["cleanup"] = mcp_lifecycle.cleanup_service(
                session_b, runtime, service_id, version=1, actor="admin-b"
            )

    event.listen(engine, "before_cursor_execute", before_cursor_execute)
    try:
        with pytest.raises(AppError) as excinfo:
            _enable(factory, runtime, service_id, 1)
    finally:
        event.remove(engine, "before_cursor_execute", before_cursor_execute)
    assert state["fired"] is True
    assert takeover["cleanup"]["cleanup_complete"] is True
    assert takeover["cleanup"]["version"] == 2
    assert excinfo.value.code == ErrorCode.CONFLICT
    assert excinfo.value.details["cleanup_complete"] is False
    assert excinfo.value.details["cleanup_state"] == "none"
    assert excinfo.value.details["latest_version"] == 2
    row = _row(factory, service_id)
    assert row is not None
    assert row["desired_state"] == "disabled"
    assert row["cleanup_state"] == "none"
    assert row["version"] == 2
    assert row["runtime_generation"] == ""
    assert row["runtime_instance_ref"] == ""
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}
    _rotate_second(factory, runtime, service_id, 2, "admin-b")
    winner = _enable(factory, runtime, service_id, 2, actor="admin-b")
    assert winner["usable"] is True
    assert winner["version"] == 3
    assert runtime.active_instance_count(service_id) == 1
    assert runtime.delivered_secrets(service_id) == {"access_token": SECOND}


def test_b9_stale_recovery_clear_after_new_intent_cannot_clobber_inflight_enable(
    wal_db, monkeypatch
):
    engine, factory = wal_db
    runtime = _OrchestratedRuntime()
    runtime.block_second_ensure = True
    service_id = _db_ready(factory, runtime)
    _fail_first_enable_success_audit(monkeypatch)
    state = {"armed": False, "fired": False, "a_ident": None}
    a_paused = threading.Event()
    a_release = threading.Event()
    runtime.on_confirmed_recycle = lambda receipt: state.update(armed=True)

    def before_cursor_execute(conn, cursor, statement, parameters, context, executemany):
        if state["fired"] or not state["armed"]:
            return
        if threading.get_ident() != state["a_ident"]:
            return
        if not statement.lstrip().upper().startswith("UPDATE MCP_SERVICES"):
            return
        state["fired"] = True
        a_paused.set()
        if not a_release.wait(20):
            raise RuntimeError("timed out waiting to release A stale clear")

    event.listen(engine, "before_cursor_execute", before_cursor_execute)
    holder: dict = {}
    a_thread, a_result = _start_thread(
        factory,
        holder,
        lambda session: mcp_lifecycle.enable_service(
            session, runtime, service_id, version=1, actor="admin-a", master_key=MASTER
        ),
    )
    state["a_ident"] = holder["ident"]
    b_thread = None
    b_result: dict = {}
    try:
        assert a_paused.wait(20)
        _expire_lease(factory, service_id)
        with factory() as session_b:
            cleanup = mcp_lifecycle.cleanup_service(
                session_b, runtime, service_id, version=1, actor="admin-b"
            )
        assert cleanup["cleanup_complete"] is True
        _rotate_second(factory, runtime, service_id, 2, "admin-b")
        b_holder: dict = {}
        b_thread, b_result = _start_thread(
            factory,
            b_holder,
            lambda session: mcp_lifecycle.enable_service(
                session, runtime, service_id, version=2, actor="admin-b", master_key=MASTER
            ),
        )
        assert runtime.second_entered.wait(20)
        pending = _row(factory, service_id)
        assert pending is not None
        assert pending["desired_state"] == "disabled"
        assert pending["cleanup_state"] == "pending_recycle"
        assert pending["version"] == 2
        assert pending["runtime_generation"] != ""
        assert pending["lifecycle_token"] == pending["runtime_generation"]
        t2 = pending["runtime_generation"]
        assert runtime.active_instance_count(service_id) == 0
        a_release.set()
        a_thread.join(timeout=20)
        assert not a_thread.is_alive()
        assert isinstance(a_result.get("error"), AppError)
        assert a_result["error"].code == ErrorCode.CONFLICT
        assert a_result["error"].details["cleanup_complete"] is False
        assert a_result["error"].details["latest_version"] == 2
        still_pending = _row(factory, service_id)
        assert still_pending == pending
        runtime.second_release.set()
        b_thread.join(timeout=20)
        assert not b_thread.is_alive()
        assert "error" not in b_result, b_result.get("error")
        assert b_result["value"]["usable"] is True
        assert b_result["value"]["version"] == 3
        row = _row(factory, service_id)
        assert row is not None
        assert row["desired_state"] == "enabled"
        assert row["cleanup_state"] == "none"
        assert row["version"] == 3
        assert row["runtime_generation"] == t2
        assert row["lifecycle_token"] == ""
        assert runtime.active_instance_count(service_id) == 1
        assert runtime.delivered_secrets(service_id) == {"access_token": SECOND}
        _assert_winner_usable_and_cleanly_disableable(factory, runtime, service_id)
    finally:
        a_release.set()
        runtime.second_release.set()
        event.remove(engine, "before_cursor_execute", before_cursor_execute)
        a_thread.join(timeout=20)
        if b_thread is not None:
            b_thread.join(timeout=20)


# ---------------------------------------------------------------- adjacent stale finalization CAS


def test_b9_stale_cleanup_finalize_cannot_clobber_new_intent(wal_db):
    engine, factory = wal_db
    runtime = _OrchestratedRuntime()
    runtime.block_second_ensure = True
    service_id = _db_ready(factory, runtime)
    enabled = _enable(factory, runtime, service_id, 1)
    assert enabled["usable"] is True
    row = _row(factory, service_id)
    assert row is not None
    t1 = row["runtime_generation"]
    r1 = row["runtime_instance_ref"]
    assert t1 and r1
    _seed_pending_owned_snapshot(factory, service_id, r1, t1)
    state = {"armed": False, "fired": False, "b_ident": None}
    runtime.on_confirmed_recycle = lambda receipt: state.update(armed=True)

    def before_cursor_execute(conn, cursor, statement, parameters, context, executemany):
        if state["fired"] or not state["armed"]:
            return
        if threading.get_ident() != state["b_ident"]:
            return
        if not statement.lstrip().upper().startswith("UPDATE MCP_SERVICES"):
            return
        state["fired"] = True
        # A's legitimate recovery clear finished after B observed pending T1 but
        # before B's finalization write. Binding rotation does not bump version, so
        # the new enable intent T2 lives at the same version B read.
        _simulate_recovery_clear(factory, service_id, t1)
        _rotate_second(factory, runtime, service_id, 2, "admin-c")
        c_holder: dict = {}
        c_box: dict = {}
        c_thread, c_box = _start_thread(
            factory,
            c_holder,
            lambda session: mcp_lifecycle.enable_service(
                session, runtime, service_id, version=2, actor="admin-c", master_key=MASTER
            ),
        )
        interleave["c_thread"] = c_thread
        interleave["c_box"] = c_box
        assert runtime.second_entered.wait(20)
        pending = _row(factory, service_id)
        assert pending is not None
        assert pending["cleanup_state"] == "pending_recycle"
        assert pending["version"] == 2
        assert pending["runtime_generation"] not in ("", t1)
        assert pending["lifecycle_token"] == pending["runtime_generation"]
        interleave["t2"] = pending["runtime_generation"]

    interleave: dict = {}
    event.listen(engine, "before_cursor_execute", before_cursor_execute)
    b_holder: dict = {}
    b_thread, b_result = _start_thread(
        factory,
        b_holder,
        lambda session: mcp_lifecycle.cleanup_service(
            session, runtime, service_id, version=2, actor="admin-b"
        ),
    )
    state["b_ident"] = b_holder["ident"]
    try:
        b_thread.join(timeout=20)
        assert not b_thread.is_alive()
        assert state["fired"] is True
        assert isinstance(b_result.get("error"), AppError)
        assert b_result["error"].code == ErrorCode.CONFLICT
        assert b_result["error"].details["cleanup_complete"] is False
        assert b_result["error"].details["cleanup_state"] == "pending_recycle"
        assert b_result["error"].details["latest_version"] == 2
        pending = _row(factory, service_id)
        assert pending is not None
        assert pending["cleanup_state"] == "pending_recycle"
        assert pending["version"] == 2
        assert pending["runtime_generation"] == interleave["t2"]
        assert pending["lifecycle_token"] == interleave["t2"]
        t2 = interleave["t2"]
        runtime.second_release.set()
        interleave["c_thread"].join(timeout=20)
        assert not interleave["c_thread"].is_alive()
        assert "error" not in interleave["c_box"], interleave["c_box"].get("error")
        assert interleave["c_box"]["value"]["usable"] is True
        assert interleave["c_box"]["value"]["version"] == 3
        row = _row(factory, service_id)
        assert row is not None
        assert row["desired_state"] == "enabled"
        assert row["cleanup_state"] == "none"
        assert row["version"] == 3
        assert row["runtime_generation"] == t2
        assert row["lifecycle_token"] == ""
        assert runtime.active_instance_count(service_id) == 1
        assert runtime.delivered_secrets(service_id) == {"access_token": SECOND}
        _assert_winner_usable_and_cleanly_disableable(factory, runtime, service_id)
    finally:
        runtime.second_release.set()
        event.remove(engine, "before_cursor_execute", before_cursor_execute)
        b_thread.join(timeout=20)
        c_thread = interleave.get("c_thread")
        if c_thread is not None:
            c_thread.join(timeout=20)


def test_b9_stale_delete_transition_cannot_clobber_new_intent(wal_db):
    engine, factory = wal_db
    runtime = _OrchestratedRuntime()
    runtime.block_second_ensure = True
    service_id = _db_ready(factory, runtime)
    enabled = _enable(factory, runtime, service_id, 1)
    assert enabled["usable"] is True
    row = _row(factory, service_id)
    assert row is not None
    t1 = row["runtime_generation"]
    r1 = row["runtime_instance_ref"]
    assert t1 and r1
    _seed_pending_owned_snapshot(factory, service_id, r1, t1)
    state = {"fired": False, "delete_ident": None}
    interleave: dict = {}

    def before_cursor_execute(conn, cursor, statement, parameters, context, executemany):
        if state["fired"] or threading.get_ident() != state["delete_ident"]:
            return
        if not statement.lstrip().upper().startswith("UPDATE MCP_SERVICES"):
            return
        state["fired"] = True
        _simulate_recovery_clear(factory, service_id, t1)
        # A's confirmed recovery already removed the old runtime generation; the
        # stale delete only still holds its old local observation.
        retired = runtime.recycle_instance(service_id, ownership_token=t1, expected_instance_id=r1)
        assert retired.confirmed_no_active_instances is True
        _rotate_second(factory, runtime, service_id, 2, "admin-c")
        c_holder: dict = {}
        c_thread, c_box = _start_thread(
            factory,
            c_holder,
            lambda session: mcp_lifecycle.enable_service(
                session, runtime, service_id, version=2, actor="admin-c", master_key=MASTER
            ),
        )
        interleave["c_thread"] = c_thread
        interleave["c_box"] = c_box
        assert runtime.second_entered.wait(20)
        pending = _row(factory, service_id)
        assert pending is not None
        assert pending["cleanup_state"] == "pending_recycle"
        assert pending["desired_state"] == "disabled"
        assert pending["version"] == 2
        assert pending["runtime_generation"] not in ("", t1)
        assert pending["lifecycle_token"] == pending["runtime_generation"]
        interleave["t2"] = pending["runtime_generation"]

    event.listen(engine, "before_cursor_execute", before_cursor_execute)
    d_holder: dict = {}
    d_thread, d_result = _start_thread(
        factory,
        d_holder,
        lambda session: mcp_lifecycle.delete_service(
            session, runtime, service_id, version=2, actor="admin-b"
        ),
    )
    state["delete_ident"] = d_holder["ident"]
    try:
        d_thread.join(timeout=20)
        assert not d_thread.is_alive()
        assert state["fired"] is True
        assert isinstance(d_result.get("error"), AppError)
        assert d_result["error"].code == ErrorCode.CONFLICT
        assert d_result["error"].details["cleanup_complete"] is False
        assert d_result["error"].details["cleanup_state"] == "pending_recycle"
        assert d_result["error"].details["latest_version"] == 2
        pending = _row(factory, service_id)
        assert pending is not None
        assert pending["cleanup_state"] == "pending_recycle"
        assert pending["version"] == 2
        assert pending["runtime_generation"] == interleave["t2"]
        assert pending["lifecycle_token"] == interleave["t2"]
        assert runtime.active_instance_count(service_id) == 0
        t2 = interleave["t2"]
        runtime.second_release.set()
        interleave["c_thread"].join(timeout=20)
        assert not interleave["c_thread"].is_alive()
        assert "error" not in interleave["c_box"], interleave["c_box"].get("error")
        assert interleave["c_box"]["value"]["usable"] is True
        assert interleave["c_box"]["value"]["version"] == 3
        row = _row(factory, service_id)
        assert row is not None
        assert row["desired_state"] == "enabled"
        assert row["cleanup_state"] == "none"
        assert row["version"] == 3
        assert row["runtime_generation"] == t2
        assert row["lifecycle_token"] == ""
        assert runtime.active_instance_count(service_id) == 1
        assert runtime.delivered_secrets(service_id) == {"access_token": SECOND}
        _assert_winner_usable_and_cleanly_disableable(factory, runtime, service_id)
        with factory() as session:
            deleted = mcp_lifecycle.delete_service(
                session, runtime, service_id, version=5, actor="admin-b"
            )
        assert deleted["deleted"] is True
        assert _row(factory, service_id) is None
    finally:
        runtime.second_release.set()
        event.remove(engine, "before_cursor_execute", before_cursor_execute)
        d_thread.join(timeout=20)
        c_thread = interleave.get("c_thread")
        if c_thread is not None:
            c_thread.join(timeout=20)


# ---------------------------------------------------------------- N1 non-ASCII token receipt


def test_n1_non_ascii_receipt_token_is_unconfirmed_not_500(wal_db):
    _, factory = wal_db
    runtime = _NonAsciiReceiptRuntime()
    service_id = _db_ready(factory, runtime)
    enabled = _enable(factory, runtime, service_id, 1)
    assert enabled["usable"] is True
    before = _row(factory, service_id)
    assert before is not None
    runtime.forge_non_ascii = True
    with factory() as session:
        disabled = mcp_lifecycle.disable_service(
            session, runtime, service_id, version=2, actor="admin-a"
        )
    assert disabled["cleanup_state"] == "pending_recycle"
    assert disabled["cleanup_complete"] is False
    assert disabled["version"] == 3
    pending = _row(factory, service_id)
    assert pending is not None
    assert pending["runtime_generation"] != ""
    assert pending["runtime_instance_ref"] == before["runtime_instance_ref"]
    assert runtime.active_instance_count(service_id) == 1
    assert runtime.delivered_secrets(service_id) == {"access_token": FIRST}
    with pytest.raises(AppError) as excinfo:
        with factory() as session:
            mcp_lifecycle.cleanup_service(session, runtime, service_id, version=3, actor="admin-a")
    assert excinfo.value.code == ErrorCode.CONFLICT
    assert excinfo.value.details["reason"] == "cleanup_incomplete"
    assert excinfo.value.details["cleanup_complete"] is False
    assert excinfo.value.details["cleanup_state"] == "pending_recycle"
    assert _row(factory, service_id) == pending
    assert runtime.active_instance_count(service_id) == 1
    runtime.forge_non_ascii = False
    with factory() as session:
        cleaned = mcp_lifecycle.cleanup_service(
            session, runtime, service_id, version=3, actor="admin-a"
        )
    assert cleaned["cleanup_state"] == "none"
    assert cleaned["cleanup_complete"] is True
    assert cleaned["version"] == 4
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}


# ---------------------------------------------------------------- N2 cleanup ambiguous commit


def test_n2_cleanup_commit_raises_after_actual_commit_returns_real_clean_projection(
    wal_db, monkeypatch
):
    _, factory = wal_db
    runtime = _OrchestratedRuntime()
    service_id = _db_ready(factory, runtime)
    enabled = _enable(factory, runtime, service_id, 1)
    assert enabled["usable"] is True
    runtime.set_recycle_behavior("pending")
    with factory() as session:
        pending_disable = mcp_lifecycle.disable_service(
            session, runtime, service_id, version=2, actor="admin-a"
        )
    assert pending_disable["cleanup_state"] == "pending_recycle"
    assert pending_disable["cleanup_complete"] is False
    assert pending_disable["version"] == 3
    assert runtime.active_instance_count(service_id) == 1
    runtime.set_recycle_behavior("reclaimed")
    original_commit = Session.commit
    armed = {"on": False, "raised": False}

    def commit_then_raise(self):
        original_commit(self)
        if armed["on"] and not armed["raised"]:
            armed["raised"] = True
            raise RuntimeError("injected exception after actual cleanup commit")

    monkeypatch.setattr(Session, "commit", commit_then_raise)
    armed["on"] = True
    with factory() as session:
        cleaned = mcp_lifecycle.cleanup_service(
            session, runtime, service_id, version=3, actor="admin-a"
        )
    assert armed["raised"] is True
    assert cleaned["cleanup_state"] == "none"
    assert cleaned["cleanup_complete"] is True
    assert cleaned["version"] == 4
    assert cleaned["usable"] is False
    row = _row(factory, service_id)
    assert row is not None
    assert row["cleanup_state"] == "none"
    assert row["version"] == 4
    assert row["runtime_generation"] == ""
    assert row["runtime_instance_ref"] == ""
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}
    audits = []
    with factory() as session:
        audits = list(
            session.scalars(
                select(AuditLogORM).where(
                    AuditLogORM.entity_type == "mcp_service",
                    AuditLogORM.action == "cleanup_service",
                )
            ).all()
        )
    assert len(audits) == 1
    assert json.loads(audits[0].detail_json)["result"] == "success"
    with factory() as session:
        repeated = mcp_lifecycle.cleanup_service(
            session, runtime, service_id, version=4, actor="admin-a"
        )
    assert repeated["cleanup_state"] == "none"
    assert repeated["cleanup_complete"] is True
    assert repeated["version"] == 4


def test_n2_cleanup_commit_fails_before_actual_commit_reports_actual_pending_state(
    wal_db, monkeypatch
):
    _, factory = wal_db
    runtime = _OrchestratedRuntime()
    service_id = _db_ready(factory, runtime)
    assert _enable(factory, runtime, service_id, 1)["usable"] is True
    runtime.set_recycle_behavior("pending")
    with factory() as session:
        pending_disable = mcp_lifecycle.disable_service(
            session, runtime, service_id, version=2, actor="admin-a"
        )
    assert pending_disable["cleanup_state"] == "pending_recycle"
    assert pending_disable["version"] == 3
    assert runtime.active_instance_count(service_id) == 1
    runtime.set_recycle_behavior("reclaimed")
    original_commit = Session.commit
    armed = {"on": False, "raised": False}

    def commit_raise_before(self):
        if armed["on"] and not armed["raised"]:
            armed["raised"] = True
            raise RuntimeError("injected failure before actual cleanup commit")
        original_commit(self)

    monkeypatch.setattr(Session, "commit", commit_raise_before)
    armed["on"] = True
    with pytest.raises(AppError) as excinfo:
        with factory() as session:
            mcp_lifecycle.cleanup_service(session, runtime, service_id, version=3, actor="admin-a")
    assert excinfo.value.code == ErrorCode.CONFLICT
    assert excinfo.value.details["reason"] == "cleanup_incomplete"
    assert excinfo.value.details["cleanup_complete"] is False
    assert excinfo.value.details["cleanup_state"] == "pending_recycle"
    assert excinfo.value.details["latest_version"] == 3
    assert excinfo.value.details["service"]["cleanup_state"] == "pending_recycle"
    row = _row(factory, service_id)
    assert row is not None
    assert row["cleanup_state"] == "pending_recycle"
    assert row["version"] == 3
    assert row["runtime_generation"] != ""
    assert runtime.active_instance_count(service_id) == 0
    with factory() as session:
        cleaned = mcp_lifecycle.cleanup_service(
            session, runtime, service_id, version=3, actor="admin-a"
        )
    assert cleaned["cleanup_state"] == "none"
    assert cleaned["cleanup_complete"] is True
    assert cleaned["version"] == 4


# ---------------------------------------------------------------- N3 recovery ambiguous commit


def test_n3_recovery_clear_commit_raises_after_actual_commit_reports_completed_cleanup(
    wal_db, monkeypatch
):
    _, factory = wal_db
    runtime = _OrchestratedRuntime()
    service_id = _db_ready(factory, runtime)
    _fail_first_enable_success_audit(monkeypatch)
    original_commit = Session.commit
    state = {"calls": 0}

    def commit_counting(self):
        state["calls"] += 1
        original_commit(self)
        if state["calls"] == 2:
            raise RuntimeError("injected exception after actual recovery clear commit")

    monkeypatch.setattr(Session, "commit", commit_counting)
    with pytest.raises(AppError) as excinfo:
        _enable(factory, runtime, service_id, 1)
    assert excinfo.value.code == ErrorCode.CONFLICT
    assert excinfo.value.details["cleanup_complete"] is True
    assert excinfo.value.details["cleanup_state"] == "none"
    assert excinfo.value.details["latest_version"] == 1
    row = _row(factory, service_id)
    assert row is not None
    assert row["desired_state"] == "disabled"
    assert row["cleanup_state"] == "none"
    assert row["version"] == 1
    assert row["runtime_generation"] == ""
    assert row["lifecycle_token"] == ""
    assert row["runtime_instance_ref"] == ""
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}
