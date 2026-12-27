"""审计第 2 波 A13 / ADR-072：通知中心与系统运行态按用户子树隔离。

真实临时 SQLite + FastAPI TestClient；只有运行态探针用本地桩对象，不起端口。
角色：管理员（全局）、分销商 R（自己+下级 C1/C2）、客户 C1、客户 C2、
R 的兄弟分销商 R2 下的客户 OtherTenantSecret（不在 R/C 的子树内）。
"""

from __future__ import annotations

import json
from uuid import uuid4

from tests.conftest import DEMO_PASSWORD, _app_client, make_admin, new_session_token

from l02_domain.models import RuntimeInfo
from l04_repo.orm import (
    ApiKeyORM,
    ConfigRevisionORM,
    GatewayUsageEventORM,
    UserORM,
)
from l04_repo.repository import (
    JOB_DAILY_STATUS_CHECK,
    JOB_FX_SYNC,
    JOB_RECONCILE,
    JOB_USAGE_PULL,
    get_job,
    put_job_state,
)
from l05_service import notification_cache, user_tree
from l06_api.deps import SESSION_COOKIE

NOTIF_URL = "/api/v1/notifications"
COUNT_URL = "/api/v1/notifications/count"
STATUS_URL = "/api/v1/system-status"
RUNTIME_URL = "/api/v1/gateway/runtime"
BOOTSTRAP_URL = "/api/v1/bootstrap"
RUNTIME_DETAIL_KEYS = {"adapter", "ir_version", "data_plane_port"}

SECRET_NAME = "OtherTenantSecret用户"
SECRET_MODEL = "OtherTenantSecret-model"
SECRET_C1_MODEL = "own-model-c1"
SECRET_C2_MODEL = "sibling-secret-model-c2"
SECRET_UNOWNED_MODEL = "unowned-secret-model"
SECRET_DETAIL = "OtherTenantSecret /srv/secret/config.yaml 127.0.0.1:8799 上游 502"
FORBIDDEN_FOR_MEMBERS = (
    "OtherTenantSecret",
    "/srv/secret",
    "127.0.0.1:8799",
    "agentgateway",
)


class _Probe:
    def __init__(self, info: RuntimeInfo, since_ms: int = 11_000) -> None:
        self.info = info
        self.since_ms = since_ms
        self.notified = False
        self.marked = 0

    def snapshot(self) -> RuntimeInfo:
        return self.info

    def offline_episode(self) -> dict:
        if self.since_ms <= 0:
            return {"since_ms": 0, "notified": False}
        return {"since_ms": self.since_ms, "notified": self.notified}

    def mark_offline_notified(self, since_ms: int) -> None:
        self.marked += 1
        if since_ms > 0 and self.since_ms == int(since_ms):
            self.notified = True


def _reparent(factory, user_id: str, parent_id: str | None, **fields) -> None:
    with factory() as session:
        row = session.get(UserORM, user_id)
        assert row is not None
        row.parent_user_id = parent_id
        for key, value in fields.items():
            setattr(row, key, value)
        session.commit()


def _add_active_key(factory, user_id: str) -> str:
    token = uuid4().hex[:10]
    key_id = "key-" + token
    with factory() as session:
        session.add(
            ApiKeyORM(
                id=key_id,
                user_id=user_id,
                name="scope-key",
                prefix="sk-" + token,
                key_hash="hash-" + token,
                status="active",
            )
        )
        session.commit()
    return key_id


def _build_world(factory) -> dict:
    """Build root -> R -> (C1, C2), root -> R2 -> OtherTenant, with live probes."""
    with factory() as session:
        root = user_tree.root_user(session)
        assert root is not None
        root_id = root.id
    suffix = uuid4().hex[:6]
    reseller_id = make_admin(
        factory,
        username="r-" + suffix,
        password=DEMO_PASSWORD,
        role="reseller",
        display_name="分销商甲",
    )
    reseller2_id = make_admin(
        factory,
        username="r2-" + suffix,
        password=DEMO_PASSWORD,
        role="reseller",
        display_name="分销商乙",
    )
    c1_id = make_admin(
        factory,
        username="c1-" + suffix,
        password=DEMO_PASSWORD,
        role="customer",
        display_name="客户甲-子树",
    )
    c2_id = make_admin(
        factory,
        username="c2-" + suffix,
        password=DEMO_PASSWORD,
        role="customer",
        display_name="客户乙-子树",
    )
    other_id = make_admin(
        factory,
        username="other-" + suffix,
        password=DEMO_PASSWORD,
        role="customer",
        display_name=SECRET_NAME,
    )
    _reparent(factory, reseller_id, root_id, balance_micro=0, status="active", updated_at_ms=6_000)
    _reparent(factory, reseller2_id, root_id, balance_micro=5_000_000, status="active")
    _reparent(factory, c1_id, reseller_id, balance_micro=0, status="active", updated_at_ms=8_000)
    _reparent(factory, c2_id, reseller_id, balance_micro=0, status="active", updated_at_ms=7_000)
    _reparent(
        factory, other_id, reseller2_id, balance_micro=0, status="active", updated_at_ms=9_000
    )
    keys = {uid: _add_active_key(factory, uid) for uid in (reseller_id, c1_id, c2_id, other_id)}
    return {
        "root": root_id,
        "reseller": reseller_id,
        "reseller2": reseller2_id,
        "c1": c1_id,
        "c2": c2_id,
        "other": other_id,
        "c1_key": keys[c1_id],
    }


def _seed_global_status(factory, world: dict) -> None:
    with factory() as session:
        session.add(
            ConfigRevisionORM(
                id="rev_scope_failed",
                trigger="manual",
                artifact="",
                artifact_hash="a" * 64,
                status="failed",
                error_detail="配置下发失败：" + SECRET_DETAIL,
                created_at_ms=10_000,
            )
        )
        cooldown = get_job(session, "cooldown_rerender")
        cooldown.last_run_at_ms = 9_500
        cooldown.last_status = "error"
        cooldown.consecutive_failures = 2
        cooldown.recent_runs_json = json.dumps(
            [
                {
                    "started_at_ms": 9_500,
                    "finished_at_ms": 9_600,
                    "duration_ms": 100,
                    "ok": False,
                    "skipped": False,
                    "summary": "失败：" + SECRET_DETAIL,
                    "error": "dial tcp 127.0.0.1:8799 /srv/secret/config.yaml: refused",
                }
            ]
        )
        put_job_state(
            session,
            JOB_DAILY_STATUS_CHECK,
            {
                "notice_store": {
                    "checked_at_ms": 9_000,
                    "checks": {
                        "config_hash": {
                            "status": "mismatch",
                            "expected": "a" * 64,
                            "actual": "b" * 64,
                            "detail": "配置哈希不符：" + SECRET_DETAIL,
                        },
                        "attribution_missing": {
                            "status": "mismatch",
                            "expected": 0,
                            "actual": 3,
                            "detail": "归属缺失：" + SECRET_DETAIL,
                        },
                        "unpriced_models": {
                            "status": "mismatch",
                            "expected": 0,
                            "actual": 2,
                            "detail": "待补价：" + SECRET_DETAIL,
                            "models": [SECRET_MODEL],
                        },
                    },
                    "notices": {
                        "config_hash": {
                            "check": "config_hash",
                            "title": "配置未生效：" + SECRET_DETAIL,
                            "detail": "期望 a 实际 b；" + SECRET_DETAIL,
                            "notified_at_ms": 9_100,
                            "notified_at": "2026-12-28T00:00:09Z",
                        },
                        "attribution_missing": {
                            "check": "attribution_missing",
                            "title": "归属缺失：" + SECRET_DETAIL,
                            "detail": "3 组未归属；" + SECRET_DETAIL,
                            "notified_at_ms": 9_200,
                            "notified_at": "2026-12-28T00:00:09Z",
                        },
                    },
                },
                "state": {"problems": {}},
            },
        )
        put_job_state(
            session,
            JOB_RECONCILE,
            {
                "last_result": {
                    "checked_at_ms": 8_500,
                    "changed_count": 2,
                    "changed_user_ids": [SECRET_NAME, world["other"]],
                    "apply_failed": False,
                }
            },
        )
        put_job_state(
            session,
            JOB_FX_SYNC,
            {"last_result": {"missing": ["OTHER_TENANT_CNY"], "checked_at_ms": 8_000}},
        )
        pull = get_job(session, JOB_USAGE_PULL)
        pull.last_run_at_ms = 5_000
        pull.last_status = "ok"
        pull.consecutive_failures = 0
        put_job_state(session, JOB_USAGE_PULL, {"last_success_at_ms": 1_000})
        session.commit()


def _seed_unpriced_events(factory, world: dict, at_ms: int) -> None:
    with factory() as session:
        rows = (
            # C1 的事件尚未扣费、只有密钥归属：也必须按密钥所属用户进入 C1/R 的子树。
            ("evt_scope_c1", None, world["c1_key"], SECRET_C1_MODEL, at_ms),
            ("evt_scope_c2", world["c2"], None, SECRET_C2_MODEL, at_ms - 1_000),
            ("evt_scope_other", world["other"], None, SECRET_MODEL, at_ms - 2_000),
            ("evt_scope_unowned", None, None, SECRET_UNOWNED_MODEL, at_ms - 3_000),
        )
        for event_id, charge_user_id, api_key_id, model, started in rows:
            session.add(
                GatewayUsageEventORM(
                    event_id=event_id,
                    started_at_ms=started,
                    completed_at_ms=started,
                    requested_model=model,
                    api_key_id=api_key_id,
                    charge_user_id=charge_user_id,
                    cost_status="unpriced",
                    charge_status="unpriced",
                )
            )
        session.commit()


def _browser(factory, token: str):
    browser = _app_client(factory)
    browser.cookies.set(SESSION_COOKIE, token)
    return browser


def _token(factory, user_id: str) -> str:
    return new_session_token(factory, user_id)


def _ids(body: dict) -> set[str]:
    return {item["id"] for item in body["items"]}


def _by_id(body: dict) -> dict[str, dict]:
    return {item["id"]: item for item in body["items"]}


def _assert_no_member_secret(text: str, *, extra: tuple[str, ...] = ()) -> None:
    for needle in (*FORBIDDEN_FOR_MEMBERS, *extra):
        assert needle not in text, f"成员响应泄露了 {needle!r}: {text[:400]}"


# ------------------------------------------------------------------ notifications


def test_notifications_are_scoped_by_subtree_while_admin_stays_global(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    world = _build_world(factory)
    _seed_global_status(factory, world)
    _seed_unpriced_events(factory, world, 5_000)
    admin_token = client.cookies.get(SESSION_COOKIE)
    assert admin_token

    probe = _Probe(
        RuntimeInfo(
            available=True,
            online=False,
            checked_at_ms=11_500,
            version="1.7.0-OtherTenantSecret",
            last_error="dial tcp 127.0.0.1:8799 /srv/secret/config.yaml: connection refused",
        )
    )
    browser = _app_client(factory)
    browser.app.state.runtime_probe = probe
    browser.cookies.set(SESSION_COOKIE, admin_token)

    admin = browser.get(NOTIF_URL)
    assert admin.status_code == 200, admin.text
    admin_body = admin.json()
    admin_items = _by_id(admin_body)
    # 管理员仍是全局视角：配置/网关故障、任务错误、全站停用、全站待补价、对账与归属。
    assert {
        "config:apply_failed:rev_scope_failed",
        "runtime:gateway_offline",
        "runtime:job_failed:cooldown_rerender",
        "billing:balance_suspended",
        "billing:unpriced",
        "billing:reconcile_drift",
        "runtime:attribution_missing",
        "runtime:fx_missing",
    } <= _ids(admin_body)
    assert "OtherTenantSecret" in admin_items["billing:balance_suspended"]["summary"]
    assert "等 4 个" in admin_items["billing:balance_suspended"]["summary"]
    assert SECRET_MODEL in admin_items["billing:unpriced"]["summary"]
    assert "4" in admin_items["billing:unpriced"]["title"]
    assert "127.0.0.1:8799" in admin_items["runtime:job_failed:cooldown_rerender"]["summary"]
    assert "127.0.0.1:8799" in admin_items["runtime:gateway_offline"]["summary"]
    assert "OtherTenantSecret" in admin_items["billing:reconcile_drift"]["summary"]
    assert admin_body["total"] == admin_body["unread_count"] == len(admin_body["items"])
    assert probe.marked == 1

    allowed = {"billing:balance_suspended", "billing:unpriced"}
    # 客户 C1：只见自己（余额停用 + 自己那条待补价）。
    browser.cookies.set(SESSION_COOKIE, _token(factory, world["c1"]))
    c1_list = browser.get(NOTIF_URL)
    assert c1_list.status_code == 200, c1_list.text
    c1_body = c1_list.json()
    assert _ids(c1_body) == allowed
    assert c1_body["total"] == c1_body["unread_count"] == 2
    c1_items = _by_id(c1_body)
    assert "客户甲-子树" in c1_items["billing:balance_suspended"]["summary"]
    assert "等" not in c1_items["billing:balance_suspended"]["summary"]
    assert SECRET_C1_MODEL in c1_items["billing:unpriced"]["summary"]
    assert "1" in c1_items["billing:unpriced"]["title"]
    c1_count = browser.get(COUNT_URL)
    assert c1_count.status_code == 200, c1_count.text
    assert c1_count.json()["unread_count"] == 2
    assert set(c1_count.json()["unread_ids"]) == allowed
    _assert_no_member_secret(c1_list.text, extra=("客户乙-子树", "分销商甲"))
    _assert_no_member_secret(c1_count.text)
    for glob in ("config:", "runtime:", "billing:reconcile_drift", "unowned-secret-model"):
        assert glob not in c1_list.text

    # 客户 C2：只见自己，不因与 C1 同属 R 子树而看到 C1。
    browser.cookies.set(SESSION_COOKIE, _token(factory, world["c2"]))
    c2 = browser.get(NOTIF_URL)
    assert c2.status_code == 200, c2.text
    c2_body = c2.json()
    assert _ids(c2_body) == allowed
    assert c2_body["total"] == c2_body["unread_count"] == 2
    c2_items = _by_id(c2_body)
    assert "客户乙-子树" in c2_items["billing:balance_suspended"]["summary"]
    assert SECRET_C2_MODEL in c2_items["billing:unpriced"]["summary"]
    _assert_no_member_secret(c2.text, extra=("客户甲-子树", "分销商甲"))

    # 分销商 R：自己 + C1 + C2，但不含兄弟分支 R2 下的 OtherTenantSecret。
    browser.cookies.set(SESSION_COOKIE, _token(factory, world["reseller"]))
    reseller = browser.get(NOTIF_URL)
    assert reseller.status_code == 200, reseller.text
    reseller_body = reseller.json()
    assert _ids(reseller_body) == allowed
    assert reseller_body["total"] == reseller_body["unread_count"] == 2
    r_items = _by_id(reseller_body)
    r_suspended = r_items["billing:balance_suspended"]["summary"]
    assert "客户甲-子树" in r_suspended
    assert "客户乙-子树" in r_suspended
    assert "分销商甲" in r_suspended
    assert "等 3 个" not in r_suspended
    r_unpriced = r_items["billing:unpriced"]
    assert SECRET_C1_MODEL in r_unpriced["summary"]
    assert SECRET_C2_MODEL in r_unpriced["summary"]
    assert "2" in r_unpriced["title"]
    _assert_no_member_secret(reseller.text, extra=("unowned-secret-model",))
    r_count = browser.get(COUNT_URL)
    assert r_count.status_code == 200, r_count.text
    assert r_count.json()["unread_count"] == 2
    assert set(r_count.json()["unread_ids"]) == allowed
    _assert_no_member_secret(r_count.text, extra=("unowned-secret-model",))

    # 客户本人只出现在自己的子树里；管理员全局缓存不因成员请求被覆盖/污染。
    browser.cookies.set(SESSION_COOKIE, admin_token)
    admin_again = browser.get(NOTIF_URL)
    assert admin_again.status_code == 200, admin_again.text
    assert _ids(admin_again.json()) == _ids(admin_body)
    assert SECRET_NAME in _by_id(admin_again.json())["billing:balance_suspended"]["summary"]
    assert probe.marked == 1, "非全局主体不能在全局离线通知上打已通知标记"


def test_notification_cache_keys_by_scope_and_count_navigates_never_leaks(
    client, engine_and_sessionmaker, monkeypatch
):
    _, factory = engine_and_sessionmaker
    world = _build_world(factory)
    _seed_unpriced_events(factory, world, 5_000)
    admin_token = client.cookies.get(SESSION_COOKIE)
    assert admin_token
    browser = _app_client(factory)

    # 管理员先填充全局缓存；随后成员访问必须拿到各自范围而不是全局缓存命中。
    browser.cookies.set(SESSION_COOKIE, admin_token)
    admin_first = browser.get(NOTIF_URL).json()
    assert "OtherTenantSecret" in json.dumps(admin_first, ensure_ascii=False)
    assert "sibling-secret-model-c2" in json.dumps(admin_first, ensure_ascii=False)
    assert "unowned-secret-model" in json.dumps(admin_first, ensure_ascii=False)

    browser.cookies.set(SESSION_COOKIE, _token(factory, world["c1"]))
    c1_list = browser.get(NOTIF_URL)
    c1_body = c1_list.json()
    assert set(_ids(c1_body)) == {"billing:balance_suspended", "billing:unpriced"}
    assert "客户甲-子树" in _by_id(c1_body)["billing:balance_suspended"]["summary"]
    assert SECRET_C1_MODEL in _by_id(c1_body)["billing:unpriced"]["summary"]
    _assert_no_member_secret(c1_list.text, extra=("客户乙-子树", "unowned-secret-model"))
    c1_count = browser.get(COUNT_URL).json()
    assert c1_count == {
        "unread_count": c1_body["total"],
        "unread_ids": [item["id"] for item in c1_body["items"]],
    }

    browser.cookies.set(SESSION_COOKIE, _token(factory, world["reseller"]))
    r_list = browser.get(NOTIF_URL)
    r_body = r_list.json()
    assert set(_ids(r_body)) == {"billing:balance_suspended", "billing:unpriced"}
    r_summary = _by_id(r_body)["billing:balance_suspended"]["summary"]
    assert "客户甲-子树" in r_summary and "客户乙-子树" in r_summary and "分销商甲" in r_summary
    _assert_no_member_secret(r_list.text, extra=("unowned-secret-model",))
    r_count = browser.get(COUNT_URL).json()
    assert r_count == {
        "unread_count": r_body["total"],
        "unread_ids": [item["id"] for item in r_body["items"]],
    }

    # 两个客户同角色同权限也各自成键，C2 不命中 C1。
    browser.cookies.set(SESSION_COOKIE, _token(factory, world["c2"]))
    c2_list = browser.get(NOTIF_URL)
    c2_body = c2_list.json()
    assert "客户乙-子树" in _by_id(c2_body)["billing:balance_suspended"]["summary"]
    assert SECRET_C2_MODEL in _by_id(c2_body)["billing:unpriced"]["summary"]
    _assert_no_member_secret(c2_list.text, extra=("客户甲-子树", "分销商甲"))

    # 管理员再读仍为全局；缓存至少保留管理员/分销商/两个客户各自条目。
    browser.cookies.set(SESSION_COOKIE, admin_token)
    admin_second = browser.get(NOTIF_URL).json()
    assert _ids(admin_second) == _ids(admin_first)
    assert notification_cache.size() >= 4

    # 失效仍是全局清空，下一次成员读取重新按自己的范围生成。
    notification_cache.clear_notification_cache()
    assert notification_cache.size() == 0
    browser.cookies.set(SESSION_COOKIE, _token(factory, world["c1"]))
    after_clear = browser.get(NOTIF_URL)
    assert after_clear.status_code == 200, after_clear.text
    assert _ids(after_clear.json()) == {"billing:balance_suspended", "billing:unpriced"}
    _assert_no_member_secret(after_clear.text, extra=("客户乙-子树", "unowned-secret-model"))


# ------------------------------------------------------- system status / runtime


def test_system_status_gateway_runtime_and_bootstrap_scope_deployment_facts(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    world = _build_world(factory)
    _seed_global_status(factory, world)
    admin_token = client.cookies.get(SESSION_COOKIE)
    assert admin_token

    probe = _Probe(
        RuntimeInfo(
            available=True,
            online=True,
            synchronized=False,
            checked_at_ms=12_000,
            version="1.7.0-OtherTenantSecret",
            last_error="配置未同步：OtherTenantSecret /srv/secret/config.yaml 127.0.0.1:8799",
        ),
        since_ms=0,
    )
    browser = _app_client(factory)
    browser.app.state.runtime_probe = probe
    browser.cookies.set(SESSION_COOKIE, admin_token)

    # 管理员仍拿到全局运行态、启动检查、每日自检与任务错误明细。
    admin_status_resp = browser.get(STATUS_URL)
    assert admin_status_resp.status_code == 200, admin_status_resp.text
    admin_status = admin_status_resp.json()
    assert admin_status["runtime"]["version"] == "1.7.0-OtherTenantSecret"
    assert "127.0.0.1:8799" in admin_status["runtime"]["last_error"]
    assert admin_status["runtime"]["config_state"] == "abnormal"
    assert "OtherTenantSecret" in json.dumps(admin_status["checks"], ensure_ascii=False)
    assert "OtherTenantSecret" in json.dumps(admin_status["notices"], ensure_ascii=False)
    assert len(admin_status["jobs"]) == 8
    job = next(item for item in admin_status["jobs"] if item["job"] == "cooldown_rerender")
    assert "OtherTenantSecret" in json.dumps(job["recent_runs"], ensure_ascii=False)
    assert admin_status["usage_pull"]["last_success_at_ms"] == 1_000

    admin_runtime_resp = browser.get(RUNTIME_URL)
    assert admin_runtime_resp.status_code == 200, admin_runtime_resp.text
    admin_runtime = admin_runtime_resp.json()
    assert admin_runtime["adapter"] == "agentgateway"
    assert admin_runtime["data_plane_port"] > 0
    assert admin_runtime["ir_version"]
    assert admin_runtime["last_error"] == admin_status["runtime"]["last_error"]

    admin_bootstrap = browser.get(BOOTSTRAP_URL)
    assert admin_bootstrap.status_code == 200, admin_bootstrap.text
    admin_gateway = admin_bootstrap.json()["gateway"]
    assert admin_gateway == {
        key: value for key, value in admin_runtime.items() if key not in RUNTIME_DETAIL_KEYS
    }

    # 管理员通知仍可见配置未生效（在线但未同步）与全局任务错误。
    admin_notifs = _by_id(browser.get(NOTIF_URL).json())
    assert "config:not_applied" in admin_notifs
    assert "OtherTenantSecret" in admin_notifs["config:not_applied"]["summary"]
    assert "runtime:job_failed:cooldown_rerender" in admin_notifs

    # 成员（客户 + 分销商）三处入口都只拿到中性占位：无故障摘要、无版本/适配器/端口/路径。
    for uid in (world["c1"], world["reseller"]):
        browser.cookies.set(SESSION_COOKIE, _token(factory, uid))
        status_resp = browser.get(STATUS_URL)
        assert status_resp.status_code == 200, status_resp.text
        status = status_resp.json()
        assert status["backend_version"] == admin_status["backend_version"]
        assert status["checked_at"] == ""
        assert status["checks"] == {}
        assert status["notices"] == []
        assert status["startup"] is None
        assert status["jobs"] == []
        assert status["usage_pull"] == {
            "last_success_at_ms": 0,
            "last_success_at": "",
            "last_status": "",
            "last_run_at_ms": 0,
            "last_run_at": "",
            "interval_seconds": 0.0,
            "next_run_at_ms": 0,
            "next_run_at": "",
        }
        assert status["runtime"]["admin_enabled"] is False
        assert status["runtime"]["online"] is False
        assert status["runtime"]["version"] == ""
        assert status["runtime"]["synchronized"] is False
        assert status["runtime"]["last_error"] == ""
        assert status["runtime"]["checked_at_ms"] == 0
        assert status["runtime"]["checked_at"] == ""
        assert status["runtime"]["config_state"] == "unknown"
        assert status["runtime"]["config_state_label"] == "无法确认"
        assert status["runtime"]["last_apply_confirmed"] is None
        assert status["runtime"]["last_attempt_push_at_ms"] == 0
        assert status["runtime"]["last_attempt_push_at"] == ""
        _assert_no_member_secret(status_resp.text, extra=(admin_runtime["ir_version"],))

        runtime_resp = browser.get(RUNTIME_URL)
        assert runtime_resp.status_code == 200, runtime_resp.text
        runtime = runtime_resp.json()
        assert runtime["adapter"] == ""
        assert runtime["ir_version"] == ""
        assert runtime["data_plane_port"] == 0
        assert {
            key: value for key, value in runtime.items() if key not in RUNTIME_DETAIL_KEYS
        } == status["runtime"]
        _assert_no_member_secret(runtime_resp.text, extra=(admin_runtime["ir_version"],))

        bootstrap_resp = browser.get(BOOTSTRAP_URL)
        assert bootstrap_resp.status_code == 200, bootstrap_resp.text
        bootstrap = bootstrap_resp.json()
        assert bootstrap["gateway"] == status["runtime"]
        assert bootstrap["config"]["latest_revision"] is None
        _assert_no_member_secret(bootstrap_resp.text, extra=(admin_runtime["ir_version"],))
        # 成员通知仍只有自身资源项，不带全局故障/任务错误。
        notifs_resp = browser.get(NOTIF_URL)
        assert notifs_resp.status_code == 200, notifs_resp.text
        assert _ids(notifs_resp.json()) <= {"billing:balance_suspended", "billing:unpriced"}
        _assert_no_member_secret(notifs_resp.text, extra=(admin_runtime["ir_version"],))
