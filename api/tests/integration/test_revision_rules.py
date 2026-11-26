"""票57：配置版本只在真正下发给基座网关的内容变了时留档。

上游展示名/别名、上游模型价目与倍率、公开模型备注都不在渲染出的配置里，
改它们保存不产生版本；公开模型名在配置里，改它产生版本。比较之前先按驱动
自己的口径归一化（AG 会把 config.session.key 写回，那一行不是内容）。
"""

from __future__ import annotations

import hashlib
from pathlib import Path

from sqlalchemy import select
from tests.conftest import seed_channel

from l03_adapters.agentgateway.adapter import AgentgatewayAdapter
from l04_repo.orm import (
    ConfigRevisionORM,
    PublicModelORM,
    UpstreamModelORM,
    UpstreamORM,
)
from l05_service.rollout import Rollout, TriggerKind, save_and_apply

SESSION_KEY_ENV = "agentgateway-session:test-secret"


def _adapter(tmp_path: Path) -> AgentgatewayAdapter:
    return AgentgatewayAdapter(str(tmp_path / "ag"), ag_binary="")


def _revisions(factory) -> list[ConfigRevisionORM]:
    with factory() as session:
        return list(
            session.scalars(
                select(ConfigRevisionORM).order_by(
                    ConfigRevisionORM.created_at_ms, ConfigRevisionORM.id
                )
            ).all()
        )


def _replace_session_key(text: str, key: str) -> str:
    lines = text.splitlines()
    for index, line in enumerate(lines):
        if line.strip() != "session:":
            continue
        cursor = index + 1
        while cursor < len(lines) and lines[cursor].startswith((" ", "\t")):
            if lines[cursor].strip().startswith("key:"):
                indent = lines[cursor][: len(lines[cursor]) - len(lines[cursor].lstrip())]
                lines[cursor] = f"{indent}key: {key}"
                return "\n".join(lines) + ("\n" if text.endswith("\n") else "")
            cursor += 1
    raise AssertionError("rendered config has no config.session.key")


def test_two_identical_saves_archive_one_revision(engine_and_sessionmaker, tmp_path) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _adapter(tmp_path)

    with factory() as session:
        first = save_and_apply(session, adapter, "tester", reason="first")
    assert first.changed is True and first.skipped is False
    assert first.revision is not None and first.revision.trigger == "auto"

    with factory() as session:
        second = save_and_apply(session, adapter, "tester", reason="same-content")
    assert second.skipped is True
    assert second.revision is not None and second.revision.id == first.revision.id

    rows = _revisions(factory)
    assert len(rows) == 1
    assert rows[0].status == "active"


def test_display_and_price_changes_do_not_archive(engine_and_sessionmaker, tmp_path) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _adapter(tmp_path)
    with factory() as session:
        first = save_and_apply(session, adapter, "tester", reason="first")
    assert first.revision is not None

    with factory() as session:
        upstream = session.get(UpstreamORM, "ups_test")
        assert upstream is not None
        upstream.alias = "展示名而已"
        upstream.name = "upstream-renamed-display"
        model = session.get(UpstreamModelORM, "umdl_test")
        assert model is not None
        model.cost_input_per_1m_micro = 1_000_000
        model.cost_output_per_1m_micro = 2_000_000
        model.cache_read_per_1m_micro = 10_000
        model.cache_write_per_1m_micro = 20_000
        model.markup_bp = 15_000
        public = session.get(PublicModelORM, "pmdl_test")
        assert public is not None
        public.note = "只是备注"
        outcome = save_and_apply(session, adapter, "tester", reason="display-and-price")

    assert outcome.skipped is True
    assert outcome.revision is not None and outcome.revision.id == first.revision.id
    assert len(_revisions(factory)) == 1
    # The business rows really committed; only the version was skipped.
    with factory() as session:
        assert session.get(UpstreamORM, "ups_test").alias == "展示名而已"
        assert session.get(PublicModelORM, "pmdl_test").note == "只是备注"


def test_public_model_name_change_archives_a_revision(engine_and_sessionmaker, tmp_path) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _adapter(tmp_path)
    with factory() as session:
        first = save_and_apply(session, adapter, "tester", reason="first")
    assert first.revision is not None

    with factory() as session:
        public = session.get(PublicModelORM, "pmdl_test")
        assert public is not None
        public.name = "flagship-renamed"
        outcome = save_and_apply(session, adapter, "tester", reason="public-rename")

    assert outcome.changed is True and outcome.skipped is False
    assert outcome.revision is not None and outcome.revision.id != first.revision.id
    rows = _revisions(factory)
    assert [row.status for row in rows] == ["superseded", "active"]
    assert "flagship-renamed" in rows[-1].artifact


def test_gateway_session_state_is_not_content(engine_and_sessionmaker, tmp_path) -> None:
    """存档里 session key 与这次渲染不同（例如换了 secret）也不算内容变化。"""
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _adapter(tmp_path)
    with factory() as session:
        first = save_and_apply(session, adapter, "tester", reason="first")
    assert first.revision is not None
    old_key = hashlib.sha256(SESSION_KEY_ENV.encode("utf-8")).hexdigest()
    assert old_key in first.revision.artifact

    with factory() as session:
        row = session.get(ConfigRevisionORM, first.revision.id)
        assert row is not None
        row.artifact = _replace_session_key(row.artifact, "0" * 64)
        session.commit()
    with factory() as session:
        second = save_and_apply(session, adapter, "tester", reason="session-rotated")
    assert second.skipped is True
    assert second.revision is not None and second.revision.id == first.revision.id
    assert len(_revisions(factory)) == 1


def test_manual_apply_with_identical_content_reapplies_without_archiving(
    engine_and_sessionmaker, tmp_path
) -> None:
    """手动下发用于失败重试：内容没变也重新下发，但不新增版本。"""
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _adapter(tmp_path)
    with factory() as session:
        first = save_and_apply(session, adapter, "tester", reason="first")
    assert first.revision is not None

    config = tmp_path / "ag" / "config.yaml"
    assert config.exists()
    config.unlink()  # 手动重试要把配置重新写下去

    with factory() as session:
        manual = save_and_apply(
            session, adapter, "tester", reason="manual-retry", trigger=TriggerKind.MANUAL
        )
    assert config.exists(), "manual apply must re-apply even when content is unchanged"
    assert manual.changed is False
    assert manual.skipped is False
    assert manual.revision is not None and manual.revision.id == first.revision.id
    assert len(_revisions(factory)) == 1


def test_legacy_apply_does_not_archive_identical_content(engine_and_sessionmaker, tmp_path) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _adapter(tmp_path)
    with factory() as session:
        first = Rollout(session, adapter).apply("tester", reason="legacy-first")
        session.commit()
    assert first is not None
    with factory() as session:
        again = Rollout(session, adapter).apply("tester", reason="legacy-same")
        session.commit()
    assert again is not None and again.id == first.id
    assert len(_revisions(factory)) == 1


def _set_keep_full(factory, value: int) -> None:
    from l04_repo.repository import get_settings_row

    with factory() as session:
        get_settings_row(session).revision_keep_full = value
        session.commit()


def _rename_public(session, name: str) -> None:
    public = session.get(PublicModelORM, "pmdl_test")
    assert public is not None
    public.name = name


def test_retention_keeps_only_the_newest_n_full_contents(engine_and_sessionmaker, tmp_path) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _adapter(tmp_path)
    _set_keep_full(factory, 3)

    for index in range(5):
        with factory() as session:
            _rename_public(session, f"flagship-{index}")
            outcome = save_and_apply(session, adapter, "tester", reason=f"change-{index}")
        assert outcome.changed is True

    rows = _revisions(factory)
    assert len(rows) == 5
    assert [row.trigger for row in rows] == ["auto"] * 5
    assert [row.has_full_content for row in rows] == [False, False, True, True, True]
    # 摘要保留编号/操作人/时间/原因/结果/内容哈希。
    for row in rows:
        assert row.artifact_hash
        assert row.operator == "tester"
        assert row.reason.startswith("change-")
        assert row.status in {"superseded", "active"}
        assert row.created_at_ms > 0
    assert rows[0].artifact == ""
    assert "flagship-4" in rows[-1].artifact


def test_revision_timestamps_are_strictly_increasing(engine_and_sessionmaker, tmp_path) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _adapter(tmp_path)
    for index in range(4):
        with factory() as session:
            _rename_public(session, f"flagship-ts-{index}")
            save_and_apply(session, adapter, "tester", reason=f"ts-{index}")
    stamps = [row.created_at_ms for row in _revisions(factory)]
    assert stamps == sorted(stamps)
    assert len(set(stamps)) == len(stamps)


def test_setting_the_cap_clears_older_versions_immediately(
    client, engine_and_sessionmaker, tmp_path
) -> None:
    """运营设置页把上限改成 3：保存设置的同一个保存入口就跑清理。"""
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _adapter(tmp_path)
    for index in range(5):
        with factory() as session:
            _rename_public(session, f"flagship-cap-{index}")
            save_and_apply(session, adapter, "tester", reason=f"cap-{index}")
    assert all(row.has_full_content for row in _revisions(factory))

    response = client.put("/api/v1/settings", json={"values": {"revision_keep_full": "3"}})
    assert response.status_code == 200, response.text

    rows = _revisions(factory)
    assert [row.has_full_content for row in rows] == [False, False, True, True, True]
    with factory() as session:
        from l04_repo.repository import get_settings_row

        assert get_settings_row(session).revision_keep_full == 3


def test_rollback_to_a_summary_only_revision_is_rejected(
    client, engine_and_sessionmaker, tmp_path
) -> None:
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    adapter = _adapter(tmp_path)
    _set_keep_full(factory, 3)
    for index in range(5):
        with factory() as session:
            _rename_public(session, f"flagship-sum-{index}")
            save_and_apply(session, adapter, "tester", reason=f"sum-{index}")
    summary = _revisions(factory)[0]
    assert summary.has_full_content is False

    response = client.post(f"/api/v1/config/rollback/{summary.id}")
    assert response.status_code == 422, response.text
    body = response.json()
    assert "摘要" in body["message"]
    assert body["details"].get("revision") == summary.id
