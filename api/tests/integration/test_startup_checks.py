"""W10 ticket 37: startup checks (necessary vs degraded) and the single-process lock.

Seam: the composition root (server.create_app), which is what uvicorn --factory
calls. Refusals are Chinese RuntimeErrors an operator can act on; a degraded
item logs a loud warning and still boots.
"""

from __future__ import annotations

import logging
import os
import socket
import subprocess
import sys
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from l01_core.settings import reset_settings_cache
from server import InstanceLock, StartupReport, create_app, startup_checks

_API_ROOT = Path(__file__).resolve().parents[2]


def _unreachable_factory(tmp_path: Path) -> sessionmaker:
    """A sessionmaker whose SQLite file cannot be created (parent is a file)."""
    blocker = tmp_path / "not-a-directory"
    blocker.write_text("x", encoding="utf-8")
    engine = create_engine("sqlite:///" + (blocker / "db.sqlite").as_posix())
    return sessionmaker(bind=engine, future=True, expire_on_commit=False, autoflush=False)


def test_startup_report_is_structured_for_the_console(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    report = startup_checks(session_factory=factory)
    assert isinstance(report, StartupReport)
    assert report.refused is False
    assert {check.key for check in report.necessary} >= {
        "database",
        "config_dir",
        "telemetry_bind",
    }
    assert all(check.ok for check in report.necessary)
    payload = report.as_dict()
    assert payload["refused"] is False
    assert {"key", "label", "ok", "detail"} <= set(payload["necessary"][0])


def test_database_unreachable_refuses_startup(engine_and_sessionmaker, tmp_path, caplog):
    _, _factory = engine_and_sessionmaker
    with pytest.raises(RuntimeError) as failed:
        create_app(session_factory=_unreachable_factory(tmp_path), init_tables=False, jobs=False)
    message = str(failed.value)
    assert "数据库" in message
    assert "拒绝启动" in message


def test_unwritable_config_dir_refuses_startup(engine_and_sessionmaker, monkeypatch, tmp_path):
    _, factory = engine_and_sessionmaker
    # Windows has no POSIX-style read-only directory (chmod only toggles the
    # attribute and creation still succeeds), so an occupied path component is
    # the portable "cannot write here" case; the refusal path is the same.
    blocker = tmp_path / "blocked-config-parent"
    blocker.write_text("x", encoding="utf-8")
    monkeypatch.setenv("SLIPSTREAM_AG_CONFIG_DIR", str(blocker / "ag-config"))
    reset_settings_cache()
    with pytest.raises(RuntimeError) as failed:
        create_app(session_factory=factory, init_tables=False, jobs=False)
    message = str(failed.value)
    assert "配置目录" in message
    assert "拒绝启动" in message


def test_telemetry_port_in_use_boots_with_a_loud_warning(
    engine_and_sessionmaker, monkeypatch, caplog
):
    _, factory = engine_and_sessionmaker
    held = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    held.bind(("127.0.0.1", 0))
    held.listen(1)
    port = held.getsockname()[1]
    monkeypatch.setenv("SLIPSTREAM_AG_TRACE_PORT", str(port))
    reset_settings_cache()
    try:
        with caplog.at_level(logging.WARNING, logger="slipstream.startup"):
            app = create_app(session_factory=factory, init_tables=False, jobs=False)
        try:
            assert app.state.startup_report.refused is False
            degraded = {check.key: check for check in app.state.startup_report.degraded}
            assert degraded["telemetry_port"].ok is False
            assert any(
                "遥测" in record.message and "告警" in record.message for record in caplog.records
            )
            assert str(port) in caplog.text
        finally:
            app.state.instance_lock.release()
    finally:
        held.close()
        monkeypatch.delenv("SLIPSTREAM_AG_TRACE_PORT", raising=False)
        reset_settings_cache()


def test_non_loopback_bind_without_a_token_refuses_startup(engine_and_sessionmaker, monkeypatch):
    _, factory = engine_and_sessionmaker
    monkeypatch.setenv("SLIPSTREAM_AG_TRACE_BIND", "0.0.0.0")
    monkeypatch.setenv("SLIPSTREAM_AG_TRACE_TOKEN", "")
    reset_settings_cache()
    with pytest.raises(RuntimeError) as failed:
        create_app(session_factory=factory, init_tables=False, jobs=False)
    message = str(failed.value)
    assert "遥测" in message
    assert "令牌" in message
    assert "SLIPSTREAM_AG_TRACE_TOKEN" in message
    assert "拒绝启动" in message


def test_second_app_on_the_same_config_dir_is_refused(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    first = create_app(session_factory=factory, init_tables=False, jobs=False)
    try:
        with pytest.raises(RuntimeError) as failed:
            create_app(session_factory=factory, init_tables=False, jobs=False)
        message = str(failed.value)
        assert "只支持单进程" in message
        assert "--workers" in message
        assert "多副本" in message
    finally:
        first.state.instance_lock.release()
    # Releasing the handle makes the directory usable again.
    again = create_app(session_factory=factory, init_tables=False, jobs=False)
    again.state.instance_lock.release()


def test_lifespan_shutdown_releases_the_instance_lock(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    app = create_app(session_factory=factory, init_tables=False, jobs=False)
    assert app.state.instance_lock.locked is True
    with TestClient(app):
        pass
    assert app.state.instance_lock.locked is False


def test_a_second_process_on_the_same_config_dir_is_refused(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    config_dir = os.environ["SLIPSTREAM_AG_CONFIG_DIR"]
    code = (
        "import os, sys\n"
        "from server import LOCK_FILENAME, InstanceLock\n"
        "lock = InstanceLock(os.path.join(sys.argv[1], LOCK_FILENAME))\n"
        "lock.acquire()\n"
        "print('locked', flush=True)\n"
        "sys.stdin.readline()\n"
    )
    env = dict(os.environ)
    env["PYTHONPATH"] = str(_API_ROOT / "src")
    child = subprocess.Popen(
        [sys.executable, "-c", code, config_dir],
        cwd=str(_API_ROOT),
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    watchdog = threading.Timer(60.0, child.kill)
    watchdog.start()
    try:
        line = child.stdout.readline().strip()
        if line != "locked":
            stderr = child.stderr.read()
            pytest.fail(f"子进程没有拿到锁：{line!r} / {stderr[-800:]}")
        with pytest.raises(RuntimeError) as failed:
            create_app(session_factory=factory, init_tables=False, jobs=False)
        assert "只支持单进程" in str(failed.value)
    finally:
        watchdog.cancel()
        child.kill()
        child.wait(timeout=10)


def test_instance_lock_is_exclusive_inside_one_process(tmp_path):
    lock = InstanceLock(tmp_path / ".lock")
    lock.acquire()
    try:
        assert lock.locked is True
        with pytest.raises(RuntimeError):
            InstanceLock(tmp_path / ".lock").acquire()
    finally:
        lock.release()
    assert lock.locked is False
    replacement = InstanceLock(tmp_path / ".lock")
    replacement.acquire()
    replacement.release()


def test_gateway_admin_off_is_recorded_as_cannot_confirm(engine_and_sessionmaker):
    """票 55：管理接口关掉时启动检查记「无法确认」，不是「离线」，也不阻止启动。"""
    _, factory = engine_and_sessionmaker
    report = startup_checks(session_factory=factory)
    assert report.refused is False
    assert all(check.ok for check in report.necessary)
    degraded = {check.key: check for check in report.degraded}
    assert degraded["gateway_online"].ok is False
    assert "无法确认" in degraded["gateway_online"].detail


def test_gateway_offline_boots_with_a_degraded_item(engine_and_sessionmaker, monkeypatch, caplog):
    """票 55：启动时基座网关不在线只降级，用户平台照常启动。"""
    _, factory = engine_and_sessionmaker
    free = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    free.bind(("127.0.0.1", 0))
    port = free.getsockname()[1]
    free.close()  # 端口重新空出来：连接会被立即拒绝，相当于网关没起
    monkeypatch.setenv("SLIPSTREAM_AG_ADMIN_ADDR", f"127.0.0.1:{port}")
    reset_settings_cache()
    try:
        with caplog.at_level(logging.WARNING, logger="slipstream.startup"):
            app = create_app(session_factory=factory, init_tables=False, jobs=False)
        try:
            report = app.state.startup_report
            assert report.refused is False
            degraded = {check.key: check for check in report.degraded}
            assert degraded["gateway_online"].ok is False
            assert "不阻止启动" in degraded["gateway_online"].detail
            assert any("基座网关" in record.message for record in caplog.records)
        finally:
            app.state.instance_lock.release()
    finally:
        monkeypatch.setenv("SLIPSTREAM_AG_ADMIN_ADDR", "off")
        reset_settings_cache()


def test_secret_access_passes_at_startup_for_the_real_driver(engine_and_sessionmaker):
    """票 74：真实驱动启动时把托管密钥目录收成 0700（POSIX）/无操作（Windows）。"""
    _, factory = engine_and_sessionmaker
    app = create_app(session_factory=factory, init_tables=False, jobs=False)
    try:
        degraded = {check.key: check for check in app.state.startup_report.degraded}
        assert degraded["secret_access"].ok is True
    finally:
        app.state.instance_lock.release()


def test_secret_access_degrades_without_refusing_startup(
    engine_and_sessionmaker, monkeypatch, caplog
):
    """收不紧只记降级告警：控制台照常启动，密钥文件仍可用。"""
    _, factory = engine_and_sessionmaker
    from l03_adapters.agentgateway import credentials

    monkeypatch.setattr(
        credentials, "ensure_private_access", lambda config_dir: ("<keys> 无法收紧为 700",)
    )
    with caplog.at_level(logging.WARNING, logger="slipstream.startup"):
        app = create_app(session_factory=factory, init_tables=False, jobs=False)
    try:
        assert app.state.startup_report.refused is False
        degraded = {check.key: check for check in app.state.startup_report.degraded}
        assert degraded["secret_access"].ok is False
        assert "无法收紧" in degraded["secret_access"].detail
        assert any("密钥" in record.message for record in caplog.records)
    finally:
        app.state.instance_lock.release()


def test_driver_without_the_private_state_port_has_no_secret_access_item(
    engine_and_sessionmaker, monkeypatch
):
    """fake/mock 这类不落密钥的驱动没有该项，启动报告不出现空壳降级项。"""
    _, factory = engine_and_sessionmaker
    monkeypatch.setenv("SLIPSTREAM_DATA_PLANE_ADAPTER", "fake")
    reset_settings_cache()
    try:
        app = create_app(session_factory=factory, init_tables=False, jobs=False)
        try:
            degraded = {check.key: check for check in app.state.startup_report.degraded}
            assert "secret_access" not in degraded
        finally:
            app.state.instance_lock.release()
    finally:
        monkeypatch.delenv("SLIPSTREAM_DATA_PLANE_ADAPTER", raising=False)
        reset_settings_cache()
