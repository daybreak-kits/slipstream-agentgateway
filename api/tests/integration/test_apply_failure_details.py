"""Ticket 08: failed applies are auditable - failure reason + displayable errors.

The applier returns ApplyResult(errors=..., validation_note=...) when the binary
gate (or the read-back) rejects a config; the service must archive that on the
failed revision row and surface it in APPLY_FAILED.details, so the API/UI can
show why nothing was written.
"""

from __future__ import annotations

import json

import pytest
from tests.conftest import seed_channel

from l01_core.errors import AppError, ErrorCode
from l02_domain.ir import GatewayIR
from l03_adapters.spi import (
    AdapterInfo,
    ApplyResult,
    Artifact,
    CredentialFile,
    DataPlaneStatus,
    MaterializationResult,
    ValidationResult,
    make_artifact,
)
from l04_repo.orm import AuditLogORM, ConfigRevisionORM
from l05_service.rollout import Rollout, TriggerKind, save_and_apply
from l05_service.runtime_status import SyncOutcome, last_apply_confirmed

REJECTED = "配置未通过 agentgateway --validate-only 校验，未写入任何文件"


class _GateAdapter:
    """SPI stub whose apply result is scripted by the test."""

    def __init__(self, result: ApplyResult) -> None:
        self._result = result
        self.applied: list[Artifact] = []
        self.materialized: tuple[CredentialFile, ...] = ()

    def describe(self) -> AdapterInfo:
        return AdapterInfo(adapter_id="agentgateway", version="test")

    def validate(self, ir: GatewayIR) -> ValidationResult:
        return ValidationResult(ok=True)

    def materialize_credentials(
        self, files, *, dry_run: bool = False, prune: bool = True, prune_only: bool = False
    ) -> MaterializationResult:
        self.materialized = tuple(files)
        return MaterializationResult(
            dry_run=dry_run,
            written=() if dry_run else tuple(file.ref for file in files),
        )

    def render(self, ir: GatewayIR) -> Artifact:
        return make_artifact("llm:\n  port: 3600\n", revision=ir.revision)

    def apply(self, artifact: Artifact) -> ApplyResult:
        self.applied.append(artifact)
        return self._result

    def status(self) -> DataPlaneStatus:  # pragma: no cover - unused
        return DataPlaneStatus(config_hash=None)

    def usage(self, cursor):  # pragma: no cover - unused
        raise AssertionError("unused")

    def health(self):  # pragma: no cover - unused
        raise AssertionError("unused")

    def rollback(self, revision_id: str) -> ApplyResult:  # pragma: no cover - unused
        raise AssertionError("unused")


def test_gate_rejection_is_a_save_rejection_not_a_failed_deploy(engine_and_sessionmaker):
    """2026-12-11：写盘前被校验拒绝 = 保存被拒（422，不留版本、不改配置状态）。

    之前记成失败版本，会让「最近一次下发」变成未确认，配置状态钉在异常，而且
    内容没变时重试下发也不会自愈（ADR-037 第 4 条）。
    """

    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _GateAdapter(
        ApplyResult(
            ok=False,
            message=REJECTED,
            rolled_back=False,
            errors=("llm.models[0]: unknown field bogusField",),
            validation_note="agentgateway --validate-only rejected the configuration",
            rejected=True,
        )
    )
    with factory() as session:
        with pytest.raises(AppError) as excinfo:
            Rollout(session, adapter).apply("tester")
        session.commit()
        assert excinfo.value.code == ErrorCode.VALIDATION_ERROR
        details = excinfo.value.details
        assert details["errors"] == ["llm.models[0]: unknown field bogusField"]
        assert details["validation"] == "agentgateway --validate-only rejected the configuration"
        assert details["reason"] == "apply"
        # 什么都没写：不新建版本，连失败版本也不留。
        assert session.query(ConfigRevisionORM).all() == []


def test_success_records_real_file_hash_and_gate_note(engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    real_hash = "a" * 64
    adapter = _GateAdapter(
        ApplyResult(
            ok=True,
            applied_hash="b" * 64,
            file_hash=real_hash,
            validation_note="Configuration is valid!",
        )
    )
    with factory() as session:
        row = Rollout(session, adapter).apply("tester")
        session.commit()
        assert row.status == "active"
        assert row.artifact_hash == real_hash  # the file on disk, not the artifact hash
        assert row.error_detail == ""
        assert row.validation_note == "Configuration is valid!"
        assert row.artifact == adapter.applied[0].content


class _SequenceAdapter(_GateAdapter):
    """Uses one scripted result per apply call, so a success can precede a rejection."""

    def __init__(self, results: list[ApplyResult]) -> None:
        super().__init__(results[0])
        self._results = list(results)
        self.applied = []

    def apply(self, artifact: Artifact) -> ApplyResult:
        self.applied.append(artifact)
        return self._results.pop(0)


def test_rejected_save_keeps_last_apply_confirmed(engine_and_sessionmaker):
    """被拒的保存不让状态变成「未确认」：最近一条版本仍是那条成功的。"""

    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _SequenceAdapter(
        [
            ApplyResult(ok=True, file_hash="a" * 64, validation_note="Configuration is valid!"),
            ApplyResult(ok=False, message=REJECTED, errors=("bad cel",), rejected=True),
        ]
    )
    with factory() as session:
        Rollout(session, adapter).apply("tester")
        session.commit()
        assert last_apply_confirmed(session) is True
        with pytest.raises(AppError) as excinfo:
            Rollout(session, adapter).apply("tester")
        assert excinfo.value.code == ErrorCode.VALIDATION_ERROR
        session.commit()
        assert last_apply_confirmed(session) is True
        assert session.query(ConfigRevisionORM).filter_by(status="active").count() == 1


def test_rejected_save_leaves_an_audit_row(engine_and_sessionmaker):
    """票 129：被拒的保存不留版本，但要留一条审计（谁、什么原因、网关原文）。"""

    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    gateway_error = (
        "llm.models[0].transformation: parse: ERROR: <input>:1:20: invalid argument to has() macro"
    )
    adapter = _GateAdapter(
        ApplyResult(
            ok=False,
            message=REJECTED,
            errors=(gateway_error,),
            validation_note="agentgateway --validate-only rejected the configuration",
            rejected=True,
        )
    )
    with factory() as session:
        with pytest.raises(AppError) as excinfo:
            Rollout(session, adapter).apply("tester", reason="保存改写规则")
        # 错误响应不变：仍是 422 + 网关原文。
        assert excinfo.value.code == ErrorCode.VALIDATION_ERROR
        row = session.query(AuditLogORM).filter_by(action="config_rejected").one()
        assert row.actor == "tester"
        assert row.entity_type == "config"
        assert row.entity_id  # 候选配置的 revision 号
        detail = json.loads(row.detail_json)
        assert detail["reason"] == "保存改写规则"
        assert detail["trigger"] == "manual"
        assert detail["errors"][0].startswith("llm.models[0].transformation")
        # 被拒仍然不产生版本。
        assert session.query(ConfigRevisionORM).all() == []


def test_manual_retry_of_the_live_content_clears_the_failed_head(
    engine_and_sessionmaker, monkeypatch
):
    """ADR-062：手动重试下发同一份内容并确认后，状态能从「异常」回到正常。

    之前失败行会一直停在最新一条，而内容没变不产生新版本（ADR-037 第 4 条），
    于是配置状态永久钉在异常。现在重试确认后把 active 之上的失败行退役成
    superseded，由 active 那一行回答「最近一次下发是否已确认」。
    """

    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _GateAdapter(
        ApplyResult(ok=True, file_hash="a" * 64, validation_note="Configuration is valid!")
    )
    monkeypatch.setattr(
        "l05_service.runtime_status.wait_for_sync",
        lambda *args, **kwargs: SyncOutcome(
            ok=True,
            confirmed=True,
            unavailable=False,
            waited_ms=1,
            detail="基座网关已确认配置同步",
        ),
    )
    with factory() as session:
        first = save_and_apply(session, adapter, "tester", "初始", trigger=TriggerKind.MANUAL)
        assert last_apply_confirmed(session) is True
        head = session.get(ConfigRevisionORM, first.revision.id)
        # 模拟一次确认超时：失败行成为最新一条，状态变「未确认」。
        session.add(
            ConfigRevisionORM(
                id="rev_timed_out",
                artifact="llm:\n  port: 3601\n",
                artifact_hash="h2",
                adapter_id="agentgateway",
                operator="tester",
                trigger="manual",
                status="failed",
                error_detail="基座网关未报告同步",
                created_at_ms=head.created_at_ms + 1000,
            )
        )
        session.commit()
        assert last_apply_confirmed(session) is False

        second = save_and_apply(session, adapter, "tester", "重试", trigger=TriggerKind.MANUAL)
        assert second.revision is not None
        assert second.revision.id == first.revision.id  # 内容没变：不新增版本
        assert last_apply_confirmed(session) is True
        retired = session.get(ConfigRevisionORM, "rev_timed_out")
        assert retired.status == "superseded"
        assert "重试后已确认同一份内容" in retired.validation_note
        assert retired.error_detail == "基座网关未报告同步"  # 失败原因留在历史里
