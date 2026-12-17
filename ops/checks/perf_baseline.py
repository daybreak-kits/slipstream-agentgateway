"""W6 性能量法（票 70，工作包 B）：五个数各量十次取中位数，超标就报。

基准库由 api/scripts/seed_baseline.py 造（工作包 A）。这里用进程内的应用（不起
服务）直接打接口，量这些：

* 列表翻页：使用日志第 2 页（带 7 天时间窗）、连接密钥第 1 页、审计日志第 1 页；
* 数据看板：看板打开时发出的四个报表请求（总览 / 时间序列 / 延迟 / 热力，7 天窗口），
  从第一个请求发出到全部返回；
* 保存到生效：改一个上游模型的启停并保存。日常用假适配器量；给了 AG_BINARY 时
  另外用钉住的二进制在隔离端口起真实基座网关再量一次，以真实的那次为准；
* 首页可操作：无头浏览器登录后冷缓存打开首页，从导航开始到出现可点的控件；
* 数据看板一页的下载量：读 W5 的包体检查结果（web/dist）；
* 删除带大量历史的模型：删一个挂着约 10 万条事件的上游模型，量请求到返回。

结果输出一张表（项目 / 实测 / 目标 / 结果 / 备注）和一份 JSON。超过目标乘以
--target-factor 的项让命令失败，--report-only 时只打印。

用法（在仓库根）：

    api/.venv/Scripts/python.exe ops/checks/perf_baseline.py \
        --database-url sqlite:///C:/temp/slipstream-baseline.db

    # 没有现成基准库：先按工作包 A 造一个临时库，量完删掉
    api/.venv/Scripts/python.exe ops/checks/perf_baseline.py

    # CI / 慢机器：阈值放宽并只出报告
    ... --target-factor 2.0 --report-only --json perf.json

--database-url 给的库会被复制到仓库外的临时目录再量（删模型那项会真删 10 万条事件，
不能动原库）。临时目录在收尾时删除；--keep-database 留着调试。
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
API_ROOT = REPO_ROOT / "api"
#: 本工作树的后端源码。venv 是共享的，它的 editable 安装指向主仓 api/src（pth），
#: 不把本树放到 sys.path 最前面就会静默量到另一份代码（曾撞上「库 0003、代码要
#: 0002」的结构检查）。必须先于任何 l0*/server 导入生效。
API_SRC = API_ROOT / "src"
if str(API_SRC) not in sys.path:
    sys.path.insert(0, str(API_SRC))
SEED_SCRIPT = API_ROOT / "scripts" / "seed_baseline.py"
BROWSER_SCRIPT = Path(__file__).resolve().parent / "perf_home_ready.mjs"
CHECK_BUNDLE = REPO_ROOT / "web" / "scripts" / "check-bundle.mjs"

#: ADR-042 第 4 条的目标，一个字都不许改（打不达标如实报告）。
TARGET_LIST_MS = 300
TARGET_DASHBOARD_MS = 1_000
TARGET_SAVE_MS = 2_000
TARGET_HOME_MS = 1_000
TARGET_DELETE_MS = 2_000
#: 看板一页的预算不在这里写：唯一默认值在 web/scripts/bundle-budget.mjs，
#: check-bundle 的 --json 报告把它带回 thresholds.maxDashboardKb（票 189）。

DAY_MS = 86_400_000
LEGACY_MODEL_NAME = "legacy-history-001"
DEFAULT_ADMIN_USER = "perf-admin"
DEFAULT_ADMIN_PASSWORD = "perf-admin-2026"
DEFAULT_SEED_SECRET = "dev-only-change-me"
CONTROL_SELECTOR = "button, a, input, select, textarea, [role='button'], [role='tab']"
ISO = lambda: datetime.now(UTC).isoformat(timespec="seconds")  # noqa: E731


@dataclass
class Row:
    """量出来的一行：中位数、目标、结果与备注。"""

    key: str
    label: str
    unit: str
    target: float | None
    group: str
    values: list[float] = field(default_factory=list)
    note: str = ""
    skipped: str = ""
    authoritative: bool = False

    @property
    def median(self) -> float | None:
        if not self.values:
            return None
        ordered = sorted(self.values)
        middle = len(ordered) // 2
        if len(ordered) % 2:
            return ordered[middle]
        return round((ordered[middle - 1] + ordered[middle]) / 2, 1)

    def as_dict(self, factor: float) -> dict[str, Any]:
        median = self.median
        ok: bool | None = None
        if self.target is not None and median is not None:
            ok = median <= self.target * factor
        return {
            "key": self.key,
            "label": self.label,
            "unit": self.unit,
            "target": self.target,
            "median": median,
            "values": [round(value, 1) for value in self.values],
            "runs": len(self.values),
            "ok": ok,
            "authoritative": self.authoritative,
            "note": self.note,
            "skipped": self.skipped,
        }

    def display(self) -> str:
        if self.skipped:
            return "跳过"
        median = self.median
        if median is None:
            return "-"
        return f"{median:.1f} {self.unit}"


# ---------------------------------------------------------------------------
# 临时库与运行环境
# ---------------------------------------------------------------------------


def _sqlite_path(url_text: str) -> Path | None:
    from sqlalchemy.engine import make_url

    url = make_url(url_text)
    if url.get_backend_name() != "sqlite" or not url.database or url.database == ":memory:":
        return None
    path = Path(url.database).expanduser()
    return path if path.is_absolute() else (Path.cwd() / path).resolve()


def _seed_environment(work: Path) -> dict[str, str]:
    return {
        **os.environ,
        "PYTHONPATH": str(API_ROOT / "src"),
        "PYTHONUTF8": "1",
        "PYTHONIOENCODING": "utf-8",
        "SLIPSTREAM_SECRET_KEY": os.environ.get("SLIPSTREAM_SECRET_KEY", DEFAULT_SEED_SECRET),
        "SLIPSTREAM_STATE_DIR": str(work / "state"),
        "SLIPSTREAM_DATA_PLANE_CONFIG_DIR": str(work / "ag-config"),
        "SLIPSTREAM_JOBS_ENABLED": "0",
    }


def _prepare_database(args: argparse.Namespace, work: Path) -> tuple[str, Path, str]:
    """准备一份可随便写的基准库；返回 (database_url, 文件路径, 来源说明)。"""
    target = work / "baseline.db"
    if args.database_url:
        source = _sqlite_path(args.database_url)
        if source is None or not source.is_file():
            raise SystemExit(
                "拒绝执行：--database-url 必须指向一个已存在的 SQLite 文件库（"
                + args.database_url
                + "）"
            )
        shutil.copyfile(source, target)
        # WAL 里可能还有没落盘的数据：一起复制。
        wal = source.with_name(source.name + "-wal")
        if wal.is_file():
            shutil.copyfile(wal, target.with_name(target.name + "-wal"))
        return "sqlite:///" + target.as_posix(), target, f"复制自 {source}"
    env = _seed_environment(work)
    command = [
        sys.executable,
        str(SEED_SCRIPT),
        "--database-url",
        "sqlite:///" + target.as_posix(),
    ]
    print("[perf] 没有给 --database-url：先按工作包 A 造基准库（默认 100 万事件，约三分钟）")
    completed = subprocess.run(
        command, cwd=str(API_ROOT), env=env, capture_output=True, text=True, encoding="utf-8"
    )
    if completed.returncode != 0:
        raise SystemExit(
            "造数失败："
            + (completed.stderr or completed.stdout or "seed_baseline.py 非零退出")[-2000:]
        )
    seed_lines = [line for line in completed.stdout.strip().splitlines() if line.strip()]
    print("[perf] 造数完成：" + (seed_lines[1] if len(seed_lines) > 1 else "(见上方回执)"))
    return "sqlite:///" + target.as_posix(), target, "本次现造"


def _configure_environment(database_url: str, work: Path, args: argparse.Namespace) -> None:
    """必须在 import 应用模块之前调用：设置事实全走环境变量。"""
    os.environ.update(
        {
            "SLIPSTREAM_DATABASE_URL": database_url,
            "SLIPSTREAM_SECRET_KEY": os.environ.get("SLIPSTREAM_SECRET_KEY", DEFAULT_SEED_SECRET),
            "SLIPSTREAM_STATE_DIR": str(work / "state"),
            "SLIPSTREAM_DATA_PLANE_CONFIG_DIR": str(work / "ag-config"),
            "SLIPSTREAM_JOBS_ENABLED": "0",
            "SLIPSTREAM_COOKIE_SECURE": "0",
            "SLIPSTREAM_WEB_DIST_DIR": str(args.bundle_dir),
            "SLIPSTREAM_AG_BINARY": "",
            "SLIPSTREAM_AG_LLM_PORT": "0",
            "SLIPSTREAM_AG_STATS_ADDR": "off",
            "SLIPSTREAM_AG_READINESS_ADDR": "off",
            "SLIPSTREAM_AG_TRACE_HOST": "http://127.0.0.1:1",
            "SLIPSTREAM_AG_TRACE_BIND": "127.0.0.1",
            "SLIPSTREAM_AG_TRACE_PORT": "1",
        }
    )
    (work / "state").mkdir(parents=True, exist_ok=True)
    (work / "ag-config").mkdir(parents=True, exist_ok=True)


def _import_platform() -> dict[str, Any]:
    """环境变量就位后再导入应用模块（settings 带缓存，导入时机很关键）。"""
    from fastapi.testclient import TestClient  # noqa: PLC0415

    import l04_repo.base as repo_base  # noqa: PLC0415
    from l04_repo.base import make_engine, make_sessionmaker  # noqa: PLC0415
    from l06_api.deps import SESSION_COOKIE  # noqa: PLC0415
    from server import create_app  # noqa: PLC0415

    loaded = Path(repo_base.__file__).resolve()
    if API_SRC.resolve() not in loaded.parents:
        raise SystemExit(
            "量法导入的是另一份后端代码（"
            + str(loaded)
            + "），不是本工作树 "
            + str(API_SRC)
            + "：共享 venv 的 editable 安装指向主仓，先修 sys.path 再量"
        )
    return {
        "TestClient": TestClient,
        "create_app": create_app,
        "make_engine": make_engine,
        "make_sessionmaker": make_sessionmaker,
        "SESSION_COOKIE": SESSION_COOKIE,
    }


def _login(client: Any, args: argparse.Namespace, cookie_name: str) -> str:
    response = client.post(
        "/api/v1/auth/login",
        json={"username": args.admin_user, "password": args.admin_password},
    )
    if response.status_code != 200:
        raise SystemExit(
            "登录失败：基准库必须来自 seed_baseline.py（账号 "
            + args.admin_user
            + "）。返回 "
            + str(response.status_code)
            + "："
            + response.text[:400]
        )
    return str(client.cookies.get(cookie_name))


def _cookie_name(platform: dict[str, Any]) -> str:
    return str(platform["SESSION_COOKIE"])


def _client(platform: dict[str, Any], app: Any, token: str) -> Any:
    client = platform["TestClient"](app)
    client.cookies.set(platform["SESSION_COOKIE"], token)
    return client


# ---------------------------------------------------------------------------
# 单项量法
# ---------------------------------------------------------------------------


def _timed(call: Callable[[], Any], runs: int) -> tuple[list[float], list[int]]:
    """跑 runs 次并记录耗时；返回毫秒列表与状态码列表。"""
    values: list[float] = []
    statuses: list[int] = []
    for _ in range(runs):
        started = time.perf_counter()
        response = call()
        values.append((time.perf_counter() - started) * 1000)
        statuses.append(int(getattr(response, "status_code", 0)))
    return values, statuses


def _measure_lists(platform: dict[str, Any], app: Any, token: str, runs: int) -> list[Row]:
    now = int(time.time() * 1000)
    queries = [
        (
            "list_logs",
            "列表翻页 · 使用日志第 2 页（7 天窗）",
            "/api/v1/logs",
            {
                "page_size": 50,
                "offset": 50,
                "from_ms": now - 7 * DAY_MS,
                "to_ms": now,
                "sort": "started_at",
                "order": "desc",
            },
        ),
        ("list_keys", "列表翻页 · 连接密钥第 1 页", "/api/v1/api-keys", {"page_size": 50}),
        (
            "list_audit",
            "列表翻页 · 审计日志第 1 页",
            "/api/v1/audit-logs",
            {"page_size": 50},
        ),
    ]
    rows: list[Row] = []
    client = _client(platform, app, token)
    for key, label, path, params in queries:
        client.get(path, params=params)  # 预热一次，把连接/缓存建起来
        values, statuses = _timed(
            lambda path=path, params=params: client.get(path, params=params), runs
        )
        note = ""
        if any(status != 200 for status in statuses):
            note = "非 200：" + ",".join(str(status) for status in statuses)
        rows.append(
            Row(
                key=key,
                label=label,
                unit="ms",
                target=TARGET_LIST_MS,
                group="list",
                values=values,
                note=note,
            )
        )
    return rows


def _measure_dashboard(platform: dict[str, Any], app: Any, token: str, runs: int) -> Row:
    now = int(time.time() * 1000)
    start = now - 7 * DAY_MS
    requests = [
        ("/api/v1/reports/overview", {"from_ms": start, "to_ms": now}),
        (
            "/api/v1/reports/timeseries",
            {"range": "7d", "dimension": "combo", "metric": "requests"},
        ),
        ("/api/v1/reports/latency", {"range": "7d"}),
        ("/api/v1/reports/heatmap", {"range": "7d", "metric": "tokens"}),
    ]
    clients = [_client(platform, app, token) for _ in requests]
    for client, (path, params) in zip(clients, requests, strict=True):
        client.get(path, params=params)  # 预热
    values: list[float] = []
    statuses: list[int] = []
    for _ in range(runs):
        gate = threading.Event()

        def fire(client: Any, path: str, params: dict[str, Any], gate: threading.Event) -> int:
            gate.wait()
            return int(client.get(path, params=params).status_code)

        with ThreadPoolExecutor(max_workers=len(requests)) as pool:
            started = time.perf_counter()
            futures = [
                pool.submit(fire, client, path, params, gate)
                for client, (path, params) in zip(clients, requests, strict=True)
            ]
            gate.set()
            statuses.extend(future.result() for future in futures)
            values.append((time.perf_counter() - started) * 1000)
    note = (
        "四个请求并发（"
        + "、".join(path.rsplit("/", 1)[-1] for path, _ in requests)
        + "），7 天窗口"
    )
    if any(status != 200 for status in statuses):
        note += "；非 200：" + ",".join(str(status) for status in statuses)
    return Row(
        key="dashboard",
        label="数据看板 · 四个报表请求全部返回",
        unit="ms",
        target=TARGET_DASHBOARD_MS,
        group="dashboard",
        values=values,
        note=note,
    )


def _pick_toggle_model(factory: Any) -> tuple[str, int]:
    """挑一个不是历史靶子的上游模型来量启停保存。"""
    from sqlalchemy import select  # noqa: PLC0415

    from l04_repo.orm import UpstreamModelORM  # noqa: PLC0415

    with factory() as session:
        row = session.scalars(
            select(UpstreamModelORM)
            .where(UpstreamModelORM.name != LEGACY_MODEL_NAME)
            .order_by(UpstreamModelORM.id)
            .limit(1)
        ).first()
        if row is None:
            raise SystemExit("基准库里没有可切换的上游模型")
        return str(row.id), int(row.version or 1)


def _measure_save(
    platform: dict[str, Any],
    app: Any,
    token: str,
    factory: Any,
    runs: int,
    *,
    unit: str,
    label: str,
    key: str,
    note: str,
    authoritative: bool,
) -> Row:
    from l03_adapters.fake import FakeAdapter  # noqa: PLC0415
    from l06_api.adapter_factory import get_adapter  # noqa: PLC0415

    model_id, version = _pick_toggle_model(factory)
    if unit == "fake":
        app.dependency_overrides[get_adapter] = lambda: FakeAdapter()
    client = _client(platform, app, token)
    values: list[float] = []
    statuses: list[int] = []
    enabled = True
    for _ in range(runs):
        started = time.perf_counter()
        response = client.patch(
            "/api/v1/upstream-models/" + model_id,
            json={"enabled": enabled, "version": version},
        )
        values.append((time.perf_counter() - started) * 1000)
        statuses.append(int(response.status_code))
        if response.status_code in (200, 409) and response.headers.get(
            "content-type", ""
        ).startswith("application/json"):
            body = response.json()
            version = int(body.get("version", version))
        enabled = not enabled
    extra = ""
    if statuses and any(status not in (200,) for status in statuses):
        extra = "；非 200：" + ",".join(str(status) for status in statuses)
        if 409 in statuses:
            extra += "（版本冲突：并发保存被拒）"
    return Row(
        key=key,
        label=label,
        unit="ms",
        target=TARGET_SAVE_MS,
        group="save",
        values=values,
        note=note + extra,
        authoritative=authoritative,
    )


def _dashboard_budget(report: dict[str, Any]) -> float | None:
    """Budget the bundle check actually applied (one source: bundle-budget.mjs)."""
    threshold = (report.get("thresholds") or {}).get("maxDashboardKb")
    if isinstance(threshold, bool) or not isinstance(threshold, (int, float)):
        return None
    return float(threshold)


def _measure_bundle(args: argparse.Namespace) -> Row:
    if not CHECK_BUNDLE.is_file():
        return Row(
            key="bundle",
            label="数据看板一页压缩后下载量",
            unit="KB",
            target=None,
            group="bundle",
            skipped="web/scripts/check-bundle.mjs 不存在",
        )
    if not Path(args.bundle_dir, "index.html").is_file():
        return Row(
            key="bundle",
            label="数据看板一页压缩后下载量",
            unit="KB",
            target=None,
            group="bundle",
            skipped="构建产物不存在：" + str(args.bundle_dir) + "（先 npm run build）",
        )
    node = shutil.which("node")
    if node is None:
        return Row(
            key="bundle",
            label="数据看板一页压缩后下载量",
            unit="KB",
            target=None,
            group="bundle",
            skipped="本机没有 node",
        )
    completed = subprocess.run(
        [node, str(CHECK_BUNDLE), "--dir", str(args.bundle_dir), "--json"],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    try:
        report = json.loads(completed.stdout)
    except ValueError:
        return Row(
            key="bundle",
            label="数据看板一页压缩后下载量",
            unit="KB",
            target=None,
            group="bundle",
            skipped="check-bundle.mjs 没给出 JSON："
            + (completed.stderr or completed.stdout)[-300:],
        )
    # 预算跟着包体检查实际用的那个走（默认值在 bundle-budget.mjs），不再另写一份。
    budget = _dashboard_budget(report)
    dashboard = report.get("dashboard") or {}
    size = dashboard.get("brotliKb", dashboard.get("gzipKb"))
    if size is None:
        return Row(
            key="bundle",
            label="数据看板一页压缩后下载量",
            unit="KB",
            target=None,
            group="bundle",
            skipped="包体检查结果里没有 dashboard 尺寸",
        )
    return Row(
        key="bundle",
        label="数据看板一页压缩后下载量",
        unit="KB",
        target=budget,
        group="bundle",
        values=[float(size)],
        note="读 W5 包体检查（brotli）结果，构建目录 " + str(report.get("buildDir", "")),
    )


def _free_port(allocated: set[int]) -> int:
    for port in range(3800, 4000):
        if port in allocated:
            continue
        with socket.socket() as probe:
            try:
                probe.bind(("127.0.0.1", port))
            except OSError:
                continue
        allocated.add(port)
        return port
    raise SystemExit("3800-3999 里找不到空闲端口")


def _wait_health(base: str, timeout_s: float = 60.0) -> None:
    deadline = time.monotonic() + timeout_s
    last_error = ""
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(base + "/api/v1/health", timeout=2) as response:
                if response.status == 200:
                    return
        except (urllib.error.URLError, OSError) as exc:
            last_error = str(exc)
        time.sleep(0.2)
    raise SystemExit("隔离 API 没有起来：" + last_error)


def _measure_home(args: argparse.Namespace, work: Path, database_url: str) -> Row:
    """无头浏览器量首页可操作；量不了就写清楚为什么跳过。"""
    if not Path(args.bundle_dir, "index.html").is_file():
        return Row(
            key="home",
            label="首页可操作（导航到可点击）",
            unit="ms",
            target=TARGET_HOME_MS,
            group="home",
            skipped="构建产物不存在：" + str(args.bundle_dir),
        )
    if not BROWSER_SCRIPT.is_file():
        return Row(
            key="home",
            label="首页可操作（导航到可点击）",
            unit="ms",
            target=TARGET_HOME_MS,
            group="home",
            skipped="浏览器测量脚本缺失：" + BROWSER_SCRIPT.name,
        )
    # CI 上没有 Edge 时可用 PERF_BROWSER_CHANNEL 指定（例如 chrome / chromium）。
    channel = os.environ.get("PERF_BROWSER_CHANNEL", "").strip()
    node = shutil.which("node")
    if node is None:
        return Row(
            key="home",
            label="首页可操作（导航到可点击）",
            unit="ms",
            target=TARGET_HOME_MS,
            group="home",
            skipped="本机没有 node",
        )
    allocated: set[int] = set()
    port = _free_port(allocated)
    env = {
        **os.environ,
        "PYTHONPATH": str(API_ROOT / "src"),
        "SLIPSTREAM_DATABASE_URL": database_url,
        "SLIPSTREAM_WEB_DIST_DIR": str(args.bundle_dir),
        "SLIPSTREAM_STATE_DIR": str(work / "state"),
        "SLIPSTREAM_DATA_PLANE_CONFIG_DIR": str(work / "ag-config"),
        "SLIPSTREAM_JOBS_ENABLED": "0",
        "SLIPSTREAM_COOKIE_SECURE": "0",
        "SLIPSTREAM_AG_BINARY": "",
    }
    log_path = work / "uvicorn.log"
    log = log_path.open("w", encoding="utf-8")
    process = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "l06_api.app:create_app",
            "--factory",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--log-level",
            "warning",
        ],
        cwd=str(API_ROOT),
        env=env,
        stdout=log,
        stderr=subprocess.STDOUT,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    base = "http://127.0.0.1:" + str(port)
    try:
        _wait_health(base)
        out_dir = work / "browser"
        out_dir.mkdir(parents=True, exist_ok=True)
        command = [
            node,
            str(BROWSER_SCRIPT),
            "--base",
            base,
            "--runs",
            str(args.runs),
            "--user",
            args.admin_user,
            "--pass",
            args.admin_password,
            "--out",
            str(out_dir),
            "--json",
            str(work / "home.json"),
        ]
        if channel:
            command += ["--channel", channel]
        completed = subprocess.run(
            command,
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=600,
        )
        payload: dict[str, Any] = {}
        home_json = work / "home.json"
        if home_json.is_file():
            payload = json.loads(home_json.read_text(encoding="utf-8"))
        if completed.returncode == 3 or payload.get("skipped"):
            return Row(
                key="home",
                label="首页可操作（导航到可点击）",
                unit="ms",
                target=TARGET_HOME_MS,
                group="home",
                skipped=str(payload.get("skipped") or completed.stderr[-300:] or "浏览器不可用"),
            )
        if completed.returncode != 0:
            raise SystemExit(
                "首页可操作测量失败：" + (completed.stderr or completed.stdout)[-1500:]
            )
        values = [float(value) for value in payload.get("runsMs", [])]
        return Row(
            key="home",
            label="首页可操作（导航到可点击）",
            unit="ms",
            target=TARGET_HOME_MS,
            group="home",
            values=values,
            note="无头 Chromium（"
            + str(payload.get("browser", "chromium"))
            + "），每轮新上下文=冷缓存，从 goto 到 main 出现可见控件且无骨架",
        )
    finally:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
        log.close()
        if process.returncode not in (0, None) and not (work / "home.json").is_file():
            print("[perf] 隔离 API 日志：" + str(log_path))


def _measure_real_gateway(
    platform: dict[str, Any],
    args: argparse.Namespace,
    work: Path,
    database_url: str,
    runs: int,
) -> Row:
    """钉住二进制 + 隔离端口起真实基座网关，量一次保存到生效（以它为准）。"""
    binary = os.environ.get("AG_BINARY", "").strip()
    key = "save_real"
    label = "保存到生效 · 真实基座网关（隔离端口）"
    if not binary:
        return Row(
            key=key,
            label=label,
            unit="ms",
            target=TARGET_SAVE_MS,
            group="save",
            skipped="未设置 AG_BINARY（真实网关量法要显式给仓库外副本二进制）",
        )
    binary_path = Path(binary)
    if not binary_path.is_file():
        return Row(
            key=key,
            label=label,
            unit="ms",
            target=TARGET_SAVE_MS,
            group="save",
            skipped="AG_BINARY 指向的文件不存在：" + binary,
        )
    from l01_core.settings import reset_settings_cache  # noqa: PLC0415
    from l03_adapters.agentgateway.deployment import reset_deployment_cache  # noqa: PLC0415
    from server import create_app  # noqa: PLC0415

    allocated: set[int] = set()
    llm_port = _free_port(allocated)
    admin_port = _free_port(allocated)
    trace_port = _free_port(allocated)
    config_dir = work / "real-ag-config"
    config_dir.mkdir(parents=True, exist_ok=True)
    admin_addr = "127.0.0.1:" + str(admin_port)
    (config_dir / "config.yaml").write_text(
        "gateways:\n"
        "  default:\n"
        f"    port: {llm_port}\n"
        "llm:\n"
        "  providers: []\n"
        "  models: []\n"
        "config:\n"
        f'  adminAddr: "{admin_addr}"\n'
        '  statsAddr: "off"\n'
        '  readinessAddr: "off"\n',
        encoding="utf-8",
    )
    previous = {
        name: os.environ.get(name)
        for name in (
            "AG_BINARY",
            "SLIPSTREAM_AG_BINARY",
            "SLIPSTREAM_AG_CONFIG_DIR",
            "SLIPSTREAM_DATA_PLANE_CONFIG_DIR",
            "SLIPSTREAM_AG_LLM_PORT",
            "SLIPSTREAM_AG_ADMIN_ADDR",
            "SLIPSTREAM_AG_STATS_ADDR",
            "SLIPSTREAM_AG_READINESS_ADDR",
            "SLIPSTREAM_AG_TRACE_HOST",
            "SLIPSTREAM_AG_TRACE_BIND",
            "SLIPSTREAM_AG_TRACE_PORT",
        )
    }
    os.environ.update(
        {
            "AG_BINARY": str(binary_path),
            # 应用侧读的是 SLIPSTREAM_AG_BINARY（适配层命名空间）；AG_BINARY 只给
            # 测试夹具/量法自己用。两个都指到同一份副本，校验才会真的执行。
            "SLIPSTREAM_AG_BINARY": str(binary_path),
            "SLIPSTREAM_AG_CONFIG_DIR": str(config_dir),
            # 中性名优先于历史别名（settings 的迁移规则），两个都要指到同一个目录。
            "SLIPSTREAM_DATA_PLANE_CONFIG_DIR": str(config_dir),
            "SLIPSTREAM_AG_LLM_PORT": str(llm_port),
            "SLIPSTREAM_AG_ADMIN_ADDR": admin_addr,
            "SLIPSTREAM_AG_STATS_ADDR": "off",
            "SLIPSTREAM_AG_READINESS_ADDR": "off",
            "SLIPSTREAM_AG_TRACE_HOST": "http://127.0.0.1:" + str(trace_port),
            "SLIPSTREAM_AG_TRACE_BIND": "127.0.0.1",
            "SLIPSTREAM_AG_TRACE_PORT": str(trace_port),
        }
    )
    reset_settings_cache()
    reset_deployment_cache()
    process: subprocess.Popen[bytes] | None = None
    log = (work / "gateway.log").open("w", encoding="utf-8")
    try:
        process = subprocess.Popen(
            [str(binary_path), "-f", "config.yaml"],
            cwd=str(config_dir),
            stdout=log,
            stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        _wait_port(llm_port, process)
        _wait_port(admin_port, process)
        from l04_repo.base import make_engine, make_sessionmaker  # noqa: PLC0415

        engine = make_engine(database_url)
        factory = make_sessionmaker(engine)
        app = create_app(session_factory=factory, init_tables=False, jobs=False)
        client = platform["TestClient"](app)
        token = _login(client, args, _cookie_name(platform))
        client.cookies.set(_cookie_name(platform), token)
        model_id, version = _pick_toggle_model(factory)
        # 预热一次：首次下发要把整份配置写进网关。
        warmup = client.patch(
            "/api/v1/upstream-models/" + model_id,
            json={"enabled": True, "version": version},
        )
        if warmup.status_code != 200:
            raise SystemExit("真实网关首次下发失败：" + warmup.text[:600])
        version = int(warmup.json().get("version", version))
        validation_note = _latest_validation_note(factory)
        values: list[float] = []
        statuses: list[int] = []
        enabled = False
        for _ in range(runs):
            started = time.perf_counter()
            response = client.patch(
                "/api/v1/upstream-models/" + model_id,
                json={"enabled": enabled, "version": version},
            )
            values.append((time.perf_counter() - started) * 1000)
            statuses.append(int(response.status_code))
            if response.status_code == 200:
                version = int(response.json().get("version", version))
            enabled = not enabled
        note = (
            "真实二进制 "
            + binary_path.name
            + "，隔离端口 127.0.0.1:"
            + str(llm_port)
            + "，管理监听回环 "
            + admin_addr
            + "，每次保存都走 --validate-only + 原子写 + 读回确认；最近一次校验备注："
            + (validation_note or "（空）")
        )
        if any(status != 200 for status in statuses):
            note += "；非 200：" + ",".join(str(status) for status in statuses)
        return Row(
            key=key,
            label=label,
            unit="ms",
            target=TARGET_SAVE_MS,
            group="save",
            values=values,
            note=note,
            authoritative=True,
        )
    finally:
        if process is not None and process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
        log.close()
        for name, value in previous.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value
        reset_settings_cache()
        reset_deployment_cache()


def _wait_port(port: int, process: subprocess.Popen[bytes], timeout_s: float = 30.0) -> None:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if process.poll() is not None:
            break
        with socket.socket() as probe:
            probe.settimeout(0.2)
            if probe.connect_ex(("127.0.0.1", port)) == 0:
                return
        time.sleep(0.05)
    raise SystemExit(
        "真实网关没有监听 127.0.0.1:" + str(port) + "（exit=" + str(process.poll()) + "）"
    )


def _measure_delete(
    platform: dict[str, Any],
    app: Any,
    args: argparse.Namespace,
    factory: Any,
    legacy_id: str,
) -> Row:
    """删一个挂着约 10 万事件的模型：量请求到返回（单次，删完就没了）。

    先重新登录一次：W10 票 34 是「一个账号只有一个活会话」，前面的浏览器量法会用
    同一个账号登录，把这里的会话挤掉（--browser on 时实测过 401）。
    """
    from l03_adapters.fake import FakeAdapter  # noqa: PLC0415
    from l06_api.adapter_factory import get_adapter  # noqa: PLC0415

    app.dependency_overrides[get_adapter] = lambda: FakeAdapter()
    login_client = platform["TestClient"](app)
    token = _login(login_client, args, _cookie_name(platform))
    client = _client(platform, app, token)
    before = _event_count(factory, legacy_id)
    started = time.perf_counter()
    response = client.delete("/api/v1/upstream-models/" + legacy_id)
    elapsed = (time.perf_counter() - started) * 1000
    after = _event_count(factory, legacy_id)
    # ADR-033 修订：请求只删配置行并把待清范围记进 jobs.state_json；事件、附件
    # 与同链尝试由后台任务分批删。这里再跑一遍清理（默认一批 5000），把后台
    # 那半的耗时写进备注，方便对照本机实测（级联曾是 10.7 s）。
    cleaned_events = 0
    cleaned_attempts = 0
    cleanup_ms = 0.0
    remaining = after
    if response.status_code in (204, 200):
        from l05_service import usage_cleanup  # noqa: PLC0415

        cleanup_started = time.perf_counter()
        totals = usage_cleanup.cleanup_pending(factory)
        cleanup_ms = (time.perf_counter() - cleanup_started) * 1000
        cleaned_events = int(totals.get("events", 0))
        cleaned_attempts = int(totals.get("attempts", 0))
        remaining = _event_count(factory, legacy_id)
    note = (
        "请求只删配置行并排队（事件 "
        + str(before)
        + " → "
        + str(after)
        + " 条仍在）；后台清理一遍："
        + str(cleaned_events)
        + " 条事件 / "
        + str(cleaned_attempts)
        + " 条尝试，耗时 "
        + f"{cleanup_ms:.0f}"
        + " ms，剩 "
        + str(remaining)
        + " 条"
    )
    if response.status_code not in (204, 200):
        note += "；非 204：" + str(response.status_code) + " " + response.text[:200]
    return Row(
        key="delete_model",
        label="删除挂 10 万事件的上游模型",
        unit="ms",
        target=TARGET_DELETE_MS,
        group="delete",
        values=[elapsed],
        note=note,
    )


# ---------------------------------------------------------------------------
# 输出与判定
# ---------------------------------------------------------------------------


def _evaluate(rows: list[Row], factor: float) -> list[str]:
    """按目标判定；保存到生效只看权威那一行（真实网关优先）。"""
    failures: list[str] = []
    authoritative = [row for row in rows if row.group == "save" and row.authoritative]
    authoritative_keys = {row.key for row in authoritative} if authoritative else set()
    for row in rows:
        if row.skipped or row.target is None or row.median is None:
            continue
        if row.group == "save" and authoritative_keys and row.key not in authoritative_keys:
            continue
        if row.median > row.target * factor:
            failures.append(
                row.label
                + "：实测 "
                + f"{row.median:.1f}"
                + row.unit
                + "，目标 "
                + f"{row.target:g}"
                + row.unit
                + "，超出 "
                + f"{row.median - row.target:.1f}"
                + row.unit
                + f"（阈值系数 {factor:g}）"
            )
    return failures


def _print_table(rows: list[Row], factor: float) -> None:
    print()
    print(f"{'项目':<38}{'实测':>14}{'目标':>12}  {'结果':<6}备注")
    print("-" * 118)
    for row in rows:
        target = "-" if row.target is None else f"{row.target:g} {row.unit}"
        if row.skipped:
            verdict = "跳过"
        elif row.median is None:
            verdict = "-"
        else:
            verdict = "通过" if row.median <= float(row.target or 0) * factor else "超标"
        print(f"{row.label:<38}{row.display():>14}{target:>12}  {verdict:<6}{row.note}")
    print("-" * 118)


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="perf_baseline.py",
        description="W6 性能基准：五个数各量十次取中位数（票 70 工作包 B）",
    )
    parser.add_argument(
        "--database-url",
        default="",
        help="基准库（工作包 A 造的临时库）；不给就现造一个临时库，量完删",
    )
    parser.add_argument(
        "--runs", type=int, default=10, help="每项次数（默认 10；保存到生效的真实网关固定 3）"
    )
    parser.add_argument("--report-only", action="store_true", help="超标也返回 0，只打印")
    parser.add_argument("--json", dest="json_path", default="", help="把结果另写一份 JSON")
    parser.add_argument(
        "--real-gateway",
        choices=("auto", "on", "off"),
        default="auto",
        help="真实网关量法：auto=有 AG_BINARY 就量（默认）；on=没有就失败；off=跳过",
    )
    parser.add_argument(
        "--browser",
        choices=("auto", "on", "off"),
        default="auto",
        help="首页可操作量法：auto=有浏览器就量（默认）；on=量不了就失败；off=跳过",
    )
    parser.add_argument(
        "--bundle-dir",
        default=str(REPO_ROOT / "web" / "dist"),
        help="前端构建产物目录（默认 web/dist）",
    )
    parser.add_argument(
        "--target-factor",
        type=float,
        default=1.0,
        help="阈值系数（默认 1.0；CI 的 runner 更慢，单独配并写依据）",
    )
    parser.add_argument("--admin-user", default=DEFAULT_ADMIN_USER)
    parser.add_argument("--admin-password", default=DEFAULT_ADMIN_PASSWORD)
    parser.add_argument("--keep-database", action="store_true", help="保留临时库与临时目录")
    args = parser.parse_args(argv)
    if args.runs < 1:
        parser.error("--runs 至少 1")
    if args.target_factor <= 0:
        parser.error("--target-factor 必须大于 0")
    return args


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)
    args.bundle_dir = str(Path(args.bundle_dir).resolve())
    work = Path(tempfile.mkdtemp(prefix="slipstream-perf-"))
    database_url, database_path, source = _prepare_database(args, work)
    print(
        "[perf] 基准库："
        + str(database_path)
        + "（"
        + source
        + "，"
        + f"{database_path.stat().st_size / 1024 / 1024:.0f} MB)"
    )
    _configure_environment(database_url, work, args)
    platform = _import_platform()
    from l04_repo.base import make_engine, make_sessionmaker  # noqa: PLC0415
    from server import create_app  # noqa: PLC0415

    engine = make_engine(database_url)
    factory = make_sessionmaker(engine)
    app = create_app(session_factory=factory, init_tables=False, jobs=False)
    login_client = platform["TestClient"](app)
    token = _login(login_client, args, _cookie_name(platform))
    rows: list[Row] = []
    try:
        rows.extend(_measure_lists(platform, app, token, args.runs))
        rows.append(_measure_dashboard(platform, app, token, args.runs))
        rows.append(
            _measure_save(
                platform,
                app,
                token,
                factory,
                args.runs,
                unit="fake",
                label="保存到生效 · 假适配器（日常）",
                key="save_fake",
                note="假适配器：渲染 + 写入 + 确认，不含基座网关",
                authoritative=False,
            )
        )
        rows.append(_measure_bundle(args))
        if args.browser == "off":
            rows.append(
                Row(
                    key="home",
                    label="首页可操作（导航到可点击）",
                    unit="ms",
                    target=TARGET_HOME_MS,
                    group="home",
                    skipped="--browser off",
                )
            )
        else:
            try:
                rows.append(_measure_home(args, work, database_url))
            except SystemExit:
                if args.browser == "on":
                    raise
                rows.append(
                    Row(
                        key="home",
                        label="首页可操作（导航到可点击）",
                        unit="ms",
                        target=TARGET_HOME_MS,
                        group="home",
                        skipped="浏览器测量失败（--browser auto 下不致命）",
                    )
                )
        if args.real_gateway != "off":
            real = _measure_real_gateway(platform, args, work, database_url, 3)
            if real.skipped and args.real_gateway == "on":
                raise SystemExit("真实网关量法失败：" + real.skipped)
            rows.append(real)
        rows.append(_measure_delete(platform, app, args, factory, _legacy_model_id(factory)))
    finally:
        engine.dispose()
        if args.keep_database:
            print("[perf] 保留临时目录：" + str(work))
        else:
            shutil.rmtree(work, ignore_errors=True)
    failures = _evaluate(rows, args.target_factor)
    _print_table(rows, args.target_factor)
    # 看板预算取自包体检查的报告（唯一默认值在 bundle-budget.mjs）；跳过的行没有它。
    bundle_target = next((row.target for row in rows if row.key == "bundle"), None)
    bundle_text = (
        f"{bundle_target:g} KB（随包体检查预算）" if bundle_target is not None else "按包体检查预算"
    )
    print(
        f"目标：列表翻页 {TARGET_LIST_MS} ms、数据看板 {TARGET_DASHBOARD_MS} ms、"
        f"保存到生效 {TARGET_SAVE_MS} ms、首页可操作 {TARGET_HOME_MS} ms、"
        f"看板一页 {bundle_text}、删模型 {TARGET_DELETE_MS} ms；"
        f"阈值系数 {args.target_factor:g}"
    )
    for row in rows:
        if row.skipped:
            print("[perf] 跳过 " + row.label + "：" + row.skipped)
    for failure in failures:
        print("[perf] 超标 " + failure)
    if not failures:
        print("[perf] 全部达标")
    if args.json_path:
        payload = {
            "generated_at": ISO(),
            "database": {
                "path": str(database_path),
                "source": source,
                "bytes": database_path.stat().st_size if database_path.exists() else 0,
            },
            "runs": args.runs,
            "target_factor": args.target_factor,
            "targets": {
                "list_ms": TARGET_LIST_MS,
                "dashboard_ms": TARGET_DASHBOARD_MS,
                "save_ms": TARGET_SAVE_MS,
                "home_ms": TARGET_HOME_MS,
                "bundle_kb": bundle_target,
                "delete_ms": TARGET_DELETE_MS,
            },
            "items": [row.as_dict(args.target_factor) for row in rows],
            "failures": failures,
            "ok": not failures,
        }
        Path(args.json_path).write_text(
            json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    if failures and not args.report_only:
        return 1
    return 0


def _latest_validation_note(factory: Any) -> str:
    """最近一版配置的校验备注：能证明 --validate-only 真的跑了，而不是被跳过。"""
    from sqlalchemy import select  # noqa: PLC0415

    from l04_repo.orm import ConfigRevisionORM  # noqa: PLC0415

    with factory() as session:
        row = session.scalars(
            select(ConfigRevisionORM).order_by(ConfigRevisionORM.created_at_ms.desc()).limit(1)
        ).first()
    return str(row.validation_note) if row is not None else ""


def _event_count(factory: Any, upstream_model_id: str) -> int:
    from sqlalchemy import func, select  # noqa: PLC0415

    from l04_repo.orm import GatewayUsageEventORM  # noqa: PLC0415

    with factory() as session:
        return int(
            session.scalar(
                select(func.count())
                .select_from(GatewayUsageEventORM)
                .where(GatewayUsageEventORM.upstream_model_id == upstream_model_id)
            )
            or 0
        )


def _legacy_model_id(factory: Any) -> str:
    from sqlalchemy import select  # noqa: PLC0415

    from l04_repo.orm import UpstreamModelORM  # noqa: PLC0415

    with factory() as session:
        row = session.scalars(
            select(UpstreamModelORM).where(UpstreamModelORM.name == LEGACY_MODEL_NAME)
        ).first()
        if row is None:
            raise SystemExit("基准库里没有 " + LEGACY_MODEL_NAME + "（不是工作包 A 造的库？）")
        return str(row.id)


if __name__ == "__main__":
    raise SystemExit(main())
