"""ticket 05 merge-blocker regressions: real WAL sessions, fences and receipts."""

from __future__ import annotations

import dataclasses
import uuid

import pytest

from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import now_ms
from l02_domain.mcp import McpInstanceSpec, McpObservedTool, McpRecycleReceipt
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime, default_fake_sources
from l04_repo.base import init_db, make_engine, make_sessionmaker
from l04_repo.orm import McpServiceORM
from l05_service import mcp_lifecycle, mcp_secrets, mcp_services

FIRST = "tok_WAL_REVOKED_ALPHA_7f3c9a2e1b4d6f80"
SECOND = "tok_WAL_ROTATED_BETA_5e8b1c4d2a9f7063"
MASTER = "lifecycle-wal-test-master-key-0123456789abcdef"


@pytest.fixture()
def wal_db(engine_and_sessionmaker, tmp_path):
    _ = engine_and_sessionmaker
    path = tmp_path / "lifecycle-wal.sqlite"
    engine = make_engine("sqlite:///" + path.as_posix())
    init_db(engine)
    factory = make_sessionmaker(engine)
    try:
        yield engine, factory
    finally:
        engine.dispose()


def _runtime() -> FakeMcpRuntime:
    return FakeMcpRuntime(sources=default_fake_sources())


def _db_ready(factory, runtime, name: str | None = None) -> str:
    service_name = name or "并发服务-" + uuid.uuid4().hex[:8]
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
            changes=[
                {
                    "slot_key": "access_token",
                    "action": "set",
                    "value": FIRST,
                }
            ],
            actor="admin-a",
            master_key=MASTER,
        )
    return service_id


def _row(factory, service_id: str) -> dict:
    with factory() as session:
        row = session.get(McpServiceORM, service_id)
        assert row is not None
        return {
            "desired_state": row.desired_state,
            "cleanup_state": row.cleanup_state,
            "runtime_instance_ref": row.runtime_instance_ref,
            "version": int(row.version),
            "binding_revision": int(getattr(row, "binding_revision", 0) or 0),
            "lifecycle_token": row.lifecycle_token or "",
        }


def _enable(factory, runtime, service_id: str, version: int, master_key: str = MASTER) -> dict:
    with factory() as session:
        return mcp_lifecycle.enable_service(
            session,
            runtime,
            service_id,
            version=version,
            actor="admin-a",
            master_key=master_key,
        )


def _assert_not_usable(payload: dict) -> None:
    assert payload["usable"] is False
    assert payload["effective_state"] != "enabled_ready"
    assert payload["observation"]["ready"] is False
    assert payload["observation"]["tools"] == []
    assert payload["observation"]["definition_fingerprint"] == ""


# ---------------------------------------------------------------- B1: binding fence


class _DuringEnsureRuntime(FakeMcpRuntime):
    def __init__(self, hook):
        super().__init__(sources=default_fake_sources())
        self._hook = hook
        self.hook_errors: list[BaseException] = []

    def ensure_instance(self, spec: McpInstanceSpec):
        receipt = super().ensure_instance(spec)
        hook = self._hook
        if hook is not None:
            self._hook = None
            try:
                hook()
            except BaseException as exc:  # noqa: BLE001 - probe records concurrent outcome
                self.hook_errors.append(exc)
        return receipt


def test_b1_concurrent_revoke_during_prepare_commits_then_enable_fence_fails_and_cleans(
    wal_db,
):
    _, factory = wal_db
    runtime_ref: list[_DuringEnsureRuntime] = []

    def revoke_in_other_session():
        with factory() as other:
            result = mcp_services.apply_secret_binding_changes(
                other,
                runtime_ref[0],
                service_id,
                version=1,
                changes=[
                    {
                        "slot_key": "access_token",
                        "action": "revoke",
                        "expected_binding_version": 1,
                    }
                ],
                actor="admin-b",
                master_key=MASTER,
            )
        revoke_results.append(result)

    revoke_results: list[dict] = []
    runtime = _DuringEnsureRuntime(revoke_in_other_session)
    runtime_ref.append(runtime)
    service_id = _db_ready(factory, runtime)
    with pytest.raises(AppError) as excinfo:
        _enable(factory, runtime, service_id, 1)
    assert excinfo.value.code == ErrorCode.CONFLICT
    assert revoke_results and revoke_results[0]["secret_bindings"] == []
    assert not runtime.hook_errors, runtime.hook_errors
    row = _row(factory, service_id)
    assert row["desired_state"] == "disabled"
    assert row["cleanup_state"] == "none"
    assert row["runtime_instance_ref"] == ""
    assert row["version"] == 1
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}
    with factory() as session:
        draft = mcp_services.get_draft(session, runtime, service_id)
    _assert_not_usable(draft)
    assert draft["desired_state"] == "disabled"
    assert draft["cleanup_state"] == "none"
    # After the revocation the service still cannot be enabled, and no runtime secret remains.
    with pytest.raises(AppError) as retry_exc:
        _enable(factory, runtime, service_id, 1)
    assert retry_exc.value.code == ErrorCode.CONFLICT
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}


def test_b1_concurrent_rotation_during_prepare_commits_then_enable_fence_fails_and_cleans(
    wal_db,
):
    _, factory = wal_db
    rotate_results: list[dict] = []
    holder: list[_DuringEnsureRuntime] = []

    def rotate_in_other_session():
        with factory() as other:
            result = mcp_services.apply_secret_binding_changes(
                other,
                holder[0],
                service_id,
                version=1,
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
        rotate_results.append(result)

    runtime = _DuringEnsureRuntime(rotate_in_other_session)
    holder.append(runtime)
    service_id = _db_ready(factory, runtime)
    with pytest.raises(AppError) as excinfo:
        _enable(factory, runtime, service_id, 1)
    assert excinfo.value.code == ErrorCode.CONFLICT
    assert rotate_results and rotate_results[0]["secret_bindings"][0]["binding_version"] == 2
    row = _row(factory, service_id)
    assert row["desired_state"] == "disabled"
    assert row["cleanup_state"] == "none"
    assert row["version"] == 1
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}
    with factory() as session:
        resolved = mcp_secrets.resolve_service_secrets(
            session,
            service_id=service_id,
            approved_source=default_fake_sources()[0],
            master_key=MASTER,
        )
    assert resolved == {"access_token": SECOND}
    with factory() as session:
        draft = mcp_services.get_draft(session, runtime, service_id)
    _assert_not_usable(draft)
    # A later enable prepares a fresh instance with the rotated value only.
    retried = _enable(factory, runtime, service_id, 1)
    assert retried["usable"] is True
    assert runtime.active_instance_count(service_id) == 1
    assert runtime.delivered_secrets(service_id) == {"access_token": SECOND}
    assert FIRST not in runtime.delivered_secrets(service_id).values()


def test_b1_after_enable_commits_subsequent_binding_write_is_rejected(wal_db):
    _, factory = wal_db
    runtime = _runtime()
    service_id = _db_ready(factory, runtime)
    enabled = _enable(factory, runtime, service_id, 1)
    assert enabled["usable"] is True
    assert runtime.active_instance_count(service_id) == 1
    with factory() as other:
        with pytest.raises(AppError) as excinfo:
            mcp_services.apply_secret_binding_changes(
                other,
                runtime,
                service_id,
                version=2,
                changes=[
                    {
                        "slot_key": "access_token",
                        "action": "revoke",
                        "expected_binding_version": 1,
                    }
                ],
                actor="admin-b",
                master_key=MASTER,
            )
    assert excinfo.value.code == ErrorCode.CONFLICT
    assert excinfo.value.details.get("reason") == "service_enabled"
    assert runtime.active_instance_count(service_id) == 1
    assert runtime.delivered_secrets(service_id) == {"access_token": FIRST}
    row = _row(factory, service_id)
    assert row["desired_state"] == "enabled"
    assert row["version"] == 2


# ---------------------------------------------------------------- B2: verified instance identity


class _SpoofInstanceRuntime(FakeMcpRuntime):
    def __init__(self):
        super().__init__(sources=default_fake_sources())
        self.spoof_instance = ""

    def observe_service(self, service_id: str):
        report = super().observe_service(service_id)
        if self.spoof_instance:
            return dataclasses.replace(report, instance_id=self.spoof_instance)
        return report


def test_b2_fresh_self_consistent_report_from_other_instance_is_not_ready(wal_db):
    _, factory = wal_db
    runtime = _SpoofInstanceRuntime()
    service_id = _db_ready(factory, runtime)
    enabled = _enable(factory, runtime, service_id, 1)
    assert enabled["usable"] is True
    stored_ref = _row(factory, service_id)["runtime_instance_ref"]
    assert stored_ref != ""
    runtime.spoof_instance = "fake-inst:UNVERIFIED-OTHER-INSTANCE"
    with factory() as session:
        detail = mcp_services.get_draft(session, runtime, service_id)
        listing = mcp_services.list_drafts(session, runtime)
    for payload in (detail, listing["items"][0]):
        _assert_not_usable(payload)
        assert payload["effective_state"] == "enabled_not_ready"
        assert payload["observation"]["instance_id"] == runtime.spoof_instance


def test_b2_repeated_enable_on_already_enabled_with_spoofed_instance_is_409(wal_db):
    _, factory = wal_db
    runtime = _SpoofInstanceRuntime()
    service_id = _db_ready(factory, runtime)
    assert _enable(factory, runtime, service_id, 1)["usable"] is True
    runtime.spoof_instance = "fake-inst:UNVERIFIED-OTHER-INSTANCE"
    with factory() as session:
        with pytest.raises(AppError) as excinfo:
            mcp_lifecycle.enable_service(
                session,
                runtime,
                service_id,
                version=2,
                actor="admin-a",
                master_key=MASTER,
            )
    assert excinfo.value.code == ErrorCode.CONFLICT
    assert excinfo.value.details.get("reason") == "already_enabled_not_ready"
    assert _row(factory, service_id)["runtime_instance_ref"] != runtime.spoof_instance
    assert runtime.active_instance_count(service_id) == 1


def test_b2_spoofed_report_during_enable_is_cleaned_by_owned_receipt_instance(wal_db):
    _, factory = wal_db

    class _SpoofDuringObserve(FakeMcpRuntime):
        def __init__(self):
            super().__init__(sources=default_fake_sources())
            self.spoofed = False

        def observe_service(self, service_id: str):
            report = super().observe_service(service_id)
            if self.spoofed:
                return dataclasses.replace(
                    report, instance_id="fake-inst:UNVERIFIED-OTHER-INSTANCE"
                )
            return report

        def ensure_instance(self, spec: McpInstanceSpec):
            receipt = super().ensure_instance(spec)
            self.spoofed = True
            return receipt

    runtime = _SpoofDuringObserve()
    service_id = _db_ready(factory, runtime)
    with pytest.raises(AppError) as excinfo:
        _enable(factory, runtime, service_id, 1)
    assert excinfo.value.code == ErrorCode.CONFLICT
    row = _row(factory, service_id)
    assert row["desired_state"] == "disabled"
    assert row["cleanup_state"] == "none"
    assert row["runtime_instance_ref"] == ""
    assert row["version"] == 1
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}


# ---------------------------------------------------------------- B3: recycle receipt trust


class _ReceiptOverrideRuntime(FakeMcpRuntime):
    def __init__(self):
        super().__init__(sources=default_fake_sources())
        self.receipt_override: McpRecycleReceipt | None = None

    def recycle_instance(self, service_id: str, **kwargs):
        if self.receipt_override is not None:
            # Echo the requested generation so these probes isolate receipt-field
            # validation (B3) rather than merely failing the token-echo check.
            return dataclasses.replace(
                self.receipt_override,
                ownership_token=kwargs.get("ownership_token", ""),
            )
        return super().recycle_instance(service_id, **kwargs)


def test_b3_invalid_stale_or_foreign_recycle_receipt_cannot_confirm_cleanup(wal_db):
    _, factory = wal_db
    for index, receipt_kind in enumerate(
        ("stale", "future", "other_instance", "empty_reclaimed", "contradictory")
    ):
        runtime = _ReceiptOverrideRuntime()
        service_id = _db_ready(factory, runtime, name="回执服务-" + receipt_kind + "-" + str(index))
        enabled = _enable(factory, runtime, service_id, 1)
        assert enabled["usable"] is True
        instance_id = _row(factory, service_id)["runtime_instance_ref"]
        now = now_ms()
        if receipt_kind == "stale":
            override = McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=True,
                active_instances=0,
                reclaimed_instance_id=instance_id,
                observed_at_ms=1,
            )
        elif receipt_kind == "future":
            override = McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=True,
                active_instances=0,
                reclaimed_instance_id=instance_id,
                observed_at_ms=now + 60_000,
            )
        elif receipt_kind == "other_instance":
            override = McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=True,
                active_instances=0,
                reclaimed_instance_id="fake-inst:SOME-OTHER-INSTANCE",
                observed_at_ms=now,
            )
        elif receipt_kind == "empty_reclaimed":
            override = McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=True,
                active_instances=0,
                reclaimed_instance_id="",
                observed_at_ms=now,
            )
        else:
            override = McpRecycleReceipt(
                service_id=service_id,
                confirmed_no_active_instances=True,
                active_instances=1,
                reclaimed_instance_id=instance_id,
                observed_at_ms=now,
            )
        runtime.receipt_override = override
        with factory() as session:
            disabled = mcp_lifecycle.disable_service(
                session, runtime, service_id, version=2, actor="admin-a"
            )
        assert disabled["cleanup_state"] == "pending_recycle", receipt_kind
        assert disabled["cleanup_complete"] is False, receipt_kind
        assert disabled["usable"] is False, receipt_kind
        row = _row(factory, service_id)
        assert row["desired_state"] == "disabled", receipt_kind
        assert row["cleanup_state"] == "pending_recycle", receipt_kind
        assert row["version"] == 3, receipt_kind
        # The lying receipt must not have caused the platform to claim cleanup.
        assert runtime.active_instance_count(service_id) == 1, receipt_kind
        assert runtime.delivered_secrets(service_id) == {"access_token": FIRST}, receipt_kind
        # cleanup retry with the same invalid receipt still refuses and keeps pending.
        with factory() as session:
            with pytest.raises(AppError) as excinfo:
                mcp_lifecycle.cleanup_service(
                    session, runtime, service_id, version=3, actor="admin-a"
                )
        assert excinfo.value.code == ErrorCode.CONFLICT
        assert _row(factory, service_id)["cleanup_state"] == "pending_recycle"
        assert _row(factory, service_id)["version"] == 3
        # Only a genuine fresh receipt naming the active instance clears pending.
        runtime.receipt_override = None
        with factory() as session:
            cleaned = mcp_lifecycle.cleanup_service(
                session, runtime, service_id, version=3, actor="admin-a"
            )
        assert cleaned["cleanup_state"] == "none"
        assert cleaned["cleanup_complete"] is True
        assert _row(factory, service_id)["version"] == 4
        assert runtime.active_instance_count(service_id) == 0


def test_b3_invalid_recycle_receipt_never_physically_deletes_pending_delete(wal_db):
    _, factory = wal_db
    runtime = _ReceiptOverrideRuntime()
    service_id = _db_ready(factory, runtime)
    runtime.receipt_override = McpRecycleReceipt(
        service_id=service_id,
        confirmed_no_active_instances=True,
        active_instances=0,
        reclaimed_instance_id="fake-inst:OTHER",
        observed_at_ms=now_ms(),
    )
    with factory() as session:
        result = mcp_lifecycle.delete_service(
            session, runtime, service_id, version=1, actor="admin-a"
        )
    assert result["deleted"] is False
    assert result["cleanup_complete"] is False
    row = _row(factory, service_id)
    assert row["cleanup_state"] == "pending_delete"
    assert row["version"] == 2
    runtime.receipt_override = None
    with factory() as session:
        done = mcp_lifecycle.delete_service(
            session, runtime, service_id, version=2, actor="admin-a"
        )
    assert done["deleted"] is True and done["cleanup_complete"] is True
    with factory() as session:
        assert session.get(McpServiceORM, service_id) is None


# ---------------------------------------------------------------- B4: double-enable ownership


class _NestedEnableRuntime(FakeMcpRuntime):
    def __init__(self, factory):
        super().__init__(sources=default_fake_sources())
        self._factory = factory
        self.nested_result: dict | None = None
        self.nested_error: BaseException | None = None
        self.nested_done = False

    def ensure_instance(self, spec: McpInstanceSpec):
        receipt = super().ensure_instance(spec)
        if not self.nested_done:
            self.nested_done = True
            try:
                with self._factory() as other:
                    self.nested_result = mcp_lifecycle.enable_service(
                        other,
                        self,
                        spec.service_id,
                        version=1,
                        actor="admin-b",
                        master_key=MASTER,
                    )
            except BaseException as exc:  # noqa: BLE001 - probe inspects the loser outcome
                self.nested_error = exc
        return receipt


def test_b4_concurrent_second_enable_cannot_recycle_winners_instance(wal_db):
    _, factory = wal_db
    runtime = _NestedEnableRuntime(factory)
    service_id = _db_ready(factory, runtime)
    winner = _enable(factory, runtime, service_id, 1)
    assert runtime.nested_done is True
    assert runtime.nested_result is None
    assert isinstance(runtime.nested_error, AppError)
    assert runtime.nested_error.code == ErrorCode.CONFLICT
    assert winner["usable"] is True
    assert winner["desired_state"] == "enabled"
    assert winner["cleanup_state"] == "none"
    assert winner["version"] == 2
    row = _row(factory, service_id)
    assert row["desired_state"] == "enabled"
    assert row["version"] == 2
    assert runtime.active_instance_count(service_id) == 1
    report = runtime.observe_service(service_id)
    assert row["runtime_instance_ref"] == report.instance_id
    assert report.ready is True
    assert runtime.delivered_secrets(service_id) == {"access_token": FIRST}
    with factory() as session:
        draft = mcp_services.get_draft(session, runtime, service_id)
    assert draft["usable"] is True


# ---------------------------------------------------------------- B5: post-prepare exception safety


def _count_commits(session, *, fail_at: int | None = None, raise_after: bool = False):
    original = session.commit
    state = {"count": 0}

    def wrapper():
        state["count"] += 1
        if fail_at is not None and state["count"] == fail_at:
            if raise_after:
                original()
                raise RuntimeError("injected commit response failure")
            raise RuntimeError("injected commit failure before commit")
        return original()

    session.commit = wrapper  # type: ignore[method-assign]
    return state


def test_b5_exception_in_success_audit_recycles_prepared_instance(wal_db, monkeypatch):
    _, factory = wal_db
    runtime = _runtime()
    service_id = _db_ready(factory, runtime)
    calls = {"n": 0}

    def always_raise(*args, **kwargs):
        calls["n"] += 1
        raise RuntimeError("injected audit serialization failure " + FIRST)

    monkeypatch.setattr(mcp_lifecycle, "_write_lifecycle_audit", always_raise)
    with pytest.raises(AppError) as excinfo:
        _enable(factory, runtime, service_id, 1)
    assert excinfo.value.code == ErrorCode.CONFLICT
    assert FIRST not in excinfo.value.message
    assert calls["n"] >= 1
    row = _row(factory, service_id)
    assert row["desired_state"] == "disabled"
    assert row["cleanup_state"] == "none"
    assert row["runtime_instance_ref"] == ""
    assert row["version"] == 1
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}
    with factory() as session:
        draft = mcp_services.get_draft(session, runtime, service_id)
    _assert_not_usable(draft)
    for audit in _audits(factory):
        assert FIRST not in audit.detail_json


def _audits(factory):
    from sqlalchemy import select

    from l04_repo.orm import AuditLogORM

    with factory() as session:
        return list(
            session.scalars(
                select(AuditLogORM).where(AuditLogORM.entity_type == "mcp_service")
            ).all()
        )


def test_b5_exception_in_success_snapshot_or_projection_cleans_without_orphan(wal_db, monkeypatch):
    _, factory = wal_db
    for fault in ("snapshot", "projection"):
        runtime = _runtime()
        service_id = _db_ready(
            factory, runtime, name="异常服务-" + fault + "-" + uuid.uuid4().hex[:6]
        )
        original_add_snapshot = mcp_services._add_snapshot
        original_build = mcp_lifecycle.build_service_payload
        if fault == "snapshot":

            def broken_add(*args, **kwargs):
                raise RuntimeError("injected snapshot serialization failure")

            monkeypatch.setattr(mcp_services, "_add_snapshot", broken_add)
        else:
            built = {"n": 0}

            def broken_build(*args, _built=built, _original=original_build, **kwargs):
                _built["n"] += 1
                if _built["n"] == 1:
                    raise RuntimeError("injected projection serialization failure")
                return _original(*args, **kwargs)

            monkeypatch.setattr(mcp_lifecycle, "build_service_payload", broken_build)
        with pytest.raises(AppError) as excinfo:
            _enable(factory, runtime, service_id, 1)
        assert excinfo.value.code == ErrorCode.CONFLICT
        row = _row(factory, service_id)
        assert row["desired_state"] == "disabled", fault
        assert row["cleanup_state"] == "none", fault
        assert row["runtime_instance_ref"] == "", fault
        assert row["version"] == 1, fault
        assert runtime.active_instance_count(service_id) == 0, fault
        assert runtime.delivered_secrets(service_id) == {}, fault
        monkeypatch.setattr(mcp_services, "_add_snapshot", original_add_snapshot)
        monkeypatch.setattr(mcp_lifecycle, "build_service_payload", original_build)


def test_b5_commit_exception_before_commit_cleans_and_commit_after_commit_is_consistent(
    wal_db,
):
    _, factory = wal_db
    # Case 1: commit raises before persisting the success transaction -> cleanup, no orphan.
    runtime = _runtime()
    service_id = _db_ready(factory, runtime, name="提交异常-放弃-" + uuid.uuid4().hex[:6])
    with factory() as session:
        state = _count_commits(session, fail_at=2, raise_after=False)
        with pytest.raises(AppError) as excinfo:
            mcp_lifecycle.enable_service(
                session, runtime, service_id, version=1, actor="admin-a", master_key=MASTER
            )
    assert excinfo.value.code == ErrorCode.CONFLICT
    assert state["count"] >= 3
    row = _row(factory, service_id)
    assert row["desired_state"] == "disabled"
    assert row["cleanup_state"] == "none"
    assert row["version"] == 1
    assert runtime.active_instance_count(service_id) == 0
    assert runtime.delivered_secrets(service_id) == {}

    # Case 2: commit actually persisted then raised -> recover as a committed enable, no cleanup.
    runtime2 = _runtime()
    service_id2 = _db_ready(factory, runtime2, name="提交异常-已提交-" + uuid.uuid4().hex[:6])
    with factory() as session:
        state2 = _count_commits(session, fail_at=2, raise_after=True)
        recovered = mcp_lifecycle.enable_service(
            session, runtime2, service_id2, version=1, actor="admin-a", master_key=MASTER
        )
    assert state2["count"] >= 2
    assert recovered["usable"] is True
    row2 = _row(factory, service_id2)
    assert row2["desired_state"] == "enabled"
    assert row2["cleanup_state"] == "none"
    assert row2["version"] == 2
    assert runtime2.active_instance_count(service_id2) == 1
    assert runtime2.delivered_secrets(service_id2) == {"access_token": FIRST}


def test_b5_audit_and_recycle_failure_persists_retryable_pending_cleanup(wal_db, monkeypatch):
    _, factory = wal_db
    runtime = _runtime()
    runtime.set_recycle_behavior("pending")
    service_id = _db_ready(factory, runtime)
    active = {"raise": True}

    def guarded_raise(*args, **kwargs):
        if active["raise"]:
            raise RuntimeError("injected persistent audit failure")
        return original_audit(*args, **kwargs)

    original_audit = mcp_lifecycle._write_lifecycle_audit
    monkeypatch.setattr(mcp_lifecycle, "_write_lifecycle_audit", guarded_raise)
    with pytest.raises(AppError) as excinfo:
        _enable(factory, runtime, service_id, 1)
    assert excinfo.value.code == ErrorCode.CONFLICT
    details = excinfo.value.details
    assert details["cleanup_complete"] is False
    assert details["cleanup_state"] == "pending_recycle"
    row = _row(factory, service_id)
    assert row["desired_state"] == "disabled"
    assert row["cleanup_state"] == "pending_recycle"
    assert row["version"] == 2
    assert runtime.active_instance_count(service_id) == 1
    with factory() as session:
        draft = mcp_services.get_draft(session, runtime, service_id)
    _assert_not_usable(draft)
    assert draft["effective_state"] == "disabled_pending_cleanup"
    # A later retry (even after a process restart) discovers and clears pending cleanup.
    active["raise"] = False
    runtime.set_recycle_behavior("reclaimed")
    with factory() as session:
        cleaned = mcp_lifecycle.cleanup_service(
            session, runtime, service_id, version=2, actor="admin-a"
        )
    assert cleaned["cleanup_state"] == "none"
    assert cleaned["cleanup_complete"] is True
    assert _row(factory, service_id)["version"] == 3
    assert runtime.active_instance_count(service_id) == 0


def test_b5_aborted_prepare_intent_blocks_cleanup_until_lease_expiry_then_recovers(wal_db):
    _, factory = wal_db
    runtime = _runtime()
    service_id = _db_ready(factory, runtime)
    # Simulate a process that died after ensure_instance produced an instance but before
    # the success transaction could record runtime_instance_ref.
    with factory() as session:
        row = session.get(McpServiceORM, service_id)
        assert row is not None
        row.cleanup_state = "pending_recycle"
        row.lifecycle_token = "crashed-prepare-token-0123456789abcdef"
        row.runtime_generation = "crashed-prepare-token-0123456789abcdef"
        row.lifecycle_started_at_ms = now_ms()
        row.runtime_instance_ref = ""
        session.commit()
    orphan = runtime.ensure_instance(
        McpInstanceSpec(
            service_id=service_id,
            config_revision=2,
            source_id="official-docs",
            source_version="1.2.0",
            params={"collection": "handbook"},
            secret_values={"access_token": FIRST},
            ownership_token="crashed-prepare-token-0123456789abcdef",
        )
    )
    assert orphan.accepted is True
    assert runtime.active_instance_count(service_id) == 1
    # A fresh in-flight token cannot be stolen by cleanup or delete.
    with factory() as session:
        with pytest.raises(AppError) as cleanup_exc:
            mcp_lifecycle.cleanup_service(session, runtime, service_id, version=1, actor="admin-a")
    assert cleanup_exc.value.code == ErrorCode.CONFLICT
    assert cleanup_exc.value.details.get("reason") == "operation_in_progress"
    assert _row(factory, service_id)["cleanup_state"] == "pending_recycle"
    assert runtime.active_instance_count(service_id) == 1
    with factory() as session:
        with pytest.raises(AppError) as delete_exc:
            mcp_lifecycle.delete_service(session, runtime, service_id, version=1, actor="admin-a")
    assert delete_exc.value.code == ErrorCode.CONFLICT
    assert delete_exc.value.details.get("reason") == "operation_in_progress"
    assert _row(factory, service_id)["version"] == 1
    with factory() as session:
        draft = mcp_services.get_draft(session, runtime, service_id)
    _assert_not_usable(draft)
    assert draft["effective_state"] == "disabled_pending_cleanup"
    # After the lease expires, explicit cleanup takes over, validates the fresh receipt
    # for the unrecorded instance, clears the durable intent, and removes the secrets.
    with factory() as session:
        row = session.get(McpServiceORM, service_id)
        assert row is not None
        row.lifecycle_started_at_ms = now_ms() - mcp_lifecycle.MCP_LIFECYCLE_LEASE_MS - 1
        session.commit()
    with factory() as session:
        cleaned = mcp_lifecycle.cleanup_service(
            session, runtime, service_id, version=1, actor="admin-a"
        )
    assert cleaned["cleanup_state"] == "none"
    assert cleaned["cleanup_complete"] is True
    row_after = _row(factory, service_id)
    assert row_after["version"] == 2
    assert row_after["cleanup_state"] == "none"
    assert row_after["runtime_instance_ref"] == ""
    assert row_after["lifecycle_token"] == ""
    assert runtime.active_instance_count(service_id) == 0


# ---------------------------------------------------------------- B6: strict full-match boundaries


def test_b6_trailing_newline_identifiers_tool_names_and_fingerprints_are_rejected(wal_db):
    assert mcp_lifecycle._valid_identifier("fake-inst:mcp_ok") == "fake-inst:mcp_ok"
    assert mcp_lifecycle._valid_identifier("fake-inst:mcp_ok\n") == ""
    assert mcp_lifecycle._valid_identifier("fake-inst:mcp_ok\r") == ""
    assert mcp_lifecycle._valid_fingerprint("sha256:" + "ab" * 32) != ""
    assert mcp_lifecycle._valid_fingerprint("sha256:" + "ab" * 32 + "\n") == ""
    tools_bad = (
        McpObservedTool(
            name="search_docs\n",
            description="ok",
            input_schema="{}",
        ),
    )
    view = mcp_lifecycle._sanitize_report(
        mcp_lifecycle.McpServiceObservation(
            service_id="svc",
            instance_id="fake-inst:ok",
            config_revision=1,
            phase=mcp_lifecycle.McpRuntimePhase.READY,
            ready=True,
            tools=tools_bad,
            definition_fingerprint=mcp_lifecycle.compute_definition_fingerprint(tools_bad),
            observed_at_ms=now_ms(),
        ),
        service_id="svc",
        expected_version=1,
        now_value=now_ms(),
    )
    assert view.phase == "invalid"
    assert view.report_ready is False
    assert view.tools == ()
    # End-to-end: spoofing a ready-looking instance id/name/fingerprint with trailing newline.
    _, factory = wal_db
    runtime = _SpoofInstanceRuntime()
    service_id = _db_ready(factory, runtime)
    assert _enable(factory, runtime, service_id, 1)["usable"] is True
    good = runtime.observe_service(service_id)
    runtime.spoof_instance = good.instance_id + "\n"
    with factory() as session:
        payload = mcp_services.get_draft(session, runtime, service_id)
    _assert_not_usable(payload)
    runtime.spoof_instance = ""
    runtime.set_fingerprint_override(service_id, good.definition_fingerprint + "\n")
    with factory() as session:
        payload = mcp_services.get_draft(session, runtime, service_id)
    _assert_not_usable(payload)
    assert payload["observation"]["phase"] == "invalid"
    runtime.set_fingerprint_override(service_id, good.definition_fingerprint)
    bad_tool = McpObservedTool(name="search_docs\n", description="ok", input_schema="{}")
    runtime.set_tools((bad_tool,), service_id=service_id)
    with factory() as session:
        payload = mcp_services.get_draft(session, runtime, service_id)
    _assert_not_usable(payload)
    assert payload["observation"]["phase"] == "invalid"


# ---------------------------------------------------------------- non-blocking disable audit


def test_disable_success_audit_records_actual_instance_ref(wal_db):
    _, factory = wal_db
    runtime = _runtime()
    service_id = _db_ready(factory, runtime)
    assert _enable(factory, runtime, service_id, 1)["usable"] is True
    instance_ref = _row(factory, service_id)["runtime_instance_ref"]
    assert instance_ref
    with factory() as session:
        disabled = mcp_lifecycle.disable_service(
            session, runtime, service_id, version=2, actor="admin-a"
        )
    assert disabled["cleanup_state"] == "none"
    import json

    detail = json.loads(
        next(a for a in _audits(factory) if a.action == "disable_service").detail_json
    )
    assert detail["result"] == "success"
    assert detail["instance_id"] == instance_ref
