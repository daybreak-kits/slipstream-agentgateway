"""Rollback: archive supplies intent; current entitlements supply client auth.

The old rollback replayed the archived artifact verbatim through driver
history/apply. ADR-079 requires re-binding the auth section to current DB
entitlements and applying/hashing/archiving that repaired artifact only.
"""

from __future__ import annotations

import pytest

from l01_core.errors import AppError
from l02_domain.ir import GatewayIR
from l03_adapters.spi import (
    AdapterInfo,
    ApplyResult,
    Artifact,
    DataPlaneStatus,
    MaterializationResult,
    ValidationResult,
    make_artifact,
)
from l04_repo.orm import ConfigRevisionORM
from l05_service.rollout import Rollout

REPAIRED = "old: yes\nrebound-auth: current\n"


class _StubAdapter:
    """SPI stub: records rebind/apply calls; driver rollback must never run."""

    def __init__(self, *, rollback_ok: bool = True, apply_ok: bool = True) -> None:
        self._rollback_ok = rollback_ok
        self._apply_ok = apply_ok
        self.rollback_calls: list[str] = []
        self.apply_calls: list[Artifact] = []
        self.rebind_calls: list[Artifact] = []

    def describe(self) -> AdapterInfo:
        return AdapterInfo(adapter_id="stub", version="test")

    def validate(self, ir: GatewayIR) -> ValidationResult:  # pragma: no cover - unused
        raise AssertionError("validate must not run during rollback")

    def render(self, ir: GatewayIR) -> Artifact:  # pragma: no cover - unused
        raise AssertionError("render must not run during rollback")

    def apply(self, artifact: Artifact) -> ApplyResult:
        self.apply_calls.append(artifact)
        if self._apply_ok:
            return ApplyResult(ok=True, applied_hash=artifact.hash, revision_id=artifact.revision)
        return ApplyResult(ok=False, message="stub apply failed")

    def status(self) -> DataPlaneStatus:  # pragma: no cover - unused
        return DataPlaneStatus(config_hash=None)

    def usage(self, cursor):  # pragma: no cover - unused
        raise AssertionError("unused")

    def health(self):  # pragma: no cover - unused
        raise AssertionError("unused")

    def materialize_credentials(self, files, *, dry_run=False, prune=True, prune_only=False):
        # 票57: rollback re-materializes every stored key before applying.
        if dry_run:
            return MaterializationResult(dry_run=True)
        if prune_only:
            return MaterializationResult()
        return MaterializationResult(written=tuple(file.ref for file in files))

    def rollback(self, revision_id: str) -> ApplyResult:
        self.rollback_calls.append(revision_id)
        if self._rollback_ok:
            return ApplyResult(
                ok=True,
                applied_hash="hash_rolled_back",
                revision_id=revision_id,
                validation_note="driver history replay",
            )
        return ApplyResult(ok=False, message=f"未知回滚目标: {revision_id}")

    def rebind_client_auth(self, artifact: Artifact, *, policy, api_keys) -> Artifact:
        self.rebind_calls.append(artifact)
        return make_artifact(REPAIRED, revision=artifact.revision)


def _seed_revisions(factory) -> None:
    with factory() as session:
        session.add_all(
            [
                ConfigRevisionORM(
                    id="rev_active",
                    artifact="active: yes\n",
                    artifact_hash="hash_active",
                    adapter_id="stub",
                    operator="seed",
                    reason="seed",
                    status="active",
                    previous_revision_id=None,
                    created_at_ms=1,
                ),
                ConfigRevisionORM(
                    id="rev_old",
                    artifact="old: yes\n",
                    artifact_hash="hash_old",
                    adapter_id="stub",
                    operator="seed",
                    reason="seed",
                    status="superseded",
                    previous_revision_id=None,
                    created_at_ms=0,
                ),
            ]
        )
        session.commit()


def test_rollback_rebinds_current_auth_applies_repaired_and_archives_it(
    engine_and_sessionmaker,
):
    _, factory = engine_and_sessionmaker
    _seed_revisions(factory)
    adapter = _StubAdapter(rollback_ok=True)
    with factory() as session:
        row = Rollout(session, adapter).rollback("rev_old", "tester")
        session.commit()
        assert adapter.rollback_calls == [], "archived old apiKeys must never be replayed"
        assert [a.revision for a in adapter.rebind_calls] == ["rev_old"]
        assert [a.revision for a in adapter.apply_calls] == ["rev_old"]
        assert adapter.apply_calls[0].content == REPAIRED
        assert row.status == "active"
        assert row.artifact == REPAIRED
        assert row.artifact_hash == adapter.apply_calls[0].hash
        assert row.artifact_hash != "hash_old"
        assert row.validation_note == ""
        assert row.previous_revision_id == "rev_active"
        assert session.get(ConfigRevisionORM, "rev_active").status == "superseded"


def test_rollback_without_driver_history_still_applies_only_rebound_artifact(
    engine_and_sessionmaker,
):
    _, factory = engine_and_sessionmaker
    _seed_revisions(factory)
    adapter = _StubAdapter(rollback_ok=False, apply_ok=True)
    with factory() as session:
        row = Rollout(session, adapter).rollback("rev_old", "tester")
        session.commit()
        assert adapter.rollback_calls == []
        assert [a.revision for a in adapter.apply_calls] == ["rev_old"]
        assert row.status == "active"
        assert row.artifact == REPAIRED
        assert row.artifact_hash == adapter.apply_calls[0].hash
        assert row.artifact_hash != "hash_old"


def test_failed_rollback_archives_repaired_failed_row_and_keeps_old_active(
    engine_and_sessionmaker,
):
    _, factory = engine_and_sessionmaker
    _seed_revisions(factory)
    adapter = _StubAdapter(rollback_ok=False, apply_ok=False)
    with factory() as session:
        with pytest.raises(AppError) as excinfo:
            Rollout(session, adapter).rollback("rev_old", "tester")
        session.commit()
        assert "回滚下发失败" in excinfo.value.message
        assert excinfo.value.details["message"] == "stub apply failed"
        assert excinfo.value.details["errors"] == []
        failed = session.query(ConfigRevisionORM).filter_by(status="failed").one()
        assert failed.artifact == REPAIRED
        assert failed.artifact_hash == make_artifact(REPAIRED, revision="rev_old").hash
        assert failed.trigger == "rollback"
        assert failed.error_detail == "回滚下发失败：基座网关继续服务原配置（stub apply failed）"
        assert failed.validation_note == ""
        # 失败留档走独立事务：接口会话回滚也不丢这一行（票57）。
        assert session.get(ConfigRevisionORM, "rev_active").status == "active"
        assert adapter.rollback_calls == []
