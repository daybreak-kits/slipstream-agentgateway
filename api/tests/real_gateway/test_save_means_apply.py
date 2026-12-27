"""Ticket 56 (W4 工位甲): saving really does apply on the pinned real gateway.

Run explicitly (the default suite ignores this directory):

    cd api && AG_BINARY=<copy of agentgateway.exe> python -m pytest tests/real_gateway

The gate starts the real binary on an isolated loopback port with the admin API
on, drives one product flow through the in-process platform, then changes an
upstream model's enabled flag through the HTTP API and asserts the gateway
already serves the new config -- no manual "apply" click. It also checks the
runtime probe against the real /api/runtime body (ticket 55 follow-up: the
frozen body shape differs from the aliases the parser guessed).
"""

from __future__ import annotations

import json
import os
import socket
import subprocess
import time
import urllib.error
import urllib.request
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from mock_upstream import Behaviour, MockUpstreams
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

import dialect
from conftest import make_admin, new_session_token
from l01_core.settings import get_settings, reset_settings_cache
from l03_adapters.agentgateway.deployment import reset_deployment_cache
from l04_repo.orm import ConfigRevisionORM, UpstreamModelORM
from l06_api.adapter_factory import make_adapter
from l06_api.deps import SESSION_COOKIE
from server import create_app as create_platform_app

pytestmark = pytest.mark.real_gateway

LANE = "lane"
MODELS = ("chat-a", "chat-b")

_ENV_KEYS = (
    "AG_BINARY",
    "SLIPSTREAM_AG_BINARY",
    "SLIPSTREAM_AG_CONFIG_DIR",
    "SLIPSTREAM_AG_LLM_PORT",
    "SLIPSTREAM_AG_TRACE_HOST",
    "SLIPSTREAM_AG_TRACE_BIND",
    "SLIPSTREAM_AG_TRACE_PORT",
    "SLIPSTREAM_AG_ADMIN_ADDR",
    "SLIPSTREAM_AG_STATS_ADDR",
    "SLIPSTREAM_AG_READINESS_ADDR",
)


@dataclass(slots=True)
class GatewayRun:
    client: TestClient
    factory: sessionmaker
    config_dir: Path
    llm_port: int
    upstream_port: int
    admin_addr: str
    api_key: str
    upstream_model_ids: dict[str, str]


_NEXT_PORT = 3800


def _free_port(allocated: set[int]) -> int:
    global _NEXT_PORT
    for _ in range(200):
        port = _NEXT_PORT
        _NEXT_PORT = 3800 if port >= 3999 else port + 1
        if port in allocated:
            continue
        with socket.socket() as probe:
            try:
                probe.bind(("127.0.0.1", port))
            except OSError:
                continue
        allocated.add(port)
        return port
    raise RuntimeError("在 3800-3999 里找不到空闲端口")


def _resolve_binary() -> Path:
    explicit = os.environ.get("AG_BINARY", "").strip()
    if not explicit:
        pytest.fail(
            "未设置 AG_BINARY：真实网关门禁要求显式指定副本二进制，不会回退到仓库内路径。"
            "请把 agentgateway.exe 复制到仓库外并用 AG_BINARY 指过去"
            "（不要用 junction 路径，网关启动会报 sqlite code 14）。"
        )
    path = Path(explicit)
    if not path.is_file():
        pytest.fail(
            "AG_BINARY 指向的基座网关二进制不存在："
            + str(path)
            + "。这道门禁拿不到二进制就是失败，不会跳过。"
        )
    return path.resolve()


def _terminate(process: subprocess.Popen[bytes] | None) -> None:
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=10)


def _wait_listening(port: int, process: subprocess.Popen[bytes], deadline_s: float = 30.0) -> None:
    deadline = time.monotonic() + deadline_s
    while time.monotonic() < deadline:
        if process.poll() is not None:
            break
        with socket.socket() as probe:
            probe.settimeout(0.2)
            if probe.connect_ex(("127.0.0.1", port)) == 0:
                return
        time.sleep(0.05)
    pytest.fail(f"真实网关没有在 127.0.0.1:{port} 起监听（exit={process.poll()}）")


def _start_gateway(
    binary: Path, config_dir: Path, ports: tuple[int, ...]
) -> subprocess.Popen[bytes]:
    process = subprocess.Popen(
        [str(binary), "-f", "config.yaml"],
        cwd=str(config_dir),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.STDOUT,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    try:
        for port in ports:
            _wait_listening(port, process)
    except BaseException:
        _terminate(process)
        raise
    return process


def _get_json(url: str) -> dict:
    with urllib.request.urlopen(url, timeout=5) as response:
        return json.loads(response.read().decode("utf-8"))


def _chat(llm_port: int, api_key: str, model: str) -> int:
    request = urllib.request.Request(
        f"http://127.0.0.1:{llm_port}/v1/chat/completions",
        data=json.dumps(
            {"model": model, "messages": [{"role": "user", "content": "ping"}]}
        ).encode(),
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + api_key},
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            response.read()
            return int(response.status)
    except urllib.error.HTTPError as exc:
        exc.read()
        return int(exc.code)


def _bootstrap_config(llm_port: int, admin_addr: str) -> str:
    return (
        "gateways:\n"
        "  default:\n"
        f"    port: {llm_port}\n"
        "llm:\n"
        "  providers: []\n"
        "  models: []\n"
        "config:\n"
        f'  adminAddr: "{admin_addr}"\n'
        '  statsAddr: "off"\n'
        '  readinessAddr: "off"\n'
    )


@pytest.fixture(scope="module")
def gateway_run(tmp_path_factory: pytest.TempPathFactory) -> Iterator[GatewayRun]:
    binary = _resolve_binary()
    work = tmp_path_factory.mktemp("save-means-apply")
    config_dir = work / "ag-config"
    config_dir.mkdir()
    allocated: set[int] = set()
    upstream_port = _free_port(allocated)
    llm_port = _free_port(allocated)
    admin_port = _free_port(allocated)
    trace_port = _free_port(allocated)
    admin_addr = f"127.0.0.1:{admin_port}"

    previous = {key: os.environ.get(key) for key in _ENV_KEYS}
    os.environ["AG_BINARY"] = str(binary)
    os.environ["SLIPSTREAM_AG_CONFIG_DIR"] = str(config_dir)
    os.environ["SLIPSTREAM_AG_LLM_PORT"] = str(llm_port)
    os.environ["SLIPSTREAM_AG_ADMIN_ADDR"] = admin_addr
    os.environ["SLIPSTREAM_AG_STATS_ADDR"] = "off"
    os.environ["SLIPSTREAM_AG_READINESS_ADDR"] = "off"
    os.environ["SLIPSTREAM_AG_TRACE_HOST"] = f"http://127.0.0.1:{trace_port}"
    os.environ["SLIPSTREAM_AG_TRACE_BIND"] = "127.0.0.1"
    os.environ["SLIPSTREAM_AG_TRACE_PORT"] = str(trace_port)
    reset_settings_cache()
    reset_deployment_cache()

    # The gateway must already be up so the first platform apply can confirm
    # through its admin API. A tiny bootstrap config is enough to start it.
    (config_dir / "config.yaml").write_text(
        _bootstrap_config(llm_port, admin_addr), encoding="utf-8"
    )
    mock = MockUpstreams({LANE: upstream_port}, {model: Behaviour() for model in MODELS})
    process: subprocess.Popen[bytes] | None = None
    try:
        process = _start_gateway(binary, config_dir, (llm_port, admin_port))
        with dialect.control_plane_engine() as engine:
            factory = sessionmaker(
                bind=engine, expire_on_commit=False, autoflush=False, future=True
            )
            app = create_platform_app(session_factory=factory, init_tables=False, jobs=False)
            admin_id = make_admin(factory, username="save-apply-" + uuid4().hex[:8])
            with TestClient(app) as client:
                client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
                created = client.post(
                    "/api/v1/upstreams",
                    json={
                        "name": LANE,
                        "alias": "保存即生效门禁",
                        "base_url": f"http://127.0.0.1:{upstream_port}/v1",
                        "api_style": "openai_chat",
                        "api_key": "sk-upstream-save-apply",
                    },
                )
                assert created.status_code == 201, created.text
                upstream_id = str(created.json()["id"])
                imported = client.post(
                    f"/api/v1/upstreams/{upstream_id}/import-models",
                    json={"names": list(MODELS), "model_type": "chat"},
                )
                assert imported.status_code == 200, imported.text
                with factory() as session:
                    rows = session.scalars(select(UpstreamModelORM)).all()
                    upstream_model_ids = {row.name: row.id for row in rows}
                assert set(upstream_model_ids) == set(MODELS)

                # Bootstrap the first artifact by hand; every later save must
                # reach the gateway on its own.
                applied = client.post("/api/v1/config/apply", json={"reason": "票56 门禁初始化"})
                assert applied.status_code == 200, applied.text
                assert applied.json()["status"] == "active"

                user = client.post(
                    "/api/v1/users",
                    json={
                        "name": "保存即生效调用方",
                        "username": "save-apply-" + uuid4().hex[:8],
                        "password": "Gate-Pw-2026",
                        "balance_micro": 10_000_000,
                        "role": "customer",
                    },
                    headers={"Idempotency-Key": "gate-user-" + uuid4().hex},
                )
                assert user.status_code == 201, user.text
                user_id = str(user.json()["id"])
                issued = client.post(
                    f"/api/v1/users/{user_id}/api-keys",
                    json={"user_id": user_id, "name": "save-means-apply"},
                )
                assert issued.status_code == 201, issued.text
                api_key = str(issued.json()["key"])

                yield GatewayRun(
                    client=client,
                    factory=factory,
                    config_dir=config_dir,
                    llm_port=llm_port,
                    upstream_port=upstream_port,
                    admin_addr=admin_addr,
                    api_key=api_key,
                    upstream_model_ids=upstream_model_ids,
                )
    finally:
        _terminate(process)
        mock.close()
        for key, value in previous.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        reset_settings_cache()
        reset_deployment_cache()


def test_runtime_probe_reads_the_real_response_body(gateway_run: GatewayRun) -> None:
    """票55 的偏离 5：真实响应是 build/configReload 两段嵌套，解析器要认。"""
    raw = _get_json(f"http://{gateway_run.admin_addr}/api/runtime")
    assert raw["configReload"]["synchronized"] is True
    assert raw["configReload"]["lastError"] is None
    assert isinstance(raw["build"]["version"], str) and raw["build"]["version"]

    info = make_adapter(get_settings()).probe_runtime(f"http://{gateway_run.admin_addr}")

    assert info.available is True
    assert info.online is True
    assert info.synchronized is True
    assert info.last_error == ""
    assert info.version == raw["build"]["version"], raw
    assert info.checked_at_ms > 0


def test_disabling_an_upstream_model_applies_without_a_manual_push(gateway_run: GatewayRun) -> None:
    before = (gateway_run.config_dir / "config.yaml").read_text(encoding="utf-8")
    assert "chat-b" in before

    # No separate /api/v1/config/apply in this flow: the save itself rolls out.
    patched = gateway_run.client.patch(
        f"/api/v1/upstream-models/{gateway_run.upstream_model_ids['chat-b']}",
        json={"enabled": False},
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["enabled"] is False

    after = (gateway_run.config_dir / "config.yaml").read_text(encoding="utf-8")
    assert "chat-b" not in after, after
    # The save returned only after the gateway loaded this exact config: the
    # effective config already lacks the disabled model; /api/runtime alone
    # cannot prove that (synchronized stays true in file store mode).
    effective = _get_json(f"http://{gateway_run.admin_addr}/api/config/effective")
    assert "chat-b" not in json.dumps(effective["llm"])
    runtime = _get_json(f"http://{gateway_run.admin_addr}/api/runtime")
    assert runtime["configReload"]["synchronized"] is True
    assert runtime["configReload"]["lastError"] is None

    with gateway_run.factory() as session:
        latest = session.scalars(
            select(ConfigRevisionORM).order_by(ConfigRevisionORM.created_at_ms.desc())
        ).first()
        assert latest is not None
        assert latest.status == "active"
        assert latest.reason == "model-disable"
        assert latest.trigger == "auto"

    # The live data plane agrees: the disabled public model is gone, the other
    # one still answers through the mock upstream.
    assert _chat(gateway_run.llm_port, gateway_run.api_key, f"{LANE}/chat-b") == 404
    assert _chat(gateway_run.llm_port, gateway_run.api_key, f"{LANE}/chat-a") == 200


def _wait_chat(port: int, api_key: str, model: str, expected: int, *, timeout: float = 15.0) -> int:
    """Poll the data plane until it serves (or stops serving) one model.

    The file store keeps /api/runtime synchronized=true while it is still
    swapping the old routing table in, so the live request is the acceptance
    signal for "the gateway now runs that version" (ticket 56 learned the same).
    """
    deadline = time.monotonic() + timeout
    status = -1
    while time.monotonic() < deadline:
        status = _chat(port, api_key, model)
        if status == expected:
            return status
        time.sleep(0.1)
    return status


def _revision_rows(factory) -> list[ConfigRevisionORM]:
    with factory() as session:
        return list(
            session.scalars(
                select(ConfigRevisionORM).order_by(ConfigRevisionORM.created_at_ms)
            ).all()
        )


def test_a_manual_reapply_with_the_same_content_archives_nothing_new(
    gateway_run: GatewayRun,
) -> None:
    """票57：内容没变的手动重试会重新下发，但不新增配置版本。"""
    first = gateway_run.client.post("/api/v1/config/apply", json={"reason": "reapply-a"})
    assert first.status_code == 200, first.text
    active_id = first.json()["id"]
    before = len(_revision_rows(gateway_run.factory))

    second = gateway_run.client.post("/api/v1/config/apply", json={"reason": "reapply-b"})
    assert second.status_code == 200, second.text
    assert second.json()["id"] == active_id
    assert len(_revision_rows(gateway_run.factory)) == before
    # 重新下发确实写到了网关正在跑的配置。
    effective = _get_json(f"http://{gateway_run.admin_addr}/api/config/effective")
    assert gateway_run.upstream_model_ids["chat-a"] in json.dumps(effective["llm"])


def test_rollback_refills_pruned_key_files_on_the_real_gateway(
    gateway_run: GatewayRun,
) -> None:
    """票57：回滚到密钥文件已被清理的旧版本：补齐文件、回滚成功、网关跑该版本。"""
    second = "second-lane"
    created = gateway_run.client.post(
        "/api/v1/upstreams",
        json={
            "name": second,
            "alias": "回滚门禁第二上游",
            "base_url": f"http://127.0.0.1:{gateway_run.upstream_port}/v1",
            "api_style": "openai_chat",
            "api_key": "sk-upstream-rollback-gate",
        },
    )
    assert created.status_code == 201, created.text
    second_id = str(created.json()["id"])
    imported = gateway_run.client.post(
        f"/api/v1/upstreams/{second_id}/import-models",
        json={"names": ["chat-a"], "model_type": "chat"},
    )
    assert imported.status_code == 200, imported.text
    key_file = gateway_run.config_dir / "keys" / f"{second_id}#1.key"
    assert key_file.exists()

    rows = _revision_rows(gateway_run.factory)
    rev_with_second = rows[-1]
    assert second_id in rev_with_second.artifact
    # 甲-2（ADR-037 第 5 条）：auto 版本不能当回滚目标。这条链路上每次保存都
    # 自动下发，rev_with_second 必然是 auto；本用例只测「回滚补齐被清理的密钥
    # 文件」，不测 manual/auto 语义，所以把它标成人工版本再回滚。
    with gateway_run.factory() as session:
        target = session.get(ConfigRevisionORM, rev_with_second.id)
        assert target is not None
        target.trigger = "manual"
        session.commit()
    assert _chat(gateway_run.llm_port, gateway_run.api_key, f"{second}/chat-a") == 200

    disabled = gateway_run.client.patch(f"/api/v1/upstreams/{second_id}", json={"enabled": False})
    assert disabled.status_code == 200, disabled.text
    assert not key_file.exists(), "停用后的成功下发应清理不再使用的密钥文件"
    assert _chat(gateway_run.llm_port, gateway_run.api_key, f"{second}/chat-a") == 404

    rolled = gateway_run.client.post(f"/api/v1/config/rollback/{rev_with_second.id}")
    assert rolled.status_code == 200, rolled.text
    body = rolled.json()
    assert body["status"] == "active"
    assert body["trigger"] == "rollback"
    assert key_file.exists(), "回滚前必须先补齐目标版本需要的密钥文件"
    effective = _get_json(f"http://{gateway_run.admin_addr}/api/config/effective")
    assert second_id in json.dumps(effective["llm"])
    assert _wait_chat(gateway_run.llm_port, gateway_run.api_key, f"{second}/chat-a", 200) == 200
    assert _chat(gateway_run.llm_port, gateway_run.api_key, f"{LANE}/chat-a") == 200
