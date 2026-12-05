"""关闭上游模型时，它的直连公开模型一起关闭。

控制台曾经出现过「上游模型已关闭、公开模型仍显示启用」的状态：渲染层只取
enabled 的上游模型，那个公开模型的成员不可路由，于是整条公开模型在下发配置
里被静默丢掉。这条用例锁住连带关系，也锁住两件事：

1. 只有「这个模型的直连名」（auto_generated、<上游>/<模型>、单成员指向它）跟
   随开关；手建公开模型不动。
2. 连带关闭会记 disabled_by_upstream，重新启用上游模型只恢复这一类；操作员
   自己关掉的自动行不会被顺手打开。
"""

from __future__ import annotations

from tests.conftest import seed_channel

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


def _public_by_name(client, name: str) -> dict:
    response = client.get(
        "/api/v1/public-models", params={"q": name, "page_size": 25, "with_targets": "true"}
    )
    assert response.status_code == 200, response.text
    for row in response.json()["items"]:
        if row["name"] == name:
            return row
    raise AssertionError(f"没有找到公开模型 {name}: {response.json()['items']}")


def test_disabling_an_upstream_model_closes_its_direct_public_model(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    model = _create_model(client, ids["upstream_id"])

    direct = _public_by_name(client, "upstream-example/glm-6")
    assert direct["auto_generated"] is True
    assert direct["enabled"] is True
    assert direct["targets"][0]["upstream_model_enabled"] is True

    closed = client.patch(f"/api/v1/upstream-models/{model['id']}", json={"enabled": False})
    assert closed.status_code == 200, closed.text

    direct = _public_by_name(client, "upstream-example/glm-6")
    assert direct["enabled"] is False
    assert direct["disabled_by_upstream"] is True
    assert direct["targets"][0]["upstream_model_enabled"] is False
    # 手建公开模型不受影响。
    assert _public_by_name(client, "flagship")["enabled"] is True


def test_reopening_the_upstream_model_restores_only_the_cascade(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    model = _create_model(client, ids["upstream_id"], name="glm-7")
    direct = _public_by_name(client, "upstream-example/glm-7")

    client.patch(f"/api/v1/upstream-models/{model['id']}", json={"enabled": False})
    assert _public_by_name(client, "upstream-example/glm-7")["enabled"] is False
    client.patch(f"/api/v1/upstream-models/{model['id']}", json={"enabled": True})

    direct = _public_by_name(client, "upstream-example/glm-7")
    assert direct["enabled"] is True
    assert direct["disabled_by_upstream"] is False

    # 操作员手动关掉的自动行：上游模型关→开之后仍然关着。
    manual = client.patch(
        f"/api/v1/public-models/{direct['id']}",
        json={"enabled": False, "version": direct["version"]},
    )
    assert manual.status_code == 200, manual.text
    client.patch(f"/api/v1/upstream-models/{model['id']}", json={"enabled": False})
    client.patch(f"/api/v1/upstream-models/{model['id']}", json={"enabled": True})
    assert _public_by_name(client, "upstream-example/glm-7")["enabled"] is False


def test_batch_disable_also_closes_the_direct_public_model(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    model = _create_model(client, ids["upstream_id"], name="glm-8")

    response = client.patch(
        "/api/v1/upstream-models/batch", json={"ids": [model["id"]], "action": "disable"}
    )
    assert response.status_code == 200, response.text
    assert _public_by_name(client, "upstream-example/glm-8")["enabled"] is False

    response = client.patch(
        "/api/v1/upstream-models/batch", json={"ids": [model["id"]], "action": "enable"}
    )
    assert response.status_code == 200, response.text
    assert _public_by_name(client, "upstream-example/glm-8")["enabled"] is True


def test_full_save_that_leaves_enabled_alone_keeps_the_cascade_marker(
    client, engine_and_sessionmaker
):
    """W11 票 85 ②：整页保存只有 enabled 真脏时才带它。

    前端 patchPayloadOf 以前无条件输出 enabled，改个备注都会把 disabled_by_upstream
    清掉，于是被上游连带关闭的自动公开模型再也恢复不了；后端这边靠「enabled 不在
    请求里就不动连带标记」兜底。
    """
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    model = _create_model(client, ids["upstream_id"], name="glm-9")
    client.patch(f"/api/v1/upstream-models/{model['id']}", json={"enabled": False})
    direct = _public_by_name(client, "upstream-example/glm-9")
    assert direct["enabled"] is False
    assert direct["disabled_by_upstream"] is True

    saved = client.patch(
        f"/api/v1/public-models/{direct['id']}",
        json={"note": "只改备注", "version": direct["version"]},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["enabled"] is False
    assert saved.json()["disabled_by_upstream"] is True
    assert saved.json()["version"] == direct["version"] + 1

    # 上游模型重新启用：连带关闭的这一类照旧恢复。
    client.patch(f"/api/v1/upstream-models/{model['id']}", json={"enabled": True})
    assert _public_by_name(client, "upstream-example/glm-9")["enabled"] is True
