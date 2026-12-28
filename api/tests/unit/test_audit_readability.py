"""票 160：审计列表与策略说明在界面上说人话。

以前列表直接吐英文动作名、实体 ID 与 actor 原值，策略页把 humantime /
unsalted sha256(key) 原样渲染出来。这条用例钉四件事：词表覆盖源码里实际写出的
每个动作（漏一个就退回英文原值），列表接口真的填了显示名，原始值仍然随行返回
（按动作筛选靠它），两条后端说明文案里不再出现实现细节。
"""

from __future__ import annotations

import re
from pathlib import Path

from l05_service.audit import ENTITY_NOUNS, VERBS, action_label

SRC = Path(__file__).resolve().parents[2] / "src"
ACTION_LITERAL = re.compile(r'action="([a-z_]+)"')
CJK_ONLY = re.compile(r"^[\u4e00-\u9fa5]+$")


def _actions_in_source() -> set[str]:
    found: set[str] = set()
    for path in SRC.rglob("*.py"):
        for match in ACTION_LITERAL.finditer(path.read_text(encoding="utf-8")):
            found.add(match.group(1))
    return found


def test_every_action_written_in_source_has_a_chinese_label() -> None:
    written = _actions_in_source()
    assert written, "扫描不到任何 action 字面量——检查本用例的扫描路径"
    missing = [
        f"{entity_type}/{action} → {action_label(entity_type, action)}"
        for entity_type in ENTITY_NOUNS
        for action in sorted(written)
        if not CJK_ONLY.match(action_label(entity_type, action))
    ]
    assert missing == [], f"这些动作没有中文名（界面会露出英文原值）：{missing}"


def test_batch_actions_from_the_payload_have_labels() -> None:
    # 批量启停/删除的动作名来自请求体，不是源码字面量，扫描覆盖不到，单独钉住。
    for action in VERBS:
        for entity_type in ("upstream", "upstream_model", "public_model"):
            label = action_label(entity_type, action)
            assert CJK_ONLY.match(label), f"{entity_type}/{action} → {label}"


def test_unknown_action_falls_back_to_the_raw_value() -> None:
    # 未知动作不许被吞成空串：宁可露原值，也不能让操作人看不到自己做了什么。
    assert action_label("upstream", "some_new_verb") == "some_new_verb"


def test_audit_list_returns_display_names(client, engine_and_sessionmaker):
    from l01_core.timeutil import now_ms
    from l04_repo.orm import ApiKeyORM, AuditLogORM, UpstreamORM, UserORM

    engine, factory = engine_and_sessionmaker
    stamp = now_ms()
    with factory() as session:
        session.add_all(
            [
                UpstreamORM(
                    id="up_x",
                    name="测试上游",
                    base_url="https://up.example",
                    created_at_ms=stamp,
                ),
                UserORM(id="usr_x", name="张三", username="zhangsan", created_at_ms=stamp),
                ApiKeyORM(
                    id="key_x",
                    user_id="usr_x",
                    name="生产密钥",
                    prefix="sk-x",
                    key_hash="hash-x",
                    created_at_ms=stamp,
                ),
                AuditLogORM(
                    id="aud_1",
                    actor="usr_x",
                    action="set_transforms",
                    entity_type="upstream",
                    entity_id="up_x",
                    detail_json="{}",
                    created_at_ms=stamp - 3000,
                ),
                AuditLogORM(
                    id="aud_2",
                    actor="system",
                    action="issue_key",
                    entity_type="api_key",
                    entity_id="key_x",
                    detail_json="{}",
                    created_at_ms=stamp - 2000,
                ),
                AuditLogORM(
                    id="aud_3",
                    actor="usr_x",
                    action="config_rejected",
                    entity_type="config",
                    entity_id="rev1",
                    detail_json="{}",
                    created_at_ms=stamp - 1000,
                ),
            ]
        )
        session.commit()

    items = {row["id"]: row for row in client.get("/api/v1/audit-logs").json()["items"]}

    # 动作：中文名给人看，原值留给筛选与排障。
    assert items["aud_1"]["action_label"] == "更新改写规则"
    assert items["aud_1"]["action"] == "set_transforms"
    # 对象：显示名称而不是 ID；操作者：显示人名而不是 40 位 ID。
    assert items["aud_1"]["target_name"] == "测试上游"
    assert items["aud_1"]["target"] == "up_x"
    assert items["aud_1"]["actor_name"] == "张三"

    assert items["aud_2"]["action_label"] == "签发连接密钥"
    assert items["aud_2"]["target_name"] == "生产密钥"
    # 不是成员 ID 的 actor（如 system）原样回显，不编造名字。
    assert items["aud_2"]["actor_name"] == "system"

    # 没有名称列的实体（配置版本）回退到原 ID：宁可露 ID，也不显示空。
    assert items["aud_3"]["action_label"] == "配置下发被拒"
    assert items["aud_3"]["target_name"] == "rev1"

    # 中文化后按动作筛选仍按原始值匹配。
    only = client.get("/api/v1/audit-logs", params={"action": "set_transforms"}).json()
    assert [row["id"] for row in only["items"]] == ["aud_1"]


def test_policy_notes_explain_in_plain_chinese(client) -> None:
    body = client.get("/api/v1/policies").json()
    timeout_note = body["notes"]["timeout"]
    assert "humantime" not in timeout_note
    assert "60s/500ms" not in timeout_note
    assert "毫秒" in timeout_note or "时长" in timeout_note
    # 系统边界 §2 / §6.2：策略说明不得暴露基座网关配置路径或模型级 wire 字段名。
    injection_note = body["notes"]["prompt_injection"]
    assert "requestTransformation" not in injection_note
    assert "llm.policies" not in injection_note
    assert "/v1/chat/completions" in injection_note

    storage = body["effective"]["key_auth"]["storage"]
    assert "sha256" not in storage
    assert "E11" not in storage
