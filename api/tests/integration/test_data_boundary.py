"""W10 ticket 44 (W2 乙-1..乙-4): customer data boundary and reseller limits.

One rule set covers logs, usage events, ledger, billing, reports and audit:
`user_tree.visible_ids` decides who may be read. The tests pin the acceptance
list from docs/plans/w10-w2-data-layer.md (工位乙).
"""

from __future__ import annotations

from tests.conftest import _app_client, make_admin, new_session_token, seed_channel

from l01_core.timeutil import now_ms
from l04_repo.orm import GatewayUsageEventORM, LedgerEntryORM, RequestAttemptORM
from l06_api.deps import SESSION_COOKIE


def _login(factory, user_id: str):
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))
    return client


def _event(
    session,
    event_id: str,
    user_id: str,
    *,
    at_ms: int,
    correlation_key: str = "",
) -> None:
    session.add(
        GatewayUsageEventORM(
            event_id=event_id,
            started_at_ms=at_ms,
            completed_at_ms=at_ms + 120,
            duration_ms=120,
            time_to_first_token_ms=20,
            http_status=200,
            public_model="flagship",
            upstream_model="glm-5.3",
            upstream_name="upstream-example",
            input_tokens=10,
            output_tokens=5,
            total_tokens=15,
            correlation_key=correlation_key,
            billed_at_ms=at_ms,
            cost_status="ok",
            cost_amount_micro=800,
            cost_currency="CNY",
            charge_status="ok",
            charge_amount_micro=1000,
            charge_currency="CNY",
            charge_user_id=user_id,
        )
    )


def _seed_two_customers(engine, factory) -> tuple[str, str]:
    seed_channel(engine, factory)
    own_id = make_admin(factory, username="boundary-own", role="customer", user_id="usr_own")
    other_id = make_admin(factory, username="boundary-other", role="customer", user_id="usr_other")
    now = now_ms()
    with factory() as session:
        _event(session, "evt_own", own_id, at_ms=now - 2000, correlation_key="trace-own")
        _event(session, "evt_other", other_id, at_ms=now - 1000, correlation_key="trace-other")
        session.add(
            RequestAttemptORM(
                correlation_key="trace-own",
                attempt_no=1,
                upstream_ref="ups_test#1",
                model="glm-5.3",
                status_code=200,
                outcome="ok",
                started_at_ms=now - 2000,
                duration_ms=120,
            )
        )
        session.add(
            RequestAttemptORM(
                correlation_key="trace-other",
                attempt_no=1,
                upstream_ref="ups_test#1",
                model="glm-5.3",
                status_code=200,
                outcome="ok",
                started_at_ms=now - 1000,
                duration_ms=120,
            )
        )
        session.add(
            LedgerEntryORM(
                id="led_own",
                user_id=own_id,
                kind="topup",
                delta_micro=5_000_000,
                balance_after_micro=5_000_000,
                currency="USD",
                ref_type="ticket44",
                ref_id="own",
                created_at_ms=now - 2000,
            )
        )
        session.add(
            LedgerEntryORM(
                id="led_other",
                user_id=other_id,
                kind="topup",
                delta_micro=9_000_000,
                balance_after_micro=9_000_000,
                currency="USD",
                ref_type="ticket44",
                ref_id="other",
                created_at_ms=now - 1000,
            )
        )
        session.commit()
    return own_id, other_id


def test_customer_logs_ledgers_reports_only_see_own_data(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    own_id, _other_id = _seed_two_customers(engine, factory)
    browser = _login(factory, own_id)

    # --- request logs: list/detail/attempts/payload all obey the same scope.
    listed = browser.get("/api/v1/logs").json()
    assert [item["event_id"] for item in listed["items"]] == ["evt_own"]

    denied = browser.get("/api/v1/logs/evt_other")
    assert denied.status_code == 403, denied.text
    assert denied.json()["code"] == "FORBIDDEN"
    assert "无权访问其它分支的日志" in denied.json()["message"]
    assert browser.get("/api/v1/logs/evt_other/attempts").status_code == 403

    # --- usage events carry the same owner rule.
    usage = browser.get("/api/v1/usage/events").json()
    assert [item["event_id"] for item in usage] == ["evt_own"]
    assert browser.get("/api/v1/usage/events/evt_other").status_code == 403

    # --- the one ledger and the per-event money list both show only own rows.
    ledger = browser.get("/api/v1/ledger").json()["items"]
    assert [row["id"] for row in ledger] == ["led_own"]
    billed = browser.get("/api/v1/logs").json()["items"]
    assert [row["event_id"] for row in billed] == ["evt_own"]

    # --- the audit trail is a management surface; customers lost audits:read.
    audit = browser.get("/api/v1/audit-logs")
    assert audit.status_code == 403, audit.text
    assert audit.json()["code"] == "FORBIDDEN"


def test_customer_reports_totals_exclude_other_branches(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    own_id, _other_id = _seed_two_customers(engine, factory)
    browser = _login(factory, own_id)

    overview = browser.get("/api/v1/reports/overview")
    assert overview.status_code == 200, overview.text
    body = overview.json()
    assert body["requests"] == 1
    assert "cost_micro" not in body, "成本不得下发给客户"
    assert "margin_micro" not in body, "毛利不得下发给客户"

    flow = browser.get("/api/v1/reports/flow")
    assert flow.status_code == 200, flow.text
    flow_body = flow.json()
    stages = {stage["id"] for stage in flow_body["stages"]}
    assert not ({"upstream", "channel"} & stages), "客户桑基图不得有上游阶段"
    node_stages = {node["stage"] for node in flow_body["node_meta"].values()}
    assert not ({"upstream", "channel"} & node_stages)
    assert "cost_micro" not in flow_body["totals"]

    upstream_split = browser.get("/api/v1/reports/timeseries?range=7d&dimension=upstream")
    assert upstream_split.status_code == 403
    assert upstream_split.json()["code"] == "FORBIDDEN"


def test_customer_logs_hide_upstream_cost_margin_and_attempt_upstreams(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    own_id, _other_id = _seed_two_customers(engine, factory)
    browser = _login(factory, own_id)

    hidden = (
        "provider",
        "upstream_model",
        "upstream_model_id",
        "target_priority",
        "cost_micro",
        "margin_micro",
    )
    for payload in (
        browser.get("/api/v1/logs").json()["items"][0],
        browser.get("/api/v1/logs/evt_own").json(),
    ):
        for key in hidden:
            assert key not in payload, key
    # 自己的花费仍可见（billing:spend），只是成本/毛利/上游事实不在。
    assert browser.get("/api/v1/logs/evt_own").json()["charge_micro"] == 1000

    usage_row = browser.get("/api/v1/usage/events").json()[0]
    for key in ("provider", "upstream_model", "upstream_name"):
        assert key not in usage_row, key

    attempts = browser.get("/api/v1/logs/evt_own/attempts").json()
    assert attempts["attempts"], "自有事件的尝试链仍应返回"
    for attempt in attempts["attempts"]:
        for key in ("upstream_id", "upstream_name", "upstream_key_seq", "model"):
            assert key not in attempt, key
        assert attempt["status_code"] == 200


def test_customer_cannot_read_another_branch_log_payload(client, engine_and_sessionmaker):
    from l03_adapters.fake import FakeAdapter
    from l06_api.deps import get_adapter

    engine, factory = engine_and_sessionmaker
    own_id, _other_id = _seed_two_customers(engine, factory)
    browser = _login(factory, own_id)
    adapter = FakeAdapter()
    adapter.seed_payload(
        "evt_own",
        request_prompt_json='{"messages":[]}',
        response_completion_json="{}",
    )
    adapter.seed_payload(
        "evt_other",
        request_prompt_json='{"messages":[]}',
        response_completion_json="{}",
    )
    browser.app.dependency_overrides[get_adapter] = lambda: adapter
    try:
        assert browser.get("/api/v1/logs/evt_own/payload").status_code == 200
        denied = browser.get("/api/v1/logs/evt_other/payload")
        assert denied.status_code == 403, denied.text
        assert "无权访问其它分支的日志正文" in denied.json()["message"]
    finally:
        browser.app.dependency_overrides.pop(get_adapter, None)


def test_reseller_can_only_reveal_own_key_and_grant_customer(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    reseller_id = make_admin(
        factory, username="reseller-a", role="reseller", user_id="usr_reseller"
    )
    reseller = _login(factory, reseller_id)

    child = reseller.post("/api/v1/users", json={"name": "下级客户"})
    assert child.status_code == 201, child.text
    child_id = child.json()["id"]
    assert child.json()["parent_user_id"] == reseller_id

    issued = client.post(f"/api/v1/users/{child_id}/api-keys", json={"user_id": child_id})
    assert issued.status_code == 201, issued.text
    denied = reseller.post(f"/api/v1/api-keys/{issued.json()['id']}/reveal")
    assert denied.status_code == 403, denied.text
    assert "只能揭示自己的连接密钥" in denied.json()["message"]

    own = reseller.post(f"/api/v1/users/{reseller_id}/api-keys", json={"user_id": reseller_id})
    assert own.status_code == 201, own.text
    assert reseller.post(f"/api/v1/api-keys/{own.json()['id']}/reveal").status_code == 200

    # Only the customer role may be handed out; reseller/api/v1/custom stay with admins.
    for role in ("reseller", "admin"):
        refused = reseller.post("/api/v1/users", json={"name": f"想授-{role}", "role": role})
        assert refused.status_code == 403, (role, refused.text)
    custom = client.post("/api/v1/roles", json={"name": "区域运营", "permissions": ["users:read"]})
    assert custom.status_code == 201, custom.text
    refused = reseller.post(
        "/api/v1/users", json={"name": "想授-自定义", "role": custom.json()["key"]}
    )
    assert refused.status_code == 403

    patched = reseller.patch(f"/api/v1/users/{child_id}", json={"role": "reseller"})
    assert patched.status_code == 403

    allowed = reseller.post("/api/v1/users", json={"name": "只读客户", "role": "customer"})
    assert allowed.status_code == 201, allowed.text
    assert allowed.json()["role"] == "customer"

    # 新增分销商只能管理员做。
    created = client.post("/api/v1/users", json={"name": "管理员建的分销商", "role": "reseller"})
    assert created.status_code == 201, created.text
    assert created.json()["role"] == "reseller"
