"""Ticket 70 / W6-A: 基准造数脚本只往空临时库写，灌完自报耗时与体积。

票面三条硬要求在这里钉住：
1. 目标库地址必须显式给（不给报错退出）；
2. 指向默认 .data_store 或任何已有表/已有内容的库一律拒绝（退出码非 0）；
3. 空库先跑迁移到最新再灌数，回执里有耗时、体积、行数。

断言全部走原库文件的 sqlite3 原始读取，不经过应用层——造数脚本写出来的就是库里的
事实，回执里的数字也必须对得上。
"""

from __future__ import annotations

import json
import os
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

from dialect import sqlite_only

API_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = API_ROOT / "scripts" / "seed_baseline.py"

pytestmark = sqlite_only("基准造数脚本在 SQLite 临时库上运行")

#: 小规模跑法：只验形状与不变量，耗时保持在一两秒内。
TINY = ["--usage-events", "240", "--attempt-chains", "60", "--ledger-entries", "120"]


def _env(tmp_path: Path) -> dict[str, str]:
    return {
        **os.environ,
        "PYTHONPATH": str(API_ROOT / "src"),
        "SLIPSTREAM_SECRET_KEY": "baseline-secret",
        "SLIPSTREAM_STATE_DIR": str(tmp_path / "state"),
        "PYTHONUTF8": "1",
    }


def _run(
    args: list[str], tmp_path: Path, *, cwd: Path = API_ROOT, timeout: int = 600
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        cwd=cwd,
        env=_env(tmp_path),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=timeout,
        check=False,
    )


def _url(db_path: Path) -> str:
    return "sqlite:///" + db_path.as_posix()


def _query(db_path: Path, sql: str, params: tuple = ()) -> list[tuple]:
    connection = sqlite3.connect(db_path)
    try:
        return list(connection.execute(sql, params).fetchall())
    finally:
        connection.close()


def test_seed_without_database_url_exits_two(tmp_path: Path) -> None:
    result = _run([], tmp_path)
    assert result.returncode == 2, result.stderr
    assert "--database-url" in result.stderr


def test_seed_refuses_the_default_data_store(tmp_path: Path) -> None:
    """默认 .data_store 是用户实例数据（红线 1），造数脚本碰都不该碰。

    The relative URL is resolved from tmp_path, so the assertion looks at a
    throw-away location: the user's api/.data_store exists in the main workspace,
    and the test must neither read nor write it.
    """
    result = _run(
        ["--database-url", "sqlite:///./.data_store/slipstream.db", *TINY],
        tmp_path,
        cwd=tmp_path,
    )
    assert result.returncode != 0
    assert "临时库" in result.stderr
    assert ".data_store" in result.stderr
    assert not (tmp_path / ".data_store" / "slipstream.db").exists()


def test_seed_refuses_a_database_that_already_has_tables(tmp_path: Path) -> None:
    db_path = tmp_path / "existing.db"
    connection = sqlite3.connect(db_path)
    try:
        connection.execute("CREATE TABLE planted (id INTEGER PRIMARY KEY)")
        connection.commit()
    finally:
        connection.close()

    result = _run(["--database-url", _url(db_path), *TINY], tmp_path)
    assert result.returncode != 0
    assert "已有表" in result.stderr
    assert _query(db_path, "SELECT name FROM sqlite_master WHERE type='table'") == [("planted",)]


def test_seed_refuses_an_existing_file_with_content(tmp_path: Path) -> None:
    db_path = tmp_path / "already-there.db"
    db_path.write_bytes(b"x" * 32)
    result = _run(["--database-url", _url(db_path), *TINY], tmp_path)
    assert result.returncode != 0
    assert "已存在" in result.stderr


def test_seed_writes_the_baseline_shape_and_reports_the_receipt(tmp_path: Path) -> None:
    db_path = tmp_path / "baseline.db"
    result = _run(["--database-url", _url(db_path), *TINY], tmp_path)
    assert result.returncode == 0, result.stderr

    from l04_repo.base import head_revision

    assert _query(db_path, "SELECT version_num FROM alembic_version") == [(head_revision(),)]

    # 配置面：3 个上游、300 个上游模型、50 个用户、几十个公开模型、一批规则。
    assert _query(db_path, "SELECT COUNT(*) FROM upstreams") == [(3,)]
    assert _query(db_path, "SELECT COUNT(*) FROM upstream_models") == [(300,)]
    assert _query(db_path, "SELECT COUNT(*) FROM users") == [(50,)]
    assert 20 <= _query(db_path, "SELECT COUNT(*) FROM public_models")[0][0] <= 60
    assert _query(db_path, "SELECT COUNT(*) FROM availability_rules")[0][0] >= 10

    # 每个上游若干把密钥；每个用户 1..3 把连接密钥。
    assert _query(db_path, "SELECT MIN(json_array_length(keys_json)) FROM upstreams")[0][0] >= 1
    per_user = _query(
        db_path, "SELECT MIN(c), MAX(c) FROM (SELECT COUNT(*) AS c FROM api_keys GROUP BY user_id)"
    )
    assert per_user == [(1, 3)]
    assert _query(db_path, "SELECT COUNT(DISTINCT user_id) FROM api_keys") == [(50,)]

    # 用量事件：条数、30 天窗口、成本组/收费组、少量待补价、部分带原始附件。
    assert _query(db_path, "SELECT COUNT(*) FROM gateway_usage_events") == [(240,)]
    oldest, newest = _query(
        db_path, "SELECT MIN(started_at_ms), MAX(started_at_ms) FROM gateway_usage_events"
    )[0]
    now_ms = int(time.time() * 1000)
    assert oldest >= now_ms - 31 * 86_400_000
    assert newest <= now_ms
    unpriced = _query(
        db_path, "SELECT COUNT(*) FROM gateway_usage_events WHERE cost_status='unpriced'"
    )[0][0]
    assert 1 <= unpriced <= 24  # 少量：不超过 10%
    assert _query(
        db_path,
        "SELECT COUNT(*) FROM gateway_usage_events"
        " WHERE cost_status='unpriced' AND cost_amount_micro IS NOT NULL",
    ) == [(0,)]
    charged = _query(
        db_path,
        "SELECT COUNT(*) FROM gateway_usage_events"
        " WHERE charge_status='ok' AND charge_amount_micro > 0"
        " AND charge_user_id IS NOT NULL",
    )[0][0]
    assert charged > 0
    assert _query(db_path, "SELECT COUNT(*) FROM usage_event_payloads")[0][0] >= 1

    # 尝试链：条数就是 correlation_key 的去重数，且关联到事件上。
    chains = _query(db_path, "SELECT COUNT(DISTINCT correlation_key) FROM request_attempts")[0][0]
    assert chains == 60
    assert _query(db_path, "SELECT COUNT(*) FROM request_attempts")[0][0] >= 60
    linked = _query(
        db_path,
        "SELECT COUNT(*) FROM gateway_usage_events"
        " WHERE correlation_key IN (SELECT correlation_key FROM request_attempts)",
    )[0][0]
    assert linked == 60

    # 余额流水：条数、每个用户合计等于余额、最后一条的余额快照等于余额。
    assert _query(db_path, "SELECT COUNT(*) FROM ledger_entries") == [(120,)]
    mismatched = _query(
        db_path,
        """
        SELECT u.id FROM users u
        LEFT JOIN ledger_entries l ON l.user_id = u.id
        GROUP BY u.id
        HAVING COALESCE(SUM(l.delta_micro), 0) != u.balance_micro
        """,
    )
    assert mismatched == []
    latest = _query(
        db_path,
        """
        SELECT COUNT(*) FROM (
          SELECT u.id, u.balance_micro,
                 (SELECT l.balance_after_micro FROM ledger_entries l
                   WHERE l.user_id = u.id
                   ORDER BY l.created_at_ms DESC, l.id DESC LIMIT 1) AS last_after
          FROM users u
        ) WHERE last_after != balance_micro
        """,
    )
    assert latest == [(0,)]
    assert _query(db_path, "SELECT COUNT(*) FROM ledger_entries WHERE balance_after_micro < 0") == [
        (0,)
    ]

    # 删除测量的靶子：一个没被公开模型引用的上游模型，挂着约一成的事件。
    legacy = _query(db_path, "SELECT id FROM upstream_models WHERE name LIKE 'legacy-%'")
    assert len(legacy) == 1
    legacy_id = legacy[0][0]
    assert _query(
        db_path, "SELECT COUNT(*) FROM model_targets WHERE upstream_model_id = ?", (legacy_id,)
    ) == [(0,)]
    legacy_events = _query(
        db_path,
        "SELECT COUNT(*) FROM gateway_usage_events WHERE upstream_model_id = ?",
        (legacy_id,),
    )[0][0]
    # 一成左右挂在历史模型上（240 条时约 24 条），随机分布下留出合理区间。
    assert 12 <= legacy_events <= 48

    # 回执：耗时、体积、行数都在标准输出里。
    assert "耗时" in result.stdout and "库体积" in result.stdout
    assert "用量事件" in result.stdout
    assert db_path.stat().st_size > 0


def test_seed_json_receipt_matches_the_database(tmp_path: Path) -> None:
    db_path = tmp_path / "baseline-json.db"
    receipt_path = tmp_path / "receipt.json"
    result = _run(["--database-url", _url(db_path), *TINY, "--json", str(receipt_path)], tmp_path)
    assert result.returncode == 0, result.stderr
    receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    assert receipt["database"]["target"] == _url(db_path)
    assert receipt["elapsed_seconds"] > 0
    assert receipt["database"]["bytes"] == db_path.stat().st_size
    rows = receipt["rows"]
    assert rows["gateway_usage_events"] == 240
    assert rows["request_attempts"] >= 60
    assert rows["ledger_entries"] == 120
    assert rows["users"] == 50
