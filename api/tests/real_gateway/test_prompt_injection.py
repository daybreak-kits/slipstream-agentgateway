"""ADR-106 user reminders + ADR-068/219 endpoint boundary on the pinned 1.8.0 gateway.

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
from l02_domain.prompt_injection import reminder_block
from l03_adapters.agentgateway.deployment import reset_deployment_cache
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


DEFAULT_ITEM = {
    "id": "a3f9",
    "name": "默认系统提醒",
    "role": "system",
    "text": "默认提醒正文",
    "enabled": True,
}


def _set_reminders(client: TestClient, items: list[dict[str, Any]]) -> None:
    saved = client.put("/api/v1/policies", json={"config": {"prompt_injection": {"items": items}}})
    assert saved.status_code == 200, saved.text


def _chat_payload_ok(run: GatewayRun, messages: list[dict[str, Any]]) -> dict[str, Any]:
    status, _ = _chat(run.llm_port, run.api_key, run.model, messages)
    assert status == 200, status
    return _chat_calls(run)[-1].body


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
                _set_reminders(client, [DEFAULT_ITEM])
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


# ADR-106 tests (SLIPSTREAM-REMINDER): role-targeted append after request-body rewrites.


def test_role_targeted_reminders_append_to_first_matching_messages_and_trim_tail(
    gateway_run: GatewayRun,
) -> None:
    items = [
        {
            "id": "a001",
            "name": "系统提醒",
            "role": "system",
            "text": "  系统提醒正文 \r\n",
            "enabled": True,
        },
        {
            "id": "b002",
            "name": "用户提醒甲",
            "role": "user",
            "text": "\t用户提醒甲\n",
            "enabled": True,
        },
        {
            "id": "c003",
            "name": "用户提醒乙",
            "role": "user",
            "text": "用户提醒乙  ",
            "enabled": True,
        },
    ]
    _set_reminders(gateway_run.client, items)
    original_system = "原有系统提示 \t\r\n\n"
    original_a = "位置E用户消息A位置F \t\n"
    original_b = "用户消息B  \n"
    body = _chat_payload_ok(
        gateway_run,
        [
            {"role": "system", "content": original_system},
            {"role": "user", "content": original_a},
            {"role": "user", "content": original_b},
        ],
    )
    assert body["messages"] == [
        {"role": "system", "content": "原有系统提示\n\n" + reminder_block("a001", "系统提醒正文")},
        {
            "role": "user",
            "content": "位置E用户消息A位置F\n\n"
            + reminder_block("b002", "用户提醒甲")
            + "\n"
            + reminder_block("c003", "用户提醒乙"),
        },
        {"role": "user", "content": original_b},
    ], body


def test_missing_target_role_and_disabled_reminders_leave_request_untouched(
    gateway_run: GatewayRun,
) -> None:
    _set_reminders(
        gateway_run.client,
        [
            {
                "id": "d004",
                "name": "只在开发者存在时",
                "role": "developer",
                "text": "不应出现",
                "enabled": True,
            },
            {
                "id": "e005",
                "name": "已关闭",
                "role": "user",
                "text": "也不应出现",
                "enabled": False,
            },
        ],
    )
    messages = [
        {"role": "system", "content": "系统原文"},
        {"role": "user", "content": "用户原文\n"},
        {"role": "user", "content": "第二条用户消息"},
    ]
    body = _chat_payload_ok(gateway_run, messages)
    assert body["messages"] == messages, body


def test_only_first_developer_message_is_targeted_even_with_second_present(
    gateway_run: GatewayRun,
) -> None:
    _set_reminders(
        gateway_run.client,
        [
            {
                "id": "d006",
                "name": "开发者",
                "role": "developer",
                "text": "开发提醒",
                "enabled": True,
            }
        ],
    )
    body = _chat_payload_ok(
        gateway_run,
        [
            {"role": "system", "content": "system unchanged"},
            {"role": "user", "content": "first user"},
            {"role": "developer", "content": "developer one"},
            {"role": "developer", "content": "developer two"},
        ],
    )
    sent = body["messages"]
    assert sent[1] == {"role": "user", "content": "first user"}
    assert sent[2] == {
        "role": "developer",
        "content": "developer one\n\n" + reminder_block("d006", "开发提醒"),
    }
    assert sent[3] == {"role": "developer", "content": "developer two"}


def test_rerun_replaces_managed_blocks_without_duplicate_or_stale_entries(
    gateway_run: GatewayRun,
) -> None:
    _set_reminders(
        gateway_run.client,
        [{"id": "f007", "name": "新正文", "role": "user", "text": "新版提醒", "enabled": True}],
    )
    stale = reminder_block("9999", "已删除旧提醒")
    stale_same = reminder_block("f007", "旧版提醒")
    incoming = [
        {"role": "system", "content": "sys"},
        {
            "role": "user",
            "content": "原文 " + stale + "\n" + stale_same + "  \n\n\t",
        },
    ]
    body = _chat_payload_ok(gateway_run, incoming)
    expected = "原文\n\n" + reminder_block("f007", "新版提醒")
    assert body["messages"][1]["content"] == expected, body
    # Feeding an already-processed payload through again is byte-stable.
    again = _chat_payload_ok(gateway_run, body["messages"])
    assert again["messages"][1]["content"] == expected


def test_streaming_still_injects(gateway_run: GatewayRun) -> None:
    _set_reminders(gateway_run.client, [DEFAULT_ITEM])
    status, _ = _chat(
        gateway_run.llm_port,
        gateway_run.api_key,
        gateway_run.model,
        [{"role": "user", "content": "hello stream"}],
        stream=True,
    )
    assert status == 200, status
    call = _chat_calls(gateway_run)[-1]
    assert call.body["messages"][-1] == {
        "role": "user",
        "content": "hello stream\n\n" + reminder_block("a3f9", "默认提醒正文"),
    }


def test_non_string_content_is_handled_without_touching_other_fields(
    gateway_run: GatewayRun,
) -> None:
    _set_reminders(
        gateway_run.client,
        [
            DEFAULT_ITEM,
            {"id": "b008", "name": "用户", "role": "user", "text": "多模态提醒", "enabled": True},
            {
                "id": "c009",
                "name": "助手",
                "role": "assistant",
                "text": "助手提醒",
                "enabled": True,
            },
        ],
    )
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
        {
            "role": "system",
            "content": [{"type": "text", "text": "array system"}],
        },
        {
            "role": "user",
            "content": [
                {"type": "text", "text": "hello multimodal"},
                {"type": "image_url", "image_url": {"url": "https://example.test/cat.png"}},
            ],
        },
        {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {
                    "id": "call_1",
                    "type": "function",
                    "function": {"name": "get_weather", "arguments": '{"city":"Beijing"}'},
                }
            ],
        },
        {"role": "tool", "name": "get_weather", "content": "sunny", "tool_call_id": "call_1"},
    ]
    status, text = _post(
        gateway_run.llm_port,
        gateway_run.api_key,
        {"model": gateway_run.model, "messages": messages, "tools": tools},
    )
    assert status == 200, (status, text)
    call = _chat_calls(gateway_run)[-1]
    sent = call.body["messages"]
    # Array content: existing parts untouched, one managed text part appended.
    systems = [m for m in sent if m.get("role") == "system"]
    assert len(systems) == 1 and systems[0]["content"][0] == {
        "type": "text",
        "text": "array system",
    }
    assert len(systems[0]["content"]) == 2
    assert reminder_block("a3f9", "默认提醒正文") in systems[0]["content"][-1]["text"]
    users = [m for m in sent if m.get("role") == "user"]
    assert users[0]["content"][:2] == messages[1]["content"]
    assert len(users[0]["content"]) == 3
    assert reminder_block("b008", "多模态提醒") in users[0]["content"][-1]["text"]
    # Assistant content is null: skip injection and keep tool_calls/tool result intact.
    assistants = [m for m in sent if m.get("role") == "assistant"]
    assert assistants[0] == messages[2]
    tools_sent = [m for m in sent if m.get("role") == "tool"]
    assert tools_sent == [messages[3]]
    assert call.body["tools"] == tools


def test_global_request_body_raw_rewrite_runs_before_reminder_injection(
    gateway_run: GatewayRun,
) -> None:
    raw = (
        'toJson(json(request.body).with(b, b.merge({"messages": '
        'b["messages"].map(m, m["role"] == "user" '
        '? m.merge({"content": m["content"] + " [rewritten]"}) : m)})))'
    )
    saved = gateway_run.client.put(
        "/api/v1/policies",
        json={
            "config": {
                "transformations": {"global_rules": {"request_body_raw": raw}},
                "prompt_injection": {
                    "items": [
                        {
                            "id": "e00a",
                            "name": "后置提醒",
                            "role": "user",
                            "text": "改写之后才追加",
                            "enabled": True,
                        }
                    ]
                },
            }
        },
    )
    assert saved.status_code == 200, saved.text
    body = _chat_payload_ok(
        gateway_run,
        [{"role": "user", "content": "原始用户正文"}],
    )
    assert body["messages"] == [
        {
            "role": "user",
            "content": "原始用户正文 [rewritten]\n\n" + reminder_block("e00a", "改写之后才追加"),
        }
    ], body


def test_responses_endpoint_is_not_injected(gateway_run: GatewayRun) -> None:
    _set_reminders(gateway_run.client, [DEFAULT_ITEM])
    status, _ = _post(
        gateway_run.llm_port,
        gateway_run.api_key,
        {"model": gateway_run.model, "input": "hello responses"},
        path="/v1/responses",
    )
    assert status != 503, status
    calls = tuple(
        call for call in gateway_run.upstream.calls_for(LANE) if call.path.endswith("/responses")
    )
    assert len(calls) >= 1, gateway_run.upstream.calls
    for call in calls:
        assert "SLIPSTREAM-REMINDER:" not in json.dumps(call.body, ensure_ascii=False), call
        assert "messages" not in call.body, call
        assert call.body.get("input") == "hello responses", call.body


def test_native_messages_endpoint_is_not_injected(gateway_run: GatewayRun) -> None:
    _set_reminders(gateway_run.client, [DEFAULT_ITEM])
    payload = {
        "model": NATIVE_PUBLIC_MODELS["anthropic"],
        "max_tokens": 16,
        "messages": [{"role": "user", "content": "hello native messages"}],
    }
    before = len(_native_calls(gateway_run))
    status, text = _post(gateway_run.llm_port, gateway_run.api_key, payload, path="/v1/messages")
    calls = _native_calls(gateway_run)[before:]
    assert status != 503, (status, text)
    assert len(calls) == 1, calls
    assert calls[0].path.endswith("/v1/messages")
    assert calls[0].body["messages"] == payload["messages"]
    assert "SLIPSTREAM-REMINDER:" not in json.dumps(calls[0].body, ensure_ascii=False)


def test_native_generate_content_is_not_injected_or_503(gateway_run: GatewayRun) -> None:
    _set_reminders(gateway_run.client, [DEFAULT_ITEM])
    before = len(_native_calls(gateway_run))
    status, text = _post(
        gateway_run.llm_port,
        gateway_run.api_key,
        {
            "contents": [{"role": "user", "parts": [{"text": "hello native gemini"}]}],
            "systemInstruction": {"parts": [{"text": "customer system instruction"}]},
        },
        path="/v1beta/models/gemini-a:generateContent",
    )
    calls = _native_calls(gateway_run)[before:]
    assert status != 503, (status, text)
    assert len(calls) == 1, calls
    assert calls[0].path.endswith(":generateContent")
    assert calls[0].body["contents"] == [
        {"role": "user", "parts": [{"text": "hello native gemini"}]}
    ]
    assert "SLIPSTREAM-REMINDER:" not in json.dumps(calls[0].body, ensure_ascii=False)
