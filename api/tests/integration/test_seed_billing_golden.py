"""seed 账单黄金（W7 t03 / W10 事件行计费）：同一 mock 数据必须同价。

基线采集于厂商删除前的 seed（seed=42，同一 mock 数据）。W10 把成本/收费从
entry 表并入 gateway_usage_events；缓存价从价目簿并入 upstream_models 行。
token 口径、价格与倍率不变，金额只在 micro 边界取整一次。审计第 2 波 A02
修正缓存双计后再次更新黄金：seed 的 cache_read 词元从「全额 input 再加缓存」
改为「净 input + 各自缓存价」，事件数与状态分布不变。
"""

from __future__ import annotations

import os
import sqlite3
import subprocess
import sys
from pathlib import Path

from dialect import sqlite_only

API_ROOT = Path(__file__).resolve().parents[2]

#: The subject of this module is the seeded SQLite *file* (and its raw SQLite
#: catalogue reads), so it never runs on PostgreSQL.
pytestmark = sqlite_only("seed 出来的 SQLite 库文件与 sqlite_master/PRAGMA 断言")

#: seed=42 实测的账单黄金（单位：micro USD）。input/output/cache 合并成一个
#: 分子，只在 micro 边界 round 一次；folded input 先扣缓存再计输入价。
GOLDEN_COST_TOTAL = 1_255_967
GOLDEN_CHARGE_TOTAL = 1_507_163
GOLDEN_DAILY_AMOUNTS = sorted([116377, 163170, 169718, 182329, 201854, 206370, 216149])
GOLDEN_COST_OK_ROWS = 249
GOLDEN_COST_UNPRICED_ROWS = 3
GOLDEN_CACHE_PRICED_MODELS = 15
GOLDEN_EVENTS = 252


def _env(db_path: Path) -> dict[str, str]:
    return {
        **os.environ,
        "SLIPSTREAM_DATABASE_URL": "sqlite:///" + db_path.as_posix(),
        "SLIPSTREAM_SECRET_KEY": "test-secret",
        "SLIPSTREAM_AG_CONFIG_DIR": str(db_path.parent / "ag-config"),
        "SLIPSTREAM_STATE_DIR": str(db_path.parent / "state"),
        # 子进程输出编码钉成 UTF-8，父进程按同一编码解码（脚本打印中文）。
        "PYTHONIOENCODING": "utf-8",
    }


def _query(db_path: Path, sql: str) -> list[tuple]:
    connection = sqlite3.connect(db_path)
    try:
        return list(connection.execute(sql).fetchall())
    finally:
        connection.close()


def _seed(db_path: Path) -> subprocess.CompletedProcess[str]:
    seeded = subprocess.run(
        [sys.executable, "scripts/seed_demo.py"],
        cwd=API_ROOT,
        env=_env(db_path),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=300,
        check=False,
    )
    assert seeded.returncode == 0, seeded.stderr[-2000:]
    return seeded


def test_seeded_billing_matches_the_pre_vendor_removal_golden(tmp_path: Path) -> None:
    db_path = tmp_path / "golden.db"
    _seed(db_path)

    assert _query(db_path, "SELECT COUNT(*) FROM gateway_usage_events")[0][0] == GOLDEN_EVENTS

    cost_rows = _query(
        db_path, "SELECT cost_status, COUNT(*) FROM gateway_usage_events GROUP BY cost_status"
    )
    assert dict(cost_rows) == {"ok": GOLDEN_COST_OK_ROWS, "unpriced": GOLDEN_COST_UNPRICED_ROWS}

    assert (
        _query(
            db_path,
            "SELECT COALESCE(SUM(cost_amount_micro), 0) FROM gateway_usage_events"
            " WHERE cost_status = 'ok'",
        )[0][0]
        == GOLDEN_COST_TOTAL
    )
    assert (
        _query(
            db_path,
            "SELECT COALESCE(SUM(charge_amount_micro), 0) FROM gateway_usage_events"
            " WHERE charge_status IN ('ok', 'free')",
        )[0][0]
        == GOLDEN_CHARGE_TOTAL
    )

    daily_amounts = _query(
        db_path,
        "SELECT date(started_at_ms / 1000, 'unixepoch'), SUM(cost_amount_micro)"
        " FROM gateway_usage_events WHERE cost_status = 'ok' GROUP BY 1",
    )
    assert sorted(row[1] for row in daily_amounts) == GOLDEN_DAILY_AMOUNTS
    assert sum(row[1] for row in daily_amounts) == GOLDEN_COST_TOTAL


def test_seeded_cache_prices_hang_off_upstream_model_rows(tmp_path: Path) -> None:
    """ADR-030/W10：缓存价挂在 upstream_models 行，库内没有独立价目表。"""
    db_path = tmp_path / "cache-keys.db"
    seeded = _seed(db_path)

    rows = _query(
        db_path,
        "SELECT id, cache_read_per_1m_micro, cache_write_per_1m_micro FROM upstream_models"
        " WHERE cache_read_per_1m_micro IS NOT NULL",
    )
    assert len(rows) == GOLDEN_CACHE_PRICED_MODELS
    assert all(model_id and model_id.startswith("umdl") for model_id, _r, _w in rows)
    assert all(read == 500_000 and write == 500_000 for _id, read, write in rows)

    tables = {
        row[0] for row in _query(db_path, "SELECT name FROM sqlite_master WHERE type='table'")
    }
    assert "upstream_prices" not in tables
    assert "vendors" not in tables

    # seed 摘要行不再出现厂商计数。
    assert "厂商" not in seeded.stdout
