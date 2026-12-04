"""票 83：上游模型「公开状态」= 有没有一条启用的直连别名（自动公开模型）。

公开状态不是新字段，判定只有一处（l05_service.auto_public）：auto_generated、
名字等于 <上游>/<模型>、且恰好一个成员指向它。这里走真实端点验证闭环：

- 行上给出 direct_public_model_id / public_state，并随隐藏、恢复而变；
- 隐藏复用公开模型批量接口（ids + action），保存即下发（多一条 revision）；
- 下发后渲染出的基座网关配置里不再有直连别名，但引用同一上游模型的手工公开
  模型仍在配置里、成员照旧指向它（自家路由组合仍可调用）；
- 设回公开后直连别名恢复；
- 直连别名被改造成多成员组合时状态是 custom（没有可切换对象），连带开关也不再碰它。
"""

from __future__ import annotations

from sqlalchemy import select
from tests.conftest import seed_channel

from l01_core.timeutil import now_ms
from l04_repo.orm import ConfigRevisionORM, ModelTargetORM
from l05_service.rendering import build_render_plan, model_alias

PARAMETERS = {
    "max_input_tokens": 131072,
    "max_output_tokens": 8192,
    "reasoning_level": "medium",
    "input_types": ["text"],
    "output_types": ["text"],
    "tool_call": True,
    "reasoning": True,
    "attachment": False,
    "structured_output": False,
}


def _create_model(client, upstream_id: str, name: str = "glm-6") -> dict:
    response = client.post(
        "/api/v1/upstream-models",
        json={
            "upstream_id": upstream_id,
            "name": name,
            "model_type": "chat",
            "model_type_source": "manual",
            "parameters": PARAMETERS,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def _row(client, row_id: str) -> dict:
    """GET 单条：与列表走同一投影，顺带锁住单条路由也带派生字段。"""
    response = client.get(f"/api/v1/upstream-models/{row_id}")
    assert response.status_code == 200, response.text
    return response.json()


def _listed(client, row_id: str) -> dict:
    payload = client.get("/api/v1/upstream-models?page_size=200").json()
    return next(item for item in payload["items"] if item["id"] == row_id)


def _public_by_name(client, name: str) -> dict:
    response = client.get(
        "/api/v1/public-models", params={"q": name, "page_size": 25, "with_targets": "true"}
    )
    assert response.status_code == 200, response.text
    for row in response.json()["items"]:
        if row["name"] == name:
            return row
    raise AssertionError(f"没有找到公开模型 {name}: {response.json()['items']}")


def _revision_reasons(factory) -> list[str]:
    with factory() as session:
        rows = list(session.scalars(select(ConfigRevisionORM)).all())
    return [row.reason for row in rows]


def _rendered(factory):
    with factory() as session:
        ir, _keys = build_render_plan(session, revision="rev_t83_public_state")
    return ir


def _hand_route(client, upstream_model_id: str) -> dict:
    response = client.post(
        "/api/v1/public-models",
        json={
            "name": "hand-route",
            "targets": [{"upstream_model_id": upstream_model_id, "priority": 1}],
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def _hand_spec(ir):
    hand = [spec for spec in ir.public_models if spec.name == "hand-route"]
    assert hand, f"手工公开模型不在下发配置里：{[s.name for s in ir.public_models]}"
    return hand[0]


def test_hiding_the_direct_alias_keeps_the_hand_authored_route(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    model = _create_model(client, ids["upstream_id"], name="hidable")

    # 建上游模型时同时生成直连别名：行上是 public，并给出别名 id。
    assert model["public_state"] == "public"
    direct_id = model["direct_public_model_id"]
    assert direct_id
    assert _listed(client, model["id"])["public_state"] == "public"

    _hand_route(client, model["id"])
    direct_name = "upstream-example/hidable"

    ir = _rendered(factory)
    assert direct_name in {spec.name for spec in ir.public_models}
    # 直连别名与手工公开模型都指向同一个上游模型（密钥展开成 #k1）。
    alias = model_alias(model["id"], 1)
    assert alias in {spec.id for spec in ir.models}
    assert {target.upstream_model_id for target in _hand_spec(ir).targets} == {alias}

    # ---- 设为隐藏：复用公开模型批量接口（单条也是 ids=[一条]）----
    revisions_before = len(_revision_reasons(factory))
    hidden = client.patch(
        "/api/v1/public-models/batch", json={"ids": [direct_id], "action": "disable"}
    )
    assert hidden.status_code == 200, hidden.text
    assert hidden.json()["changed"] == [direct_id]
    # 保存即下发：批量接口既有的 rollout 路径多写一条 revision。
    reasons = _revision_reasons(factory)
    assert len(reasons) == revisions_before + 1
    assert "models-batch-disable" in reasons

    row = _row(client, model["id"])
    assert row["public_state"] == "internal"
    assert row["direct_public_model_id"] == direct_id
    # 启用与公开互相独立：模型仍然启用，只是不再对外直连。
    assert row["enabled"] is True
    # 公开模型页对被隐藏的自动行仍显示为已关闭；这不是上游连带关闭。
    direct = _public_by_name(client, direct_name)
    assert direct["enabled"] is False
    assert direct["disabled_by_upstream"] is False

    ir = _rendered(factory)
    assert direct_name not in {spec.name for spec in ir.public_models}
    # 手工公开模型仍在配置里，成员照旧指向同一条上游模型（内部组合仍可调用）。
    assert {target.upstream_model_id for target in _hand_spec(ir).targets} == {alias}
    assert alias in {spec.id for spec in ir.models}

    # ---- 设回公开：直连别名恢复 ----
    shown = client.patch(
        "/api/v1/public-models/batch", json={"ids": [direct_id], "action": "enable"}
    )
    assert shown.status_code == 200, shown.text
    assert shown.json()["changed"] == [direct_id]
    assert _row(client, model["id"])["public_state"] == "public"
    assert _public_by_name(client, direct_name)["enabled"] is True
    assert direct_name in {spec.name for spec in _rendered(factory).public_models}


def test_direct_alias_turned_into_a_combination_is_custom(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    model = _create_model(client, ids["upstream_id"], name="combo")
    other = _create_model(client, ids["upstream_id"], name="combo-other")
    direct_id = model["direct_public_model_id"]
    assert direct_id

    # 把直连别名改成多成员组合：它不再是「单成员恰好指向它」的直连别名。
    with factory() as session:
        session.add(
            ModelTargetORM(
                id="mt_t83_combo",
                public_model_id=direct_id,
                upstream_model_id=other["id"],
                priority=2,
                created_at_ms=now_ms(),
            )
        )
        session.commit()

    row = _row(client, model["id"])
    assert row["public_state"] == "custom"
    assert row["direct_public_model_id"] is None
    # 组合行本身仍是公开模型（公开模型页管理），只是没有可切换的直连对象。
    assert _public_by_name(client, "upstream-example/combo")["enabled"] is True

    # 『只有直连别名跟随上游模型开关』：custom 行不再被连带关闭。
    closed = client.patch(f"/api/v1/upstream-models/{model['id']}", json={"enabled": False})
    assert closed.status_code == 200, closed.text
    assert _public_by_name(client, "upstream-example/combo")["enabled"] is True
    assert _row(client, model["id"])["public_state"] == "custom"
