"""页面回退的 404 也带请求编号（票 51；票 74 的确认项之一）。

api/tests/unit/test_spa_serve.py 用测试替身中间件断言过一次；这里挂上真实组合根
（create_app 的全局 request-id 中间件）再断言一次：页面回退自己的 _not_found 分支
也必须把同一个编号写进 body 与 X-Request-Id 头。中间件或回退分支被搬走时，
这个测试会先失败。
"""

from __future__ import annotations

from pathlib import Path

from l06_api.spa import mount_web_console


def _mount_tmp_console(client, tmp_path: Path) -> None:
    """把一份最小构建产物挂到真实应用上（测试后随 client 一起丢弃）。"""
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text('<!doctype html><div id="root"></div>', encoding="utf-8")
    assert mount_web_console(client.app, dist_dir=dist) is True


def test_spa_fallback_404_carries_the_real_request_id(client, tmp_path) -> None:
    _mount_tmp_console(client, tmp_path)

    response = client.get("/api/v1/definitely-not-a-route")
    body = response.json()

    assert response.status_code == 404
    assert body["code"] == "NOT_FOUND"
    assert body["message"] == "请求的路径不存在"
    assert body["details"] == {"path": "/api/v1/definitely-not-a-route"}
    request_id = response.headers["x-request-id"]
    assert request_id
    assert body["request_id"] == request_id


def test_missing_hashed_asset_404_carries_the_real_request_id(client, tmp_path) -> None:
    _mount_tmp_console(client, tmp_path)

    response = client.get("/assets/index-does-not-exist.js")
    body = response.json()

    assert response.status_code == 404
    assert body["code"] == "NOT_FOUND"
    request_id = response.headers["x-request-id"]
    assert request_id
    assert body["request_id"] == request_id
