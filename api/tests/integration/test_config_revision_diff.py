"""票57：配置版本的文字对比（两条版本，或一条版本与当前运行版本）。

只做按行的文字对比：相同/新增/删除，不解释。任一边只剩摘要（内容被保留上限
清理）或当前运行版本取不到时返回 422 并说明原因；版本编号不存在是 404。
"""

from __future__ import annotations

from pathlib import Path

from tests.conftest import seed_channel

from l01_core.settings import get_settings
from l04_repo.orm import ConfigRevisionORM

DIFF_URL = "/api/v1/config/revisions/diff"
A = "llm:\n  port: 3600\nproviders:\n  - name: ups#1\n"
B = "llm:\n  port: 3601\nproviders:\n  - name: ups#1\n"


def _add(
    factory,
    revision_id: str,
    artifact: str,
    *,
    stamp: int,
    status: str = "superseded",
    trigger: str = "manual",
) -> None:
    with factory() as session:
        session.add(
            ConfigRevisionORM(
                id=revision_id,
                artifact=artifact,
                artifact_hash=f"hash-{revision_id}",
                adapter_id="stub",
                operator="alice",
                reason="seed",
                trigger=trigger,
                status=status,
                created_at_ms=stamp,
            )
        )
        session.commit()


def _config_file() -> Path:
    return Path(get_settings().data_plane_config_dir) / "config.yaml"


def test_diff_two_revisions_is_line_by_line(client, engine_and_sessionmaker) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    with factory() as session:
        session.add_all(
            [
                ConfigRevisionORM(
                    id="rev_a",
                    artifact="a: 1\nb: 2\nc: 3\n",
                    artifact_hash="hash_a",
                    adapter_id="stub",
                    operator="alice",
                    reason="seed",
                    trigger="manual",
                    status="superseded",
                    created_at_ms=1,
                ),
                ConfigRevisionORM(
                    id="rev_b",
                    artifact="a: 1\nb: 20\nd: 4\n",
                    artifact_hash="hash_b",
                    adapter_id="stub",
                    operator="bob",
                    reason="seed",
                    trigger="rollback",
                    status="active",
                    created_at_ms=2,
                ),
            ]
        )
        session.commit()

    response = client.get(DIFF_URL, params={"left": "rev_a", "right": "rev_b"})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["left"]["revision_id"] == "rev_a"
    assert body["left"]["current"] is False
    assert body["right"]["revision_id"] == "rev_b"
    assert body["right"]["operator"] == "bob"
    assert body["summary"] == {"same": 1, "added": 2, "removed": 2}
    assert body["lines"] == [
        {"op": "same", "text": "a: 1", "left_line": 1, "right_line": 1},
        {"op": "removed", "text": "b: 2", "left_line": 2, "right_line": None},
        {"op": "removed", "text": "c: 3", "left_line": 3, "right_line": None},
        {"op": "added", "text": "b: 20", "left_line": None, "right_line": 2},
        {"op": "added", "text": "d: 4", "left_line": None, "right_line": 3},
    ]


def test_diff_against_the_current_running_version(client, engine_and_sessionmaker) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _add(factory, "rev_old", A, stamp=1)
    # 当前运行版本取磁盘上的配置文件，并把 AG 写回的 session 状态归一化掉。
    config = _config_file()
    config.parent.mkdir(parents=True, exist_ok=True)
    config.write_text(
        B + "config:\n  session:\n    key: rewritten-by-the-gateway\n", encoding="utf-8"
    )

    response = client.get(DIFF_URL, params={"left": "rev_old", "right": "current"})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["right"]["current"] is True
    assert body["right"]["revision_id"] is None
    assert body["right"]["artifact_hash"]
    ops = [(line["op"], line["text"]) for line in body["lines"]]
    assert ("removed", "  port: 3600") in ops
    assert ("added", "  port: 3601") in ops
    assert not any("session" in text for _, text in ops)
    current_files = [line for line in body["lines"] if line["op"] == "added"]
    assert current_files and all(line["right_line"] is not None for line in current_files)


def test_diff_with_a_summary_only_revision_is_422(client, engine_and_sessionmaker) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _add(factory, "rev_full", A, stamp=1)
    _add(factory, "rev_summary", "", stamp=2)

    response = client.get(DIFF_URL, params={"left": "rev_summary", "right": "rev_full"})
    assert response.status_code == 422, response.text
    body = response.json()
    assert "摘要" in body["message"]
    assert body["details"]["revision"] == "rev_summary"


def test_diff_current_without_a_config_file_is_422(client, engine_and_sessionmaker) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _add(factory, "rev_full", A, stamp=1)
    config = _config_file()
    if config.exists():
        config.unlink()

    response = client.get(DIFF_URL, params={"left": "rev_full", "right": "current"})
    assert response.status_code == 422, response.text
    assert "当前运行版本" in response.json()["message"]


def test_diff_unknown_revision_is_404(client, engine_and_sessionmaker) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    response = client.get(DIFF_URL, params={"left": "rev_missing", "right": "current"})
    assert response.status_code == 404, response.text


def test_openapi_publishes_the_diff_shape(client) -> None:
    schemas = client.app.openapi()["components"]["schemas"]
    assert "ConfigRevisionDiffOut" in schemas
    line = schemas["ConfigDiffLineOut"]["properties"]
    assert set(line) == {"op", "text", "left_line", "right_line"}
    side = schemas["ConfigDiffSideOut"]["properties"]
    assert {"revision_id", "current", "artifact_hash"} <= set(side)
