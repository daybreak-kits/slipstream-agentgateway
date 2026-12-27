"""W10 ticket 56: 保存即生效——one save→apply entry, queue, failure branches.

These tests drive the same ``save_and_apply`` entry the HTTP routes call, with a
scripted driver so each branch (render rejection, write rejection, unconfirmed
apply, restore failure, off gateway, identical content, concurrent saves) is
observable without a real gateway.
"""

from __future__ import annotations

import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from sqlalchemy import select, text, update
from sqlalchemy.orm import sessionmaker
from tests.conftest import seed_channel
from tests.dialect import sqlite_only

from l01_core.errors import AppError, ErrorCode
from l02_domain.ir import GatewayIR
from l02_domain.models import RuntimeInfo
from l03_adapters.spi import (
    AdapterInfo,
    ApplyResult,
    Artifact,
    DataPlaneStatus,
    MaterializationResult,
    ValidationResult,
    make_artifact,
)
from l04_repo.base import SQLITE_BUSY_TIMEOUT_MS, make_engine
from l04_repo.orm import ConfigRevisionORM, PublicModelORM, UpstreamORM, UserORM
from l05_service.rollout import (
    INCONSISTENT_CONFIG_MESSAGE,
    WRITE_FAILED_MESSAGE,
    Rollout,
    TriggerKind,
    save_and_apply,
)


class _StubAdapter:
    """SPI stub: deterministic render, scripted apply outcomes, optional probe."""

    def __init__(
        self,
        *,
        apply_ok: bool = True,
        plan: list[ApplyResult] | None = None,
        rollback_ok: bool | None = None,
        history: dict[str, Artifact] | None = None,
        probe=None,
        apply_delay_s: float = 0.0,
    ) -> None:
        self.apply_ok = apply_ok
        self.plan = list(plan or [])
        self.rollback_ok = rollback_ok
        self.history = dict(history or {})
        self.applied: list[Artifact] = []
        self.apply_delay_s = apply_delay_s
        self._lock = threading.Lock()
        self._active = 0
        self.max_active = 0
        if probe is not None:
            # W10 ticket 01: the system passes the resolved management base; this
            # stub cares about the scripted answer, not the address.
            self.probe_runtime = lambda admin_base_url: probe()

    def describe(self) -> AdapterInfo:
        return AdapterInfo(adapter_id="stub", version="test")

    def validate(self, ir: GatewayIR) -> ValidationResult:
        return ValidationResult(ok=True)

    def render(self, ir: GatewayIR) -> Artifact:
        names = ",".join(sorted(spec.name for spec in ir.public_models))
        return make_artifact(f"models: {names}\n", revision=ir.revision)

    def materialize_credentials(
        self, files, *, dry_run: bool = False, prune: bool = True, prune_only: bool = False
    ) -> MaterializationResult:
        return MaterializationResult(
            dry_run=dry_run,
            written=() if dry_run else tuple(file.ref for file in files),
        )

    def apply(self, artifact: Artifact) -> ApplyResult:
        with self._lock:
            self._active += 1
            self.max_active = max(self.max_active, self._active)
            self.applied.append(artifact)
        try:
            if self.apply_delay_s:
                time.sleep(self.apply_delay_s)
            if self.plan:
                return self.plan.pop(0)
            if self.apply_ok:
                if artifact.revision:
                    self.history[artifact.revision] = artifact
                return ApplyResult(
                    ok=True,
                    applied_hash=artifact.hash,
                    file_hash=artifact.hash,
                    revision_id=artifact.revision or None,
                )
            return ApplyResult(ok=False, message="gate rejected", errors=("bad field",))
        finally:
            with self._lock:
                self._active -= 1

    def rollback(self, revision_id: str) -> ApplyResult:
        if self.rollback_ok is False:
            return ApplyResult(ok=False, message="rollback rejected")
        target = self.history.get(revision_id)
        if target is None:
            return ApplyResult(ok=False, message=f"unknown revision: {revision_id}")
        return ApplyResult(ok=True, applied_hash=target.hash, revision_id=revision_id)

    def status(self) -> DataPlaneStatus:
        return DataPlaneStatus(
            config_hash=None,
            process_version="test",
            listening=True,
            detail="stub",
        )


def _revisions(factory) -> list[ConfigRevisionORM]:
    with factory() as session:
        return list(
            session.scalars(
                select(ConfigRevisionORM).order_by(ConfigRevisionORM.created_at_ms)
            ).all()
        )


def _rename_public(session, name: str) -> None:
    row = session.get(PublicModelORM, "pmdl_test")
    assert row is not None
    row.name = name


def test_off_gateway_counts_the_write_as_effective(engine_and_sessionmaker) -> None:
    """admin_addr=off: no probe → success with unavailable=True (ADR-038)."""
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _StubAdapter()  # no probe_runtime: the SPI default is unavailable
    with factory() as session:
        _rename_public(session, "flagship-off")
        outcome = save_and_apply(session, adapter, "tester", reason="model-rename")
    assert outcome.changed is True
    assert outcome.skipped is False
    assert outcome.confirmed is False
    assert outcome.unavailable is True
    assert outcome.revision is not None and outcome.revision.trigger == "manual"
    assert outcome.revision.status == "active"
    with factory() as session:
        assert session.get(PublicModelORM, "pmdl_test").name == "flagship-off"


def test_identical_auto_save_is_skipped_but_manual_reapplies(engine_and_sessionmaker) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _StubAdapter()
    with factory() as session:
        first = save_and_apply(session, adapter, "tester", reason="first", trigger=TriggerKind.AUTO)
    assert first.revision is not None and first.revision.trigger == "auto"
    assert first.changed is True
    applied_before_manual = len(adapter.applied)
    with factory() as session:
        second = save_and_apply(
            session, adapter, "tester", reason="same-content", trigger=TriggerKind.AUTO
        )
    assert second.skipped is True
    assert second.revision is not None and second.revision.id == first.revision.id
    assert len(_revisions(factory)) == 1
    with factory() as session:
        manual = save_and_apply(
            session, adapter, "tester", reason="manual-retry", trigger=TriggerKind.MANUAL
        )
    # 票57: 手动下发用于失败重试——内容没变也重新下发。当前生效版是 auto
    # 时，这次操作留下一份 manual 检查点，让管理员可以回滚到当前配置。
    assert manual.skipped is False
    assert manual.changed is False
    assert len(adapter.applied) == applied_before_manual + 1
    assert manual.revision is not None and manual.revision.id != first.revision.id
    assert manual.revision.trigger == "manual"
    rows = _revisions(factory)
    assert [(row.status, row.trigger) for row in rows] == [
        ("superseded", "auto"),
        ("active", "manual"),
    ]


def test_write_rejection_rolls_back_and_records_one_failed_revision(
    engine_and_sessionmaker,
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _StubAdapter(plan=[ApplyResult(ok=False, message="gate rejected")])
    with factory() as session:
        _rename_public(session, "should-not-stick")
        with pytest.raises(AppError) as raised:
            save_and_apply(session, adapter, "tester", reason="model-rename")
    assert raised.value.code == ErrorCode.APPLY_FAILED
    assert raised.value.status_code == 502
    assert raised.value.message == "gate rejected"
    with factory() as session:
        assert session.get(PublicModelORM, "pmdl_test").name == "flagship"
    rows = _revisions(factory)
    assert len(rows) == 1
    assert rows[0].status == "failed"
    assert rows[0].trigger == "manual"
    assert rows[0].error_detail == "gate rejected"
    assert rows[0].operator == "tester"


def test_render_rejection_answers_422_and_restores_the_business_rows(
    engine_and_sessionmaker,
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _StubAdapter()

    def save() -> None:
        with factory() as session:
            upstream = session.get(UpstreamORM, "ups_test")
            assert upstream is not None
            upstream.keys_json = "[]"  # no usable key: rendering must refuse

    with factory() as session:
        # Stage the same change in this session, then hand the mutation to save().
        upstream = session.get(UpstreamORM, "ups_test")
        assert upstream is not None
        before = upstream.keys_json
        upstream.keys_json = "[]"
        with pytest.raises(AppError) as raised:
            save_and_apply(
                session,
                adapter,
                "tester",
                reason="key-removed",
                save=save,
            )
    assert raised.value.code == ErrorCode.VALIDATION_ERROR
    assert raised.value.status_code == 422
    assert "没有可用密钥行" in raised.value.message
    with factory() as session:
        upstream = session.get(UpstreamORM, "ups_test")
        assert upstream.keys_json == before
    assert _revisions(factory) == []


def _seed_previous(factory, content: str) -> None:
    with factory() as session:
        session.add(
            ConfigRevisionORM(
                id="rev_prev",
                artifact=content,
                artifact_hash="prev-hash",
                adapter_id="stub",
                operator="seed",
                reason="seed",
                status="active",
                created_at_ms=1,
            )
        )
        session.commit()


def _probe_unsynchronized() -> RuntimeInfo:
    return RuntimeInfo(
        available=True,
        online=True,
        synchronized=False,
        last_error="网关还在加载配置",
        checked_at_ms=1,
    )


def test_unconfirmed_apply_restores_previous_revision_and_fails_502(
    engine_and_sessionmaker,
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _seed_previous(factory, "old-config\n")
    adapter = _StubAdapter(
        probe=_probe_unsynchronized,
        history={"rev_prev": make_artifact("old-config\n", revision="rev_prev")},
    )
    with factory() as session:
        _rename_public(session, "flagship-unconfirmed")
        start = time.monotonic()
        with pytest.raises(AppError) as raised:
            save_and_apply(
                session,
                adapter,
                "tester",
                reason="model-rename",
                deadline_s=0.01,
            )
    assert time.monotonic() - start < 10
    assert raised.value.code == ErrorCode.APPLY_FAILED
    assert raised.value.status_code == 502
    assert raised.value.message.startswith("基座网关未确认新配置生效")
    assert "已恢复上一版 rev_prev" in raised.value.message
    assert raised.value.details.get("restored") is True
    with factory() as session:
        assert session.get(PublicModelORM, "pmdl_test").name == "flagship"
    rows = _revisions(factory)
    assert [row.status for row in rows] == ["active", "failed"]
    assert rows[1].previous_revision_id == "rev_prev"
    assert "基座网关未确认新配置生效" in rows[1].error_detail


def test_restore_failure_names_the_inconsistent_config(engine_and_sessionmaker) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _seed_previous(factory, "old-config\n")
    adapter = _StubAdapter(
        probe=_probe_unsynchronized,
        plan=[
            ApplyResult(ok=True, applied_hash="new-hash"),
            ApplyResult(ok=False, message="previous also rejected"),
        ],
        rollback_ok=False,
    )
    with factory() as session:
        _rename_public(session, "flagship-inconsistent")
        with pytest.raises(AppError) as raised:
            save_and_apply(
                session,
                adapter,
                "tester",
                reason="model-rename",
                deadline_s=0.01,
            )
    assert raised.value.status_code == 502
    assert INCONSISTENT_CONFIG_MESSAGE in raised.value.message
    assert "恢复上一版失败" in raised.value.message
    assert raised.value.details.get("restored") is False


def test_five_concurrent_saves_serialize_and_the_last_one_wins(
    engine_and_sessionmaker,
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _StubAdapter(apply_delay_s=0.02)

    def save(index: int) -> str:
        with factory() as session:
            public = session.get(PublicModelORM, "pmdl_test")
            assert public is not None
            public.name = f"flagship-{index}"
            outcome = save_and_apply(
                session, adapter, f"tester-{index}", reason=f"concurrent-{index}"
            )
            assert outcome.changed is True
            assert outcome.revision is not None
            return outcome.revision.id

    with ThreadPoolExecutor(max_workers=5) as pool:
        revision_ids = list(pool.map(save, range(5)))

    assert len(set(revision_ids)) == 5
    assert adapter.max_active == 1, "two saves wrote the data plane at the same time"
    rows = _revisions(factory)
    assert len(rows) == 5
    active = [row for row in rows if row.status == "active"]
    assert len(active) == 1
    assert active[0].artifact == adapter.applied[-1].content
    assert active[0].id == revision_ids[-1] or active[0].id in revision_ids
    with factory() as session:
        name = session.get(PublicModelORM, "pmdl_test").name
    assert f"models: {name}\n" in adapter.applied[-1].content


@sqlite_only("PRAGMA busy_timeout 是 SQLite 的锁等待参数")
def test_second_save_during_confirmation_wait_does_not_hit_database_locked(
    engine_and_sessionmaker,
) -> None:
    """The 35s SQLite busy wait covers the whole confirmation window (票 56)."""
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    # The test fixture builds its engine bare, so open the production engine
    # helper on the same settled database: that is the busy wait real runs get.
    busy_engine = make_engine(engine.url.render_as_string(hide_password=False))
    busy_factory = sessionmaker(
        bind=busy_engine, expire_on_commit=False, autoflush=False, future=True
    )
    try:
        with busy_engine.connect() as connection:
            assert connection.execute(text("PRAGMA busy_timeout")).scalar() == (
                SQLITE_BUSY_TIMEOUT_MS
            )
        assert SQLITE_BUSY_TIMEOUT_MS > 30_000

        _run_confirmation_wait_contention(busy_factory)
    finally:
        busy_engine.dispose()


def _run_confirmation_wait_contention(factory) -> None:
    # The saver holds SQLite's write lock while it waits for confirmation; this
    # second writer must wait on the 35s busy timeout instead of erroring.
    probe_started = threading.Event()

    def probe() -> RuntimeInfo:
        probe_started.set()
        time.sleep(1.2)
        return RuntimeInfo(available=True, online=True, synchronized=True, checked_at_ms=1)

    adapter = _StubAdapter(probe=probe)

    def saving_thread() -> None:
        with factory() as session:
            _rename_public(session, "flagship-confirmed")
            save_and_apply(session, adapter, "tester", reason="slow-confirm")

    worker = threading.Thread(target=saving_thread, name="save-confirm")
    worker.start()
    assert probe_started.wait(timeout=10), "the confirmation probe never started"
    started = time.monotonic()
    with factory() as session:
        # A write statement (not a read-then-flush) takes the lock up front, so
        # this exercises the busy wait rather than a WAL snapshot upgrade.
        result = session.execute(
            update(UserORM).where(UserORM.id == "usr_test").values(name="alice-during-confirmation")
        )
        assert result.rowcount == 1
        session.commit()
    waited = time.monotonic() - started
    worker.join(timeout=20)
    assert not worker.is_alive()
    assert waited >= 0.5, f"the second writer did not wait for the save lock ({waited:.2f}s)"
    with factory() as session:
        assert session.get(UserORM, "usr_test").name == "alice-during-confirmation"
        assert session.get(PublicModelORM, "pmdl_test").name == "flagship-confirmed"


def test_write_failure_over_http_answers_chinese_and_leaves_no_rows(
    client, engine_and_sessionmaker, monkeypatch
) -> None:
    """配置目录不可写：502 中文错误、业务改动回滚、一条失败留档。"""
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)

    def refuse(*_args, **_kwargs):
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr("os.replace", refuse)
    response = client.patch("/api/v1/public-models/pmdl_test", json={"name": "renamed"})
    assert response.status_code == 502, response.text
    body = response.json()
    assert body["code"] == "APPLY_FAILED"
    assert body["message"] == WRITE_FAILED_MESSAGE
    assert "PermissionError" not in body["message"]
    with factory() as session:
        assert session.get(PublicModelORM, "pmdl_test").name == "flagship"
    rows = _revisions(factory)
    assert len(rows) == 1
    assert rows[0].status == "failed"
    assert rows[0].reason == "public-model-patch"


def test_rollout_status_reports_the_archived_revision_and_trigger(engine_and_sessionmaker) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _StubAdapter()
    with factory() as session:
        save_and_apply(session, adapter, "tester", reason="status-check")
    with factory() as session:
        snapshot = Rollout(session, adapter).status()
    assert snapshot.active_revision is not None
    assert snapshot.active_revision.trigger == "manual"
