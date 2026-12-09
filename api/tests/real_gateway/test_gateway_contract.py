"""Ticket 43 (W2 甲-6): the real-gateway contract gate.

Run it explicitly; the default suite does not collect this directory
(norecursedirs in api/pyproject.toml), so a plain "pytest" never starts the
binary. The real_gateway marker is registered for filtering:

    cd api && python -m pytest tests/real_gateway

Why a gate and not a unit test: every case here starts the pinned agentgateway
1.7 binary on a loopback port (3800-3999) and drives one whole product flow
through the real admin API:

1. two mock upstreams (each on its own loopback port and base path) inside
   3800-3999;
2. the in-process platform from server.create_app, so the OTLP attempt receiver
   and the rendered config are the production ones, on a throw-away database;
3. real admin calls: create both upstreams, import their models, write catalog
   prices, author one public model by hand, apply the rollout, create the caller
   account with an opening balance and issue its client key;
4. the pinned binary runs from its own config directory;
5. one chat request per scenario: success, the five upstream failures, the
   streaming request, the same model name on two upstreams and the model that
   answers with a different name;
6. one production usage pull plus the billing pass (l05_service.usage_pull).

Assertions read the platform facts (usage events, ledger, attempt chain) and the
mock hit log. Expected values come from contract_data.py, not from the code
under test.

A missing binary fails the gate with a Chinese reason; it never skips.
"""

from __future__ import annotations

import json
import os
import socket
import sqlite3
import subprocess
import time
import urllib.error
import urllib.request
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import IO
from uuid import uuid4

import pytest
from contract_data import (
    ALPHA,
    BETA,
    EXPECTED_BALANCE_MICRO,
    EXPECTED_CHARGED_MICRO,
    FAILURE_SCENARIOS,
    HANDWRITTEN_PUBLIC,
    HANDWRITTEN_TARGET,
    INITIAL_BALANCE_MICRO,
    LANE_MODELS,
    MARKUP,
    PRICE_INPUT,
    PRICE_OUTPUT,
    SCENARIOS,
    SUCCESS_SCENARIOS,
    Scenario,
)
from fastapi.testclient import TestClient
from mock_upstream import Behaviour, MockUpstreams
from sqlalchemy import func, select
from sqlalchemy.orm import sessionmaker

import dialect
from conftest import make_admin, new_session_token
from l01_core.settings import get_settings, reset_settings_cache
from l03_adapters.agentgateway.deployment import LOG_DB_FILENAME, reset_deployment_cache
from l04_repo.orm import (
    GatewayUsageEventORM,
    LedgerEntryORM,
    PublicModelORM,
    RequestAttemptORM,
    UpstreamModelORM,
    UserORM,
)
from l05_service import usage_pull
from l05_service.attempts import get_attempts
from l06_api.adapter_factory import make_adapter
from l06_api.deps import SESSION_COOKIE
from server import create_app as create_platform_app

pytestmark = pytest.mark.real_gateway

#: Upstream path prefixes. Distinct prefixes keep the attempt attribution
#: unambiguous (telemetry.resolve_upstream() refuses to guess on a tie).
LANE_PREFIX = {ALPHA: "/alpha/v1", BETA: "/beta/v1"}

#: Every setting this gate changes; restored in teardown.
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
    """Everything the assertions need, built once per module."""

    factory: sessionmaker
    config_dir: Path
    binary: Path
    llm_port: int
    mock: MockUpstreams
    upstream_ids: dict[str, str]
    upstream_model_ids: dict[tuple[str, str], str]
    public_ids: dict[str, str]
    user_id: str
    api_key_id: str
    api_key: str
    responses: dict[str, int]
    first_pull: int
    second_pull: int


#: Next candidate in 3800-3999. Binding to port 0 hands out ephemeral ports far
#: above this window, so the gate scans the reserved range itself.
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
    if explicit:
        path = Path(explicit)
        if path.is_file():
            return path.resolve()
        pytest.fail(
            "AG_BINARY 指向的基座网关二进制不存在："
            + str(path)
            + "。这道门禁拿不到二进制就是失败，不会跳过。"
        )
    repo_root = Path(__file__).resolve().parents[3]
    pinned = repo_root / "ops" / "experiments" / "ag-lab" / "bin-e14" / "agentgateway.exe"
    if pinned.is_file():
        return pinned.resolve()
    pytest.fail(
        "找不到钉住的 agentgateway 1.7 二进制，这道真实网关门禁不能跳过。"
        "请设置 AG_BINARY 指向 ops/experiments/ag-lab/bin-e14/agentgateway.exe 的副本"
        "（Windows 上从主工作区符号链接启动的子进程可能无法写文件，先复制到本地再指过去），"
        "或确认 worktree 里 ops/experiments/ag-lab 的 junction 可用。找不到：" + str(pinned)
    )


def _behaviours() -> dict[str, Behaviour]:
    return {
        scenario.model: Behaviour(
            status=scenario.status,
            reported_model=scenario.reported_model,
            input_tokens=scenario.input_tokens,
            output_tokens=scenario.output_tokens,
        )
        for scenario in SCENARIOS
    }


def _terminate(process: subprocess.Popen[bytes] | None) -> None:
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=10)


def _start_gateway(
    binary: Path, config_dir: Path, llm_port: int, log_path: Path
) -> tuple[subprocess.Popen[bytes], IO[str]]:
    handle = open(log_path, "w", encoding="utf-8")
    process = subprocess.Popen(
        [str(binary), "-f", "config.yaml"],
        cwd=str(config_dir),
        stdout=handle,
        stderr=subprocess.STDOUT,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    deadline = time.monotonic() + 30.0
    while time.monotonic() < deadline:
        if process.poll() is not None:
            break
        with socket.socket() as probe:
            probe.settimeout(0.2)
            if probe.connect_ex(("127.0.0.1", llm_port)) == 0:
                return process, handle
        time.sleep(0.05)
    _terminate(process)
    handle.close()
    tail = log_path.read_text(encoding="utf-8", errors="replace")[-3000:]
    pytest.fail(
        f"钉住的基座网关没有在 127.0.0.1:{llm_port} 起监听（二进制 {binary}）。"
        "网关输出尾部：\n" + tail
    )


def _post_chat(llm_port: int, api_key: str, scenario: Scenario) -> int:
    payload = json.dumps(
        {
            "model": scenario.public,
            "messages": [{"role": "user", "content": "ping"}],
            "stream": scenario.stream,
        }
    ).encode()
    request = urllib.request.Request(
        f"http://127.0.0.1:{llm_port}/v1/chat/completions",
        data=payload,
        headers={"Authorization": "Bearer " + api_key, "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            response.read()
            return int(response.status)
    except urllib.error.HTTPError as exc:
        exc.read()
        return int(exc.code)


def _wait_for_attempts(factory: sessionmaker, expected: int, timeout: float = 40.0) -> int:
    deadline = time.monotonic() + timeout
    seen = -1
    while time.monotonic() < deadline:
        with factory() as session:
            seen = int(session.scalar(select(func.count()).select_from(RequestAttemptORM)) or 0)
        if seen >= expected:
            return seen
        time.sleep(0.2)
    pytest.fail(
        f"OTLP 尝试链只收到 {seen}/{expected} 条：基座网关的 tracing 没导出到进程内接收器？"
        "检查 SLIPSTREAM_AG_TRACE_HOST 与 config.yaml 里的 frontendPolicies.tracing。"
    )


def _wait_for_log_rows(db_path: Path, expected: int, timeout: float = 20.0) -> int:
    deadline = time.monotonic() + timeout
    seen = -1
    while time.monotonic() < deadline:
        if db_path.is_file():
            try:
                with sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True) as conn:
                    seen = int(conn.execute("SELECT COUNT(*) FROM request_logs").fetchone()[0])
            except sqlite3.Error:
                seen = -1
            if seen >= expected:
                return seen
        time.sleep(0.1)
    pytest.fail(
        f"基座网关的请求日志只有 {seen}/{expected} 行（{db_path}）：检查 config.logging.database"
        " 是否渲染成网关能写的路径，以及网关进程是否有写权限。"
    )


def _pull_usage(factory: sessionmaker) -> tuple[int, int]:
    adapter = make_adapter(get_settings())
    with factory() as session:
        first = usage_pull.pull_once(session, adapter)
        session.commit()
    adapter = make_adapter(get_settings())
    with factory() as session:
        second = usage_pull.pull_once(session, adapter)
        session.commit()
    return first, second


def _create_upstream(client: TestClient, lane: str, port: int) -> tuple[str, str]:
    response = client.post(
        "/api/v1/upstreams",
        json={
            "name": lane,
            "alias": "契约测试 " + lane,
            "base_url": f"http://127.0.0.1:{port}{LANE_PREFIX[lane]}",
            "api_style": "openai_chat",
            "api_key": "sk-upstream-" + lane,
        },
    )
    assert response.status_code == 201, response.text
    body = response.json()
    return str(body["id"]), str(body["name"])


@pytest.fixture(scope="module")
def gateway_run(tmp_path_factory: pytest.TempPathFactory) -> Iterator[GatewayRun]:
    binary = _resolve_binary()
    work = tmp_path_factory.mktemp("real-gateway")
    config_dir = work / "ag-config"
    config_dir.mkdir()
    log_path = work / "gateway.log"
    allocated: set[int] = set()
    ports = {lane: _free_port(allocated) for lane in LANE_MODELS}
    llm_port = _free_port(allocated)
    trace_port = _free_port(allocated)

    previous = {key: os.environ.get(key) for key in _ENV_KEYS}
    os.environ["AG_BINARY"] = str(binary)
    os.environ["SLIPSTREAM_AG_CONFIG_DIR"] = str(config_dir)
    os.environ["SLIPSTREAM_AG_LLM_PORT"] = str(llm_port)
    os.environ["SLIPSTREAM_AG_TRACE_HOST"] = f"http://127.0.0.1:{trace_port}"
    os.environ["SLIPSTREAM_AG_TRACE_BIND"] = "127.0.0.1"
    os.environ["SLIPSTREAM_AG_TRACE_PORT"] = str(trace_port)
    for key in (
        "SLIPSTREAM_AG_ADMIN_ADDR",
        "SLIPSTREAM_AG_STATS_ADDR",
        "SLIPSTREAM_AG_READINESS_ADDR",
    ):
        os.environ[key] = "off"
    reset_settings_cache()
    reset_deployment_cache()

    mock = MockUpstreams(ports, _behaviours())
    process: subprocess.Popen[bytes] | None = None
    log_handle: IO[str] | None = None
    try:
        with dialect.control_plane_engine() as engine:
            factory = sessionmaker(
                bind=engine, expire_on_commit=False, autoflush=False, future=True
            )
            app = create_platform_app(session_factory=factory, init_tables=False, jobs=False)
            admin_id = make_admin(factory, username="real-gw-" + uuid4().hex[:8])
            with TestClient(app) as client:
                receiver = app.state.agentgateway_telemetry
                assert receiver.running, "进程内 OTLP 接收器没起来，尝试链断言无从谈起"
                client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))

                upstream_ids: dict[str, str] = {}
                upstream_model_ids: dict[tuple[str, str], str] = {}
                public_ids: dict[str, str] = {}
                for lane in LANE_MODELS:
                    upstream_id, _ = _create_upstream(client, lane, ports[lane])
                    upstream_ids[lane] = upstream_id
                    imported = client.post(
                        f"/api/v1/upstreams/{upstream_id}/import-models",
                        json={"names": list(LANE_MODELS[lane]), "model_type": "chat"},
                    )
                    assert imported.status_code == 200, imported.text

                with factory() as session:
                    rows = session.scalars(select(UpstreamModelORM)).all()
                    lane_by_id = {upstream_id: lane for lane, upstream_id in upstream_ids.items()}
                    for row in rows:
                        upstream_model_ids[(lane_by_id[row.upstream_id], row.name)] = row.id
                assert set(upstream_model_ids) == {
                    (lane, model) for lane, models in LANE_MODELS.items() for model in models
                }

                for (lane, model), model_id in upstream_model_ids.items():
                    priced = client.patch(
                        f"/api/v1/upstream-models/{model_id}",
                        json={
                            "cost_input_per_1m": PRICE_INPUT,
                            "cost_output_per_1m": PRICE_OUTPUT,
                            "markup": MARKUP,
                        },
                    )
                    assert priced.status_code == 200, (lane, model, priced.text)

                handwritten = client.post(
                    "/api/v1/public-models",
                    json={
                        "name": HANDWRITTEN_PUBLIC,
                        "routing_mode": "failover",
                        "note": "ticket 43 手建公开模型",
                        "targets": [
                            {
                                "upstream_model_id": upstream_model_ids[HANDWRITTEN_TARGET],
                                "priority": 1,
                            }
                        ],
                    },
                )
                assert handwritten.status_code == 201, handwritten.text
                public_ids[HANDWRITTEN_PUBLIC] = str(handwritten.json()["id"])

                applied = client.post("/api/v1/config/apply", json={"reason": "ticket-43 契约测试"})
                assert applied.status_code == 200, applied.text
                assert applied.json()["status"] == "active"
                # The three management listeners must be off, and the data plane
                # must listen on the isolated port this gate picked.
                rendered = (config_dir / "config.yaml").read_text(encoding="utf-8")
                for key in ("adminAddr", "statsAddr", "readinessAddr"):
                    assert f'{key}: "off"' in rendered, rendered
                assert f"port: {llm_port}" in rendered, rendered

                user = client.post(
                    "/api/v1/users",
                    json={
                        "name": "契约测试调用方",
                        "username": "caller-" + uuid4().hex[:8],
                        "password": "Contract-Pw-2026",
                        "balance_micro": INITIAL_BALANCE_MICRO,
                        "role": "customer",
                    },
                )
                assert user.status_code == 201, user.text
                user_id = str(user.json()["id"])
                issued = client.post(
                    f"/api/v1/users/{user_id}/api-keys",
                    json={
                        "user_id": user_id,
                        "name": "real-gateway-contract",
                    },
                )
                assert issued.status_code == 201, issued.text
                key_body = issued.json()
                api_key = str(key_body["key"])
                api_key_id = str(key_body["id"])

                with factory() as session:
                    publics = session.scalars(select(PublicModelORM)).all()
                    by_name = {row.name: row.id for row in publics}
                for lane, models in LANE_MODELS.items():
                    for model in models:
                        name = f"{lane}/{model}"
                        assert name in by_name, "导入模型没有自动暴露公开模型：" + name
                        public_ids[name] = by_name[name]

                process, log_handle = _start_gateway(binary, config_dir, llm_port, log_path)
                responses = {
                    scenario.public: _post_chat(llm_port, api_key, scenario)
                    for scenario in SCENARIOS
                }
                attempts = _wait_for_attempts(factory, len(SCENARIOS))
                assert attempts == len(SCENARIOS), (
                    f"尝试链有 {attempts} 条，期望 {len(SCENARIOS)} 条：只允许真实上游调用，"
                    "不得把内部调用或重试算进来"
                )
                rows_seen = _wait_for_log_rows(config_dir / LOG_DB_FILENAME, len(SCENARIOS))
                assert rows_seen == len(SCENARIOS), (
                    f"request_logs 有 {rows_seen} 行，期望 {len(SCENARIOS)} 行"
                )
                first_pull, second_pull = _pull_usage(factory)
                yield GatewayRun(
                    factory=factory,
                    config_dir=config_dir,
                    binary=binary,
                    llm_port=llm_port,
                    mock=mock,
                    upstream_ids=upstream_ids,
                    upstream_model_ids=upstream_model_ids,
                    public_ids=public_ids,
                    user_id=user_id,
                    api_key_id=api_key_id,
                    api_key=api_key,
                    responses=responses,
                    first_pull=first_pull,
                    second_pull=second_pull,
                )
    finally:
        _terminate(process)
        if log_handle is not None:
            log_handle.close()
        mock.close()
        for key, value in previous.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        reset_settings_cache()
        reset_deployment_cache()


def _events(run: GatewayRun) -> dict[str, GatewayUsageEventORM]:
    with run.factory() as session:
        rows = session.scalars(select(GatewayUsageEventORM)).all()
    by_public: dict[str, list[GatewayUsageEventORM]] = {}
    for row in rows:
        by_public.setdefault(row.requested_model, []).append(row)
    assert {name: len(items) for name, items in by_public.items()} == {
        scenario.public: 1 for scenario in SCENARIOS
    }
    return {name: items[0] for name, items in by_public.items()}


def test_every_request_lands_exactly_one_usage_event(gateway_run: GatewayRun) -> None:
    assert gateway_run.responses == {scenario.public: scenario.status for scenario in SCENARIOS}
    events = _events(gateway_run)
    assert gateway_run.first_pull == len(SCENARIOS)
    assert gateway_run.second_pull == 0
    for scenario in SCENARIOS:
        event = events[scenario.public]
        assert event.http_status == scenario.status
        assert event.requested_model == scenario.public
        assert event.public_model == scenario.public
        assert event.correlation_key, "correlation_key 为空，尝试链无法与用量事件 join"


def test_public_models_are_attributed_by_the_client_model_name(gateway_run: GatewayRun) -> None:
    events = _events(gateway_run)
    for scenario in SCENARIOS:
        assert events[scenario.public].public_model_id == gateway_run.public_ids[scenario.public]
    alpha_shared = gateway_run.public_ids[f"{ALPHA}/shared-model"]
    beta_shared = gateway_run.public_ids[f"{BETA}/shared-model"]
    assert alpha_shared != beta_shared
    assert gateway_run.public_ids[HANDWRITTEN_PUBLIC] != alpha_shared
    with gateway_run.factory() as session:
        handwritten = session.get(PublicModelORM, gateway_run.public_ids[HANDWRITTEN_PUBLIC])
        auto = session.get(PublicModelORM, alpha_shared)
        assert handwritten is not None and handwritten.auto_generated is False
        assert auto is not None and auto.auto_generated is True


def test_upstream_attribution_uses_request_model_and_access_point(gateway_run: GatewayRun) -> None:
    events = _events(gateway_run)
    for scenario in SCENARIOS:
        event = events[scenario.public]
        assert event.request_upstream_model == scenario.model
        assert event.upstream_model == scenario.reported_model
        assert (
            event.upstream_model_id
            == gateway_run.upstream_model_ids[(scenario.lane, scenario.model)]
        )
        assert event.upstream_name == f"{gateway_run.upstream_ids[scenario.lane]}#1"
        assert event.api_key_id == gateway_run.api_key_id
        assert event.api_key_name == "real-gateway-contract"
    # The answer name differs from the requested one and is not priced; the
    # request name stays the identity used for cost attribution.
    alias = events[f"{ALPHA}/alias-model"]
    assert alias.request_upstream_model == "alias-model"
    assert alias.upstream_model == "alias-model-served-v2"
    # The same model name on two upstreams resolves to two different rows.
    assert (
        events[f"{ALPHA}/shared-model"].upstream_model_id
        != events[f"{BETA}/shared-model"].upstream_model_id
    )


def test_cost_and_charge_follow_the_catalog_price(gateway_run: GatewayRun) -> None:
    events = _events(gateway_run)
    for scenario in SUCCESS_SCENARIOS:
        event = events[scenario.public]
        assert event.cost_status == "ok"
        assert event.cost_amount_micro == scenario.cost_micro
        assert event.cost_currency == "USD"
        assert event.charge_status == "ok"
        assert event.charge_amount_micro == scenario.charge_micro
        assert event.charge_currency == "USD"
        assert event.charge_user_id == gateway_run.user_id


def test_upstream_failures_cost_zero_and_never_charge(gateway_run: GatewayRun) -> None:
    events = _events(gateway_run)
    for scenario in FAILURE_SCENARIOS:
        event = events[scenario.public]
        assert event.http_status == scenario.status
        assert event.input_tokens == 0 and event.output_tokens == 0
        assert event.cost_status == "ok"
        assert event.cost_amount_micro == 0
        assert event.cost_currency == ""
        assert event.charge_status == ""
        assert event.charge_amount_micro is None
        assert event.charge_user_id is None


def test_streaming_request_bills_its_usage(gateway_run: GatewayRun) -> None:
    event = _events(gateway_run)[f"{ALPHA}/stream-model"]
    assert event.http_status == 200
    assert (event.input_tokens, event.output_tokens) == (9, 4)
    assert event.cost_amount_micro == 42
    assert event.charge_amount_micro == 50
    # The gateway log does not record whether a request streamed (decision ticket
    # 23, open item); the column must stay unknown instead of guessing.
    assert event.is_stream is None


def test_charges_reach_the_ledger_and_the_balance(gateway_run: GatewayRun) -> None:
    events = _events(gateway_run)
    charged = {scenario.public: scenario.charge_micro for scenario in SUCCESS_SCENARIOS}
    with gateway_run.factory() as session:
        entries = session.scalars(
            select(LedgerEntryORM).where(LedgerEntryORM.user_id == gateway_run.user_id)
        ).all()
        user = session.get(UserORM, gateway_run.user_id)
    charge_entries = [entry for entry in entries if entry.ref_type == "usage_event"]
    assert len(charge_entries) == len(charged)
    assert {entry.ref_id for entry in charge_entries} == {
        events[public].event_id for public in charged
    }
    assert {entry.ref_id: entry.delta_micro for entry in charge_entries} == {
        events[public].event_id: -amount for public, amount in charged.items()
    }
    assert all(entry.kind == "charge" and entry.created_by == "billing" for entry in charge_entries)
    assert sum(entry.delta_micro for entry in charge_entries) == -EXPECTED_CHARGED_MICRO
    assert user is not None
    assert user.balance_micro == EXPECTED_BALANCE_MICRO


def test_attempt_chain_holds_only_real_upstream_calls(gateway_run: GatewayRun) -> None:
    events = _events(gateway_run)
    with gateway_run.factory() as session:
        attempts = session.scalars(select(RequestAttemptORM)).all()
        assert len(attempts) == len(SCENARIOS)
        for scenario in SCENARIOS:
            chain = get_attempts(session, events[scenario.public].correlation_key)
            assert [attempt.attempt_no for attempt in chain] == [1]
            attempt = chain[0]
            assert attempt.upstream_ref == f"{gateway_run.upstream_ids[scenario.lane]}#1"
            assert attempt.model == scenario.model
            assert attempt.status_code == scenario.status
            assert attempt.outcome == ("success" if scenario.status < 400 else "error")
            assert attempt.adapter_id == "agentgateway"
    calls = gateway_run.mock.calls
    assert len(calls) == len(SCENARIOS)
    for scenario in SCENARIOS:
        hits = [
            call
            for call in calls
            if (call.lane, call.model, call.stream)
            == (scenario.lane, scenario.model, scenario.stream)
        ]
        assert len(hits) == 1, f"{scenario.public} 的上游命中次数不是 1：{hits}"
