"""票 101：日志结果分类（ADR-053）——三类互斥、按根因、入库算好、可回填、可筛。

两个 seam：规则本身（纯函数）与 HTTP API（入库后的行形状与筛选）。报错原文样例
来自交底 §9.1 第 8 步，钉在这里；基座网关改措辞时先红的就是这几条，回填脚本
打印的分布就是「对不上样例的原文」清单。
"""

from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path
from types import ModuleType

from sqlalchemy.orm import sessionmaker
from tests import dialect

from l02_domain.models import RequestAttempt, UsageAttemptFact, UsageEvent
from l04_repo.base import init_db
from l04_repo.orm import GatewayUsageEventORM, RequestAttemptORM
from l05_service.attempts import record_attempts
from l05_service.log_result import (
    RESULT_CLIENT_ABORT,
    RESULT_TIMEOUT,
    RESULT_UPSTREAM_ERROR,
    AttemptFacts,
    classify_log_result,
)
from l05_service.usage_ingest import ingest_usage_events
from l06_api.list_support import FILTER_COUNT_ALL_KEY

API_ROOT = Path(__file__).resolve().parents[2]
BACKFILL = API_ROOT / "scripts" / "backfill_log_result_kind.py"

#: 交底 §9.1 第 8 步的报错原文样例（基座网关真实措辞）。
TIMEOUT_TEXT = "upstream call failed: Connect: deadline has elapsed"
REFUSED_TEXT = "upstream call failed: Connect: Connection refused (os error 111)"
ABORT_TEXT_18 = "client disconnected before response"
ABORT_TEXT_17 = "request did not complete"


def _kind(http_status: int, *, error: str = "", attempts: tuple[AttemptFacts, ...] = ()) -> str:
    return classify_log_result(http_status=http_status, error=error, attempts=attempts).kind


# ---------------------------------------------------------------- 规则本身


def test_a_connect_timeout_is_a_timeout() -> None:
    assert _kind(0, attempts=(AttemptFacts(error_message=TIMEOUT_TEXT),)) == RESULT_TIMEOUT


def test_a_timeout_type_or_a_504_is_a_timeout() -> None:
    # 类型：upstream_timeout（遥测 span 的 error.type，没有状态码也没有原文）。
    assert _kind(502, attempts=(AttemptFacts(status_code=502, error_type="upstream_timeout"),)) == (
        RESULT_TIMEOUT
    )
    assert _kind(504, attempts=(AttemptFacts(status_code=504, outcome="error"),)) == RESULT_TIMEOUT


def test_a_refused_connection_falls_back_to_upstream_error() -> None:
    result = classify_log_result(
        http_status=0, attempts=(AttemptFacts(error_message=REFUSED_TEXT),)
    )
    assert result.kind == RESULT_UPSTREAM_ERROR
    # 对不上样例的原文要能带出来：回填脚本按它打印分布。
    assert result.unmatched_error == REFUSED_TEXT


def test_a_rate_limited_type_is_an_upstream_error() -> None:
    assert _kind(429, attempts=(AttemptFacts(status_code=429, error_type="rate_limited"),)) == (
        RESULT_UPSTREAM_ERROR
    )


def test_a_lone_client_abort_text_is_a_client_abort() -> None:
    for text in (ABORT_TEXT_18, ABORT_TEXT_17):
        # 适配层看到有报错原文就把 outcome 记成 error；那说的是调用方走了。
        assert _kind(0, attempts=(AttemptFacts(outcome="error", error_message=text),)) == (
            RESULT_CLIENT_ABORT
        )
        assert _kind(0, error=text) == RESULT_CLIENT_ABORT


def test_a_timeout_wins_over_the_attempt_that_says_the_caller_left() -> None:
    """用户那条：第一次连接超时，第二次 request did not complete，归超时。"""
    assert (
        _kind(
            0,
            attempts=(
                AttemptFacts(outcome="error", error_message=TIMEOUT_TEXT),
                AttemptFacts(outcome="error", error_message=ABORT_TEXT_17),
            ),
        )
        == RESULT_TIMEOUT
    )


def test_an_upstream_failure_before_the_caller_left_is_an_upstream_error() -> None:
    assert (
        _kind(
            0,
            attempts=(
                AttemptFacts(status_code=502, outcome="error"),
                AttemptFacts(outcome="error", error_message=ABORT_TEXT_18),
            ),
        )
        == RESULT_UPSTREAM_ERROR
    )


def test_a_row_without_status_or_text_stays_unclassified() -> None:
    """TCP 请求没有状态码，也没有报错原文：认不出协议，就不猜成客户端断开。"""
    assert _kind(0) == ""
    assert _kind(0, attempts=(AttemptFacts(), AttemptFacts(outcome="unknown"))) == ""


def test_a_successful_request_is_not_classified() -> None:
    assert _kind(200, attempts=(AttemptFacts(status_code=200, outcome="ok"),)) == ""
    # 4xx 这类调用方自己造成的错仍按响应状态筛，不归类。
    assert _kind(400) == ""


def test_a_4xx_request_with_only_its_own_error_text_is_not_classified() -> None:
    """4xx 这类调用方自己造成的错仍按响应状态筛；尝试链里的 4xx 才算上游拒绝。"""
    assert _kind(400, error="model not found") == ""
    assert _kind(401, error="api key authentication failure: bad key") == ""


def test_a_5xx_without_attempt_records_uses_the_request_own_status() -> None:
    assert _kind(502) == RESULT_UPSTREAM_ERROR
    assert _kind(504) == RESULT_TIMEOUT


def test_a_recovered_failover_reports_the_attempt_that_failed() -> None:
    """有一次尝试被上游拒绝就是上游错误，哪怕最后一跳成功（ADR-053 按根因）。"""
    assert (
        _kind(
            200,
            attempts=(
                AttemptFacts(status_code=502, outcome="error"),
                AttemptFacts(status_code=200, outcome="ok"),
            ),
        )
        == RESULT_UPSTREAM_ERROR
    )


def test_history_without_attempts_uses_the_request_own_facts() -> None:
    assert _kind(502, error=REFUSED_TEXT) == RESULT_UPSTREAM_ERROR
    assert _kind(0, error=TIMEOUT_TEXT) == RESULT_TIMEOUT
    assert _kind(0, error=ABORT_TEXT_17) == RESULT_CLIENT_ABORT


# ---------------------------------------------------------------- 入库算好


def _attempt_fact(status: int | None = None, error: str = "") -> UsageAttemptFact:
    return UsageAttemptFact(status_code=status, error=error)


def _event(
    event_id: str,
    *,
    status: int,
    correlation_key: str = "",
    error: str = "",
    public_model: str = "flagship",
    attempt_facts: tuple[UsageAttemptFact, ...] = (),
) -> UsageEvent:
    return UsageEvent(
        event_id=event_id,
        started_at_ms=1_800_000_000_000,
        duration_ms=20,
        http_status=status,
        public_model=public_model,
        upstream_model="glm-5.3",
        provider="testv",
        correlation_key=correlation_key,
        error=error,
        has_payload=False,
        attempt_facts=attempt_facts,
    )


def _seed(factory, events: list[UsageEvent]) -> None:
    with factory() as session:
        assert ingest_usage_events(session, events) == len(events)
        session.commit()


def _items(client, params: dict | None = None) -> dict[str, dict]:
    response = client.get("/api/v1/logs", params={"page_size": 50, **(params or {})})
    assert response.status_code == 200, response.text
    return {item["event_id"]: item for item in response.json()["items"]}


def _three_classes(factory) -> None:
    """三类各一条，外加一条成功请求；报错原文只挂在尝试链上。"""
    _seed(
        factory,
        [
            _event(
                "evt_timeout",
                status=0,
                correlation_key="tr_timeout",
                attempt_facts=(_attempt_fact(error=TIMEOUT_TEXT),),
            ),
            _event(
                "evt_abort",
                status=0,
                correlation_key="tr_abort",
                attempt_facts=(_attempt_fact(error=ABORT_TEXT_18),),
            ),
            _event(
                "evt_upstream",
                status=502,
                correlation_key="tr_upstream",
                attempt_facts=(_attempt_fact(status=502, error=REFUSED_TEXT),),
            ),
            _event(
                "evt_ok",
                status=200,
                correlation_key="tr_ok",
                attempt_facts=(_attempt_fact(status=200),),
            ),
        ],
    )


def test_ingest_stores_the_classification_of_the_three_classes(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _three_classes(factory)

    items = _items(client)
    assert items["evt_timeout"]["result_kind"] == RESULT_TIMEOUT
    assert items["evt_abort"]["result_kind"] == RESULT_CLIENT_ABORT
    assert items["evt_upstream"]["result_kind"] == RESULT_UPSTREAM_ERROR
    assert items["evt_ok"]["result_kind"] == ""

    # 字段名与词表就是入库那一份：列表行逐个与库里的 result_kind 相同，
    # 传输层不再另算一遍分类（前端删除本地规则后只认这个字段）。
    assert all("result_kind" in item for item in items.values())
    with factory() as session:
        stored = {
            row.event_id: row.result_kind for row in session.query(GatewayUsageEventORM).all()
        }
    assert {event_id: item["result_kind"] for event_id, item in items.items()} == stored

    # 详情抽屉复用同一形状。
    detail = client.get("/api/v1/logs/evt_abort").json()
    assert detail["result_kind"] == RESULT_CLIENT_ABORT


def test_the_all_errors_filter_counts_the_three_classes(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _three_classes(factory)

    items = _items(client)
    # 客户端断开那行没有报错原文（原文在尝试链上），旧口径会漏掉它。
    assert items["evt_abort"]["error"] == ""
    assert items["evt_abort"]["has_error"] is True

    failed = _items(client, {"has_error": "true"})
    assert set(failed) == {"evt_timeout", "evt_abort", "evt_upstream"}
    succeeded = _items(client, {"has_error": "false"})
    assert set(succeeded) == {"evt_ok"}


def test_the_has_error_field_uses_the_same_predicate_as_the_filter(client, engine_and_sessionmaker):
    """W13 票 101 收尾：行字段 has_error 与 has_error 筛选、状态计数是同一个谓词。

    票 53 的旧口径里字段只表示「有报错原文」，筛选却还把 4xx/5xx 算成失败；
    W13 统一成「原文非空 / 结果分类非空 / 响应状态 ≥ 400 任一」。
    """
    _, factory = engine_and_sessionmaker
    _seed(
        factory,
        [
            _event("evt_ok", status=200),
            _event("evt_text", status=200, error="boom"),
            # 4xx/5xx 没有适配器原文：旧字段口径说 false，却是失败请求。
            _event("evt_429_textless", status=429),
            _event("evt_500_textless", status=500),
            # 客户端断开：原文只在尝试链上，事件行上既没有状态码也没有原文。
            _event(
                "evt_abort_textless",
                status=0,
                correlation_key="tr_abort_textless",
                attempt_facts=(_attempt_fact(error=ABORT_TEXT_18),),
            ),
            _event("evt_zero", status=0),
        ],
    )
    failed_ids = {"evt_text", "evt_429_textless", "evt_500_textless", "evt_abort_textless"}
    items = _items(client)
    assert {event_id for event_id, item in items.items() if item["has_error"]} == failed_ids
    # 字段不等于「有原文」：429 那行字段为真而 error 仍是空串。
    assert items["evt_429_textless"]["error"] == ""

    # 字段与筛选两个方向都等价，不是各算各的。
    assert set(_items(client, {"has_error": "true"})) == failed_ids
    assert set(_items(client, {"has_error": "false"})) == set(items) - failed_ids

    # 状态下拉的失败/成功计数与同一个谓词一致（票 103 的计数）。
    counts = client.get("/api/v1/logs").json()["filter_counts"]["groups"][0]["counts"]
    assert counts[FILTER_COUNT_ALL_KEY] == len(items)
    assert counts["error"] == len(failed_ids)
    assert counts["ok"] == len(items) - len(failed_ids)


def test_the_result_token_filters_the_list(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _three_classes(factory)

    # 又一个超时、但模型不同的请求：用来证明 result: 与别的 token 之间是与。
    _seed(
        factory,
        [
            _event(
                "evt_timeout_embed",
                status=0,
                correlation_key="tr_timeout_embed",
                public_model="embed",
                attempt_facts=(_attempt_fact(error=TIMEOUT_TEXT),),
            )
        ],
    )

    assert set(_items(client, {"query": "result:client_abort"})) == {"evt_abort"}
    assert set(_items(client, {"query": "result:upstream_error"})) == {"evt_upstream"}
    assert set(_items(client, {"query": "result:timeout"})) == {
        "evt_timeout",
        "evt_timeout_embed",
    }
    # 同一个字段的多个值之间是或，和 status: 一致。
    assert set(_items(client, {"query": "result:timeout result:upstream_error"})) == {
        "evt_timeout",
        "evt_timeout_embed",
        "evt_upstream",
    }
    # 与别的 token 之间是与。
    assert set(_items(client, {"query": "model:flagship result:timeout"})) == {"evt_timeout"}
    assert set(_items(client, {"query": "model:embed result:timeout"})) == {"evt_timeout_embed"}

    bad = client.get("/api/v1/logs", params={"query": "result:whatever"})
    assert bad.status_code == 422, bad.text
    assert "查询语法错误" in bad.text


def test_the_list_accepts_a_result_kind_filter_parameter(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _three_classes(factory)

    assert set(_items(client, {"result_kind": "client_abort"})) == {"evt_abort"}
    assert set(_items(client, {"result_kind": "timeout"})) == {"evt_timeout"}
    assert set(_items(client, {"result_kind": ""})) == {
        "evt_timeout",
        "evt_abort",
        "evt_upstream",
        "evt_ok",
    }

    bad = client.get("/api/v1/logs", params={"result_kind": "whatever"})
    assert bad.status_code == 422, bad.text


# ---------------------------------------------------------------- 回填历史


def _load_backfill() -> ModuleType:
    spec = importlib.util.spec_from_file_location("backfill_log_result_kind", BACKFILL)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["backfill_log_result_kind"] = module
    spec.loader.exec_module(module)
    return module


def _seed_history(factory) -> None:
    """迁移加列前的历史行：result_kind 是空串，尝试事实另存在 request_attempts。"""
    with factory() as session:
        session.add_all(
            [
                GatewayUsageEventORM(
                    event_id="evt_h_timeout",
                    started_at_ms=1_800_000_000_100,
                    http_status=0,
                    correlation_key="tr_h_timeout",
                ),
                GatewayUsageEventORM(
                    event_id="evt_h_abort",
                    started_at_ms=1_800_000_000_200,
                    http_status=0,
                    correlation_key="tr_h_abort",
                ),
                GatewayUsageEventORM(
                    event_id="evt_h_upstream",
                    started_at_ms=1_800_000_000_300,
                    http_status=502,
                    correlation_key="tr_h_upstream",
                    error=REFUSED_TEXT,
                ),
                # 没有尝试记录、也没有报错原文的旧行（TCP 请求那一类）。
                GatewayUsageEventORM(
                    event_id="evt_h_bare",
                    started_at_ms=1_800_000_000_400,
                    http_status=0,
                ),
            ]
        )
        record_attempts(
            session,
            [
                RequestAttempt(
                    correlation_key="tr_h_timeout",
                    attempt_no=1,
                    error_message=TIMEOUT_TEXT,
                    outcome="error",
                    started_at_ms=1_800_000_000_100,
                ),
                RequestAttempt(
                    correlation_key="tr_h_abort",
                    attempt_no=1,
                    error_message=ABORT_TEXT_17,
                    outcome="error",
                    started_at_ms=1_800_000_000_200,
                ),
                RequestAttempt(
                    correlation_key="tr_h_upstream",
                    attempt_no=1,
                    status_code=502,
                    outcome="error",
                    started_at_ms=1_800_000_000_300,
                ),
            ],
        )
        session.commit()


def _kinds(factory) -> dict[str, str]:
    with factory() as session:
        rows = session.query(GatewayUsageEventORM.event_id, GatewayUsageEventORM.result_kind).all()
        return {event_id: kind for event_id, kind in rows}


def test_the_backfill_classifies_history_and_changes_nothing_on_a_second_run(
    engine_and_sessionmaker,
):
    _, factory = engine_and_sessionmaker
    _seed_history(factory)
    assert set(_kinds(factory).values()) == {""}

    module = _load_backfill()
    with factory() as session:
        first = module.backfill(session)
    assert _kinds(factory) == {
        "evt_h_timeout": RESULT_TIMEOUT,
        "evt_h_abort": RESULT_CLIENT_ABORT,
        "evt_h_upstream": RESULT_UPSTREAM_ERROR,
        "evt_h_bare": "",
    }
    assert first.updated == 3
    # 默认口径只补空值：这一遍没有已分类的行，保留数为 0。
    assert first.preserved == 0
    assert first.counts == {
        "": 1,
        RESULT_TIMEOUT: 1,
        RESULT_CLIENT_ABORT: 1,
        RESULT_UPSTREAM_ERROR: 1,
    }
    # 对不上样例的原文分布：回填结束后维护者按它决定要不要补样例。
    assert first.unmatched == {REFUSED_TEXT: 1}

    with factory() as session:
        second = module.backfill(session)
    assert second.updated == 0
    # 已分类的 3 行不重算、不覆盖，但仍按库里存的值计入四类统计（票 101 回执第 5 条）。
    assert second.preserved == 3
    assert second.counts == first.counts
    # 这一遍没有写任何行，所以没有新的「对不上样例」原文要报告。
    assert second.unmatched == {}


def test_the_backfill_command_runs_against_a_database_url_and_exits_zero():
    with dialect.empty_control_plane_engine() as engine:
        init_db(engine)
        factory = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False, future=True)
        _seed_history(factory)
        url = engine.url.render_as_string(hide_password=False)
        completed = subprocess.run(
            [sys.executable, str(BACKFILL), "--database-url", url],
            cwd=str(API_ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
        assert completed.returncode == 0, completed.stderr
        assert RESULT_TIMEOUT in completed.stdout
        assert REFUSED_TEXT in completed.stdout
        kinds = _kinds(factory)
        assert kinds["evt_h_abort"] == RESULT_CLIENT_ABORT


def test_the_backfill_command_exits_non_zero_when_the_database_is_unreachable():
    # A directory is not a database file: opening it fails, so the script must
    # stop with a non-zero exit code instead of a traceback.
    completed = subprocess.run(
        [
            sys.executable,
            str(BACKFILL),
            "--database-url",
            "sqlite:///" + str(API_ROOT),
        ],
        cwd=str(API_ROOT),
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode != 0, completed.stdout


def test_the_default_backfill_keeps_a_classified_row_and_all_recalculates_it(
    engine_and_sessionmaker,
):
    """默认只补空值，不覆盖已分类的行；--all 才全量重算（票 101 回执第 5 条）。"""
    _, factory = engine_and_sessionmaker
    _seed_history(factory)
    module = _load_backfill()
    with factory() as session:
        module.backfill(session)
    # 把一行改错，模拟「升级基座网关之后要修错」。
    with factory() as session:
        row = session.get(GatewayUsageEventORM, "evt_h_timeout")
        assert row is not None
        row.result_kind = RESULT_UPSTREAM_ERROR
        session.commit()

    with factory() as session:
        default_run = module.backfill(session)
    assert _kinds(factory)["evt_h_timeout"] == RESULT_UPSTREAM_ERROR
    assert default_run.updated == 0
    assert default_run.preserved == 3

    with factory() as session:
        full_run = module.backfill(session, recalculate_all=True)
    assert _kinds(factory)["evt_h_timeout"] == RESULT_TIMEOUT
    assert full_run.updated == 1
    assert full_run.preserved == 0


def test_the_default_backfill_never_rolls_a_classified_row_back_to_empty(
    engine_and_sessionmaker,
):
    """尝试链有保留期：链被清掉后，默认口径不能把已分类的行算回空串。"""
    _, factory = engine_and_sessionmaker
    _seed_history(factory)
    module = _load_backfill()
    with factory() as session:
        module.backfill(session)
    # 保留期到期：尝试链被清理，分类依据只剩请求自己那一行。
    with factory() as session:
        session.query(RequestAttemptORM).delete()
        session.commit()

    with factory() as session:
        kept = module.backfill(session)
    kinds = _kinds(factory)
    assert kinds["evt_h_timeout"] == RESULT_TIMEOUT
    assert kinds["evt_h_abort"] == RESULT_CLIENT_ABORT
    assert kept.updated == 0
    assert kept.preserved == 3

    # --all 会把这两类算回不归类——这是显式全量重算已知的代价，默认口径不碰。
    with factory() as session:
        module.backfill(session, recalculate_all=True)
    assert _kinds(factory)["evt_h_timeout"] == ""
    assert _kinds(factory)["evt_h_abort"] == ""


def test_the_backfill_cli_defaults_to_filling_only_empty_rows() -> None:
    """帮助文本写清两个口径；--all 显式打开全量重算。"""
    module = _load_backfill()
    assert module.parse_args([]).recalculate_all is False
    assert module.parse_args(["--all"]).recalculate_all is True
    completed = subprocess.run(
        [sys.executable, str(BACKFILL), "--help"],
        cwd=str(API_ROOT),
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    assert "只补" in completed.stdout
    assert "--all" in completed.stdout


def test_the_backfill_command_recalculates_classified_rows_with_all() -> None:
    with dialect.empty_control_plane_engine() as engine:
        init_db(engine)
        factory = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False, future=True)
        _seed_history(factory)
        url = engine.url.render_as_string(hide_password=False)
        for extra in ([], ["--all"]):
            completed = subprocess.run(
                [sys.executable, str(BACKFILL), "--database-url", url, *extra],
                cwd=str(API_ROOT),
                capture_output=True,
                text=True,
                check=False,
            )
            assert completed.returncode == 0, completed.stderr
        assert _kinds(factory)["evt_h_timeout"] == RESULT_TIMEOUT
