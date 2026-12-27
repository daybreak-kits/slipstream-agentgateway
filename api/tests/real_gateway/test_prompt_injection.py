"""票 214（ADR-068）与票 219：提示词注入端到端边界，钉在真实 1.8.0 基座网关上。

运行方式与真实网关门禁一致（默认套件不收集本目录）：

    cd api && AG_BINARY=<copy of agentgateway.exe> python -m pytest tests/real_gateway -k injection

这里钉住票 214 的注入机制与票 219 的全部边界：chat 端点注入（独立成条 system）、
幂等、旧标记替换、挡位切换替换、客户 system 保留、多条 system、流式、多模态
数组、工具消息结构、responses 不注入；原生 messages 在注入开启时原样到达
上游（或经网关翻译但无注入条）。原生 generateContent / streamGenerateContent
在注入开启时：字面斜杠模型名在 1.8.0 落 Passthrough，对三类上游风格和手建公开
模型都原样到达上游；`%2F` 编码模型名走 Gemini 原生路由，gemini 风格上游原样
到达上游，openai_chat / anthropic_messages 上游因 1.8.0 没有 Gemini 到它们的
转换表返回 400 `unsupported conversion`（与 gear=off 两态逐项相同，上游零调用，
不是 503、不含标记）。缺 messages 503、畸形 JSON 400、超大请求体 413 的失败
形态与上游零调用。回显夹具 `mock_upstream.MockUpstreams` 的请求体记录由票 214 补上。

原生 generateContent 路径的模型名在 URL 里（不是请求体）：钉住的 1.8.0 在模型级
requestTransformation 求值前不会缓冲该路径的请求体，else 分支引用 request.body 会
在运行时因 `No such key: body` 503（request.bodyPrefix 同样 `No such key:
bodyPrefix`）。表达式对非 chat 路径返回 CEL `null`，网关按「null 不替换请求体」
保留上游收到的原始正文（票 219 实测与根因见回执）。

三条会失败的检查与运行时佐证的分工（票面 2026-12-21 实测标注）：

- 端点限定的会红落点是编译器单测（tests/unit/test_transforms_compiler.py）；
  responses 不注入与原生端点原样透传的运行时用例同时钉行为。
- 只换 content 字段的会红落点是渲染黄金夹具；工具结构用例在运行时佐证。
- 先判 content 是字符串再判包含的会红落点是编译器单测：合法多模态数组的
  包含判断恒假，去掉类型判据后本文件的多模态用例不会红；多模态用例保留，
  钉行为（数组原样保留、不被误判为已注入、另建一条独立 system 排最前）。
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
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from mock_upstream import Behaviour, MockUpstreams
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

import dialect
from conftest import make_admin, new_session_token
from l01_core.settings import reset_settings_cache
from l03_adapters.agentgateway.deployment import reset_deployment_cache
from l03_adapters.agentgateway.injection import (
    PROMPT_INJECTION_MARKER,
    prompt_injection_preset,
)
from l04_repo.orm import UpstreamModelORM
from l06_api.deps import SESSION_COOKIE
from server import create_app as create_platform_app

pytestmark = pytest.mark.real_gateway

LANE = "inj"
NATIVE_LANE = "native"
#: 三类上游风格 + 手建公开模型（模型名不带斜杠）。
NATIVE_UPSTREAMS = (
    ("inj-oai", "openai_chat", "chat-a"),
    ("inj-anth", "anthropic_messages", "claude-a"),
    ("inj-gem", "gemini", "gemini-a"),
)
HANDWRITTEN_NATIVE_MODEL = "inj-pub"
NATIVE_PUBLIC_MODELS = {
    "openai": "inj-oai/chat-a",
    "anthropic": "inj-anth/claude-a",
    "gemini": "inj-gem/gemini-a",
}


@dataclass(slots=True)
class GatewayRun:
    client: TestClient
    llm_port: int
    api_key: str
    upstream: MockUpstreams
    model: str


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
        pytest.fail("未设置 AG_BINARY：真实网关联调要求显式指定钉住的二进制，不会跳过。")
    path = Path(explicit)
    if not path.is_file():
        pytest.fail("AG_BINARY 指向的基座网关二进制不存在：" + str(path))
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


def _post(
    llm_port: int,
    api_key: str,
    payload: dict,
    path: str = "/v1/chat/completions",
    *,
    raw: bytes | None = None,
) -> tuple[int, str]:
    data = raw if raw is not None else json.dumps(payload).encode()
    request = urllib.request.Request(
        f"http://127.0.0.1:{llm_port}{path}",
        data=data,
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + api_key},
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return int(response.status), response.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        return int(exc.code), exc.read().decode("utf-8", "replace")


def _chat(
    llm_port: int, api_key: str, model: str, messages: list[dict], *, stream: bool = False
) -> tuple[int, str]:
    payload: dict[str, Any] = {"model": model, "messages": messages}
    if stream:
        payload["stream"] = True
    return _post(llm_port, api_key, payload)


def _systems(body: dict[str, Any]) -> list[Any]:
    messages = body.get("messages")
    assert isinstance(messages, list), body
    return [m for m in messages if isinstance(m, dict) and m.get("role") == "system"]


def _chat_calls(run: GatewayRun):
    return tuple(
        call for call in run.upstream.calls_for(LANE) if call.path.endswith("/chat/completions")
    )


def _native_calls(run: GatewayRun):
    return run.upstream.calls_for(NATIVE_LANE)


def _set_gear(client: TestClient, gear: str) -> None:
    """注入挡位保存即下发（save_and_apply），网关热加载；挡位语义是即时生效。"""
    saved = client.put("/api/v1/policies", json={"config": {"prompt_injection": {"gear": gear}}})
    assert saved.status_code == 200, saved.text


def _set_injection(client: TestClient, gear: str, overrides: dict[str, str] | None = None) -> None:
    """挡位与各档自定义覆盖一起保存（不传 overrides 即清空）。"""
    block: dict[str, Any] = {"gear": gear}
    if overrides:
        block["overrides"] = overrides
    saved = client.put("/api/v1/policies", json={"config": {"prompt_injection": block}})
    assert saved.status_code == 200, saved.text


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


@pytest.fixture(scope="module")
def gateway_run(tmp_path_factory: pytest.TempPathFactory) -> Iterator[GatewayRun]:
    binary = _resolve_binary()
    work = tmp_path_factory.mktemp("prompt-injection")
    config_dir = work / "ag-config"
    config_dir.mkdir()
    allocated: set[int] = set()
    upstream_port = _free_port(allocated)
    native_port = _free_port(allocated)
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

    upstream = MockUpstreams(
        {LANE: upstream_port, NATIVE_LANE: native_port},
        {"chat-a": Behaviour(), "claude-a": Behaviour(), "gemini-a": Behaviour()},
    )
    suffix = uuid4().hex[:8]
    process: subprocess.Popen[bytes] | None = None
    try:
        (config_dir / "config.yaml").write_text(
            "gateways:\n"
            "  default:\n"
            f"    port: {llm_port}\n"
            "llm:\n"
            "  providers: []\n"
            "  models: []\n"
            "config:\n"
            f'  adminAddr: "{admin_addr}"\n'
            '  statsAddr: "off"\n'
            '  readinessAddr: "off"\n',
            encoding="utf-8",
        )
        process = subprocess.Popen(
            [str(binary), "-f", "config.yaml"],
            cwd=str(config_dir),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        _wait_listening(llm_port, process)
        _wait_listening(admin_port, process)
        with dialect.control_plane_engine() as engine:
            factory = sessionmaker(
                bind=engine, expire_on_commit=False, autoflush=False, future=True
            )
            app = create_platform_app(session_factory=factory, init_tables=False, jobs=False)
            admin_id = make_admin(factory, username="inj-run-" + suffix)
            with TestClient(app) as client:
                client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
                created = client.post(
                    "/api/v1/upstreams",
                    json={
                        "name": "inj-up",
                        "alias": "注入联调",
                        "base_url": f"http://127.0.0.1:{upstream_port}/v1",
                        "api_style": "openai_chat",
                        "api_key": "sk-injection",
                    },
                )
                assert created.status_code == 201, created.text
                upstream_id = str(created.json()["id"])
                imported = client.post(
                    f"/api/v1/upstreams/{upstream_id}/import-models",
                    json={"names": ["chat-a"], "model_type": "chat"},
                )
                assert imported.status_code == 200, imported.text
                # 原生协议端点边界（票 219）：三类上游风格各一条，另手建一条不带斜杠的公开模型。
                native_upstream_ids: dict[str, str] = {}
                for name, style, model_name in NATIVE_UPSTREAMS:
                    native_created = client.post(
                        "/api/v1/upstreams",
                        json={
                            "name": name,
                            "base_url": f"http://127.0.0.1:{native_port}/v1",
                            "api_style": style,
                            "api_key": "sk-injection-native",
                        },
                    )
                    assert native_created.status_code == 201, native_created.text
                    native_id = str(native_created.json()["id"])
                    native_upstream_ids[name] = native_id
                    native_imported = client.post(
                        f"/api/v1/upstreams/{native_id}/import-models",
                        json={"names": [model_name], "model_type": "chat"},
                    )
                    assert native_imported.status_code == 200, native_imported.text
                with factory() as session:
                    gemini_model = session.scalars(
                        select(UpstreamModelORM).where(
                            UpstreamModelORM.upstream_id == native_upstream_ids["inj-gem"],
                            UpstreamModelORM.name == "gemini-a",
                        )
                    ).one()
                handwritten = client.post(
                    "/api/v1/public-models",
                    json={
                        "name": HANDWRITTEN_NATIVE_MODEL,
                        "routing_mode": "failover",
                        "targets": [{"upstream_model_id": gemini_model.id, "priority": 1}],
                    },
                )
                assert handwritten.status_code == 201, handwritten.text
                _set_gear(client, "lite")
                user = client.post(
                    "/api/v1/users",
                    json={
                        "name": "注入调用方",
                        "username": "inj-call-" + suffix,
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
                    json={"user_id": user_id, "name": "prompt-injection"},
                )
                assert issued.status_code == 201, issued.text
                yield GatewayRun(
                    client=client,
                    llm_port=llm_port,
                    api_key=str(issued.json()["key"]),
                    upstream=upstream,
                    model="inj-up/chat-a",
                )
    finally:
        _terminate(process)
        upstream.close()
        for key, value in previous.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        reset_settings_cache()
        reset_deployment_cache()


def test_chat_request_gets_an_independent_system_message_prepended(gateway_run: GatewayRun) -> None:
    """验收：注入位置是 system 消息；没有标记时新建一条独立 system 排在最前。"""
    _set_gear(gateway_run.client, "lite")
    status, _ = _chat(
        gateway_run.llm_port,
        gateway_run.api_key,
        gateway_run.model,
        [{"role": "user", "content": "hello injection"}],
    )
    assert status == 200, status
    calls = _chat_calls(gateway_run)
    assert len(calls) >= 1, calls
    call = calls[-1]
    systems = _systems(call.body)
    assert systems == [{"role": "system", "content": prompt_injection_preset("lite")}], systems
    assert call.body["messages"][-1] == {"role": "user", "content": "hello injection"}


def test_customer_system_is_preserved_beside_the_injection(gateway_run: GatewayRun) -> None:
    """验收：客户已有的 system 原样保留，上游收到两条 system（注入条在最前），上游接受。"""
    _set_gear(gateway_run.client, "lite")
    status, _ = _chat(
        gateway_run.llm_port,
        gateway_run.api_key,
        gateway_run.model,
        [
            {"role": "system", "content": "You are a helpful assistant."},
            {"role": "user", "content": "hello two systems"},
        ],
    )
    assert status == 200, status
    call = _chat_calls(gateway_run)[-1]
    systems = _systems(call.body)
    assert len(systems) == 2, systems  # 上游收到两条 system，第一条是注入条
    assert systems[0] == {"role": "system", "content": prompt_injection_preset("lite")}, systems
    # 客户那条一个字节都不动（合并会覆盖业务指令，是数据丢失）。
    assert systems[1] == {"role": "system", "content": "You are a helpful assistant."}, systems


def test_same_marker_same_content_is_not_duplicated(gateway_run: GatewayRun) -> None:
    """验收：重复请求不重复注入——标记命中且内容一致时替换结果与当前内容相同。"""
    _set_gear(gateway_run.client, "lite")
    preset = prompt_injection_preset("lite")
    status, _ = _chat(
        gateway_run.llm_port,
        gateway_run.api_key,
        gateway_run.model,
        [
            {"role": "system", "content": preset},
            {"role": "user", "content": "hello idempotent"},
        ],
    )
    assert status == 200, status
    call = _chat_calls(gateway_run)[-1]
    systems = _systems(call.body)
    assert systems == [{"role": "system", "content": preset}], systems
    assert len(call.body["messages"]) == 2, call.body


def test_old_marker_with_different_content_is_replaced_in_place(gateway_run: GatewayRun) -> None:
    """验收：同角色旧标记被替换——替换的是那条带标记 system 的内容，不是追加一条。"""
    _set_gear(gateway_run.client, "lite")
    status, _ = _chat(
        gateway_run.llm_port,
        gateway_run.api_key,
        gateway_run.model,
        [
            {"role": "system", "content": PROMPT_INJECTION_MARKER + "\ndifferent text"},
            {"role": "user", "content": "hello replace"},
        ],
    )
    assert status == 200, status
    call = _chat_calls(gateway_run)[-1]
    systems = _systems(call.body)
    assert systems == [{"role": "system", "content": prompt_injection_preset("lite")}], systems
    assert len(call.body["messages"]) == 2, call.body  # 不是追加一条


def test_gear_change_replaces_the_injected_content(gateway_run: GatewayRun) -> None:
    """验收：挡位保存后下发、语义即时生效——旧挡位内容被新挡位内容整条替换。"""
    client = gateway_run.client
    _set_gear(client, "lite")
    stale = prompt_injection_preset("lite")
    status, _ = _chat(
        gateway_run.llm_port,
        gateway_run.api_key,
        gateway_run.model,
        [{"role": "system", "content": stale}, {"role": "user", "content": "hello gear"}],
    )
    assert status == 200, status

    _set_gear(client, "full")
    status, _ = _chat(
        gateway_run.llm_port,
        gateway_run.api_key,
        gateway_run.model,
        [{"role": "system", "content": stale}, {"role": "user", "content": "hello gear"}],
    )
    assert status == 200, status
    call = _chat_calls(gateway_run)[-1]
    assert _systems(call.body) == [{"role": "system", "content": prompt_injection_preset("full")}]
    _set_gear(client, "lite")  # 还原挡位，后续用例不受影响


def test_custom_override_is_injected_and_gear_change_replaces_it(gateway_run: GatewayRun) -> None:
    """票 215 验收：自定义覆盖存策略配置并下发；切档后旧档注入内容不再残留。"""
    client = gateway_run.client
    lite_custom = PROMPT_INJECTION_MARKER + "\n自定义 lite 覆盖：只回答订单相关问题。"
    full_custom = PROMPT_INJECTION_MARKER + "\n自定义 full 覆盖：先给结论，再给依据。"
    overrides = {"lite": lite_custom, "full": full_custom}
    _set_injection(client, "lite", overrides)
    status, _ = _chat(
        gateway_run.llm_port,
        gateway_run.api_key,
        gateway_run.model,
        [{"role": "user", "content": "hello override"}],
    )
    assert status == 200, status
    call = _chat_calls(gateway_run)[-1]
    assert _systems(call.body) == [{"role": "system", "content": lite_custom}]

    _set_injection(client, "full", overrides)
    status, _ = _chat(
        gateway_run.llm_port,
        gateway_run.api_key,
        gateway_run.model,
        [{"role": "user", "content": "hello override"}],
    )
    assert status == 200, status
    call = _chat_calls(gateway_run)[-1]
    assert _systems(call.body) == [{"role": "system", "content": full_custom}]
    assert lite_custom not in json.dumps(call.body, ensure_ascii=False)
    _set_injection(client, "off")


def test_streaming_request_is_injected_and_sse_completes(gateway_run: GatewayRun) -> None:
    """验收：流式请求注入正常，SSE 正常结束。"""
    _set_gear(gateway_run.client, "lite")
    status, text = _chat(
        gateway_run.llm_port,
        gateway_run.api_key,
        gateway_run.model,
        [{"role": "user", "content": "hello stream"}],
        stream=True,
    )
    assert status == 200, (status, text[:200])
    assert "data: [DONE]" in text, text[-200:]
    call = _chat_calls(gateway_run)[-1]
    assert call.body.get("stream") is True, call.body
    assert _systems(call.body) == [{"role": "system", "content": prompt_injection_preset("lite")}]
    assert call.body["messages"][-1] == {"role": "user", "content": "hello stream"}


def test_multimodal_system_content_array_is_not_misjudged_as_injected(
    gateway_run: GatewayRun,
) -> None:
    """行为钉子：system 的 content 是数组时不被误判为已注入。

    数组原样保留，另建一条独立 system 排最前。类型判据的会红落点在编译器单测
    test_prompt_injection_expression_guards_type_before_contains：钉住的 1.8.0 上
    合法数组的包含判断恒假，去掉类型判据本用例仍绿（票面 2026-12-21 实测标注）。
    """
    _set_gear(gateway_run.client, "lite")
    array_of_parts = [
        {"type": "text", "text": PROMPT_INJECTION_MARKER + " appears inside array"},
        {"type": "text", "text": "describe this"},
    ]
    status, _ = _chat(
        gateway_run.llm_port,
        gateway_run.api_key,
        gateway_run.model,
        [
            {"role": "system", "content": array_of_parts},
            {"role": "user", "content": "hello multimodal"},
        ],
    )
    assert status == 200, status
    call = _chat_calls(gateway_run)[-1]
    systems = _systems(call.body)
    # 数组那条原样保留；注入条是新建的独立 system 排最前。
    assert systems[0] == {"role": "system", "content": prompt_injection_preset("lite")}, systems
    assert systems[1] == {"role": "system", "content": array_of_parts}, systems


def test_marker_on_assistant_and_tool_messages_keeps_tool_structure(
    gateway_run: GatewayRun,
) -> None:
    """验收：标记落在 assistant / tool 消息上时工具调用结构不丢。

    只对 system 字符串消息做标记匹配且只 merge content 字段，assistant 的
    tool_calls 与 tool 的 tool_call_id / name 原样保留。
    """
    _set_gear(gateway_run.client, "lite")
    tools = [
        {
            "type": "function",
            "function": {
                "name": "get_weather",
                "description": "Get weather",
                "parameters": {"type": "object", "properties": {"city": {"type": "string"}}},
            },
        }
    ]
    messages = [
        {"role": "system", "content": "You are a helpful assistant."},
        {"role": "user", "content": "What is the weather in Beijing?"},
        {
            "role": "assistant",
            "content": PROMPT_INJECTION_MARKER + " assistant tool call message",
            "tool_calls": [
                {
                    "id": "call_1",
                    "type": "function",
                    "function": {"name": "get_weather", "arguments": '{"city":"Beijing"}'},
                }
            ],
        },
        {
            "role": "tool",
            "name": "get_weather",
            "content": PROMPT_INJECTION_MARKER + " tool result",
            "tool_call_id": "call_1",
        },
    ]
    status, _ = _post(
        gateway_run.llm_port,
        gateway_run.api_key,
        {"model": gateway_run.model, "messages": messages, "tools": tools},
    )
    assert status == 200, status
    call = _chat_calls(gateway_run)[-1]
    sent = call.body["messages"]
    assert _systems(call.body) == [
        {"role": "system", "content": prompt_injection_preset("lite")},
        {"role": "system", "content": "You are a helpful assistant."},
    ], sent
    assert sent[2] == {"role": "user", "content": "What is the weather in Beijing?"}, sent
    assert sent[3] == messages[2], sent  # assistant 的 content 与 tool_calls 原样保留
    assert sent[4] == messages[3], sent  # tool 的 tool_call_id 与 name 原样保留
    assert call.body["tools"] == tools, call.body


def test_gear_off_does_not_inject(gateway_run: GatewayRun) -> None:
    """关态最小开关：off 时不注入（渲染产物里没有注入块，运行时原样透传）。"""
    _set_gear(gateway_run.client, "off")
    try:
        status, _ = _chat(
            gateway_run.llm_port,
            gateway_run.api_key,
            gateway_run.model,
            [{"role": "user", "content": "hello off"}],
        )
        assert status == 200, status
        call = _chat_calls(gateway_run)[-1]
        assert call.body["messages"] == [{"role": "user", "content": "hello off"}], call.body
        assert PROMPT_INJECTION_MARKER not in json.dumps(call.body, ensure_ascii=False)
    finally:
        _set_gear(gateway_run.client, "lite")


def test_responses_endpoint_is_not_injected(gateway_run: GatewayRun) -> None:
    """验收佐证：responses 端点不注入（端点限定的常驻断言在编译器单测）。"""
    _set_gear(gateway_run.client, "lite")
    status, _ = _post(
        gateway_run.llm_port,
        gateway_run.api_key,
        {"model": gateway_run.model, "input": "hello responses"},
        path="/v1/responses",
    )
    assert status != 503, status  # 无条件注入时 responses 请求整体 503（票 213 实测）
    calls = tuple(
        call for call in gateway_run.upstream.calls_for(LANE) if call.path.endswith("/responses")
    )
    assert len(calls) >= 1, gateway_run.upstream.calls
    for call in calls:
        assert PROMPT_INJECTION_MARKER not in json.dumps(call.body, ensure_ascii=False), call
        assert "messages" not in call.body, call  # responses 请求体原样透传
        assert call.body.get("input") == "hello responses", call.body


def test_multiple_system_messages_are_accepted_and_injection_stays_first(
    gateway_run: GatewayRun,
) -> None:
    """验收：多条 system 时上游接受；注入只新建一条独立 system 排最前，客户各条原样保留。"""
    _set_gear(gateway_run.client, "lite")
    status, _ = _chat(
        gateway_run.llm_port,
        gateway_run.api_key,
        gateway_run.model,
        [
            {"role": "system", "content": "Customer rule one."},
            {"role": "system", "content": "Customer rule two."},
            {"role": "user", "content": "hello multiple systems"},
        ],
    )
    assert status == 200, status
    call = _chat_calls(gateway_run)[-1]
    assert call.body["messages"] == [
        {"role": "system", "content": prompt_injection_preset("lite")},
        {"role": "system", "content": "Customer rule one."},
        {"role": "system", "content": "Customer rule two."},
        {"role": "user", "content": "hello multiple systems"},
    ], call.body


@pytest.mark.parametrize(
    ("model", "upstream_model", "path_suffix", "expected_body"),
    [
        (
            NATIVE_PUBLIC_MODELS["anthropic"],
            "claude-a",
            "/v1/messages",
            {
                "messages": [{"role": "user", "content": "hello native messages"}],
                "model": "claude-a",
                "max_tokens": 16,
            },
        ),
        (
            NATIVE_PUBLIC_MODELS["openai"],
            "chat-a",
            "/v1/responses",
            {
                "input": [
                    {
                        "type": "message",
                        "role": "user",
                        "content": [{"type": "input_text", "text": "hello native messages"}],
                    }
                ],
                "model": "chat-a",
                "max_output_tokens": 16,
                "stream": False,
            },
        ),
        (
            NATIVE_PUBLIC_MODELS["gemini"],
            "gemini-a",
            "/chat/completions",
            {
                "messages": [
                    {
                        "role": "user",
                        "content": [{"type": "text", "text": "hello native messages"}],
                    }
                ],
                "model": "gemini-a",
                "max_completion_tokens": 16,
                "stream": False,
            },
        ),
        (
            HANDWRITTEN_NATIVE_MODEL,
            "gemini-a",
            "/chat/completions",
            {
                "messages": [
                    {
                        "role": "user",
                        "content": [{"type": "text", "text": "hello native messages"}],
                    }
                ],
                "model": "gemini-a",
                "max_completion_tokens": 16,
                "stream": False,
            },
        ),
    ],
)
def test_native_messages_endpoint_is_not_injected(
    gateway_run: GatewayRun,
    model: str,
    upstream_model: str,
    path_suffix: str,
    expected_body: dict[str, Any],
) -> None:
    """验收：原生 messages 入站不被注入；上游收到的请求体结构完整且没有注入条。

    anthropic 风格上游原样收到 messages 请求体；openai / gemini 风格上游按网关
    协议翻译后的结构核对（anthropic 无翻译，另两条断言完整翻译结果，而不只状态码）。
    """
    _set_gear(gateway_run.client, "lite")
    payload: dict[str, Any] = {
        "model": model,
        "max_tokens": 16,
        "messages": [{"role": "user", "content": "hello native messages"}],
    }
    before = len(_native_calls(gateway_run))
    status, text = _post(gateway_run.llm_port, gateway_run.api_key, payload, path="/v1/messages")
    calls = _native_calls(gateway_run)[before:]
    assert status != 503, (status, text)
    assert len(calls) == 1, calls
    call = calls[0]
    assert call.path.endswith(path_suffix), call.path
    assert call.body == expected_body, call.body
    assert call.body.get("model") == upstream_model, call.body
    assert PROMPT_INJECTION_MARKER not in json.dumps(call.body, ensure_ascii=False), call.body
    assert prompt_injection_preset("lite") not in json.dumps(call.body, ensure_ascii=False)


_NATIVE_GEMINI_PAYLOAD: dict[str, Any] = {
    "contents": [{"role": "user", "parts": [{"text": "hello native gemini"}]}],
    "systemInstruction": {"parts": [{"text": "customer system instruction"}]},
    "generationConfig": {"temperature": 0.2},
}


@pytest.mark.parametrize("action", ["generateContent", "streamGenerateContent"])
@pytest.mark.parametrize(
    ("model_path", "upstream_model"),
    [
        ("inj-oai/chat-a", "chat-a"),
        ("inj-anth/claude-a", "claude-a"),
        ("inj-gem/gemini-a", "gemini-a"),
        (HANDWRITTEN_NATIVE_MODEL, "gemini-a"),
    ],
)
def test_native_generate_content_literal_slash_passes_through_uninjected(
    gateway_run: GatewayRun, action: str, model_path: str, upstream_model: str
) -> None:
    """验收：原生 generateContent / streamGenerateContent 入站不被注入，正文原样到达上游。

    机制说明（1.8.0 实测）：字面斜杠的路径模型名匹配不到网关 Gemini 路由正则
    （模型段是 ``[^/]+``），请求落到 Passthrough 才原样转发，不是网关把 Gemini
    原生请求转换成了 openai / anthropic 风格上游。三类上游风格（openai_chat /
    anthropic_messages / gemini）与手建公开模型都在这里断言上游收到的路径与
    请求体结构和客户端发出的完全一致、不含标记；注入表达式不得在这条路由上
    因 ``request.body`` 不可用而 503。
    """
    _set_gear(gateway_run.client, "lite")
    before = len(_native_calls(gateway_run))
    status, text = _post(
        gateway_run.llm_port,
        gateway_run.api_key,
        _NATIVE_GEMINI_PAYLOAD,
        path=f"/v1beta/models/{model_path}:{action}",
    )
    calls = _native_calls(gateway_run)[before:]
    assert status != 503, (status, text)
    assert len(calls) == 1, (status, text, calls)
    call = calls[0]
    assert call.path.endswith(f"/models/{upstream_model}:{action}"), call.path
    assert call.body == _NATIVE_GEMINI_PAYLOAD, call.body
    assert PROMPT_INJECTION_MARKER not in json.dumps(call.body, ensure_ascii=False), call.body


@pytest.mark.parametrize("action", ["generateContent", "streamGenerateContent"])
def test_native_generate_content_percent_encoded_gemini_model_passes_through_uninjected(
    gateway_run: GatewayRun, action: str
) -> None:
    """``%2F`` 编码模型名 + gemini 风格上游：原生 Gemini 路由原样到达上游、无标记。

    这条路径被网关识别为 Gemini 原生请求（路由正则匹配 ``%2F`` 编码后的模型名），
    与上面字面斜杠落 Passthrough 的路径不同；上游收到的请求体必须与客户端发出的一致。
    """
    _set_gear(gateway_run.client, "lite")
    before = len(_native_calls(gateway_run))
    status, text = _post(
        gateway_run.llm_port,
        gateway_run.api_key,
        _NATIVE_GEMINI_PAYLOAD,
        path=f"/v1beta/models/inj-gem%2Fgemini-a:{action}",
    )
    calls = _native_calls(gateway_run)[before:]
    assert status != 503, (status, text)
    assert len(calls) == 1, (status, text, calls)
    call = calls[0]
    assert call.path.endswith(f"/models/gemini-a:{action}"), call.path
    assert call.body == _NATIVE_GEMINI_PAYLOAD, call.body
    assert PROMPT_INJECTION_MARKER not in json.dumps(call.body, ensure_ascii=False), call.body


@pytest.mark.parametrize("action", ["generateContent", "streamGenerateContent"])
@pytest.mark.parametrize(
    ("model_path", "upstream_model", "provider_name"),
    [
        ("inj-oai%2Fchat-a", "chat-a", "openai"),
        ("inj-anth%2Fclaude-a", "claude-a", "anthropic"),
    ],
)
def test_percent_encoded_generate_content_on_openai_and_anthropic_matches_gear_off(
    gateway_run: GatewayRun,
    action: str,
    model_path: str,
    upstream_model: str,
    provider_name: str,
) -> None:
    """网关 1.8.0 能力边界：``%2F`` 编码模型名 + openai/anthropic 风格上游，开关注入同行为。

    ``%2F`` 匹配 Gemini 原生路由后，网关 1.8.0 没有 Gemini 到 openai/anthropic
    的转换表，gear=off 与 lite 同样返回 400 ``unsupported conversion``。两态都真跑：
    状态码、响应正文、上游调用路径与请求体、调用次数逐项相等，且不是注入造成的
    （不是 503、响应与上游调用里没有标记）。
    """
    assert upstream_model in model_path.replace("%2F", "/")
    path = f"/v1beta/models/{model_path}:{action}"
    _set_gear(gateway_run.client, "off")
    before = len(_native_calls(gateway_run))
    off_status, off_text = _post(
        gateway_run.llm_port, gateway_run.api_key, _NATIVE_GEMINI_PAYLOAD, path=path
    )
    off_calls = _native_calls(gateway_run)[before:]

    _set_gear(gateway_run.client, "lite")
    before = len(_native_calls(gateway_run))
    lite_status, lite_text = _post(
        gateway_run.llm_port, gateway_run.api_key, _NATIVE_GEMINI_PAYLOAD, path=path
    )
    lite_calls = _native_calls(gateway_run)[before:]

    assert off_status == lite_status
    assert off_text == lite_text
    assert len(off_calls) == len(lite_calls)
    assert [(c.path, c.body) for c in off_calls] == [(c.path, c.body) for c in lite_calls]
    assert lite_status == 400, (lite_status, lite_text)
    assert "unsupported conversion" in lite_text, lite_text
    assert f"to provider {provider_name}" in lite_text, lite_text
    assert not lite_calls, lite_calls
    assert PROMPT_INJECTION_MARKER not in lite_text
    assert PROMPT_INJECTION_MARKER not in off_text


def test_missing_messages_fails_with_predictable_shape(gateway_run: GatewayRun) -> None:
    """验收：缺 messages 的 chat 请求失败形态可预期（503 internal error，上游零调用）。"""
    _set_gear(gateway_run.client, "lite")
    before = len(gateway_run.upstream.calls_for(LANE))
    status, text = _post(gateway_run.llm_port, gateway_run.api_key, {"model": gateway_run.model})
    assert status == 503, (status, text)
    assert text.strip() == "internal error", text
    assert len(gateway_run.upstream.calls_for(LANE)) == before


def test_malformed_json_fails_with_predictable_shape(gateway_run: GatewayRun) -> None:
    """验收：畸形 JSON 失败形态可预期（400 invalid_request_body，上游零调用）。"""
    _set_gear(gateway_run.client, "lite")
    before = len(gateway_run.upstream.calls_for(LANE))
    status, text = _post(
        gateway_run.llm_port,
        gateway_run.api_key,
        {},
        raw=b'{"model": "inj-up/chat-a", "messages": [',
    )
    assert status == 400, (status, text)
    body = json.loads(text)
    assert body["error"]["type"] == "invalid_request_error", body
    assert body["error"]["code"] == "invalid_request_body", body
    assert body["error"]["message"] == "LLM request body must be valid JSON", body
    assert len(gateway_run.upstream.calls_for(LANE)) == before


def test_oversized_request_body_fails_with_predictable_shape(gateway_run: GatewayRun) -> None:
    """验收：超大请求体超限时失败（不钉具体阈值，上游零调用）。

    34 MiB 只是明显高于钉住的 1.8.0 在 LLM 处理阶段的缓冲上限（文档 32 MiB），
    用例只断言「超限时失败」与失败形态，不断言边界阈值——生产没有可配的缓冲上限。
    """
    _set_gear(gateway_run.client, "lite")
    before = len(gateway_run.upstream.calls_for(LANE))
    oversized = {
        "model": gateway_run.model,
        "messages": [{"role": "user", "content": "x" * (34 * 1024 * 1024)}],
    }
    status, text = _post(gateway_run.llm_port, gateway_run.api_key, oversized)
    assert status == 413, (status, text[:300])
    body = json.loads(text)
    assert body["error"]["type"] == "invalid_request_error", body
    assert body["error"]["code"] == "request_body_too_large", body
    assert body["error"]["message"] == "LLM request body exceeded the buffer limit", body
    assert len(gateway_run.upstream.calls_for(LANE)) == before
