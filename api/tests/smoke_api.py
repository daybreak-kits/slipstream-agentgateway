"""HTTP smoke checks for the Slipstream control plane (task-170).

Prereqs:
    先在自己的实例上执行 cd slipstream/api && python scripts/seed_demo.py 并启动用户平台。

Run:
    python api/tests/smoke_api.py --base <自己的实例地址>
    python api/tests/smoke_api.py --base http://127.0.0.1:<端口> --verbose

--base 必填：不传会直接报错退出，不会默认连接任何固定端口，避免误打别人正在使用的实例。

Every check is a real HTTP request against a running server: shape assertions
(key presence / counts), RBAC (customer vs admin), paging guards and the
settings PUT round-trip (mutates base_currency then restores it).
Exit code 0 = all green, 1 = at least one failure, 2 = missing --base or server unreachable.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from typing import Any

import httpx

# 身份来自登录后的 httpOnly 会话 cookie（client.cookies），不再用 X-Admin-Role。
OWNER: dict[str, str] = {}
SETTINGS_KEYS = {
    "report_currency",
    "fx_mode",
    "fx_api_url",
    "fx_extract_mode",
    "fx_rules_json",
    "timezone",
    "log_retention_days",
    "audit_retention_days",
    "payload_logging",
    "job_interval_seconds",
    "revision_keep_full",
    "gateway_base_url",
    "gateway_internal_url",
    "gateway_admin_url",
}


class Checker:
    def __init__(self, client: httpx.Client, verbose: bool = False) -> None:
        self.client = client
        self.verbose = verbose
        self.results: list[tuple[bool, str, str]] = []

    def record(self, ok: bool, name: str, detail: str = "") -> None:
        self.results.append((ok, name, detail))
        mark = "PASS" if ok else "FAIL"
        print(
            f"[{mark}] {name}" + (f"  -- {detail}" if detail and (not ok or self.verbose) else "")
        )

    def get(self, path: str, **kwargs: Any) -> httpx.Response:
        return self.client.get(path, headers=kwargs.pop("headers", OWNER), **kwargs)

    def post(self, path: str, **kwargs: Any) -> httpx.Response:
        return self.client.post(path, headers=kwargs.pop("headers", OWNER), **kwargs)

    def put(self, path: str, **kwargs: Any) -> httpx.Response:
        return self.client.put(path, headers=kwargs.pop("headers", OWNER), **kwargs)

    def check(self, name: str, fn) -> None:
        try:
            fn()
        except AssertionError as exc:
            self.record(False, name, str(exc))
        except Exception as exc:  # noqa: BLE001 - smoke should report, not crash
            self.record(False, name, f"{type(exc).__name__}: {exc}")
        else:
            self.record(True, name)

    def ok(self, resp: httpx.Response, expected: int = 200) -> Any:
        if resp.status_code != expected:
            raise AssertionError(f"HTTP {resp.status_code}, want {expected}: {resp.text[:300]}")
        try:
            return resp.json()
        except json.JSONDecodeError as exc:
            raise AssertionError(f"non-JSON body: {resp.text[:200]}") from exc


def items_of(payload: Any) -> list[Any]:
    if isinstance(payload, list):
        return payload
    if isinstance(payload, dict):
        for key in ("items", "rows", "data"):
            value = payload.get(key)
            if isinstance(value, list):
                return value
    raise AssertionError(f"cannot find a list in payload: {str(payload)[:200]}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Slipstream control plane smoke checks")
    parser.add_argument("--base", default=None, help="必填：目标实例地址（不传报错退出）")
    parser.add_argument("--timeout", type=float, default=30.0)
    parser.add_argument("--verbose", action="store_true", help="print details for passes too")
    parser.add_argument("--username", default="admin", help="seed 默认管理员")
    parser.add_argument("--password", default="admin", help="seed 默认密码")
    parser.add_argument("--viewer", default="wangwu", help="只读角色账号（seed 内置客户）")
    args = parser.parse_args()

    base = (args.base or "").strip().rstrip("/")
    if not base:
        print("缺少 --base：请显式指向你自己的实例（不会默认连接任何固定端口）。", file=sys.stderr)
        print(
            "示例：python api/tests/smoke_api.py --base http://127.0.0.1:<你的端口>",
            file=sys.stderr,
        )
        print("先在自己的实例上 seed 并启动用户平台，再把 --base 指过去。", file=sys.stderr)
        return 2
    args.base = base

    with httpx.Client(base_url=args.base, timeout=args.timeout) as client:
        try:
            probe = client.get("/api/v1/health", headers=OWNER)
        except httpx.HTTPError as exc:
            print(f"用户平台不可达：{args.base}（{exc}）")
            print(
                "请确认目标实例已启动并已 seed，或检查 --base 是否指向你自己的实例；"
                "例如先起隔离端口："
            )
            print("  cd slipstream/api && python scripts/seed_demo.py")
            print("  cd slipstream/api && uvicorn l06_api.app:create_app --factory --port <端口>")
            return 2
        if probe.status_code != 200:
            print(f"用户平台 /api/v1/health 返回 {probe.status_code}：{probe.text[:300]}")
            return 2

        auth = {"username": args.username, "password": args.password}
        login = client.post("/api/v1/auth/login", json=auth)
        if login.status_code != 200:
            print(f"登录失败（{args.username}）：HTTP {login.status_code} {login.text[:300]}")
            print("请确认已执行 seed_demo.py，或传 --username/--password；默认 admin / admin")
            return 2
        viewer = httpx.Client(base_url=args.base, timeout=args.timeout)
        viewer_login = viewer.post(
            "/api/v1/auth/login", json={"username": args.viewer, "password": args.password}
        )
        if viewer_login.status_code != 200:
            print(f"只读账号登录失败（{args.viewer}）：HTTP {viewer_login.status_code}")
            return 2

        c = Checker(client, args.verbose)
        original_base_url: str | None = None

        # ---------------- health / auth ----------------
        c.check("GET /api/v1/health", lambda: c.ok(c.get("/api/v1/health")))

        def check_me() -> None:
            body = c.ok(c.get("/api/v1/auth/me"))
            assert {"id", "username", "name", "role", "permissions"} <= set(body), body
            assert body["role"] == "admin", body
            assert isinstance(body["permissions"], list), body

        c.check("GET /api/v1/auth/me (identity + permissions scaffold)", check_me)

        def check_unauthenticated() -> None:
            with httpx.Client(base_url=args.base, timeout=args.timeout) as anon:
                resp = anon.get("/api/v1/upstreams")
                assert resp.status_code == 401, f"want 401, got {resp.status_code}"
                assert resp.json().get("code") == "UNAUTHORIZED", resp.text[:200]

        c.check("无会话 cookie -> 401 UNAUTHORIZED", check_unauthenticated)

        def check_role_header_ignored() -> None:
            with httpx.Client(base_url=args.base, timeout=args.timeout) as anon:
                resp = anon.get("/api/v1/upstreams", headers={"X-Admin-Role": "owner"})
                assert resp.status_code == 401, (
                    f"X-Admin-Role must not grant identity: {resp.status_code}"
                )

        c.check("X-Admin-Role 头不再授予身份", check_role_header_ignored)

        def check_bad_password() -> None:
            with httpx.Client(base_url=args.base, timeout=args.timeout) as anon:
                resp = anon.post(
                    "/api/v1/auth/login",
                    json={"username": args.username, "password": "wrong-pass-1"},
                )
                assert resp.status_code == 401, resp.status_code
                assert resp.json().get("message") == "用户名或密码错误", resp.text[:200]

        c.check("错误密码 -> 统一 401", check_bad_password)

        def check_login_rate_limit() -> None:
            username = f"smoke-rate-{int(time.time())}"
            with httpx.Client(base_url=args.base, timeout=args.timeout) as rl:
                for _ in range(5):
                    resp = rl.post(
                        "/api/v1/auth/login", json={"username": username, "password": "bad-pass"}
                    )
                    assert resp.status_code == 401, resp.status_code
                blocked = rl.post(
                    "/api/v1/auth/login", json={"username": username, "password": "bad-pass"}
                )
                assert blocked.status_code == 429, f"want 429, got {blocked.status_code}"
                assert blocked.json().get("code") == "RATE_LIMITED", blocked.text[:200]

        c.check("失败 5 次/分钟 -> 429 RATE_LIMITED", check_login_rate_limit)

        # logout 检查放在最后（见文件末尾）：主客户端登录 admin 后再用同一账号登录会按
        # 单活跃会话策略吊销主会话（票 225 回执实测 8/36 的根因），不能在中途再登一次。

        def check_settings_get() -> None:
            payload = c.ok(c.get("/api/v1/settings"))
            items = items_of(payload)
            keys = {row.get("key") for row in items}
            missing = SETTINGS_KEYS - keys
            assert not missing, f"missing keys {sorted(missing)}"
            for row in items:
                assert {"key", "value", "label", "updated_at"} <= set(row), row

        c.check("GET /api/v1/settings (items + required keys)", check_settings_get)

        def check_settings_put() -> None:
            nonlocal original_base_url
            before = items_of(c.ok(c.get("/api/v1/settings")))
            current = next(r["value"] for r in before if r["key"] == "gateway_base_url")
            original_base_url = current
            # 地址键只提交设置行、不渲染版本（ADR-038），往返不会给版本历史添行。
            target = "" if current else "https://smoke.invalid"
            payload = c.ok(c.put("/api/v1/settings", json={"values": {"gateway_base_url": target}}))
            assert payload.get("values", {}).get("gateway_base_url") == target, payload
            after = items_of(c.ok(c.get("/api/v1/settings")))
            assert next(r["value"] for r in after if r["key"] == "gateway_base_url") == target

        c.check("PUT /api/v1/settings round-trip", check_settings_put)

        def check_settings_unknown() -> None:
            resp = c.put("/api/v1/settings", json={"values": {"no_such_key": "x"}})
            body = c.ok(resp, 422)
            assert body.get("code") == "VALIDATION_ERROR", body

        c.check("PUT /api/v1/settings unknown key -> 422", check_settings_unknown)

        def check_settings_rbac() -> None:
            resp = viewer.put("/api/v1/settings", json={"values": {"log_retention_days": 20}})
            assert resp.status_code == 403, f"want 403, got {resp.status_code}: {resp.text[:200]}"

        c.check("PUT /api/v1/settings as viewer -> 403", check_settings_rbac)

        def check_audit() -> None:
            payload = c.ok(c.get("/api/v1/audit-logs", params={"limit": 10}))
            assert isinstance(payload.get("total"), int) and payload["total"] > 0, payload
            items = payload.get("items") or []
            assert items, "audit items empty"
            assert {"id", "actor", "action", "target", "detail", "created_at"} <= set(items[0]), (
                items[0]
            )

        c.check("GET /api/v1/audit-logs (shape + non-empty)", check_audit)

        def check_audit_filter() -> None:
            first = c.ok(c.get("/api/v1/audit-logs", params={"limit": 1}))
            total_all = first["total"]
            action = first["items"][0]["action"]
            filtered = c.ok(c.get("/api/v1/audit-logs", params={"action": action, "limit": 200}))
            assert 0 < filtered["total"] <= total_all, (action, filtered["total"], total_all)

        c.check("GET /api/v1/audit-logs?action= filter", check_audit_filter)

        def check_audit_page_guard() -> None:
            resp = c.get("/api/v1/audit-logs", params={"page_size": 30})
            assert resp.status_code == 422, f"want 422, got {resp.status_code}"
            assert resp.json().get("code") == "VALIDATION_ERROR"

        c.check("GET /api/v1/audit-logs?page_size=30 -> 422", check_audit_page_guard)

        def check_bootstrap_revision() -> None:
            # 票 66：最新配置版本随启动接口带回（latest 端点已删）。
            body = c.ok(c.get("/api/v1/bootstrap"))
            assert {"user", "preferences", "gateway", "config", "backend"} <= set(body), body
            latest = body["config"]["latest_revision"]
            if latest is None:
                raise AssertionError(
                    "SKIP: 库里还没有配置版本（先跑 /api/v1/config/apply 或 seed）"
                )
            assert {"id", "status", "operator", "created_at_ms"} <= set(latest), latest

        c.check("GET /api/v1/bootstrap（含最新配置版本）", check_bootstrap_revision)

        def check_config_status() -> None:
            body = c.ok(c.get("/api/v1/config/status"))
            assert {"config_hash", "detail", "active_revision"} <= set(body), body
            allowed = (
                "config file matches last applied hash",
                "config drift: file ",
                "config file missing; hash from last apply marker",
                "no config applied yet",
                "config file present; no apply marker",
            )
            assert body["detail"].startswith(allowed), body["detail"]
            active = body["active_revision"]
            if active is not None:
                assert active["status"] == "active", active

        c.check("GET /api/v1/config/status (真实文件 hash / drift 文案)", check_config_status)

        # ---------------- resources ----------------
        def check_count(path: str, expected: int, name: str) -> None:
            payload = c.ok(c.get(path, params={"page_size": 200}))
            rows = items_of(payload)
            assert len(rows) == expected, f"{path}: want {expected} rows, got {len(rows)}"

        for path, expected, label in (
            ("/api/v1/upstreams", 4, "上游"),  # 每项须带 has_api_key bool（由密钥行数量派生）
            ("/api/v1/upstream-models", 16, "上游模型"),
            ("/api/v1/public-models", 24, "对外模型"),  # 16 个 W9 自动直调 + 8 个手建
            ("/api/v1/model-targets", 32, "模型目标"),
            ("/api/v1/users", 6, "用户"),  # ticket 04 起 seed 含根用户 D
            ("/api/v1/api-keys", 5, "客户端密钥"),
            ("/api/v1/availability-rules", 2, "可用性规则"),
        ):
            c.check(
                f"GET {path} ({label} = {expected})",
                lambda p=path, e=expected: check_count(p, e, p),
            )

        def check_upstream_has_api_key() -> None:
            rows = items_of(c.ok(c.get("/api/v1/upstreams", params={"page_size": 200})))
            assert rows, "upstreams empty"
            missing = [r.get("name") for r in rows if not isinstance(r.get("has_api_key"), bool)]
            assert not missing, f"upstreams missing has_api_key(bool): {missing}"
            assert any(r["has_api_key"] for r in rows), "seed 上游都应有密钥（has_api_key=true）"

        c.check("GET /api/v1/upstreams.has_api_key (bool)", check_upstream_has_api_key)

        # ---------------- usage / billing ----------------
        # /api/v1/cost/entries、/api/v1/charge/entries 与 /api/v1/unpriced 已在 W2/W10
        # 随事件行金额模型退役（routers_billing.py），不再保留只为旧入口存在的探测。
        for path, expected in (
            ("/api/v1/logs", 252),
            ("/api/v1/ledger", 249),
        ):

            def check_nonempty(p=path, e=expected) -> None:
                rows = items_of(c.ok(c.get(p, params={"page_size": 200})))
                assert rows, f"{p} empty"
                assert len(rows) <= e, f"{p}: more rows ({len(rows)}) than seeded ({e})"

            c.check(f"GET {path}", check_nonempty)

        # W10 起没有按天汇总接口（票 42 删除 GET /api/v1/usage/daily，ADR-033
        # 连 user_daily 表一起删）：按天汇总改由报表接口查询时现算，这里不再探测。

        def check_prices() -> None:
            # W5/ADR-017：「花费 = 成本 × 倍率」派生后旧 charge_prices 与
            # /api/v1/prices/upstream 都已退役；成本侧改由导出的上游模型价目文档校验。
            exported = c.ok(c.get("/api/v1/prices/export"))
            assert exported.get("upstream_models"), "upstream price export empty"
            assert items_of(c.ok(c.get("/api/v1/prices/public-models"))), (
                "public model prices empty"
            )

        c.check("GET /api/v1/prices/{export,public-models}", check_prices)

        def check_flow() -> None:
            body = c.ok(c.get("/api/v1/reports/flow"))
            assert isinstance(body.get("nodes"), list) and isinstance(body.get("links"), list), body

        c.check("GET /api/v1/reports/flow", check_flow)

        def check_margin_report() -> None:
            body = c.ok(c.get("/api/v1/reports/margin"))
            required = {
                "from_ms",
                "to_ms",
                "report_currency",
                "by_currency",
                "report_currency_margin_micro",
                "fx_missing",
                "estimate_note",
            }
            assert required <= set(body), f"margin missing keys: {required - set(body)}"
            assert body["report_currency"] == "USD", body["report_currency"]
            assert "" not in body["by_currency"], f"空币种桶不应出现: {body['by_currency']}"
            # 报表币种自身的折算率恒为 1（币种可能被设置改掉，
            # 所以校验 report_currency 那个桶，而不是硬编码 USD）
            report_bucket = body["by_currency"].get(body["report_currency"])
            if report_bucket is not None:
                assert report_bucket["fx_rate_micro_to_report"] == 1_000_000, report_bucket
                assert report_bucket["margin_micro"] == (
                    report_bucket["charge_micro"] - report_bucket["cost_micro"]
                ), report_bucket
            # 只有存在账本行（by_currency 非空）时才要求总额非 null；清库场景总额 null 是合法语义
            if body["by_currency"] and not body["fx_missing"]:
                assert body["report_currency_margin_micro"] is not None, body

        c.check("GET /api/v1/reports/margin (币种归一/无空桶)", check_margin_report)

        def check_overview_windowed_money() -> None:
            # 票 54 删掉了 /api/v1/overview 别名，报表总览只留 /api/v1/reports/overview。
            overview = c.ok(c.get("/api/v1/reports/overview"))
            assert isinstance(overview.get("fx_missing"), list), overview
            assert overview.get("currency") == "USD", overview
            assert overview.get("money_scope") in ("converted", "report_currency_only"), overview
            margin = c.ok(c.get("/api/v1/reports/margin"))
            if not margin["fx_missing"]:
                # 汇率齐全：overview 的金额必须与 margin 的折算总额一致（同窗口同口径）
                assert overview["money_scope"] == "converted", overview
                for field in ("charge_micro", "cost_micro", "margin_micro"):
                    assert overview[field] == margin[f"report_currency_{field}"], (
                        field,
                        overview[field],
                        margin.get(f"report_currency_{field}"),
                    )
            else:
                # 有外币缺汇率：margin 总额为 null，overview 回退到本位币账本口径
                assert overview["money_scope"] == "report_currency_only", overview
                report_bucket = margin["by_currency"].get(margin["report_currency"]) or {}
                for field in ("charge_micro", "cost_micro", "margin_micro"):
                    assert overview[field] == report_bucket.get(field, 0), (
                        field,
                        overview[field],
                        report_bucket.get(field),
                    )

        c.check("overview 金额与 margin 同窗口一致", check_overview_windowed_money)

        def check_logs() -> None:
            body = c.ok(c.get("/api/v1/logs", params={"page_size": 25}))
            assert {"total", "items", "next_offset"} <= set(body), body

        c.check("GET /api/v1/logs (page shape)", check_logs)

        def check_revisions() -> None:
            rows = items_of(c.ok(c.get("/api/v1/config/revisions")))
            assert len(rows) == 2, f"want 2 revisions, got {len(rows)}"
            # Ticket 08: failure reason and the validate-only note are auditable.
            assert {"error_detail", "validation_note"} <= set(rows[0]), rows[0]
            assert rows[0]["error_detail"] == "", rows[0]

        c.check("GET /api/v1/config/revisions (2 条)", check_revisions)

        def check_page_guard() -> None:
            resp = c.get("/api/v1/logs", params={"page_size": 30})
            assert resp.status_code == 422, f"want 422 for page_size=30, got {resp.status_code}"
            assert resp.json().get("code") == "VALIDATION_ERROR"

        c.check("page_size=30 -> 422 VALIDATION_ERROR", check_page_guard)

        # restore the mutated setting even when the round-trip check failed
        if original_base_url is not None:
            try:
                c.put("/api/v1/settings", json={"values": {"gateway_base_url": original_base_url}})
            except httpx.HTTPError:
                pass

        def check_logout_revokes() -> None:
            # 直接用主客户端退出：中途再登录同账号会按单活跃会话吊销其它检查依赖的主会话。
            assert c.post("/api/v1/auth/logout").status_code == 200
            after = c.get("/api/v1/auth/me")
            assert after.status_code == 401, f"session survived logout: {after.status_code}"

        c.check("logout 撤销会话（/me 立即 401）", check_logout_revokes)
        viewer.close()

        failed = [r for r in c.results if not r[0]]
        print()
        print(f"结果：{len(c.results) - len(failed)}/{len(c.results)} 通过，失败 {len(failed)}")
        if failed:
            for _ok, name, detail in failed:
                print(f"  - {name}: {detail}")
            return 1
        return 0


if __name__ == "__main__":
    sys.exit(main())
