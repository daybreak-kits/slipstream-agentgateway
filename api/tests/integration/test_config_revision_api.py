"""票57：配置版本的触发原因与「是否保留完整内容」在列表接口可见。

自动触发的记录（保存、任务、余额越过停用线）trigger=auto，界面显示「自动调整」；
超出保留上限的旧版本只留摘要，has_full_content=false，不能回滚、不能对比。
"""

from __future__ import annotations

from sqlalchemy import select
from tests.conftest import seed_channel

from l04_repo.orm import ConfigRevisionORM


def _seed(factory) -> None:
    with factory() as session:
        session.add_all(
            [
                ConfigRevisionORM(
                    id="rev_manual",
                    artifact="a: 1\n",
                    artifact_hash="hash_manual",
                    adapter_id="stub",
                    operator="alice",
                    reason="manual",
                    trigger="manual",
                    status="superseded",
                    created_at_ms=1,
                ),
                ConfigRevisionORM(
                    id="rev_auto",
                    artifact="a: 2\n",
                    artifact_hash="hash_auto",
                    adapter_id="stub",
                    operator="alice",
                    reason="topup",
                    trigger="auto",
                    status="superseded",
                    created_at_ms=2,
                ),
                ConfigRevisionORM(
                    id="rev_summary",
                    artifact="",
                    artifact_hash="hash_summary",
                    adapter_id="stub",
                    operator="alice",
                    reason="old",
                    trigger="manual",
                    status="superseded",
                    created_at_ms=3,
                ),
                ConfigRevisionORM(
                    id="rev_rollback",
                    artifact="a: 1\n",
                    artifact_hash="hash_rollback",
                    adapter_id="stub",
                    operator="bob",
                    reason="rollback to rev_manual",
                    trigger="rollback",
                    status="active",
                    previous_revision_id="rev_manual",
                    created_at_ms=4,
                ),
            ]
        )
        session.commit()


def test_revision_list_exposes_trigger_and_full_content_flag(
    client, engine_and_sessionmaker
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _seed(factory)

    response = client.get("/api/v1/config/revisions")
    assert response.status_code == 200, response.text
    rows = {row["id"]: row for row in response.json()["items"]}
    assert rows["rev_manual"]["trigger"] == "manual"
    assert rows["rev_auto"]["trigger"] == "auto"
    assert rows["rev_rollback"]["trigger"] == "rollback"
    assert rows["rev_manual"]["has_full_content"] is True
    assert rows["rev_auto"]["has_full_content"] is True
    assert rows["rev_summary"]["has_full_content"] is False


def test_revision_list_filters_by_trigger(client, engine_and_sessionmaker) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _seed(factory)

    response = client.get("/api/v1/config/revisions", params={"trigger": "auto"})
    assert response.status_code == 200, response.text
    body = response.json()
    assert [row["id"] for row in body["items"]] == ["rev_auto"]
    assert body["total"] == 1

    none = client.get("/api/v1/config/revisions", params={"trigger": "rollback"}).json()
    assert [row["id"] for row in none["items"]] == ["rev_rollback"]


def test_openapi_publishes_the_trigger_enum(client) -> None:
    schemas = client.app.openapi()["components"]["schemas"]
    revision = schemas["ConfigRevisionOut"]["properties"]
    assert revision["trigger"]["$ref"].endswith("/TriggerKind")
    assert schemas["TriggerKind"]["enum"] == ["manual", "auto", "rollback"]
    assert revision["has_full_content"]["type"] == "boolean"


def test_revision_history_marks_cleared_artifacts_without_content(
    engine_and_sessionmaker,
) -> None:
    """摘要行在库里只剩哈希；接口不返回配置内容（本来也不返回）。"""
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _seed(factory)
    with factory() as session:
        row = session.get(ConfigRevisionORM, "rev_summary")
        assert row is not None
        assert row.artifact == ""
        assert row.has_full_content is False
        loaded = session.scalars(
            select(ConfigRevisionORM).where(ConfigRevisionORM.id == "rev_manual")
        ).one()
        assert loaded.has_full_content is True
