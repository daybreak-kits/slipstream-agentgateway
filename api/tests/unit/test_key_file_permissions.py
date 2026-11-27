"""票 74：托管密钥目录与密钥文件只给属主访问。

POSIX 上的判据是 0700（目录）/ 0600（文件）；Windows 没有 chmod 语义，适配器
不模拟 ACL，函数直接返回「没有问题」——平台差异写在 docs/contracts/adapter-spi.md。
测试用替身 os.chmod / _IS_POSIX 断言决定，而不是断言真实权限位（Windows 上
os.stat 的 mode 没有组/其他位语义）。
"""

from __future__ import annotations

import os
import stat
from pathlib import Path

import pytest

from l03_adapters.agentgateway import credentials
from l03_adapters.agentgateway.adapter import AgentgatewayAdapter
from l03_adapters.spi import CredentialFile


@pytest.fixture()
def managed(tmp_path):
    """(config_dir, keys/) 都是真实目录，里面有一把既有密钥。"""
    root = tmp_path / "ag-config"
    keys = root / "keys"
    keys.mkdir(parents=True)
    (keys / "ups_a.key").write_text("secret", encoding="utf-8")
    return root, keys


def test_off_posix_nothing_is_chmod_ed(managed, monkeypatch):
    """Windows：不模拟 ACL，也不调用 chmod，返回空元组（没有问题可报）。"""
    root, _ = managed
    calls: list[tuple[object, int]] = []
    monkeypatch.setattr(credentials, "_IS_POSIX", False)
    monkeypatch.setattr(os, "chmod", lambda path, mode: calls.append((path, mode)))

    assert credentials.ensure_private_access(str(root)) == ()
    assert calls == []


def test_posix_tightens_the_directory_and_every_managed_key(managed, monkeypatch):
    """目录 0700、每把既有 *.key 0600；返回值是告警行，不是异常。"""
    root, keys = managed
    (keys / "ups_b.key").write_text("secret", encoding="utf-8")
    calls: list[tuple[Path, int]] = []
    monkeypatch.setattr(credentials, "_IS_POSIX", True)
    monkeypatch.setattr(os, "chmod", lambda path, mode: calls.append((Path(path), mode)))

    assert credentials.ensure_private_access(str(root)) == ()
    assert (keys, 0o700) in calls
    assert (keys / "ups_a.key", 0o600) in calls
    assert (keys / "ups_b.key", 0o600) in calls


def test_chmod_failures_are_reported_not_raised(managed, monkeypatch):
    """某个路径收不紧时只报告，绝不把启动或 apply 弄挂。"""
    root, keys = managed
    monkeypatch.setattr(credentials, "_IS_POSIX", True)

    def deny(path, mode):
        raise PermissionError(1, "operation not permitted", str(path))

    monkeypatch.setattr(os, "chmod", deny)
    problems = credentials.ensure_private_access(str(root))

    assert problems
    assert any(str(keys) in line for line in problems)


def test_missing_keys_directory_is_a_noop(tmp_path, monkeypatch):
    """还没有密钥目录时不创建、不 chmod：启动检查也不该产生副作用。"""
    monkeypatch.setattr(credentials, "_IS_POSIX", True)
    calls: list[tuple[object, int]] = []
    monkeypatch.setattr(os, "chmod", lambda path, mode: calls.append((path, mode)))

    assert credentials.ensure_private_access(str(tmp_path / "not-created")) == ()
    assert calls == []
    assert not (tmp_path / "not-created").exists()


def test_materialize_tightens_the_keys_it_writes(managed, monkeypatch):
    """写密钥的那条路（materialize 非 dry-run）自己也把目录与文件收紧。"""
    root, _ = managed
    monkeypatch.setattr(credentials, "_IS_POSIX", True)
    calls: list[tuple[Path, int]] = []
    monkeypatch.setattr(os, "chmod", lambda path, mode: calls.append((Path(path), mode)))

    adapter = AgentgatewayAdapter(config_dir=str(root), ag_binary="")
    result = adapter.materialize_credentials((CredentialFile(ref="ups_new", plaintext="s"),))

    assert result.failed == ()
    written = Path(result.written[0])
    assert written.is_file()
    assert (written.parent, 0o700) in calls
    assert (written, 0o600) in calls


def test_dry_run_does_not_touch_permissions(managed, monkeypatch):
    """dry-run 只算计划，不碰磁盘权限。"""
    root, _ = managed
    monkeypatch.setattr(credentials, "_IS_POSIX", True)
    calls: list[tuple[object, int]] = []
    monkeypatch.setattr(os, "chmod", lambda path, mode: calls.append((path, mode)))

    credentials.materialize(
        str(root), (CredentialFile(ref="ups_new", plaintext="s"),), dry_run=True
    )
    assert calls == []


@pytest.mark.skipif(os.name != "posix", reason="只有 POSIX 的 os.stat 有 0700/0600 模式位")
def test_posix_real_modes_end_up_owner_only(managed):
    """Linux 上用真实 chmod 走一遍：目录 0700、密钥文件 0600。"""
    root, keys = managed
    assert credentials.ensure_private_access(str(root)) == ()
    assert stat.S_IMODE(keys.stat().st_mode) == 0o700
    assert stat.S_IMODE((keys / "ups_a.key").stat().st_mode) == 0o600


def test_adapter_exposes_the_private_state_port(managed):
    """可选端口 ensure_private_state 由适配器实现，端口存在且可调用。"""
    root, _ = managed
    adapter = AgentgatewayAdapter(config_dir=str(root), ag_binary="")
    assert adapter.ensure_private_state() == ()
