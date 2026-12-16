"""Ticket 15 / W10 baseline: the demo seed models ONE upstream channel with several keys.

ADR-026 multi-key: an upstream owns N equal-peer credentials (now a JSON column
on the upstream row) and the renderer expands every row into its own AG provider
("{upstream_id}#{seq}"). The seed used to fake multi-key by creating three
same-base_url upstreams instead, which also made the billing attribution
degenerate (every same-named model row landed on the first upstream). These
tests pin the new demo shape and the ledger it produces.
"""

from __future__ import annotations

import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

from dialect import sqlite_only

API_ROOT = Path(__file__).resolve().parents[2]
ZAI_BASE_URL = "https://open.bigmodel.cn/api/paas/v4"

#: The subject of this module is the seeded SQLite *file* (raw sqlite3 reads).
pytestmark = sqlite_only("seed 出来的 SQLite 库文件与 sqlite3 原始读取")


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


def _run(args: list[str], env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, *args],
        cwd=API_ROOT,
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=300,
        check=False,
    )


def _query(db_path: Path, sql: str) -> list[tuple]:
    connection = sqlite3.connect(db_path)
    try:
        return list(connection.execute(sql).fetchall())
    finally:
        connection.close()


def _seed(db_path: Path) -> tuple[dict[str, str], subprocess.CompletedProcess[str]]:
    env = _env(db_path)
    seeded = _run(["scripts/seed_demo.py"], env)
    assert seeded.returncode == 0, seeded.stderr[-2000:]
    return env, seeded


@pytest.fixture(scope="module")
def seeded_demo(tmp_path_factory) -> tuple[Path, dict[str, str], subprocess.CompletedProcess[str]]:
    """One real seed run shared by the read-only tests in this module."""
    db_path = tmp_path_factory.mktemp("seed-multikey") / "demo.db"
    env, seeded = _seed(db_path)
    return db_path, env, seeded


def _keys(row: tuple) -> list[dict]:
    return json.loads(row[0] or "[]")


def test_seed_is_one_zai_channel_with_three_equal_keys(seeded_demo) -> None:
    db_path, _env_value, seeded = seeded_demo
    channels = _query(db_path, "SELECT id, name, base_url, keys_json FROM upstreams ORDER BY name")
    assert [row[1] for row in channels] == [
        "127-0-0-1-8000",
        "127-0-0-1-8001",
        "api-nebula-example",
        "open-bigmodel-cn",
    ]
    # ADR-030: each channel is exactly one upstream; its keys never fork into channels.
    assert len({row[2] for row in channels}) == 4

    zai_id = next(row[0] for row in channels if row[2] == ZAI_BASE_URL)
    per_channel = {row[0]: len(_keys((row[3],))) for row in channels}
    zai_row = next(row for row in channels if row[0] == zai_id)
    zai_suffixes = [key["key_suffix"] for key in _keys(zai_row[3:])]
    assert len(zai_suffixes) == 3, "one zai channel must own three equal keys"
    assert len(set(zai_suffixes)) == 3 and all(zai_suffixes)
    # 3 + 1 + 1 + 1 keys: every channel stays usable, one channel is multi-key.
    assert per_channel[zai_id] == 3
    assert sum(per_channel.values()) == 6

    counts = {
        table: _query(db_path, f"SELECT COUNT(*) FROM {table}")[0][0]
        for table in (
            "upstreams",
            "upstream_models",
            "public_models",
            "model_targets",
        )
    }
    assert counts == {
        "upstreams": 4,
        "upstream_models": 16,
        "public_models": 24,
        "model_targets": 32,
    }
    # The operator-facing summary line must quote the same numbers as the DB.
    assert "上游 4" in seeded.stdout
    assert "上游模型 16" in seeded.stdout
    assert "目标 32" in seeded.stdout


def test_seeded_usage_rows_carry_requested_model(seeded_demo) -> None:
    """E17 visual QA: requested_model is the client-facing model, not a blank."""
    db_path, _env_value, _seeded = seeded_demo
    rows = _query(db_path, "SELECT requested_model, public_model FROM gateway_usage_events")
    assert rows
    assert all(requested and requested == public for requested, public in rows)


def test_seeded_ledger_attributes_every_event_to_its_own_channel(seeded_demo) -> None:
    db_path, _env_value, _seeded = seeded_demo
    events = _query(
        db_path, "SELECT event_id, upstream_name, upstream_model_id FROM gateway_usage_events"
    )
    assert events
    assert all(name for _event_id, name, _model_id in events)

    attributed = _query(
        db_path,
        """
        SELECT e.upstream_name, e.upstream_model_id, um.upstream_id, u.name
        FROM gateway_usage_events e
        JOIN upstream_models um ON um.id = e.upstream_model_id
        JOIN upstreams u ON u.id = um.upstream_id
        """,
    )
    assert len(attributed) == len(events)
    for upstream_name, model_row_id, upstream_id, joined_name in attributed:
        assert model_row_id is not None, upstream_name
        assert upstream_id is not None
        assert joined_name == upstream_name, (upstream_name, joined_name)

    # Both local instances expose llama-3.3-70b: their traffic must keep its own
    # model rows instead of collapsing onto the first same-named upstream.
    dual = _query(
        db_path,
        """
        SELECT DISTINCT um.upstream_id
        FROM gateway_usage_events e
        JOIN upstream_models um ON um.id = e.upstream_model_id
        WHERE e.upstream_model = 'llama-3.3-70b'
        """,
    )
    assert len(dual) == 2, dual


def test_seeded_logs_include_real_failover_route_chains(seeded_demo) -> None:
    """W7-D6: the default mock DB must show the fork icon without a manual fixture."""
    db_path, _env_value, _seeded = seeded_demo
    attempts = _query(
        db_path,
        "SELECT correlation_key, attempt_no, upstream_ref, model, status_code,"
        " outcome, duration_ms FROM request_attempts"
        " ORDER BY correlation_key, attempt_no",
    )
    assert len(attempts) == 4
    chains = {}
    for key, attempt_no, upstream_ref, model, status_code, outcome, duration in attempts:
        chains.setdefault(key, []).append(
            (attempt_no, upstream_ref, model, status_code, outcome, duration)
        )
    assert sorted(chains) == ["seed_trace_1", "seed_trace_2"]
    for chain in chains.values():
        assert [row[0] for row in chain] == [1, 2]
        first, second = chain
        assert first[3] == 500 and first[4] == "error", first
        assert second[3] == 200 and second[4] == "ok", second
        assert first[2] != second[2], "the demo chain must switch model"
        assert first[5] > 0 and second[5] > 0
        assert "#" in first[1] and "#" in second[1], (first, second)
        assert not first[1].startswith("ups"), "attempt refs must be readable upstream names"

    events = _query(
        db_path,
        "SELECT event_id, correlation_key, upstream_name, upstream_model FROM gateway_usage_events"
        " WHERE correlation_key != '' ORDER BY correlation_key",
    )
    assert len(events) == 2
    for event_id, key, upstream_name, upstream_model in events:
        chain = chains[key]
        assert event_id.startswith("seed_evt_")
        assert "#" not in upstream_name
        assert chain[1][1] == f"{upstream_name}#1"
        assert upstream_model == chain[1][2]
