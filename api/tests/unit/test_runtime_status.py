"""W10 ticket 55: the 15s runtime probe loop, the config verdict and the apply confirm.

Seams: RuntimeProbeMonitor (loop + snapshot + transition logging), config_state,
last_apply_confirmed, runtime_payload and wait_for_sync. The gateway answers are
scripted, so no real binary and no network listener are needed here.
"""

from __future__ import annotations

import logging
import time

import pytest

from l01_core.timeutil import now_ms
from l03_adapters.spi import RuntimeInfo
from l04_repo.orm import ConfigRevisionORM
from l05_service.runtime_status import (
    CONFIG_ABNORMAL,
    CONFIG_LABELS,
    CONFIG_OK,
    CONFIG_UNKNOWN,
    CONFIRM_DEADLINE_S,
    CONFIRM_INTERVAL_S,
    PROBE_INTERVAL_S,
    RuntimeProbeMonitor,
    config_state,
    last_apply_confirmed,
    runtime_payload,
    wait_for_sync,
)

LOGGER = "l05_service.runtime_status"


def test_default_cadences_match_the_adr():
    """ADR-037/甲-3：每 15 秒问一次；下发确认每半秒、最长 30 秒。"""
    assert PROBE_INTERVAL_S == 15.0
    assert CONFIRM_DEADLINE_S == 30.0
    assert CONFIRM_INTERVAL_S == 0.5
    assert RuntimeProbeMonitor(object()).interval_s == PROBE_INTERVAL_S


class ScriptedGateway:
    """Answers each probe from a script; the last answer repeats forever."""

    def __init__(self, *answers: RuntimeInfo) -> None:
        self._answers = list(answers)
        self.calls = 0
        self.bases: list[str] = []

    def probe_runtime(self, admin_base_url: str) -> RuntimeInfo:
        self.bases.append(admin_base_url)
        index = min(self.calls, len(self._answers) - 1)
        self.calls += 1
        return self._answers[index]


def _online(*, synchronized: bool = True, last_error: str = "") -> RuntimeInfo:
    return RuntimeInfo(
        available=True,
        online=True,
        version="1.7.0",
        synchronized=synchronized,
        last_error=last_error,
        checked_at_ms=now_ms(),
    )


def _offline(last_error: str = "") -> RuntimeInfo:
    return RuntimeInfo(available=True, online=False, last_error=last_error, checked_at_ms=now_ms())


def _wait_until(predicate, timeout_s: float = 3.0) -> bool:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return predicate()


@pytest.fixture()
def monitor_factory():
    monitors: list[RuntimeProbeMonitor] = []

    def _make(adapter: ScriptedGateway, *, interval_s: float = 0.02) -> RuntimeProbeMonitor:
        monitor = RuntimeProbeMonitor(adapter, interval_s=interval_s)
        monitors.append(monitor)
        return monitor

    yield _make
    for monitor in monitors:
        monitor.stop()


def test_the_loop_polls_on_its_own_and_follows_the_gateway(monitor_factory):
    gateway = ScriptedGateway(_online())
    monitor = monitor_factory(gateway)
    assert monitor.snapshot().checked_at_ms == 0  # nothing probed yet

    monitor.start()
    try:
        assert _wait_until(lambda: monitor.snapshot().online)
        calls_when_online = gateway.calls
        assert _wait_until(lambda: gateway.calls > calls_when_online)  # keeps polling
    finally:
        monitor.stop()

    assert monitor.running is False
    assert PROBE_INTERVAL_S == 15.0  # ADR-038: every fifteen seconds


def test_a_gateway_that_goes_away_is_reported_offline(monitor_factory):
    gateway = ScriptedGateway(_online())
    monitor = monitor_factory(gateway)
    monitor.start()
    try:
        assert _wait_until(lambda: monitor.snapshot().online)
        gateway._answers = [_offline()]
        assert _wait_until(lambda: not monitor.snapshot().online)
    finally:
        monitor.stop()
    assert monitor.snapshot().version == ""  # nothing left to report while offline


def test_a_factory_source_is_resolved_on_every_probe():
    """组合根传工厂：每次探测都重新解析适配器（不冻结部署命名空间）。"""
    gateways = [ScriptedGateway(_online()), ScriptedGateway(_offline())]
    resolved: list[int] = []

    def source():
        resolved.append(len(resolved))
        return gateways[0] if len(resolved) == 1 else gateways[1]

    monitor = RuntimeProbeMonitor(source, interval_s=0.02)
    assert monitor.probe_once().online is True
    assert monitor.probe_once().online is False
    assert len(resolved) == 2


def test_repeated_failures_log_once_per_transition(monitor_factory, caplog):
    gateway = ScriptedGateway(_offline())
    monitor = monitor_factory(gateway)
    with caplog.at_level(logging.INFO, logger=LOGGER):
        monitor.probe_once()
        monitor.probe_once()
        monitor.probe_once()
    warnings = [record for record in caplog.records if record.levelno == logging.WARNING]
    assert len(warnings) == 1  # 未知 -> 离线，一条
    assert "离线" in warnings[0].message

    caplog.clear()
    gateway._answers = [_online(), _offline(), _offline()]
    gateway.calls = 0
    with caplog.at_level(logging.INFO, logger=LOGGER):
        monitor.probe_once()  # 离线 -> 在线
        infos = [record for record in caplog.records if record.levelno == logging.INFO]
        assert len(infos) == 1 and "在线" in infos[0].message

        caplog.clear()
        monitor.probe_once()  # 在线 -> 离线
        monitor.probe_once()  # 离线 -> 离线：不再打日志
    warnings = [record for record in caplog.records if record.levelno == logging.WARNING]
    assert len(warnings) == 1
    assert not [record for record in caplog.records if record.levelno >= logging.ERROR]


def test_admin_off_logs_once_and_never_reports_offline(monitor_factory, caplog):
    gateway = ScriptedGateway(RuntimeInfo.unavailable())
    monitor = monitor_factory(gateway)
    with caplog.at_level(logging.INFO, logger=LOGGER):
        monitor.probe_once()
        monitor.probe_once()
    assert monitor.snapshot().available is False
    warnings = [record for record in caplog.records if record.levelno >= logging.WARNING]
    assert warnings == []
    infos = [record for record in caplog.records if record.levelno == logging.INFO]
    assert len(infos) == 1 and "无法确认" in infos[0].message


@pytest.mark.parametrize(
    ("info", "confirmed", "expected"),
    [
        (RuntimeInfo.unavailable(), None, CONFIG_UNKNOWN),
        (_online(), True, CONFIG_OK),
        (_online(), False, CONFIG_ABNORMAL),
        (_online(), None, CONFIG_ABNORMAL),
        (_online(synchronized=False), True, CONFIG_ABNORMAL),
        (_online(last_error="同步失败"), True, CONFIG_ABNORMAL),
        (_offline(), True, CONFIG_ABNORMAL),
    ],
)
def test_the_config_verdict(info, confirmed, expected):
    assert config_state(info, confirmed) == expected


def test_every_verdict_has_a_chinese_label():
    assert CONFIG_LABELS == {CONFIG_OK: "正常", CONFIG_ABNORMAL: "异常", CONFIG_UNKNOWN: "无法确认"}


def test_last_apply_confirmed_reads_the_newest_revision(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    with factory() as session:
        assert last_apply_confirmed(session) is None  # 从未下发
        session.add(
            ConfigRevisionORM(
                id="rev_active",
                artifact="a: 1",
                artifact_hash="h1",
                status="active",
                created_at_ms=1000,
            )
        )
        session.commit()
        assert last_apply_confirmed(session) is True
        session.add(
            ConfigRevisionORM(
                id="rev_failed",
                artifact="a: 2",
                artifact_hash="h2",
                status="failed",
                created_at_ms=2000,
            )
        )
        session.commit()
        assert last_apply_confirmed(session) is False
        session.add(
            ConfigRevisionORM(
                id="rev_latest",
                artifact="a: 3",
                artifact_hash="h3",
                status="active",
                created_at_ms=3000,
            )
        )
        session.commit()
        assert last_apply_confirmed(session) is True


def test_last_apply_confirmed_ignores_retired_failed_rows(engine_and_sessionmaker):
    """ADR-062：手动重试确认后，失败行退役成 superseded，不再代表当前状态。"""
    _, factory = engine_and_sessionmaker
    with factory() as session:
        session.add(
            ConfigRevisionORM(
                id="rev_active",
                artifact="a: 1",
                artifact_hash="h1",
                status="active",
                created_at_ms=1000,
            )
        )
        session.add(
            ConfigRevisionORM(
                id="rev_failed",
                artifact="a: 2",
                artifact_hash="h2",
                status="failed",
                created_at_ms=2000,
            )
        )
        session.commit()
        assert last_apply_confirmed(session) is False
        retired = session.get(ConfigRevisionORM, "rev_failed")
        retired.status = "superseded"
        session.commit()
        assert last_apply_confirmed(session) is True


def test_payload_carries_the_verdict_and_renders_times():
    payload = runtime_payload(
        _online(), last_apply_confirmed=True, last_attempt_push_at_ms=1700000000123
    )
    assert payload["online"] is True
    assert payload["version"] == "1.7.0"
    assert payload["synchronized"] is True
    assert payload["config_state"] == CONFIG_OK
    assert payload["config_state_label"] == "正常"
    assert payload["last_apply_confirmed"] is True
    assert payload["checked_at"].endswith("Z")
    assert payload["last_attempt_push_at"] == "2023-11-14T22:13:20.123Z"

    never = runtime_payload(
        RuntimeInfo.unavailable(), last_apply_confirmed=None, last_attempt_push_at_ms=0
    )
    assert never["checked_at"] == ""
    assert never["last_attempt_push_at"] == ""
    assert never["last_attempt_push_at_ms"] == 0
    assert never["config_state"] == CONFIG_UNKNOWN
    assert never["config_state_label"] == "无法确认"


def test_wait_for_sync_returns_as_soon_as_the_gateway_reports_sync():
    gateway = ScriptedGateway(_offline(), _online(synchronized=False), _online())
    outcome = wait_for_sync(
        gateway, admin_base_url="http://127.0.0.1:15000", deadline_s=2.0, interval_s=0.01
    )

    assert outcome.ok is True
    assert outcome.confirmed is True
    assert outcome.unavailable is False
    assert gateway.calls == 3
    assert outcome.waited_ms >= 0


class _MatchingGateway(ScriptedGateway):
    """Reports synchronized immediately, but the effective config lags."""

    def __init__(self, matches: list[bool | None]) -> None:
        super().__init__(_online())
        self._matches = list(matches)
        self.match_calls = 0

    def config_matches(self, ir: object, admin_base_url: str) -> bool | None:
        self.bases.append(admin_base_url)
        self.match_calls += 1
        return self._matches.pop(0) if self._matches else True


def test_wait_for_sync_waits_until_the_effective_config_matches():
    """The real binary keeps synchronized=true while it is still reloading, so
    the artifact comparison is what decides when a save is confirmed."""
    gateway = _MatchingGateway([False, True, True])
    outcome = wait_for_sync(
        gateway,
        admin_base_url="http://127.0.0.1:15000",
        deadline_s=2.0,
        interval_s=0.01,
        expected=object(),
    )

    assert outcome.ok is True
    assert outcome.confirmed is True
    # Two consecutive matches: the reload settles across one probe interval.
    assert gateway.match_calls == 3
    assert gateway.calls == 3


def test_wait_for_sync_times_out_with_the_last_error():
    gateway = ScriptedGateway(_offline(last_error="配置载入失败"))
    started = time.monotonic()
    outcome = wait_for_sync(
        gateway, admin_base_url="http://127.0.0.1:15000", deadline_s=0.08, interval_s=0.01
    )

    assert outcome.ok is False
    assert outcome.confirmed is False
    assert outcome.unavailable is False
    assert "配置载入失败" in outcome.detail
    assert gateway.calls >= 2  # 每半秒一问：这里用测试间隔
    assert time.monotonic() - started < 2.0


def test_wait_for_sync_with_the_admin_api_off_is_a_success_without_waiting():
    gateway = ScriptedGateway(RuntimeInfo.unavailable())
    outcome = wait_for_sync(
        gateway, admin_base_url="http://127.0.0.1:15000", deadline_s=5.0, interval_s=0.01
    )

    assert outcome.ok is True
    assert outcome.confirmed is False
    assert outcome.unavailable is True
    assert gateway.calls == 1
    assert "按写成功算生效" in outcome.detail


def test_wait_for_sync_probes_and_compares_through_the_resolved_base():
    gateway = _MatchingGateway([True, True])
    base = "http://gateway:15000/gateway"
    outcome = wait_for_sync(
        gateway,
        admin_base_url=base,
        deadline_s=2.0,
        interval_s=0.01,
        expected=object(),
    )

    assert outcome.ok is True
    assert gateway.bases  # 探测与配置比对都经过同一个基址
    assert set(gateway.bases) == {base}


def test_the_monitor_resolves_the_admin_base_on_every_probe():
    gateway = ScriptedGateway(_online())
    bases = iter(["http://first:15000", "http://second:15000"])
    monitor = RuntimeProbeMonitor(gateway, interval_s=0.02, admin_base_url=lambda: next(bases))

    monitor.probe_once()
    monitor.probe_once()

    assert gateway.bases == ["http://first:15000", "http://second:15000"]
