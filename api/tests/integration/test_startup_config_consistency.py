"""W10 ticket 56: startup write-consistency check (磁盘配置 vs 最近生效版本).

The real ``ConfigApplier`` writes the config file first and the hash marker
second, so a crash in between leaves "file written, marker missing" on disk.
The startup check must detect that, re-apply the active revision and say so.
"""

from __future__ import annotations

from pathlib import Path

from l01_core.crypto import sha256_hex
from l03_adapters.agentgateway.apply import ConfigApplier
from l03_adapters.spi import ApplyResult, Artifact, DataPlaneStatus, make_artifact
from l04_repo.orm import ConfigRevisionORM
from server import _check_config_consistency


class _ApplierAdapter:
    """The two SPI ports the startup check needs, delegated to a real applier."""

    def __init__(self, applier: ConfigApplier, *, apply_ok: bool = True) -> None:
        self.applier = applier
        self.apply_ok = apply_ok
        self.applied: list[Artifact] = []

    def status(self) -> DataPlaneStatus:
        return self.applier.status()

    def apply(self, artifact: Artifact) -> ApplyResult:
        self.applied.append(artifact)
        if not self.apply_ok:
            return ApplyResult(ok=False, message="gate rejected")
        return self.applier.apply(artifact)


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
