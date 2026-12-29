"""Composition root: the control-plane app plus in-process side services.

ADR-010 (DECISIONS.md) forbids l06_api from importing l07_jobs, so the job
wiring lives here, at the top of the dependency graph: l06 builds the app, l07
starts the runner, and this module composes them. ADR-028 adds the adapter-owned
telemetry intake; a bind failure is a warning, never a crash.

W10 ticket 37 adds the deployment boundary the composition root owns:

* one exclusive file lock per configuration directory, so two workers or two
  replicas can never share the rendered artifact (the refusal is Chinese and
  points at --workers / multiple replicas);
* startup_checks: necessary items refuse startup (database unreachable,
  configuration directory unwritable, an unauthenticated non-loopback telemetry
  bind), degraded items only warn loudly (the telemetry port is taken).

Run:  cd api && uvicorn server:create_app --factory --port 3700
Disable the jobs with SLIPSTREAM_JOBS_ENABLED=0 (or jobs=False for tests and
single-purpose workers); the runner then never starts and app.state.job_runner
is None.
"""

from __future__ import annotations

import importlib
import logging
import os
import re
import weakref
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

from fastapi import FastAPI
from sqlalchemy import select, text
from sqlalchemy.orm import sessionmaker

from l01_core.settings import get_settings
from l03_adapters.agentgateway import telemetry
from l03_adapters.registry import start_telemetry
from l03_adapters.spi import DataPlaneAdapter, make_artifact, probe_runtime
from l03_adapters.yaml_dumps import strip_top_level_section
from l04_repo import base as schema_base
from l04_repo.base import init_db, make_engine, make_sessionmaker
from l04_repo.orm import ConfigRevisionORM
from l05_service import rendering
from l05_service.attempts import build_attempt_sink
from l05_service.gateway_addresses import (
    admin_base_url,
    admin_base_url_from_deployment,
)
from l06_api.adapter_factory import make_adapter
from l06_api.app import create_app as build_api_app
from l07_jobs.wiring import start_runner

logger = logging.getLogger("slipstream.startup")

#: Lives inside the rendered-config directory: the same directory that must be
#: single-writer, so the lock travels with the deployment fact it protects.
LOCK_FILENAME = ".slipstream-app.lock"


@dataclass(frozen=True)
class StartupCheck:
    """One startup fact, shaped for the console (W4 lists necessary/degraded)."""

    key: str
    label: str
    ok: bool
    detail: str = ""

    def as_dict(self) -> dict:
        return {"key": self.key, "label": self.label, "ok": self.ok, "detail": self.detail}


@dataclass(frozen=True)
class StartupReport:
    """Necessary items (fail -> refuse) and degraded items (fail -> warn)."""

    necessary: tuple[StartupCheck, ...]
    degraded: tuple[StartupCheck, ...]

    @property
    def refused(self) -> bool:
        return any(not check.ok for check in self.necessary)

    def failure_message(self) -> str:
        failed = [f"{check.label}：{check.detail}" for check in self.necessary if not check.ok]
        return "启动检查未通过，已拒绝启动。" + "；".join(failed)

    def as_dict(self) -> dict:
        return {
            "refused": self.refused,
            "necessary": [check.as_dict() for check in self.necessary],
            "degraded": [check.as_dict() for check in self.degraded],
        }


_CREDENTIAL_URL = re.compile(r"://[^@\s/]+@")


def _safe_error_text(exc: BaseException) -> str:
    """One line, and never echo credentials that may ride in a connection URL."""
    first = str(exc).strip().splitlines()[0] if str(exc).strip() else ""
    return _CREDENTIAL_URL.sub("://***@", first)[:300]


def _check_database(session_factory: sessionmaker | None) -> StartupCheck:
    label = "数据库连接"
    try:
        if session_factory is not None:
            with session_factory() as session:
                session.execute(text("SELECT 1"))
        else:
            engine = make_engine(get_settings().database_url)
            try:
                with engine.connect() as connection:
                    connection.execute(text("SELECT 1"))
            finally:
                engine.dispose()
    except Exception as exc:
        return StartupCheck(
            "database",
            label,
            False,
            f"连不上配置的数据库（{type(exc).__name__}: {_safe_error_text(exc)}），"
            "请先启动数据库或修正 SLIPSTREAM_DATABASE_URL",
        )
    return StartupCheck("database", label, True, "数据库连接正常")


def _check_schema(session_factory: sessionmaker) -> StartupCheck:
    label = "表结构迁移到最新"
    try:
        with session_factory() as session:
            engine = session.get_bind()
            current = schema_base.current_revision(engine)
        head = schema_base.head_revision()
    except Exception as exc:
        return StartupCheck(
            "schema",
            label,
            False,
            f"无法读取表结构版本（{type(exc).__name__}: {_safe_error_text(exc)}）",
        )
    if current != head:
        return StartupCheck(
            "schema",
            label,
            False,
            f"当前版本 {current or '空库'}，需要 {head}；迁移没有成功，请查看启动日志",
        )
    return StartupCheck("schema", label, True, f"版本 {head}")


def _check_config_dir() -> StartupCheck:
    label = "配置目录可写"
    path = Path(get_settings().data_plane_config_dir)
    probe = path / f".startup-check-{os.getpid()}"
    try:
        path.mkdir(parents=True, exist_ok=True)
        probe.write_text("ok", encoding="utf-8")
        probe.unlink()
    except OSError as exc:
        return StartupCheck(
            "config_dir",
            label,
            False,
            f"配置目录 {path} 不可写（{_safe_error_text(exc)}）；基座网关配置无法落盘",
        )
    return StartupCheck("config_dir", label, True, str(path))


def _check_telemetry() -> tuple[StartupCheck, StartupCheck | None]:
    bind = telemetry.trace_bind()
    token = telemetry.trace_token()
    try:
        telemetry.validate_receiver_binding(bind, token)
    except telemetry.TelemetryConfigError as exc:
        return (
            StartupCheck("telemetry_bind", "遥测接收端鉴权", False, str(exc)),
            None,
        )
    bind_check = StartupCheck(
        "telemetry_bind",
        "遥测接收端鉴权",
        True,
        f"绑定 {bind}（{'共享令牌' if token else '仅接受回环来源'}）",
    )
    port = telemetry.trace_port()
    if telemetry.port_available(bind, port):
        port_check = StartupCheck("telemetry_port", "遥测端口", True, f"{bind}:{port} 可绑定")
    else:
        port_check = StartupCheck(
            "telemetry_port",
            "遥测端口",
            False,
            f"{bind}:{port} 已被占用或无法绑定；请求尝试链降级（控制台与网关配置不受影响）",
        )
    return bind_check, port_check


def _check_secret_access(adapter: DataPlaneAdapter) -> StartupCheck | None:
    """非必要项：托管密钥只给属主访问（W10 票 74 甲-3）。

    可选端口：不落私有文件的驱动（fake/mock）没有 ensure_private_state，
    这一项就不出现在启动报告里。POSIX 上把 keys/ 收紧为 0700、既有密钥
    0600；收不紧只记降级，绝不阻止启动（文件仍可用，只是同机其他账号可能
    读得到）。Windows 没有 chmod 语义，权限由目录 ACL 决定，适配器不模拟。
    """
    ensure = getattr(adapter, "ensure_private_state", None)
    if ensure is None:
        return None
    try:
        problems = tuple(ensure())
    except Exception as exc:  # noqa: BLE001 - 降级项，启动检查不能自己把启动搞挂
        return StartupCheck(
            "secret_access",
            "密钥文件权限",
            False,
            f"收紧密钥目录失败（{_safe_error_text(exc)}）；文件仍可用，但不保证仅属主可读",
        )
    if problems:
        return StartupCheck(
            "secret_access",
            "密钥文件权限",
            False,
            "；".join(problems) + "；文件仍可用，但不保证仅属主可读",
        )
    detail = (
        "托管密钥目录与密钥文件仅属主可访问"
        if os.name == "posix"
        else "Windows 不模拟 chmod，权限由目录 ACL 决定"
    )
    return StartupCheck("secret_access", "密钥文件权限", True, detail)


def _check_gateway(
    adapter: DataPlaneAdapter | None = None,
    session_factory: sessionmaker | None = None,
) -> StartupCheck:
    """非必要项：启动时向基座网关问一次运行态（W10 票 55 甲-3）。

    不在线只记降级、绝不阻止启动：控制台照常可用，系统状态里显示基座网关
    离线；管理接口关掉时在这里记为「无法确认」而不是「离线」。
    """
    try:
        if session_factory is not None:
            with session_factory() as session:
                admin_base = admin_base_url(session)
        else:
            admin_base = admin_base_url_from_deployment()
        info = probe_runtime(
            adapter if adapter is not None else make_adapter(get_settings()), admin_base
        )
    except Exception as exc:  # noqa: BLE001 - 启动检查不能自己把启动搞挂
        return StartupCheck(
            "gateway_online",
            "基座网关在线",
            False,
            f"运行态探测失败（{_safe_error_text(exc)}）；不阻止启动，系统状态里显示降级",
        )
    if not info.available:
        return StartupCheck(
            "gateway_online",
            "基座网关在线",
            False,
            "管理接口未启用（off），运行态无法确认；不阻止启动",
        )
    if not info.online:
        detail = info.last_error or "暂时连不上管理接口"
        return StartupCheck(
            "gateway_online",
            "基座网关在线",
            False,
            f"{detail}；不阻止启动，系统状态里显示降级",
        )
    version = f"版本 {info.version}" if info.version else "管理接口已应答"
    return StartupCheck("gateway_online", "基座网关在线", True, version)


def _check_config_consistency(
    session_factory: sessionmaker, adapter: DataPlaneAdapter
) -> StartupCheck:
    """非必要项：磁盘上的配置文件与最近一条生效版本对账（W10 票 56）。

    下发是「写配置文件」与「写哈希标记」两次独立替换，中间崩溃会留下不一致。
    这里在启动时（单写锁之前）核对：标记缺失/落后、配置文件缺失或内容与记录
    不同，都自动重新下发那条生效版本，并把结论写进系统状态。
    """
    key, label = "config_consistency", "配置写入与记录一致"
    try:
        with session_factory() as session:
            row = session.scalars(
                select(ConfigRevisionORM)
                .where(ConfigRevisionORM.status == "active")
                .order_by(ConfigRevisionORM.created_at_ms.desc())
                .limit(1)
            ).first()
    except Exception as exc:  # noqa: BLE001 - 启动检查不能自己把启动搞挂
        return StartupCheck(
            key,
            label,
            False,
            f"读取最近生效版本失败（{_safe_error_text(exc)}），未做写盘核对",
        )
    if row is None:
        return StartupCheck(key, label, True, "尚无生效的配置版本，跳过写盘核对")
    try:
        status = adapter.status()
    except Exception as exc:  # noqa: BLE001
        return StartupCheck(
            key,
            label,
            False,
            f"读取基座网关状态失败（{_safe_error_text(exc)}），未做写盘核对",
        )
    raw_artifact = row.artifact or ""
    # Ticket 02: an active revision archived before retirement may still carry
    # a top-level mcp section. Even when disk/marker match it, reconcile applies
    # the scrubbed artifact and records it back on the active row so the legacy
    # raw definition is never re-applied or left serving from startup repair.
    sanitized_artifact = strip_top_level_section(raw_artifact, "mcp")
    legacy_mcp = sanitized_artifact != raw_artifact
    reasons: list[str] = []
    if legacy_mcp:
        reasons.append("历史版本包含已退场的 MCP 配置")
    if row.artifact:
        if not status.applied_hash:
            reasons.append("下发标记缺失")
        elif status.applied_hash != row.artifact_hash:
            # 票57：驱动写的 marker 与版本行的 artifact_hash 都是「归一化后的配置
            # 内容哈希」（AG 自己的 session 状态已剔除），这里不能再拿含 session
            # 的 artifact 原文重算 sha256，否则每次启动都误判标记落后。
            reasons.append("下发标记落后")
    if not status.config_present:
        reasons.append("配置文件缺失")
    elif status.config_hash != row.artifact_hash:
        reasons.append("配置文件内容与记录不同")
    if not reasons:
        return StartupCheck(key, label, True, f"版本 {row.id} 与磁盘配置一致")
    detected = "、".join(reasons)
    # W10 审核甲-1：保存和回滚在下发之前都会先把密钥文件写回去（rollout.py），
    # 启动对账少了这一步——配置目录整个丢失时 apply 会因 read resource file
    # ...#1.key 失败，基座网关拿不到配置。只在确实要重新下发时才补，配置一致时
    # 不动密钥文件。
    try:
        with session_factory() as session:
            adapter.materialize_credentials(rendering.stored_credential_files(session), prune=False)
    except Exception as exc:  # noqa: BLE001 - 落成不通过的检查项，不阻止启动
        return StartupCheck(
            key,
            label,
            False,
            f"检测到{detected}，自动重新下发失败：补齐密钥文件失败（{_safe_error_text(exc)}）；"
            "基座网关可能仍在使用旧配置",
        )
    applied_artifact = make_artifact(sanitized_artifact, revision=row.id)
    try:
        result = adapter.apply(applied_artifact)
    except Exception as exc:  # noqa: BLE001
        return StartupCheck(
            key,
            label,
            False,
            f"检测到{detected}，自动重新下发失败（{_safe_error_text(exc)}）；"
            "基座网关可能仍在使用旧配置",
        )
    if not result.ok:
        return StartupCheck(
            key,
            label,
            False,
            f"检测到{detected}，自动重新下发失败：{result.message}；基座网关可能仍在使用旧配置",
        )
    if legacy_mcp:
        new_hash = result.file_hash or result.applied_hash or applied_artifact.hash
        try:
            with session_factory() as session:
                stored = session.get(ConfigRevisionORM, row.id)
                if stored is not None:
                    stored.artifact = sanitized_artifact
                    stored.artifact_hash = new_hash
                    session.commit()
        except Exception as exc:  # noqa: BLE001 - gateway is clean; report record drift
            return StartupCheck(
                key,
                label,
                False,
                f"检测到{detected}，已重新下发不含 MCP 的配置，但更新版本记录失败"
                f"（{_safe_error_text(exc)}）",
            )
    logger.warning("【告警】启动对账：检测到%s，已自动重新下发版本 %s", detected, row.id)
    return StartupCheck(key, label, True, f"检测到{detected}，已自动重新下发版本 {row.id}")


def startup_checks(session_factory: sessionmaker | None = None) -> StartupReport:
    """Evaluate the startup contract once; the caller decides refuse vs warn."""
    necessary = [_check_database(session_factory)]
    if session_factory is not None:
        necessary.append(_check_schema(session_factory))
    necessary.append(_check_config_dir())
    bind_check, port_check = _check_telemetry()
    necessary.append(bind_check)
    # 基座网关在线与写盘对账都是非必要项：失败只降级（W10 票 55/56）；
    # 遥测端口同理。对账在单写锁之前跑，自动补发是幂等的。
    try:
        adapter: DataPlaneAdapter = make_adapter(get_settings())
    except Exception as exc:  # noqa: BLE001 - 适配器坏了也只降级，启动照常
        detail = f"构造基座网关适配器失败（{_safe_error_text(exc)}）；启动对账未执行"
        degraded = [check for check in (port_check,) if check is not None]
        degraded.append(StartupCheck("gateway_online", "基座网关在线", False, detail))
        degraded.append(StartupCheck("config_consistency", "配置写入与记录一致", False, detail))
        return StartupReport(necessary=tuple(necessary), degraded=tuple(degraded))
    consistency = (
        _check_config_consistency(session_factory, adapter) if session_factory is not None else None
    )
    degraded = [
        check
        for check in (
            port_check,
            _check_gateway(adapter, session_factory),
            consistency,
            _check_secret_access(adapter),
        )
        if check is not None
    ]
    return StartupReport(necessary=tuple(necessary), degraded=tuple(degraded))


class InstanceLock:
    """Exclusive single-writer lock on one configuration directory."""

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self._handle: BinaryIO | None = None

    @property
    def locked(self) -> bool:
        return self._handle is not None

    def acquire(self) -> None:
        if self._handle is not None:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        handle = open(self.path, "a+b")
        try:
            if os.name == "nt":
                import msvcrt

                handle.seek(0)
                handle.write(b"\0")
                handle.flush()
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                # Windows 的类型存根没有 POSIX 的 flock/LOCK_*，运行期只有 Linux 走到这里。
                fcntl = importlib.import_module("fcntl")
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            handle.close()
            raise RuntimeError(
                "用户平台只支持单进程，请不要用 --workers 或多副本启动。"
                f"配置目录 {self.path.parent} 已被另一个进程占用"
                f"（锁文件 {self.path.name}）。"
            ) from exc
        try:
            handle.seek(0)
            handle.truncate()
            handle.write(f"{os.getpid()}\n".encode())
            handle.flush()
        except OSError:
            pass
        self._handle = handle

    def release(self) -> None:
        handle = self._handle
        if handle is None:
            return
        self._handle = None
        try:
            if os.name == "nt":
                import msvcrt

                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl = importlib.import_module("fcntl")
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        except Exception:
            pass
        finally:
            try:
                handle.close()
            except Exception:
                pass


def create_app(
    session_factory: sessionmaker | None = None,
    *,
    init_tables: bool = True,
    jobs: bool | None = None,
) -> FastAPI:
    """The full control plane; `jobs` overrides SLIPSTREAM_JOBS_ENABLED."""
    settings = get_settings()
    # The schema check and every later reader need an up-to-date database, so the
    # in-process Alembic upgrade runs before the startup contract is evaluated.
    if session_factory is None:
        engine = make_engine(settings.database_url)
        if init_tables:
            init_db(engine)
        session_factory = make_sessionmaker(engine)
    report = startup_checks(session_factory=session_factory)
    for check in report.degraded:
        if not check.ok:
            logger.warning("【告警】%s：%s", check.label, check.detail)
    if report.refused:
        raise RuntimeError(report.failure_message())
    lock = InstanceLock(Path(settings.data_plane_config_dir) / LOCK_FILENAME)
    lock.acquire()
    try:
        app = build_api_app(session_factory=session_factory, init_tables=False)
    except BaseException:
        lock.release()
        raise
    # W4 reads these to show the startup contract; the lock handle is exposed so
    # tests and embedders can release it deterministically.
    app.state.instance_lock = lock
    app.state.instance_lock_path = str(lock.path)
    app.state.startup_report = report
    weakref.finalize(app, lock.release)
    if jobs is not None:
        settings = settings.model_copy(update={"jobs_enabled": jobs})
    start_runner(app, app.state.session_factory, settings)
    # ADR-028/ADR-029: the selected adapter owns its telemetry intake; the
    # composition root only supplies the normalized-attempt sink. The registry
    # delegates the lifecycle without branching on an adapter name, and a bind
    # failure degrades to a warning and never stops the control plane.
    adapter = make_adapter(settings)
    start_telemetry(app, build_attempt_sink(app.state.session_factory), adapter)
    # Registered after the telemetry hook so shutdown stops the receiver first.
    app.router.add_event_handler("shutdown", lock.release)
    return app


__all__ = [
    "LOCK_FILENAME",
    "InstanceLock",
    "StartupCheck",
    "StartupReport",
    "create_app",
    "startup_checks",
]
