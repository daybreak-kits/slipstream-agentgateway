"""W10 ticket 56: startup write-consistency check (磁盘配置 vs 最近生效版本).

The real ``ConfigApplier`` writes the config file first and the hash marker
second, so a crash in between leaves "file written, marker missing" on disk.
The startup check must detect that, re-apply the active revision and say so.
"""

from __future__ import annotations

import json
import shutil
from collections.abc import Sequence
from pathlib import Path

from l01_core.crypto import SecretBox, sha256_hex
from l01_core.settings import get_settings
from l01_core.timeutil import now_ms
from l03_adapters.agentgateway import credentials
from l03_adapters.agentgateway.apply import ConfigApplier
from l03_adapters.agentgateway.binary_validate import BinaryValidation
from l03_adapters.spi import (
    ApplyResult,
    Artifact,
    CredentialFile,
    DataPlaneStatus,
    MaterializationResult,
    make_artifact,
)
from l04_repo.orm import ConfigRevisionORM, UpstreamORM
from l05_service import rendering
from l05_service.upstream_ops import UpstreamKey
from server import _check_config_consistency


class _ApplierAdapter:
    """The SPI ports the startup check needs, delegated to a real applier."""

    def __init__(self, applier: ConfigApplier, *, apply_ok: bool = True) -> None:
        self.applier = applier
        self.apply_ok = apply_ok
        self.applied: list[Artifact] = []
        self.materialized: list[tuple[CredentialFile, ...]] = []

    def status(self) -> DataPlaneStatus:
        return self.applier.status()

    def apply(self, artifact: Artifact) -> ApplyResult:
        self.applied.append(artifact)
        if not self.apply_ok:
            return ApplyResult(ok=False, message="gate rejected")
        return self.applier.apply(artifact)

    def materialize_credentials(
        self,
        files: Sequence[CredentialFile],
        *,
        dry_run: bool = False,
        prune: bool = True,
        prune_only: bool = False,
    ) -> MaterializationResult:
        self.materialized.append(tuple(files))
        return credentials.materialize(
            self.applier.config_dir,
            files,
            dry_run=dry_run,
            prune=prune,
            prune_only=prune_only,
        )


def _seed_upstream_key(factory) -> None:
    """One upstream + one encrypted upstream key, so a credential file must exist."""
    with factory() as session:
        key = UpstreamKey(
            id="upk_startup",
            label="密钥 1",
            key_enc=SecretBox(get_settings().secret_key).encrypt("sk-upstream-secret"),
            created_at_ms=now_ms(),
        )
        session.add(
            UpstreamORM(
                id="ups_startup",
                name="startup-check",
                base_url="https://upstream.example/v1",
                api_style="openai_chat",
                keys_json=json.dumps([key.as_json()], ensure_ascii=False),
                created_at_ms=now_ms(),
            )
        )
        session.commit()


def _active_revision(factory, applier: ConfigApplier, content: str) -> ConfigRevisionORM:
    result = applier.apply(make_artifact(content, revision="rev_a"))
    assert result.ok is True
    with factory() as session:
        row = ConfigRevisionORM(
            id="rev_a",
            artifact=content,
            artifact_hash=result.file_hash,
            adapter_id="agentgateway",
            operator="seed",
            reason="seed",
            status="active",
            created_at_ms=1,
        )
        session.add(row)
        session.commit()
    return row


def _write_content(applier: ConfigApplier, content: str) -> ApplyResult:
    return applier.apply(make_artifact(content, revision="rev_old"))


def test_config_file_written_without_marker_is_reapplied(
    engine_and_sessionmaker, tmp_path: Path
) -> None:
    """配置文件已写、哈希标记没写：启动核对自动重新下发那一条。"""
    _, factory = engine_and_sessionmaker
    applier = ConfigApplier(config_dir=str(tmp_path), validator=None)
    content = "config: v1\n"
    _active_revision(factory, applier, content)
    marker = tmp_path / "config.yaml.hash"
    assert marker.exists()
    marker.unlink()  # simulate the crash between the two atomic renames
    adapter = _ApplierAdapter(applier)

    check = _check_config_consistency(factory, adapter)

    assert check.key == "config_consistency"
    assert check.ok is True
    assert "下发标记缺失" in check.detail
    assert "已自动重新下发版本 rev_a" in check.detail
    assert marker.exists()
    assert marker.read_text(encoding="utf-8") == sha256_hex(content)
    assert [artifact.revision for artifact in adapter.applied] == ["rev_a"]


def test_stale_marker_is_reapplied(engine_and_sessionmaker, tmp_path: Path) -> None:
    _, factory = engine_and_sessionmaker
    applier = ConfigApplier(config_dir=str(tmp_path), validator=None)
    content = "config: v1\n"
    _active_revision(factory, applier, content)
    (tmp_path / "config.yaml.hash").write_text("deadbeef", encoding="utf-8")
    adapter = _ApplierAdapter(applier)

    check = _check_config_consistency(factory, adapter)

    assert check.ok is True
    assert "下发标记落后" in check.detail
    assert (tmp_path / "config.yaml.hash").read_text(encoding="utf-8") == sha256_hex(content)


def test_consistent_disk_skips_the_reapply(engine_and_sessionmaker, tmp_path: Path) -> None:
    _, factory = engine_and_sessionmaker
    applier = ConfigApplier(config_dir=str(tmp_path), validator=None)
    _active_revision(factory, applier, "config: v1\n")
    adapter = _ApplierAdapter(applier)

    check = _check_config_consistency(factory, adapter)

    assert check.ok is True
    assert check.detail == "版本 rev_a 与磁盘配置一致"
    assert adapter.applied == []


def test_missing_manifest_is_rewritten(engine_and_sessionmaker, tmp_path: Path) -> None:
    _, factory = engine_and_sessionmaker
    applier = ConfigApplier(config_dir=str(tmp_path), validator=None)
    _active_revision(factory, applier, "config: v1\n")
    (tmp_path / "config.yaml").unlink()
    adapter = _ApplierAdapter(applier)

    check = _check_config_consistency(factory, adapter)

    assert check.ok is True
    assert "配置文件缺失" in check.detail
    assert (tmp_path / "config.yaml").exists()


def test_no_active_revision_skips_the_check(engine_and_sessionmaker, tmp_path: Path) -> None:
    _, factory = engine_and_sessionmaker
    applier = ConfigApplier(config_dir=str(tmp_path), validator=None)
    adapter = _ApplierAdapter(applier)
    check = _check_config_consistency(factory, adapter)
    assert check.ok is True
    assert "尚无生效的配置版本" in check.detail


def test_failed_reapply_degrades_with_the_old_config_warning(
    engine_and_sessionmaker, tmp_path: Path
) -> None:
    _, factory = engine_and_sessionmaker
    applier = ConfigApplier(config_dir=str(tmp_path), validator=None)
    _active_revision(factory, applier, "config: v1\n")
    (tmp_path / "config.yaml.hash").unlink()
    adapter = _ApplierAdapter(applier, apply_ok=False)

    check = _check_config_consistency(factory, adapter)

    assert check.ok is False
    assert "自动重新下发失败" in check.detail
    assert "基座网关可能仍在使用旧配置" in check.detail


def test_missing_config_dir_is_restored_with_the_credential_files(
    engine_and_sessionmaker, tmp_path: Path
) -> None:
    """审核甲-1：配置目录整个没了，重新下发前先把密钥文件补回来。

    保存和回滚在下发之前都会 materialize_credentials（rollout.py）；启动对账
    漏了这一步，AG 的 --validate-only 会因读不到 keys/*.key 拒绝候选配置，基座
    网关最终拿不到配置。下面用一个「缺密钥文件就拒绝」的校验器复现这个拒绝。
    """
    _, factory = engine_and_sessionmaker
    _seed_upstream_key(factory)
    key_file = tmp_path / "keys" / "ups_startup#1.key"

    def _keys_must_exist(_candidate_path: str) -> BinaryValidation:
        if key_file.exists():
            return BinaryValidation(ok=True)
        return BinaryValidation(
            ok=False,
            errors=("read resource file .\\keys\\ups_startup#1.key: no such file",),
        )

    applier = ConfigApplier(config_dir=str(tmp_path), validator=_keys_must_exist)
    adapter = _ApplierAdapter(applier)
    # 真实下发路径先写密钥文件、再 apply；照做，让首轮校验通过。
    with factory() as session:
        adapter.materialize_credentials(rendering.stored_credential_files(session), prune=False)
    _active_revision(factory, applier, "config: v1\n")
    assert key_file.exists()
    shutil.rmtree(tmp_path)
    adapter.materialized.clear()

    check = _check_config_consistency(factory, adapter)

    assert check.key == "config_consistency"
    assert check.ok is True
    assert "配置文件缺失" in check.detail
    assert "已自动重新下发版本 rev_a" in check.detail
    assert (tmp_path / "config.yaml").exists()
    assert key_file.read_text(encoding="utf-8") == "sk-upstream-secret"
    assert [[file.ref for file in files] for files in adapter.materialized] == [["ups_startup#1"]]
