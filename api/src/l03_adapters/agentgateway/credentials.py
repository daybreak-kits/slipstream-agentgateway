"""agentgateway credential-file materialization (W6 ticket 01 port).

The system layer owns credential *metadata* only. This adapter-private module
owns the on-disk format, atomic writes and the managed ``keys/`` whitelist; the
service layer hands over credential intents through ``materialize_credentials``
(ticket 03) and never learns a key file path or how to prune one.
"""

from __future__ import annotations

import logging
import os
import tempfile
from collections.abc import Sequence

from l03_adapters.spi import CredentialFile, MaterializationResult

logger = logging.getLogger(__name__)

#: POSIX 才有「仅属主」的模式位；Windows 的等价物是目录 ACL，本适配器不模拟。
_IS_POSIX = os.name == "posix"
_PRIVATE_DIR_MODE = 0o700
_PRIVATE_FILE_MODE = 0o600


def _managed_dir(config_dir: str) -> str:
    return os.path.join(os.path.abspath(config_dir), "keys") if config_dir else ""


def _identity(path: str) -> str:
    return os.path.normcase(os.path.abspath(path))


def _file_path(config_dir: str, file: CredentialFile) -> str:
    if file.path:
        return file.path
    managed = _managed_dir(config_dir)
    if not managed:
        return ""
    safe_ref = file.ref.replace("/", "_").replace("\\", "_")
    return os.path.join(managed, safe_ref + ".key")


def _stale_files(managed: str, whitelist: set[str]) -> list[str]:
    if not managed or not os.path.isdir(managed):
        return []
    stale: list[str] = []
    for entry in sorted(os.scandir(managed), key=lambda item: item.name):
        if entry.is_symlink() or not entry.is_file() or not entry.name.endswith(".key"):
            continue
        if _identity(entry.path) in whitelist:
            continue
        stale.append(entry.path)
    return stale


def _private_targets(managed: str) -> list[tuple[str, int]]:
    """目录在前、它下面每个被托管的 *.key 在后；符号链接一律不动。"""
    targets: list[tuple[str, int]] = [(managed, _PRIVATE_DIR_MODE)]
    try:
        entries = sorted(os.scandir(managed), key=lambda item: item.name)
    except OSError:
        entries = []
    for entry in entries:
        if entry.is_symlink() or not entry.is_file() or not entry.name.endswith(".key"):
            continue
        targets.append((entry.path, _PRIVATE_FILE_MODE))
    return targets


def ensure_private_access(config_dir: str) -> tuple[str, ...]:
    """把托管 keys/ 目录收紧到仅属主可访问（W10 票 74）。

    POSIX：目录 0700、每把既有 *.key 0600。新建文件走 mkstemp 本来已是 0600，
    但升级前留下的目录（mkdir 默认 0755）与文件可能不是。Windows 没有 chmod
    语义，等价物是目录 ACL，由部署方用 icacls 决定；这里不模拟，返回空元组。

    返回的是告警行：单个路径失败只记录、不抛出，启动与 apply 都不因此中断；
    目录还不存在时什么都不做（也不创建），启动检查因此没有副作用。
    """
    if not _IS_POSIX:
        return ()
    managed = _managed_dir(config_dir)
    if not managed or not os.path.isdir(managed):
        return ()
    problems: list[str] = []
    for path, mode in _private_targets(managed):
        try:
            if (os.stat(path).st_mode & 0o777) != mode:
                os.chmod(path, mode)
        except OSError as exc:
            problems.append(f"{path} 无法收紧为 {mode:o}（{exc.strerror or exc}）")
    return tuple(problems)


def materialize(
    config_dir: str,
    files: Sequence[CredentialFile],
    *,
    dry_run: bool = False,
    prune: bool = True,
    prune_only: bool = False,
) -> MaterializationResult:
    """Write credential files, then prune managed *.key files outside the whitelist.

    A missing destination path is a no-op for that row (the system may still be
    building a metadata-only plan). Pruning never leaves the managed ``keys/``
    directory, never touches non-.key files or symlinks, and per-file failures
    are reported instead of raised so an apply can log and continue.
    ``prune=False`` writes only and leaves the whitelist cleanup for the
    follow-up pass (the rollout materializes before its apply gate);
    ``prune_only=True`` runs that cleanup pass WITHOUT rewriting the whitelist
    files -- their bytes are already on disk from the write phase (W6 review
    P2-1).
    """
    targets: list[tuple[str, str]] = []
    for file in files:
        path = _file_path(config_dir, file)
        if path:
            targets.append((path, file.plaintext))
    whitelist = {_identity(path) for path, _ in targets}
    managed = _managed_dir(config_dir)
    stale = _stale_files(managed, whitelist) if (prune or prune_only) else []
    if dry_run:
        return MaterializationResult(dry_run=True, stale=tuple(stale))

    written: list[str] = []
    failed: list[str] = []
    if not prune_only:  # cleanup-only pass: the whitelist bytes stay untouched
        for path, plaintext in targets:
            try:
                directory = os.path.dirname(path)
                if directory:
                    os.makedirs(directory, exist_ok=True, mode=_PRIVATE_DIR_MODE)
                fd, tmp_path = tempfile.mkstemp(dir=directory or ".", suffix=".tmp")
                try:
                    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
                        handle.write(plaintext)
                    os.replace(tmp_path, path)
                except BaseException:
                    try:
                        os.remove(tmp_path)
                    except OSError:
                        pass
                    raise
            except OSError:
                failed.append(path)
            else:
                written.append(path)

    deleted: list[str] = []
    for path in stale:
        try:
            os.remove(path)
        except OSError:
            failed.append(path)
        else:
            deleted.append(path)
    # 写完/清理完再统一收紧一次：升级前留下的 0755 目录与 0644 密钥在这一步归位。
    for problem in ensure_private_access(config_dir):
        logger.warning("密钥文件权限：%s", problem)
    return MaterializationResult(
        written=tuple(written),
        stale=tuple(stale),
        deleted=tuple(deleted),
        failed=tuple(failed),
    )


__all__ = ["ensure_private_access", "materialize"]
