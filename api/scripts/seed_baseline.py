"""W6 基准造数（票 70，工作包 A）：一条命令造出基准数据量的临时库。

只往「空的临时库」写，三条守卫（票面与红线 1）：

* 目标库地址必须显式给（--database-url），不给就 argparse 退出 2；
* 指向默认数据目录（路径里有 .data_store）一律拒绝——那是用户实例数据；
* 目标库已经存在且有内容、或者已经有表，一律拒绝——只允许空临时库；
* 空库先跑 Alembic 到最新，再灌数据。

灌出来的东西就是 ADR-042 的基准量级：100 万条用量事件（过去 30 天，带成本组与
收费组，留少量待补价，一部分带原始附件）、10 万条尝试链、1 万条余额流水；配置面
3 个上游共 300 个上游模型、每个上游若干把上游密钥、50 个用户各 1..3 把连接密钥、
40 个公开模型、一批可用性规则，另加一份审计流水让审计页第 1 页有真实数据。

回执（标准输出或 --json）写明本机耗时、库体积与每张表的行数。

用法（在 api/ 目录下）：

    PYTHONPATH=src .venv/Scripts/python.exe scripts/seed_baseline.py \
        --database-url sqlite:///C:/temp/slipstream-baseline.db

    # 调小规模做冒烟
    ... --database-url sqlite:///C:/temp/small.db --usage-events 5000 --attempt-chains 500

灌完的库可以直接喂给 api/tests/perf_baseline.py --database-url；用完自己删。
"""

from __future__ import annotations

import argparse
import json
import random
import sqlite3
import sys
import time
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from sqlalchemy import inspect, text  # noqa: E402
from sqlalchemy.engine import URL, make_url  # noqa: E402
from sqlalchemy.exc import SQLAlchemyError  # noqa: E402

from l01_core.crypto import AesGcmBox, SecretBox  # noqa: E402
from l01_core.ids import new_id  # noqa: E402
from l01_core.settings import Settings  # noqa: E402
from l01_core.timeutil import now_ms  # noqa: E402
from l04_repo.base import init_db, make_engine, make_sessionmaker  # noqa: E402
from l04_repo.orm import (  # noqa: E402
    AuditLogORM,
    AvailabilityRuleORM,
    GatewayUsageEventORM,
    LedgerEntryORM,
    ModelTargetORM,
    PublicModelORM,
    RequestAttemptORM,
    UpstreamModelORM,
    UpstreamORM,
    UsageEventPayloadORM,
    UserORM,
)
from l04_repo.repository import ensure_settings_row  # noqa: E402
from l05_service import auth, client_keys, crud, prices, roles, upstream_ops  # noqa: E402
from l05_service.log_result import classify_log_result  # noqa: E402
from l05_service.pricing import (  # noqa: E402
    cost_micro,
    spend_micro,
)

DAY_MS = 86_400_000
SPAN_DAYS = 30
SEED_ACTOR = "seed-baseline"
DEFAULT_ADMIN_PASSWORD = "perf-admin-2026"
PUBLIC_MODEL_COUNT = 40
USER_COUNT = 50
RULES_COUNT = 12
#: 挂在「待删除的历史上游模型」上的事件比例（一成 ≈ 10 万条）。
LEGACY_EVENT_PERCENT = 10
#: 待补价事件：路由到没定价的上游模型上，约 2%。
UNPRICED_EVENT_PERCENT = 2
#: 带原始附件的事件：约 2%。
PAYLOAD_EVENT_PERCENT = 2
LEGACY_MODEL_NAME = "legacy-history-001"


@dataclass(frozen=True)
class UpstreamPlan:
    """一个上游渠道的造数计划（名称即上游 name，必须全局唯一）。"""

    name: str
    base_url: str
    api_style: str
    api_keys: tuple[str, ...]
    models: int


UPSTREAM_PLANS: tuple[UpstreamPlan, ...] = (
    UpstreamPlan(
        name="perf-openai",
        base_url="https://api.perf-openai.example/v1",
        api_style="openai_chat",
        api_keys=("sk-perf-openai-01", "sk-perf-openai-02", "sk-perf-openai-03"),
        models=120,
    ),
    UpstreamPlan(
        name="perf-anthropic",
        base_url="https://api.perf-anthropic.example/v1",
        api_style="anthropic_messages",
        api_keys=("sk-perf-anthropic-01", "sk-perf-anthropic-02"),
        models=100,
    ),
    UpstreamPlan(
        name="perf-local",
        base_url="http://127.0.0.1:8910/v1",
        api_style="openai_chat",
        api_keys=("sk-perf-local-01",),
        models=80,
    ),
)

#: 没定价的上游模型（待补价场景）：总模型表里的位置。
UNPRICED_POSITIONS = frozenset({7, 61, 123, 178, 233, 289})


class Refused(RuntimeError):
    """目标库不是可以随便写的临时库。"""


@dataclass
class ModelRow:
    """事件生成用的上游模型快照（不碰 ORM 对象，避免会话状态拖慢批量插入）。"""

    model_id: str
    upstream_index: int
    upstream_name: str
    name: str
    model_type: str
    cost_input: int | None
    cost_output: int | None
    cache_read: int | None
    cache_write: int | None
    markup_bp: int


@dataclass
class PublicRow:
    """公开模型快照：事件按它的成员（上游模型）路由。"""

    public_id: str
    name: str
    targets: list[ModelRow]


# ---------------------------------------------------------------------------
# 守卫与迁移
# ---------------------------------------------------------------------------


def _sqlite_file(url: URL) -> Path | None:
    if url.get_backend_name() != "sqlite":
        return None
    database = url.database or ""
    if not database or database == ":memory:":
        return None
    path = Path(database).expanduser()
    if not path.is_absolute():
        path = (Path.cwd() / path).resolve()
    return path


def check_target(database_url: str) -> None:
    """拒绝一切不是「空临时库」的目标；通过则说明可以开写。

    顺序有讲究：先看数据目录（红线 1），再看库里的表（票面点名要拒的那类），
    最后才看文件本身——这样「已有表」拿到的是准确的拒绝理由，而不是笼统的
    「文件已存在」。
    """
    url = make_url(database_url)
    path = _sqlite_file(url)
    if path is not None and any(part.lower() == ".data_store" for part in path.parts):
        raise Refused(
            f"目标 {path} 在默认数据目录 .data_store 下——那是用户实例数据（红线 1），"
            "基准造数只写临时库"
        )
    # 先记住「动手之前」的样子：连接 SQLite 会把文件建出来（WAL 头一页），
    # 事后再看文件大小就分不清是本来就有的，还是自己刚碰出来的。
    existed_before = path is not None and path.exists()
    size_before = path.stat().st_size if existed_before and path is not None else 0
    engine = make_engine(database_url)
    try:
        try:
            tables = inspect(engine).get_table_names()
        except SQLAlchemyError:
            raise Refused(
                f"目标 {path} 已存在但不是可读的 SQLite 库——基准造数只写全新的空临时库"
            ) from None
    finally:
        engine.dispose()
    if tables:
        sample = ", ".join(sorted(tables)[:5])
        raise Refused(
            f"目标库已有表（{len(tables)} 张，例如 {sample}）——只允许空库；"
            "基准造数会跑迁移并灌入百万级数据，不碰任何已有库"
        )
    if existed_before and size_before > 0:
        raise Refused(
            f"目标 {path} 已存在（{size_before} 字节）——基准造数只写全新的空临时库，换个文件名再来"
        )


# ---------------------------------------------------------------------------
# 批量插入：SQLite 用原生连接（关外键、关同步），其它数据库走 SQLAlchemy Core
# ---------------------------------------------------------------------------


def _adapt(value: Any) -> Any:
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return value


class _BulkWriter:
    """把一个表的行按批写进去；调用方负责分块，避免一次持有百万行。"""

    def __init__(self, engine: Any, database_url: str) -> None:
        url = make_url(database_url)
        self._path = _sqlite_file(url)
        self._engine = engine
        self._raw: sqlite3.Connection | None = None
        self._columns: dict[str, list[str]] = {}
        if self._path is not None:
            self._raw = sqlite3.connect(str(self._path))
            self._raw.execute("PRAGMA journal_mode=WAL")
            # 造数阶段：外键在最后统一用 PRAGMA foreign_key_check 复核，
            # 关掉逐行检查让百万行插入保持分钟级。
            self._raw.execute("PRAGMA foreign_keys=OFF")
            self._raw.execute("PRAGMA synchronous=OFF")

    def insert(self, table: Any, rows: Iterable[dict[str, Any]]) -> int:
        batch = list(rows)
        if not batch:
            return 0
        if self._raw is not None:
            columns = self._columns.setdefault(
                table.name, [column.name for column in table.columns]
            )
            quoted = ", ".join(f'"{name}"' for name in columns)
            placeholders = ", ".join("?" for _ in columns)
            statement = f'INSERT INTO "{table.name}" ({quoted}) VALUES ({placeholders})'
            self._raw.executemany(statement, [[_adapt(row[c]) for c in columns] for row in batch])
        else:
            with self._engine.begin() as connection:
                connection.execute(table.insert(), batch)
        return len(batch)

    def commit(self) -> None:
        if self._raw is not None:
            self._raw.commit()

    def close(self) -> None:
        if self._raw is not None:
            self._raw.commit()
            self._raw.close()
            self._raw = None


def _chunks(items: Iterable[dict[str, Any]], size: int) -> Iterator[list[dict[str, Any]]]:
    buffer: list[dict[str, Any]] = []
    for item in items:
        buffer.append(item)
        if len(buffer) >= size:
            yield buffer
            buffer = []
    if buffer:
        yield buffer


class _Picker:
    """按权重抽一个下标；比 random.choices 每次建前缀表快得多。"""

    def __init__(self, weights: list[int]) -> None:
        self._cumulative: list[int] = []
        total = 0
        for weight in weights:
            total += max(int(weight), 0)
            self._cumulative.append(total)
        self._total = total

    def pick(self, rng: random.Random) -> int:
        roll = rng.random() * self._total
        low, high = 0, len(self._cumulative) - 1
        while low < high:
            mid = (low + high) // 2
            if roll < self._cumulative[mid]:
                high = mid
            else:
                low = mid + 1
        return low


# ---------------------------------------------------------------------------
# 配置面
# ---------------------------------------------------------------------------


def _model_name(plan: UpstreamPlan, seq: int) -> str:
    if plan.name == "perf-local" and seq == 0:
        return LEGACY_MODEL_NAME
    return f"{plan.name}-{seq:03d}"


def _seed_config(
    session: Any, rng: random.Random, now: int
) -> tuple[list[UpstreamORM], list[ModelRow], list[PublicRow], list[dict[str, Any]]]:
    """上游、上游模型、公开模型与成员、可用性规则、设置行。"""
    secret_box = SecretBox(Settings().secret_key)
    upstreams: list[UpstreamORM] = []
    for plan in UPSTREAM_PLANS:
        upstream = crud.create_upstream(
            session,
            base_url=plan.base_url,
            api_style=plan.api_style,
            api_key=plan.api_keys[0],
            secret_box=secret_box,
            name=plan.name,
            alias=plan.name,
            actor=SEED_ACTOR,
        )
        for index, api_key in enumerate(plan.api_keys[1:], start=2):
            upstream_ops.add_key(
                session,
                upstream,
                label=f"密钥 {index}",
                api_key=api_key,
                secret_box=secret_box,
                actor=SEED_ACTOR,
            )
        upstreams.append(upstream)

    models: list[ModelRow] = []
    position = 0
    upstream_models: list[UpstreamModelORM] = []
    for upstream_index, (plan, upstream) in enumerate(zip(UPSTREAM_PLANS, upstreams, strict=True)):
        for seq in range(plan.models):
            name = _model_name(plan, seq)
            model_type = "embedding" if (upstream_index == 1 and seq % 20 == 19) else "chat"
            priced = position not in UNPRICED_POSITIONS
            cost_input = rng.choice([200_000, 500_000, 900_000, 2_000_000]) if priced else None
            cost_output = cost_input * 4 if cost_input is not None else None
            cache_read = cost_input // 10 if cost_input is not None else None
            cache_write = cost_input // 8 if cost_input is not None else None
            markup_bp = 12_000
            model_id = new_id("umdl")
            upstream_models.append(
                UpstreamModelORM(
                    id=model_id,
                    upstream_id=upstream.id,
                    name=name,
                    model_type=model_type,
                    model_type_source="default",
                    parameters_json="",
                    enabled=True,
                    cost_input_per_1m_micro=cost_input,
                    cost_output_per_1m_micro=cost_output,
                    cache_read_per_1m_micro=cache_read,
                    cache_write_per_1m_micro=cache_write,
                    markup_bp=markup_bp,
                    version=1,
                    created_at_ms=now - 40 * DAY_MS,
                    updated_at_ms=now - 40 * DAY_MS,
                )
            )
            models.append(
                ModelRow(
                    model_id=model_id,
                    upstream_index=upstream_index,
                    upstream_name=upstream.name,
                    name=name,
                    model_type=model_type,
                    cost_input=cost_input,
                    cost_output=cost_output,
                    cache_read=cache_read,
                    cache_write=cache_write,
                    markup_bp=markup_bp,
                )
            )
            position += 1
    session.add_all(upstream_models)
    session.flush()

    # 事件只走「有价的、被公开模型引用的」模型；历史模型与待补价模型单独出流量。
    candidate_models = [
        model
        for model in models
        if model.cost_input is not None and model.name != LEGACY_MODEL_NAME
    ]
    rng.shuffle(candidate_models)
    public_models: list[PublicRow] = []
    public_rows: list[PublicModelORM] = []
    target_rows: list[ModelTargetORM] = []
    cursor = 0
    for index in range(PUBLIC_MODEL_COUNT):
        public_id = new_id("pmdl")
        name = f"perf-public-{index + 1:02d}"
        routing_mode = "weighted" if index % 8 == 7 else "failover"
        public_rows.append(
            PublicModelORM(
                id=public_id,
                name=name,
                routing_mode=routing_mode,
                enabled=True,
                note="W6 基准数据",
                auto_generated=False,
                version=1,
                created_at_ms=now - 35 * DAY_MS,
                updated_at_ms=now - 35 * DAY_MS,
            )
        )
        members = candidate_models[cursor : cursor + (1 + index % 3)]
        cursor += len(members)
        targets: list[ModelRow] = []
        for priority, member in enumerate(members, start=1):
            weight = 0
            if routing_mode == "weighted":
                weight = 100 // len(members)
            target_rows.append(
                ModelTargetORM(
                    id=new_id("mtgt"),
                    public_model_id=public_id,
                    upstream_model_id=member.model_id,
                    priority=priority if routing_mode == "failover" else 0,
                    weight=weight,
                    when_expr="",
                    enabled=True,
                    created_at_ms=now - 35 * DAY_MS,
                )
            )
            targets.append(member)
        public_models.append(PublicRow(public_id=public_id, name=name, targets=targets))
    session.add_all(public_rows)
    session.flush()
    session.add_all(target_rows)
    session.flush()

    # 一批可用性规则：封禁与冷却，覆盖四种 owner。
    rules: list[dict[str, Any]] = []
    for index in range(RULES_COUNT):
        kind = "cooldown" if index % 3 == 2 else "ban"
        rule: dict[str, Any] = {
            "id": new_id("rule"),
            "kind": kind,
            "recurrence": "once" if kind == "cooldown" else None,
            "expires_at_ms": (now - 2 * DAY_MS + index * 3_600_000) if kind == "cooldown" else None,
            "schedule_json": None,
            "skip_until_ms": 0,
            "skip_set_at_ms": 0,
            "note": "W6 基准数据",
            "version": 1,
            "created_at_ms": now - (index + 1) * DAY_MS,
            "updated_at_ms": now - (index + 1) * DAY_MS,
            "upstream_id": None,
            "upstream_model_id": None,
            "public_model_id": None,
            "model_target_id": None,
        }
        if index < 6:
            rule["model_target_id"] = target_rows[index].id
        elif index < 9:
            rule["upstream_model_id"] = candidate_models[index].model_id
        elif index < 11:
            rule["upstream_id"] = upstreams[index - 9].id
        else:
            rule["public_model_id"] = public_rows[0].id
        rules.append(rule)
    session.add_all([AvailabilityRuleORM(**rule) for rule in rules])
    session.flush()
    return upstreams, models, public_models, rules


def _seed_users(
    session: Any, rng: random.Random, now: int
) -> tuple[list[UserORM], dict[str, list[tuple[str, str]]]]:
    """50 个用户（第 0 个是测量用的管理员），每人 1..3 把连接密钥。"""
    password_hash = auth.hash_password(DEFAULT_ADMIN_PASSWORD)
    aes_box = AesGcmBox(Settings().secret_key)
    users: list[UserORM] = []
    keys_by_user: dict[str, list[tuple[str, str]]] = {}
    for index in range(USER_COUNT):
        is_admin = index == 0
        user = UserORM(
            id=new_id("usr"),
            name="基准管理员" if is_admin else f"基准用户 {index:02d}",
            username="perf-admin" if is_admin else f"perf-user-{index:02d}",
            password_hash=password_hash,
            balance_micro=0,
            role="admin" if is_admin else "customer",
            parent_user_id=None,
            status="active",
            preferences_json="{}",
            version=1,
            created_at_ms=now - (SPAN_DAYS + 5) * DAY_MS,
            updated_at_ms=now - (SPAN_DAYS + 5) * DAY_MS,
        )
        session.add(user)
        session.flush()
        users.append(user)
        count = rng.randint(1, 3)
        keys: list[tuple[str, str]] = []
        for _ in range(count):
            issued = client_keys.issue_client_key(session, user_id=user.id, box=aes_box, length=64)
            keys.append((issued.key_id, "密钥 1"))
        keys_by_user[user.id] = keys
    return users, keys_by_user


# ---------------------------------------------------------------------------
# 大表：用量事件 / 附件 / 尝试链 / 余额流水 / 审计
# ---------------------------------------------------------------------------

_HOUR_WEIGHTS = (3, 2, 1, 1, 1, 2, 5, 9, 14, 16, 16, 15, 13, 14, 15, 14, 13, 12, 10, 8, 7, 6, 5, 4)


def _event_timestamp(rng: random.Random, base_now: int) -> int:
    """过去 30 天的分布：日间峰 + 夜间低谷。"""
    day = rng.randrange(SPAN_DAYS)
    hour = rng.choices(range(24), weights=_HOUR_WEIGHTS)[0]
    return base_now - (SPAN_DAYS - day) * DAY_MS + hour * 3_600_000 + rng.randrange(0, 3_600_000)


def _iter_events(
    args: argparse.Namespace,
    rng: random.Random,
    base_now: int,
    models: list[ModelRow],
    public_models: list[PublicRow],
    users: list[UserORM],
    keys_by_user: dict[str, list[tuple[str, str]]],
) -> Iterator[tuple[dict[str, Any], dict[str, Any] | None, dict[str, Any] | None]]:
    """一轮生成一条事件；顺带产出附件行与尝试链种子。"""
    legacy = next(model for model in models if model.name == LEGACY_MODEL_NAME)
    unpriced = [model for model in models if model.cost_input is None]
    public_picker = _Picker([1 + index % 5 for index in range(len(public_models))])
    user_picker = _Picker([1] * len(users))
    unpriced_picker = _Picker([1] * len(unpriced))
    for index in range(args.usage_events):
        started = _event_timestamp(rng, base_now)
        duration = rng.randint(280, 5_200)
        started = min(started, base_now - duration - 60_000)
        roll = rng.random()
        if roll < LEGACY_EVENT_PERCENT / 100:
            public: PublicRow | None = None
            model = legacy
            requested = LEGACY_MODEL_NAME
        elif roll < (LEGACY_EVENT_PERCENT + UNPRICED_EVENT_PERCENT) / 100:
            public = None
            model = unpriced[unpriced_picker.pick(rng)]
            requested = model.name
        else:
            public = public_models[public_picker.pick(rng)]
            model = public.targets[rng.randrange(len(public.targets))]
            requested = public.name
        user = users[user_picker.pick(rng)]
        key_id, key_name = keys_by_user[user.id][rng.randrange(len(keys_by_user[user.id]))]
        is_embedding = model.model_type == "embedding"
        input_tokens = rng.randint(160, 900) if is_embedding else rng.randint(200, 4_000)
        output_tokens = 0 if is_embedding else rng.randint(40, 1_500)
        cache_read = (
            0 if is_embedding else (rng.randint(0, input_tokens // 3) if rng.random() < 0.3 else 0)
        )
        cache_write = 0 if is_embedding else (rng.randint(0, 200) if rng.random() < 0.05 else 0)
        status_roll = rng.random()
        if status_roll < 0.96:
            status, error = 200, ""
        elif status_roll < 0.985:
            status, error = 500, "upstream returned 500 (baseline)"
        else:
            status, error = 429, "upstream rate limited (baseline)"
        is_stream = rng.random() < 0.7
        ttft = rng.randint(80, 1_400) if (is_stream and not is_embedding) else 0
        total_tokens = input_tokens + output_tokens
        cost_amount: int | None = None
        cost_status = "ok"
        charge_amount: int | None = None
        charge_status = ""
        charge_user_id: str | None = None
        if status != 200:
            cost_amount = 0
        else:
            cost_amount = cost_micro(
                input_tokens,
                output_tokens,
                model.cost_input,
                model.cost_output,
                cache_read_tokens=cache_read,
                cache_write_tokens=cache_write,
                cache_read_per_1m_micro=model.cache_read,
                cache_write_per_1m_micro=model.cache_write,
            )
            if cost_amount is None:
                cost_status = "unpriced"
            else:
                spend = spend_micro(cost_amount, model.markup_bp)
                if spend is None:
                    charge_status = "unpriced"
                else:
                    charge_status = "free" if spend == 0 else "ok"
                    charge_amount = spend
                    charge_user_id = user.id
        correlation = ""
        chain_seed: dict[str, Any] | None = None
        if index < args.attempt_chains:
            correlation = f"perf-trace-{index:06d}"
            chain_seed = {
                "correlation_key": correlation,
                "started_at_ms": started,
                "duration_ms": duration,
                "upstream_ref": f"{model.upstream_name}#1",
                "upstream_model": model.name,
                "status_code": status,
            }
        event_id = f"perf-evt-{index:08d}"
        payload_row: dict[str, Any] | None = None
        if index % 100 < PAYLOAD_EVENT_PERCENT:
            body = {
                "request": {
                    "model": requested,
                    "stream": is_stream,
                    "messages": [
                        {"role": "system", "content": "you are a helpful assistant (baseline)"},
                        {"role": "user", "content": f"基准请求 #{index}：请概括这段文本的要点。"},
                    ],
                },
                "response": {
                    "id": f"chatcmpl-{index:08d}",
                    "model": requested,
                    "usage": {
                        "prompt_tokens": input_tokens,
                        "completion_tokens": output_tokens,
                        "total_tokens": total_tokens,
                    },
                },
            }
            payload_row = {
                "event_id": event_id,
                "payload": body,
                "bytes": len(json.dumps(body, ensure_ascii=False).encode("utf-8")),
                "created_at_ms": started + 1_000,
            }
        event = {
            "event_id": event_id,
            "started_at_ms": started,
            "completed_at_ms": started + duration,
            "duration_ms": duration,
            "time_to_first_token_ms": ttft,
            "http_status": status,
            "requested_model": requested,
            "public_model_id": public.public_id if public is not None else None,
            "public_model": public.name if public is not None else "",
            "upstream_model_id": model.model_id,
            "request_upstream_model": model.name,
            "upstream_model": model.name,
            "upstream_name": model.upstream_name,
            "api_key_id": key_id,
            "api_key_name": key_name,
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "total_tokens": total_tokens,
            "cache_read_tokens": cache_read,
            "cache_write_tokens": cache_write,
            "error": error,
            # 分类和线上入库用同一处规则（l05_service.log_result）：5xx 归上游
            # 错误，4xx 是调用方自己的错、成功请求不归类——基准库里分类这一列
            # 不是随手填空，查日志分类筛选时量的就是真实形状。
            "result_kind": classify_log_result(http_status=status, error=error).kind,
            "is_auth_failure": False,
            "source_addr": "",
            "http_path": "",
            "http_method": "",
            "user_agent_name": "",
            "has_payload": payload_row is not None,
            "is_stream": is_stream,
            "correlation_key": correlation,
            "ingested_at_ms": min(started + 2_000, base_now),
            "billed_at_ms": min(started + 60_000, base_now),
            "cost_status": cost_status,
            "cost_amount_micro": cost_amount if cost_status != "unpriced" else None,
            "cost_currency": "USD" if cost_status != "unpriced" else "",
            "charge_status": charge_status,
            "charge_amount_micro": charge_amount,
            "charge_currency": "USD" if charge_amount is not None else "",
            "charge_user_id": charge_user_id,
        }
        yield event, payload_row, chain_seed


def _iter_attempts(rng: random.Random, chains: list[dict[str, Any]]) -> Iterator[dict[str, Any]]:
    """每条链 1..3 次尝试；前一次失败才有下一次（真实的重试链形状）。"""
    for chain in chains:
        attempts = 1
        if rng.random() < 0.4:
            attempts += 1
        if attempts > 1 and rng.random() < 0.15:
            attempts += 1
        started = chain["started_at_ms"]
        for attempt_no in range(1, attempts + 1):
            last = attempt_no == attempts
            duration = max(chain["duration_ms"] // attempts, 120)
            if last:
                status = chain["status_code"]
                error_type = (
                    "" if status == 200 else ("upstream_error" if status >= 500 else "rate_limited")
                )
                outcome = "ok" if status == 200 else "error"
            else:
                status = 500 if rng.random() < 0.7 else 429
                error_type = "upstream_error" if status >= 500 else "rate_limited"
                outcome = "error"
            yield {
                "correlation_key": chain["correlation_key"],
                "attempt_no": attempt_no,
                "upstream_ref": chain["upstream_ref"] if last else f"perf-openai#{attempt_no}",
                "model": chain["upstream_model"],
                "status_code": status,
                "error_type": error_type,
                "error_message": "" if not error_type else f"baseline {error_type}",
                "started_at_ms": started,
                "duration_ms": duration,
                "outcome": outcome,
                "adapter_id": "agentgateway",
                "recorded_at_ms": started + duration,
            }
            started += duration + rng.randint(10, 80)


def _iter_ledger(
    args: argparse.Namespace, rng: random.Random, users: list[UserORM], base_now: int
) -> Iterator[dict[str, Any]]:
    """每个用户的流水合计正好等于余额，最后一条的余额快照也等于余额。"""
    total = args.ledger_entries
    base, extra = divmod(total, len(users))
    sequence = 0
    for index, user in enumerate(users):
        count = base + (1 if index < extra else 0)
        if count <= 0:
            continue
        target = rng.choice([5_000_000, 12_000_000, 25_000_000, 60_000_000]) + rng.randrange(
            0, 1_000_000
        )
        balance = 0
        rows: list[dict[str, Any]] = []
        for _step in range(count - 1):
            topup = balance < 2_000_000 or rng.random() < 0.2
            delta = rng.randrange(1_000_000, 8_000_000) if topup else -rng.randrange(2_000, 60_000)
            balance += delta
            rows.append({"topup": topup, "delta": delta, "balance": balance})
        final_delta = target - balance
        balance += final_delta
        rows.append({"topup": final_delta >= 0, "delta": final_delta, "balance": balance})
        user.balance_micro = balance
        stamp = base_now - count * 7_200_000
        for row in rows:
            sequence += 1
            stamp += rng.randint(600_000, 9_000_000)
            yield {
                "id": f"perf-led-{sequence:06d}",
                "user_id": user.id,
                "kind": "topup" if row["topup"] else "charge",
                "delta_micro": row["delta"],
                "balance_after_micro": row["balance"],
                "currency": "USD",
                "ref_type": "manual_topup" if row["topup"] else "usage_event",
                "ref_id": f"perf-ledger-{sequence:06d}",
                "note": "W6 基准数据",
                "created_by": "admin",
                "created_at_ms": min(stamp, base_now),
            }


def _iter_audit(count: int, users: list[UserORM], base_now: int) -> Iterator[dict[str, Any]]:
    actions = (
        ("login", "session", "admin"),
        ("create", "upstream_model", "admin"),
        ("update", "public_model", "admin"),
        ("issue_key", "api_key", "perf-user"),
        ("apply_config", "config_revision", "admin"),
        ("update", "settings", "admin"),
    )
    stamp = base_now - SPAN_DAYS * DAY_MS
    step = (SPAN_DAYS * DAY_MS) // max(count, 1)
    for index in range(count):
        action, entity_type, actor = actions[index % len(actions)]
        stamp += step
        yield {
            "id": f"perf-audit-{index:07d}",
            "actor": (
                actor if actor != "perf-user" else users[1 + index % (len(users) - 1)].username
            ),
            "action": action,
            "entity_type": entity_type,
            "entity_id": f"perf-{index:07d}",
            "detail_json": json.dumps({"baseline": True, "index": index}),
            "created_at_ms": min(stamp, base_now),
        }


def seed(engine: Any, args: argparse.Namespace) -> dict[str, Any]:
    """灌数据；返回行数与配置摘要（回执用）。"""
    rng = random.Random(args.seed)
    base_now = now_ms()
    factory = make_sessionmaker(engine)
    writer = _BulkWriter(engine, args.database_url)
    counts: dict[str, int] = {}
    try:
        with factory() as session:
            roles.ensure_builtin_roles(session)
            settings_row = ensure_settings_row(session)
            settings_row.report_currency = "USD"
            settings_row.timezone = "Asia/Shanghai"
            settings_row.log_retention_days = 30
            settings_row.audit_retention_days = 180
            settings_row.payload_logging = "metadata"
            settings_row.revision_keep_full = 200
            settings_row.updated_at_ms = base_now
            prices.put_fx_snapshot(
                session, currency="USD", rate_micro=1_000_000, source="seed-baseline"
            )
            upstreams, models, public_models, rules = _seed_config(session, rng, base_now)
            users, keys_by_user = _seed_users(session, rng, base_now)
            session.commit()

            legacy = next(model for model in models if model.name == LEGACY_MODEL_NAME)
            chains: list[dict[str, Any]] = []
            for chunk in _chunks(
                _flatten_events(
                    _iter_events(args, rng, base_now, models, public_models, users, keys_by_user),
                    chains,
                ),
                args.batch_size,
            ):
                writer.insert(
                    GatewayUsageEventORM.__table__, (row for row, _payload, _chain in chunk)
                )
                payload_rows = [payload for _row, payload, _chain in chunk if payload is not None]
                if payload_rows:
                    writer.insert(UsageEventPayloadORM.__table__, payload_rows)
                writer.commit()

            chains.sort(key=lambda chain: chain["started_at_ms"])
            for chunk in _chunks(list(_iter_attempts(rng, chains)), args.batch_size):
                writer.insert(RequestAttemptORM.__table__, chunk)
                writer.commit()

            ledger_rows = list(_iter_ledger(args, rng, users, base_now))
            for user in users:
                session.add(user)
            session.commit()
            for chunk in _chunks(ledger_rows, args.batch_size):
                writer.insert(LedgerEntryORM.__table__, chunk)
                writer.commit()

            for chunk in _chunks(
                list(_iter_audit(max(200, args.usage_events // 50), users, base_now)),
                args.batch_size,
            ):
                writer.insert(AuditLogORM.__table__, chunk)
                writer.commit()
    finally:
        writer.close()

    with engine.connect() as connection:
        for name in (
            "upstreams",
            "upstream_models",
            "public_models",
            "model_targets",
            "availability_rules",
            "users",
            "api_keys",
            "gateway_usage_events",
            "usage_event_payloads",
            "request_attempts",
            "ledger_entries",
            "audit_logs",
        ):
            counts[name] = int(
                connection.execute(text(f'SELECT COUNT(*) FROM "{name}"')).scalar_one()
            )
        _finalize(connection, args.database_url)

    return {
        "rows": counts,
        "config": {
            "upstreams": len(upstreams),
            "upstream_models": len(models),
            "public_models": len(public_models),
            "availability_rules": len(rules),
            "users": len(users),
            "legacy_model": legacy.name,
            "legacy_model_id": legacy.model_id,
            "admin_username": "perf-admin",
        },
    }


def _flatten_events(
    events: Iterator[tuple[dict[str, Any], dict[str, Any] | None, dict[str, Any] | None]],
    chains: list[dict[str, Any]],
) -> Iterator[tuple[dict[str, Any], dict[str, Any] | None, dict[str, Any] | None]]:
    for event, payload, chain in events:
        if chain is not None:
            chains.append(chain)
        yield event, payload, chain


def _finalize(connection: Any, database_url: str) -> None:
    """统计信息、外键复核与 WAL 收尾。"""
    backend = make_url(database_url).get_backend_name()
    if backend == "sqlite":
        problems = list(connection.exec_driver_sql("PRAGMA foreign_key_check").fetchall())
        if problems:
            raise RuntimeError(f"造数后外键复核失败：{problems[:3]}")
        connection.exec_driver_sql("ANALYZE")
        connection.exec_driver_sql("PRAGMA wal_checkpoint(TRUNCATE)")
    else:
        connection.exec_driver_sql("ANALYZE")


# ---------------------------------------------------------------------------
# 回执
# ---------------------------------------------------------------------------


def _database_bytes(database_url: str) -> int:
    path = _sqlite_file(make_url(database_url))
    if path is None:
        return 0
    total = path.stat().st_size if path.exists() else 0
    wal = path.with_name(path.name + "-wal")
    if wal.exists():
        total += wal.stat().st_size
    return total


def _human_bytes(size: int) -> str:
    value = float(size)
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1024 or unit == "GB":
            return f"{value:.1f} {unit}"
        value /= 1024
    return f"{value:.1f} GB"


def _print_receipt(receipt: dict[str, Any]) -> None:
    rows = receipt["rows"]
    print("基准库：" + receipt["database"]["target"])
    print(
        "耗时："
        f"{receipt['elapsed_seconds']:.1f} 秒"
        f"（迁移 {receipt['elapsed']['migrate']:.1f} 秒，"
        f"造数 {receipt['elapsed']['seed']:.1f} 秒）"
    )
    print(
        f"库体积：{_human_bytes(receipt['database']['bytes'])}"
        f"（{receipt['database']['bytes']} 字节）"
    )
    print(
        "规模："
        f"用量事件 {rows.get('gateway_usage_events', 0)} 条、"
        f"尝试链 {rows.get('request_attempts', 0)} 条、"
        f"余额流水 {rows.get('ledger_entries', 0)} 条"
    )
    print("行数：")
    for name in (
        "upstreams",
        "upstream_models",
        "public_models",
        "model_targets",
        "availability_rules",
        "users",
        "api_keys",
        "gateway_usage_events",
        "usage_event_payloads",
        "request_attempts",
        "ledger_entries",
        "audit_logs",
    ):
        print(f"  {name:<24}{rows.get(name, 0):>12}")
    print(
        "登录："
        f"{receipt['config']['admin_username']} / {receipt['config']['admin_password']}"
        "（所有基准账号共用同一口令）"
    )


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="seed_baseline.py",
        description=(
            "造 W6 性能基准的临时库（只写空临时库；默认 100 万事件 / 10 万尝试链 / 1 万流水）"
        ),
    )
    parser.add_argument(
        "--database-url",
        required=True,
        help="目标库地址（必须显式；如 sqlite:///C:/temp/slipstream-baseline.db）",
    )
    parser.add_argument(
        "--usage-events", type=int, default=1_000_000, help="用量事件条数（默认 100 万）"
    )
    parser.add_argument(
        "--attempt-chains", type=int, default=100_000, help="尝试链条数（默认 10 万）"
    )
    parser.add_argument(
        "--ledger-entries", type=int, default=10_000, help="余额流水条数（默认 1 万）"
    )
    parser.add_argument("--seed", type=int, default=20261127, help="随机种子（默认 20261127）")
    parser.add_argument(
        "--batch-size", type=int, default=20_000, help="每批插入的行数（默认 20000）"
    )
    parser.add_argument("--json", dest="json_path", default="", help="把回执另写一份 JSON")
    args = parser.parse_args(argv)
    for name in ("usage_events", "attempt_chains", "ledger_entries", "batch_size"):
        if getattr(args, name) < 0:
            parser.error(f"--{name.replace('_', '-')} 不能为负")
    if args.batch_size <= 0:
        parser.error("--batch-size 必须大于 0")
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        check_target(args.database_url)
    except Refused as exc:
        print(f"拒绝执行：{exc}", file=sys.stderr)
        return 1
    started = time.perf_counter()
    engine = make_engine(args.database_url)
    try:
        migrate_started = time.perf_counter()
        init_db(engine)
        migrate_seconds = time.perf_counter() - migrate_started
        seed_started = time.perf_counter()
        summary = seed(engine, args)
        seed_seconds = time.perf_counter() - seed_started
    finally:
        engine.dispose()
    elapsed = time.perf_counter() - started
    receipt = {
        "database": {"target": args.database_url, "bytes": _database_bytes(args.database_url)},
        "elapsed_seconds": round(elapsed, 3),
        "elapsed": {"migrate": round(migrate_seconds, 3), "seed": round(seed_seconds, 3)},
        "scale": {
            "usage_events": args.usage_events,
            "attempt_chains": args.attempt_chains,
            "ledger_entries": args.ledger_entries,
        },
        "seed": args.seed,
        "rows": summary["rows"],
        "config": {**summary["config"], "admin_password": DEFAULT_ADMIN_PASSWORD},
    }
    _print_receipt(receipt)
    if args.json_path:
        Path(args.json_path).write_text(
            json.dumps(receipt, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
