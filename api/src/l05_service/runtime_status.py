"""基座网关运行态探测与下发后的确认（W10 票 55 / ADR-037 / ADR-038 甲-3）。

两件事共用一次只读探测（向基座网关自带的管理接口 GET /api/runtime）：

* 每 15 秒问一次的循环：界面通过 /api/v1/gateway/runtime 与 /api/v1/system-status
  读取，答案只挂在应用的 state 上，不写库；
* wait_for_sync()：「下发后的确认」。写完配置文件后每半秒问一次、最长 30 秒，
  基座网关报告已同步就算确认。票 56 负责调用，本模块只实现。

判定刻意保守（甲-3）：「正常」= 网关说已同步、没有报错、并且最新一条版本记录
是 active；其余都是「异常」；管理接口关掉时是「无法确认」而不是「异常」。
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.timeutil import ms_to_iso, now_ms
from l03_adapters.spi import RuntimeInfo, probe_runtime
from l04_repo.orm import ConfigRevisionORM
from l05_service.rollout import RevisionStatus

logger = logging.getLogger(__name__)

#: ADR-037: ask the gateway every fifteen seconds; the console never blocks on it.
PROBE_INTERVAL_S = 15.0
#: 甲-3: one confirmation poll waits at most thirty seconds, every half second.
CONFIRM_DEADLINE_S = 30.0
CONFIRM_INTERVAL_S = 0.5

CONFIG_OK = "ok"
CONFIG_ABNORMAL = "abnormal"
CONFIG_UNKNOWN = "unknown"

CONFIG_LABELS = {
    CONFIG_OK: "正常",
    CONFIG_ABNORMAL: "异常",
    CONFIG_UNKNOWN: "无法确认",
}


@dataclass(frozen=True, slots=True)
class SyncOutcome:
    """One 下发确认 answer (票 56 turns this into the save response)."""

    ok: bool
    confirmed: bool
    unavailable: bool = False
    waited_ms: int = 0
    detail: str = ""


def _safe_probe(adapter: Any, admin_base_url: str) -> RuntimeInfo:
    """A probe must never raise into the loop or the confirmation wait."""
    try:
        return probe_runtime(adapter, admin_base_url)
    except Exception:  # noqa: BLE001 - a driver defect becomes one offline answer
        logger.debug("基座网关运行态探测异常（这一次按离线处理）", exc_info=True)
        return RuntimeInfo(
            available=True,
            online=False,
            checked_at_ms=now_ms(),
            last_error="探测异常",
        )


def config_state(info: RuntimeInfo, last_apply_confirmed: bool | None) -> str:
    """「配置正常」= 已同步 + 没有报错 + 最近一次下发已确认（甲-3）。

    管理接口没开时是「无法确认」；其余不满足的都是「异常」。
    """
    if not info.available:
        return CONFIG_UNKNOWN
    if not info.online or not info.synchronized or info.last_error:
        return CONFIG_ABNORMAL
    if last_apply_confirmed is not True:
        return CONFIG_ABNORMAL
    return CONFIG_OK


def last_apply_confirmed(session: Session) -> bool | None:
    """最近一次下发是否已确认：最新一条版本记录是 active；没有记录是 None。

    The revision row is the durable half of the confirmation (ADR-037): ticket 56
    only archives active AFTER the gateway confirmed, so this survives a restart
    without another database column. Superseded rows are history and never the
    answer (ADR-062): a confirmed manual re-apply retires the failed rows above
    the live revision, so the newest non-superseded row is the one that counts.
    """
    status = session.execute(
        select(ConfigRevisionORM.status)
        .where(ConfigRevisionORM.status != RevisionStatus.SUPERSEDED.value)
        .order_by(ConfigRevisionORM.created_at_ms.desc(), ConfigRevisionORM.id.desc())
        .limit(1)
    ).scalar_one_or_none()
    if not status:
        return None
    return status == RevisionStatus.ACTIVE.value


def runtime_payload(
    info: RuntimeInfo,
    *,
    last_apply_confirmed: bool | None,
    last_attempt_push_at_ms: int,
) -> dict[str, Any]:
    """The wire shape both runtime endpoints share (票 55 / 票 60)."""
    state = config_state(info, last_apply_confirmed)
    return {
        "admin_enabled": info.available,
        "online": info.online,
        "version": info.version,
        "synchronized": info.synchronized,
        "last_error": info.last_error,
        "checked_at_ms": info.checked_at_ms,
        "checked_at": ms_to_iso(info.checked_at_ms) if info.checked_at_ms else "",
        "config_state": state,
        "config_state_label": CONFIG_LABELS[state],
        "last_apply_confirmed": last_apply_confirmed,
        "last_attempt_push_at_ms": last_attempt_push_at_ms,
        "last_attempt_push_at": (
            ms_to_iso(last_attempt_push_at_ms) if last_attempt_push_at_ms else ""
        ),
    }


def snapshot_of(state: Any) -> RuntimeInfo:
    """The last probe answer from the app state; no app state means 无法确认."""
    probe = getattr(state, "runtime_probe", None)
    if probe is None:
        return RuntimeInfo.unavailable()
    snapshot: RuntimeInfo = probe.snapshot()
    return snapshot


def attempt_push_at_ms(state: Any) -> int:
    """「上次收到尝试链的时间」；从未收到过是 0（接口渲染为空字符串）。"""
    return int(getattr(state, "telemetry_last_push_at_ms", 0) or 0)


def read_runtime(state: Any, session: Session) -> dict[str, Any]:
    """The runtime payload for one request; shared by both endpoints."""
    return runtime_payload(
        snapshot_of(state),
        last_apply_confirmed=last_apply_confirmed(session),
        last_attempt_push_at_ms=attempt_push_at_ms(state),
    )


def neutral_runtime() -> dict[str, Any]:
    """成员范围的运行态占位：不回部署版本、探测错误、时间或确认状态（ADR-072）。

    The field set is byte-compatible with the admin payload so existing clients
    keep the same shape/status; the values say only "无法确认" and never leak a
    deployment fault or cross-tenant health detail.
    """
    return runtime_payload(
        RuntimeInfo.unavailable(),
        last_apply_confirmed=None,
        last_attempt_push_at_ms=0,
    )


def startup_payload(report: Any) -> dict[str, Any] | None:
    """启动检查结果；组合根没跑过（纯接口应用）时是 None。

    necessary_ok condenses 必要项都通过; every degraded item keeps its own ok flag
    so the console can name the ones that degraded.
    """
    if report is None:
        return None
    payload: dict[str, Any] = dict(report.as_dict())
    payload["necessary_ok"] = all(item.get("ok") for item in payload.get("necessary") or ())
    return payload


def _log_transition(previous: RuntimeInfo | None, current: RuntimeInfo) -> None:
    """Only state changes are logged; repeated failures stay silent (甲-3)."""
    if not current.available:
        if previous is None or previous.available:
            logger.info("基座网关管理接口未启用（off），运行态无法确认")
        return
    if current.online:
        if previous is None or not previous.online:
            logger.info("基座网关运行态：在线（版本 %s）", current.version or "未知")
        return
    if previous is None or previous.online or not previous.available:
        detail = f"：{current.last_error}" if current.last_error else ""
        logger.warning("基座网关离线，配置无法确认%s", detail)


class RuntimeProbeMonitor:
    """每 15 秒问一次基座网关；结果只在内存里，不写库（甲-3）。

    Lifecycle belongs to the app: start() probes once (a gateway that is not
    there never blocks startup) and then polls on a daemon thread; stop() joins
    it. The interval is a constructor argument so tests do not wait fifteen
    seconds; the production default is PROBE_INTERVAL_S.
    """

    def __init__(
        self,
        adapter: Any,
        *,
        interval_s: float = PROBE_INTERVAL_S,
        admin_base_url: str | Callable[[], str] = "",
    ) -> None:
        # adapter 可以是实例，也可以是零参工厂。组合根传 get_adapter 工厂：
        # 适配器在每次探测时才解析当前设置，不在建应用时就把部署命名空间
        # （含基座网关日志库路径）缓存下来。
        # admin_base_url 同理：可以是固定基址，也可以是每轮重新读设置的零参
        # 解析器（W10 票 01）；空串表示管理接口未启用。
        self.interval_s = float(interval_s)
        self._adapter = adapter
        self._admin_base_url = admin_base_url
        self._info: RuntimeInfo | None = None
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        # W10 票 58：一段连续离线只通知一次。时间戳与已通知标志只活在
        # 内存里；重启后的第一次探测按当前状态重建（在线即清空）。
        self._offline_since_ms = 0
        self._offline_notified = False

    @property
    def running(self) -> bool:
        thread = self._thread
        return thread is not None and thread.is_alive()

    def snapshot(self) -> RuntimeInfo:
        with self._lock:
            return self._info or RuntimeInfo.unavailable()

    def offline_episode(self) -> dict[str, Any]:
        """The current offline episode: since_ms=0 means no open outage."""
        with self._lock:
            return {"since_ms": self._offline_since_ms, "notified": self._offline_notified}

    def mark_offline_notified(self, since_ms: int) -> None:
        """Remember that the notification center surfaced this episode."""
        with self._lock:
            if since_ms > 0 and self._offline_since_ms == int(since_ms):
                self._offline_notified = True

    def _resolve_adapter(self) -> Any:
        source = self._adapter
        return source() if callable(source) else source

    def _current_admin_base(self) -> str:
        source = self._admin_base_url
        return source() if callable(source) else source

    def probe_once(self) -> RuntimeInfo:
        try:
            admin_base = self._current_admin_base()
        except Exception:  # noqa: BLE001 - a resolver defect becomes "无法确认"
            logger.debug("管理接口地址解析异常（本次按未启用处理）", exc_info=True)
            admin_base = ""
        info = _safe_probe(self._resolve_adapter(), admin_base)
        with self._lock:
            previous = self._info
            self._info = info
            if info.available and not info.online:
                if self._offline_since_ms <= 0:
                    self._offline_since_ms = int(info.checked_at_ms or now_ms())
                    self._offline_notified = False
            elif info.online:
                self._offline_since_ms = 0
                self._offline_notified = False
        _log_transition(previous, info)
        return info

    def start(self) -> None:
        if self.running:
            return
        self._stop.clear()
        self.probe_once()  # 启动时探测一次；不在线不阻止启动
        thread = threading.Thread(target=self._loop, name="gateway-runtime-probe", daemon=True)
        self._thread = thread
        thread.start()

    def _loop(self) -> None:
        while not self._stop.wait(self.interval_s):
            self.probe_once()

    def stop(self) -> None:
        self._stop.set()
        thread = self._thread
        self._thread = None
        if thread is not None and thread.is_alive():
            thread.join(timeout=5.0)
        self._stop.clear()


def start_runtime_probe(
    app: Any,
    adapter: Any,
    *,
    interval_s: float = PROBE_INTERVAL_S,
    admin_base_url: str | Callable[[], str] = "",
) -> RuntimeProbeMonitor:
    """Attach the probe to an application lifespan and state (结果不写库).

    ``adapter`` may be a live adapter or a zero-argument factory; the composition
    root passes ``l06_api.adapter_factory.get_adapter`` so each probe reads the
    current settings instead of a snapshot taken at application creation.
    """
    monitor = RuntimeProbeMonitor(adapter, interval_s=interval_s, admin_base_url=admin_base_url)
    app.state.runtime_probe = monitor
    app.router.add_event_handler("startup", monitor.start)
    app.router.add_event_handler("shutdown", monitor.stop)
    return monitor


def wait_for_sync(
    adapter: Any,
    *,
    admin_base_url: str,
    deadline_s: float = CONFIRM_DEADLINE_S,
    interval_s: float = CONFIRM_INTERVAL_S,
    expected: Any | None = None,
) -> SyncOutcome:
    """下发后的确认：写完配置文件后每半秒问一次，最长 30 秒（甲-3 / 票 56）。

    * 基座网关报告已同步：立即成功（confirmed=True）。
    * 管理接口 off：不能向网关确认，按「写成功即生效」立即成功
      （unavailable=True，ADR-038 的退路）。
    * 到 deadline 仍未同步、或一直离线：失败，detail 带最后一次看到的报错。

    Each probe has its own three-second timeout at the adapter boundary, so a
    deadline overrun is bounded by that one in-flight probe.
    """
    started = time.monotonic()
    matched_checks = 0
    while True:
        info = _safe_probe(adapter, admin_base_url)
        waited_ms = int((time.monotonic() - started) * 1000)
        if not info.available:
            return SyncOutcome(
                ok=True,
                confirmed=False,
                unavailable=True,
                waited_ms=waited_ms,
                detail="管理接口未启用，无法向基座网关确认，按写成功算生效",
            )
        if info.online and info.synchronized:
            # The pinned 1.7 binary keeps synchronized=true in file store mode,
            # including while it is still loading a rewritten file. When the
            # adapter can read the *effective* config, require it to equal the
            # artifact we just wrote before treating the save as confirmed.
            matcher = getattr(adapter, "config_matches", None)
            if expected is None or not callable(matcher):
                return SyncOutcome(
                    ok=True,
                    confirmed=True,
                    waited_ms=waited_ms,
                    detail="基座网关已确认配置同步",
                )
            matches = matcher(expected, admin_base_url)
            if matches is None:
                # The effective-config endpoint is unavailable (older gateway):
                # fall back to the runtime probe's own verdict.
                return SyncOutcome(
                    ok=True,
                    confirmed=True,
                    waited_ms=waited_ms,
                    detail="基座网关已确认配置同步",
                )
            if matches:
                # One match can arrive while the gateway is still swapping the
                # old data plane in: require it to hold across one interval.
                matched_checks += 1
                if matched_checks >= 2:
                    return SyncOutcome(
                        ok=True,
                        confirmed=True,
                        waited_ms=waited_ms,
                        detail="基座网关已确认配置同步",
                    )
            else:
                matched_checks = 0
        if time.monotonic() - started >= deadline_s:
            return SyncOutcome(
                ok=False,
                confirmed=False,
                waited_ms=waited_ms,
                detail=info.last_error or ("基座网关未报告同步" if info.online else "基座网关离线"),
            )
        time.sleep(interval_s)
