"""Ticket 50: unified list envelope, page-size tiers, q/sort on config lists."""

from __future__ import annotations

from tests.conftest import seed_channel

from l01_core.timeutil import now_ms
from l04_repo.orm import (
    ApiKeyORM,
    AvailabilityRuleORM,
    PublicModelORM,
    UpstreamModelORM,
    UpstreamORM,
    UserORM,
)


def _add_upstream(
    factory,
    *,
    upstream_id: str,
    name: str,
    enabled: bool = True,
    created_at_ms: int | None = None,
) -> None:
    with factory() as session:
        session.add(
            UpstreamORM(
                id=upstream_id,
                name=name,
                base_url="https://" + upstream_id + ".example/v1",
                api_style="openai_chat",
                enabled=enabled,
                created_at_ms=now_ms() if created_at_ms is None else created_at_ms,
            )
        )
        session.commit()


def _names(body: dict) -> list[str]:
    return [item["name"] for item in body["items"]]


def test_upstream_list_uses_the_unified_envelope_and_page_size_tiers(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _add_upstream(factory, upstream_id="ups_alpha", name="Alpha-Lake")
    _add_upstream(factory, upstream_id="ups_beta", name="beta-lake")

    first = client.get("/api/v1/upstreams")
    assert first.status_code == 200, first.text
    body = first.json()
    assert set(body) == {"items", "total", "total_capped", "next_offset"}
    assert body["total"] == 3
    assert body["total_capped"] is False
    assert body["next_offset"] is None
    assert len(body["items"]) == 3

    paged = client.get("/api/v1/upstreams", params={"page_size": 25, "offset": 25}).json()
    assert paged["items"] == []
    assert paged["total"] == 3
    assert paged["next_offset"] is None

    bad = client.get("/api/v1/upstreams", params={"page_size": 30})
    assert bad.status_code == 422
    assert bad.json()["message"] == "page_size: 只接受 25、50、100、200"


def test_page_of_25_sets_next_offset_and_default_page_is_50(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    with factory() as session:
        session.add_all(
            [
                UpstreamORM(
                    id=f"ups_page_{index:03d}",
                    name=f"paged-upstream-{index:03d}",
                    base_url=f"https://paged-{index:03d}.example/v1",
                    api_style="openai_chat",
                    created_at_ms=1000 + index,
                )
                for index in range(60)
            ]
        )
        session.commit()

    first = client.get("/api/v1/upstreams", params={"page_size": 25}).json()
    assert len(first["items"]) == 25
    assert first["total"] == 61
    assert first["next_offset"] == 25

    default = client.get("/api/v1/upstreams").json()
    assert len(default["items"]) == 50
    assert default["next_offset"] == 50

    last = client.get("/api/v1/upstreams", params={"page_size": 25, "offset": 50}).json()
    assert len(last["items"]) == 11
    assert last["next_offset"] is None


def test_upstream_list_searches_case_insensitively_and_sorts(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _add_upstream(factory, upstream_id="ups_alpha", name="Alpha-Lake")
    _add_upstream(factory, upstream_id="ups_beta", name="beta-lake")

    hits = client.get("/api/v1/upstreams", params={"q": "LAKE"}).json()
    assert [item["name"] for item in hits["items"]] == ["Alpha-Lake", "beta-lake"]
    assert hits["total"] == 2

    by_name = client.get("/api/v1/upstreams", params={"sort": "name.desc", "page_size": 25}).json()
    assert [item["name"] for item in by_name["items"]] == [
        "upstream-example",
        "beta-lake",
        "Alpha-Lake",
    ]

    old_style = client.get(
        "/api/v1/upstreams", params={"sort": "name", "order": "asc", "page_size": 25}
    ).json()
    assert [item["name"] for item in old_style["items"]] == [
        "Alpha-Lake",
        "beta-lake",
        "upstream-example",
    ]

    rejected = client.get("/api/v1/upstreams", params={"sort": "base_url.desc"})
    assert rejected.status_code == 422
    assert rejected.json()["code"] == "VALIDATION_ERROR"
    assert "sort" in rejected.json()["message"]


# --- W6 票10 甲-3: default view lists closed rows last, an explicit sort is strict


def test_upstream_list_lists_disabled_rows_last_unless_sorted(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    # The disabled row is the OLDEST: created_at alone would put it first.
    _add_upstream(factory, upstream_id="ups_zzz_on", name="zzz-on", created_at_ms=2)
    _add_upstream(
        factory, upstream_id="ups_aaa_off", name="aaa-off", enabled=False, created_at_ms=1
    )

    default = client.get("/api/v1/upstreams").json()
    assert default["items"][0]["name"] == "zzz-on"
    assert default["items"][-1]["name"] == "aaa-off"

    # An explicit sort is strict: the closed row goes back to its column position.
    by_name = client.get("/api/v1/upstreams", params={"sort": "name.asc"}).json()
    assert _names(by_name) == ["aaa-off", "upstream-example", "zzz-on"]


def test_upstream_model_list_lists_banned_rows_last_unless_sorted(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    with factory() as session:
        session.add_all(
            [
                UpstreamModelORM(
                    id="umdl_zzz", upstream_id=ids["upstream_id"], name="zzz-on", created_at_ms=2
                ),
                UpstreamModelORM(
                    id="umdl_off",
                    upstream_id=ids["upstream_id"],
                    name="aaa-off",
                    enabled=False,
                    created_at_ms=1,
                ),
                UpstreamModelORM(
                    id="umdl_banned",
                    upstream_id=ids["upstream_id"],
                    name="mmm-banned",
                    created_at_ms=3,
                ),
            ]
        )
        session.commit()
    banned = client.post(
        "/api/v1/availability-rules",
        json={"kind": "ban", "scope": "upstream_model", "scope_id": "umdl_banned"},
    )
    assert banned.status_code == 201, banned.text

    # enabled=True but banned counts as closed, exactly like the console row colour.
    default = client.get("/api/v1/upstream-models").json()
    assert default["items"][0]["name"] == "zzz-on"
    assert [item["name"] for item in default["items"][-2:]] == ["aaa-off", "mmm-banned"]
    assert {item["availability"]["state"] for item in default["items"][-2:]} == {"closed"}

    by_name = client.get("/api/v1/upstream-models", params={"sort": "name.asc"}).json()
    names = _names(by_name)
    assert names == sorted(names)
    assert names[0] == "aaa-off"


# --- W16 票133: 上游详情「路由与模型」按上游过滤 + 服务端分页（页面不再取全量再客户端筛）


def test_upstream_model_list_filters_by_upstream_id_with_server_paging(
    client, engine_and_sessionmaker
):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    _add_upstream(factory, upstream_id="ups_other", name="Other-Lake")
    with factory() as session:
        session.add_all(
            [
                UpstreamModelORM(
                    id="umdl_scoped_" + str(index),
                    upstream_id=ids["upstream_id"],
                    name="scoped-" + str(index),
                    created_at_ms=index,
                )
                for index in range(1, 30)
            ]
            + [
                UpstreamModelORM(
                    id="umdl_other",
                    upstream_id="ups_other",
                    name="other-1",
                    created_at_ms=10,
                )
            ]
        )
        session.commit()

    scoped = client.get(
        "/api/v1/upstream-models", params={"upstream_id": ids["upstream_id"]}
    ).json()
    assert all(item["upstream_id"] == ids["upstream_id"] for item in scoped["items"])
    assert "other-1" not in _names(scoped)
    # 面板的分页条与「已接入 N 个模型」都取这个 total：必须只数本上游（1 条种子 + 29 条）。
    assert scoped["total"] == 30

    first = client.get(
        "/api/v1/upstream-models",
        params={"upstream_id": ids["upstream_id"], "page_size": 25},
    ).json()
    assert first["total"] == 30
    assert len(first["items"]) == 25

    last = client.get(
        "/api/v1/upstream-models",
        params={"upstream_id": ids["upstream_id"], "page_size": 25, "offset": 25},
    ).json()
    assert last["total"] == 30
    assert len(last["items"]) == 5
    # 翻到最后一页之后是空的，页码不会越界返回数据。
    beyond = client.get(
        "/api/v1/upstream-models",
        params={"upstream_id": ids["upstream_id"], "page_size": 25, "offset": 50},
    ).json()
    assert beyond["total"] == 30
    assert beyond["items"] == []


def test_public_model_list_lists_closed_rows_last_in_default_view_and_name_sort(
    client, engine_and_sessionmaker
):
    """W10 关闭置尾 + W16 票216：置尾口径是「可用性状态非 normal」，按模型名显式排序时照样成立。"""
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    with factory() as session:
        session.add_all(
            [
                PublicModelORM(id="pmdl_zzz", name="zzz-on", created_at_ms=2),
                PublicModelORM(id="pmdl_off", name="aaa-off", enabled=False, created_at_ms=1),
                PublicModelORM(id="pmdl_banned", name="mmm-banned", created_at_ms=3),
                PublicModelORM(id="pmdl_cooling", name="kkk-cooling", created_at_ms=4),
                PublicModelORM(id="pmdl_skipped", name="jjj-skipped", created_at_ms=5),
            ]
        )
        session.commit()
    _seed_legacy_public_model_rules(factory, cooling="pmdl_cooling", skipped="pmdl_skipped")
    banned = client.post(
        "/api/v1/availability-rules",
        json={"kind": "ban", "scope": "public_model", "scope_id": "pmdl_banned"},
    )
    assert banned.status_code == 201, banned.text

    # enabled=True but banned counts as closed, exactly like the console row colour;
    # 窗口被跳过的行是 normal，不跟着置尾。
    default = client.get("/api/v1/public-models").json()
    assert _names(default) == [
        "zzz-on",
        "jjj-skipped",
        "flagship",
        "aaa-off",
        "mmm-banned",
        "kkk-cooling",
    ]
    tail_states = [item["availability"]["state"] for item in default["items"][-3:]]
    assert tail_states == ["closed", "closed", "cooling"]

    # W16 票216：显式按模型名排序不再取消置尾；normal 行在前、非 normal 行按名字排在后面。
    by_name = client.get("/api/v1/public-models", params={"sort": "name.asc"}).json()
    assert _names(by_name) == [
        "flagship",
        "jjj-skipped",
        "zzz-on",
        "aaa-off",
        "kkk-cooling",
        "mmm-banned",
    ]

    # 其余列的显式排序仍是严格的列排序（W10 列表契约）：关闭行回到创建时间的位置。
    by_created = client.get("/api/v1/public-models", params={"sort": "created_at_ms.asc"}).json()
    assert _names(by_created) == [
        "aaa-off",
        "zzz-on",
        "mmm-banned",
        "kkk-cooling",
        "jjj-skipped",
        "flagship",
    ]


# --- W16 票216: 公开模型列表按模型名排序时，可用性状态非 normal 的行排在最后（跨页一致）


def _seed_legacy_public_model_rules(factory, *, cooling: str, skipped: str) -> None:
    """一条冷却中的历史行、一条周期冷却窗口已被跳过的行。

    接口按 ADR-027 拒绝给公开模型设冷却，这两种状态只能来自旧库，所以规则直接写库：
    评估器对前者给出 cooling，对后者给出 normal（窗口跳过是「这次可用」，不是措施生效）。
    """
    moment = now_ms()
    with factory() as session:
        session.add_all(
            [
                AvailabilityRuleORM(
                    id="rule_216_cooling",
                    kind="cooldown",
                    scope="public_model",
                    scope_id=cooling,
                    recurrence="once",
                    expires_at_ms=moment + 3_600_000,
                    created_at_ms=moment,
                ),
                AvailabilityRuleORM(
                    id="rule_216_skipped",
                    kind="cooldown",
                    scope="public_model",
                    scope_id=skipped,
                    recurrence="daily",
                    schedule_json='{"windows":[{"start":"00:00","end":"00:00"}]}',
                    skip_until_ms=moment + 3_600_000,
                    skip_set_at_ms=moment,
                    created_at_ms=moment,
                ),
            ]
        )
        session.commit()


def _seed_public_models_by_vendor(factory) -> None:
    """两家供应商各 12 条启用的公开模型，创建顺序与模型名顺序相反。

    名字只用小写字母：数据库排序规则与前端不同，纯字母的名字在各方言下顺序一致，
    断言按后端实际返回的顺序写，不用本地化比较反推。
    """
    alpha = ["alpha" + letter for letter in "abcdefghijkl"]
    zeta = ["zeta" + letter for letter in "mnopqrstuvwx"]
    with factory() as session:
        session.add_all(
            PublicModelORM(id=f"pmdl_216_{index}", name=name, created_at_ms=1000 - index)
            for index, name in enumerate(zeta[::-1] + alpha[::-1])
        )
        session.commit()


def test_public_model_list_keeps_non_normal_rows_last_under_explicit_name_sort_across_pages(
    client, engine_and_sessionmaker
):
    """W16 票216：显式按模型名排序时，非 normal 的行仍然排在最后，翻页后仍然成立。

    服务端分页下客户端排序只在当前页内生效，所以「按模型名排序 + 可用性置尾」必须
    一起在服务端成立：第 1 页不出现非 normal 行，末页的非 normal 行全部排在 normal 行
    之后。候选只按启用位过滤：被封禁的行启用位仍为真，请求里带 enabled=true 照样进候选。

    置尾集合逐行按可用性状态算：冷却中的历史行也置尾，周期冷却窗口被跳过的行是
    normal、不置尾——既不是「封禁关闭集合」，也不是「窗口跳过的模型集合」。
    """
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    _seed_public_models_by_vendor(factory)
    with factory() as session:
        session.add_all(
            PublicModelORM(id="pmdl_216_" + name, name=name, created_at_ms=2000 + index)
            for index, name in enumerate(("aaa", "aab", "aac", "aad"))
        )
        session.commit()
    _seed_legacy_public_model_rules(factory, cooling="pmdl_216_aac", skipped="pmdl_216_aad")
    for name in ("aaa", "aab"):
        banned = client.post(
            "/api/v1/availability-rules",
            json={"kind": "ban", "scope": "public_model", "scope_id": "pmdl_216_" + name},
        )
        assert banned.status_code == 201, banned.text

    first = client.get(
        "/api/v1/public-models",
        params={"sort": "name.asc", "enabled": "true", "page_size": 25},
    ).json()
    second = client.get(
        "/api/v1/public-models",
        params={"sort": "name.asc", "enabled": "true", "page_size": 25, "offset": 25},
    ).json()

    assert first["total"] == 29
    assert first["next_offset"] == 25
    assert _names(first) == [
        "aad",
        "alphaa",
        "alphab",
        "alphac",
        "alphad",
        "alphae",
        "alphaf",
        "alphag",
        "alphah",
        "alphai",
        "alphaj",
        "alphak",
        "alphal",
        "flagship",
        "zetam",
        "zetan",
        "zetao",
        "zetap",
        "zetaq",
        "zetar",
        "zetas",
        "zetat",
        "zetau",
        "zetav",
        "zetaw",
    ]
    assert {item["availability"]["state"] for item in first["items"]} == {"normal"}
    assert second["next_offset"] is None
    assert _names(second) == ["zetax", "aaa", "aab", "aac"]
    assert [item["availability"]["state"] for item in second["items"]] == [
        "normal",
        "closed",
        "closed",
        "cooling",
    ]


def test_user_list_puts_inactive_rows_last_unless_sorted(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    # The inactive user is the NEWEST: the default direction alone would put it first.
    with factory() as session:
        session.add_all(
            [
                UserORM(id="usr_on", name="aaa-on", status="active", created_at_ms=1),
                UserORM(
                    id="usr_off",
                    name="zzz-off",
                    status="disabled",
                    created_at_ms=10**15,
                ),
            ]
        )
        session.commit()

    default = client.get("/api/v1/users").json()
    assert default["items"][-1]["id"] == "usr_off"
    assert default["items"][0]["id"] != "usr_off"

    strict = client.get("/api/v1/users", params={"sort": "created_at_ms.desc"}).json()
    assert strict["items"][0]["id"] == "usr_off"


def test_key_list_puts_inactive_rows_last_unless_sorted(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    with factory() as session:
        session.add_all(
            [
                ApiKeyORM(
                    id="key_on",
                    user_id=ids["user_id"],
                    name="aaa-on",
                    prefix="sk-aaa",
                    key_hash="hash-key-on",
                    status="active",
                    created_at_ms=1,
                ),
                ApiKeyORM(
                    id="key_off",
                    user_id=ids["user_id"],
                    name="zzz-off",
                    prefix="sk-zzz",
                    key_hash="hash-key-off",
                    status="disabled",
                    created_at_ms=10**15,
                ),
            ]
        )
        session.commit()

    default = client.get("/api/v1/api-keys").json()
    assert default["items"][-1]["id"] == "key_off"
    assert default["items"][0]["id"] != "key_off"

    strict = client.get("/api/v1/api-keys", params={"sort": "created_at_ms.desc"}).json()
    assert strict["items"][0]["id"] == "key_off"

    # 名称排序显式传参时不套用「关闭置尾」，按 name 升序返回（W10 列表契约）。
    by_name = client.get("/api/v1/api-keys", params={"sort": "name.asc"}).json()
    ordered = [row["id"] for row in by_name["items"] if row["id"] in {"key_on", "key_off"}]
    assert ordered == ["key_on", "key_off"]


def _add_ledger(factory, *, entry_id: str, user_id: str, created_at_ms: int, kind: str = "topup"):
    from l04_repo.orm import LedgerEntryORM

    with factory() as session:
        session.add(
            LedgerEntryORM(
                id=entry_id,
                user_id=user_id,
                kind=kind,
                delta_micro=1000,
                balance_after_micro=1000,
                currency="USD",
                ref_type="test",
                ref_id=entry_id,
                note="ticket 50 ledger row",
                created_by="pytest",
                created_at_ms=created_at_ms,
            )
        )
        session.commit()


def test_ledger_is_one_scoped_list_with_stable_same_millisecond_order(
    client, engine_and_sessionmaker
):
    from tests.conftest import _app_client, make_admin, new_session_token

    from l06_api.deps import SESSION_COOKIE

    engine, factory = engine_and_sessionmaker
    ids = seed_channel(engine, factory)
    other_id = make_admin(factory, username="t50-other", role="customer", user_id="usr_t50_other")
    stamp = now_ms()
    _add_ledger(factory, entry_id="led_a", user_id=ids["user_id"], created_at_ms=stamp)
    _add_ledger(factory, entry_id="led_b", user_id=ids["user_id"], created_at_ms=stamp)
    _add_ledger(factory, entry_id="led_c", user_id=other_id, created_at_ms=stamp)

    first = client.get("/api/v1/ledger").json()
    second = client.get("/api/v1/ledger").json()
    assert set(first) == {"items", "total", "total_capped", "next_offset"}
    assert first["total"] == 3
    assert [row["id"] for row in first["items"]] == ["led_c", "led_b", "led_a"]
    assert [row["id"] for row in second["items"]] == [row["id"] for row in first["items"]]

    filtered = client.get("/api/v1/ledger", params={"user_id": ids["user_id"]}).json()
    assert filtered["total"] == 2
    assert {row["user_id"] for row in filtered["items"]} == {ids["user_id"]}

    # The retired paths must be gone, not aliased.
    for old_path in (
        "/api/v1/billing/ledger",
        "/api/v1/usage/ledger",
        f"/api/v1/users/{ids['user_id']}/ledger",
    ):
        assert client.get(old_path).status_code == 404, old_path

    # A customer sees only its own rows and cannot filter by a sibling user id.
    browser = _app_client(factory)
    browser.cookies.set(SESSION_COOKIE, new_session_token(factory, other_id))
    own = browser.get("/api/v1/ledger").json()
    assert [row["id"] for row in own["items"]] == ["led_c"]
    denied = browser.get("/api/v1/ledger", params={"user_id": ids["user_id"]})
    assert denied.status_code == 403


def test_audit_log_filters_are_pushed_down_and_use_the_shared_envelope(
    client, engine_and_sessionmaker
):
    from l04_repo.orm import AuditLogORM

    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    base = now_ms()
    with factory() as session:
        session.add_all(
            [
                AuditLogORM(
                    id="aud_a",
                    actor="Alice",
                    action="issue_key",
                    entity_type="api_key",
                    entity_id="key-a",
                    detail_json="{}",
                    created_at_ms=base - 2000,
                ),
                AuditLogORM(
                    id="aud_b",
                    actor="bob",
                    action="update_user",
                    entity_type="user",
                    entity_id="usr-x",
                    detail_json="{}",
                    created_at_ms=base - 1000,
                ),
            ]
        )
        session.commit()

    body = client.get("/api/v1/audit-logs", params={"q": "ISSUE"}).json()
    assert set(body) == {"items", "total", "total_capped", "next_offset"}
    assert [row["id"] for row in body["items"]] == ["aud_a"]
    assert body["total"] == 1
    assert body["total_capped"] is False

    by_actor = client.get(
        "/api/v1/audit-logs",
        params={"actor": "ALICE", "from_ms": base - 3000, "to_ms": base - 1500},
    ).json()
    assert [row["id"] for row in by_actor["items"]] == ["aud_a"]

    by_object = client.get("/api/v1/audit-logs", params={"q": "usr-x"}).json()
    assert [row["id"] for row in by_object["items"]] == ["aud_b"]

    paged = client.get("/api/v1/audit-logs", params={"page_size": 25, "offset": 0}).json()
    assert paged["total"] == 2
    assert paged["next_offset"] is None
    # 票 129：分类由 entity_type 聚合，列表返回 category，筛选走 category 参数。
    assert {row["id"]: row["category"] for row in paged["items"]} == {
        "aud_a": "key",
        "aud_b": "user",
    }
    by_category = client.get("/api/v1/audit-logs", params={"category": "key"}).json()
    assert [row["id"] for row in by_category["items"]] == ["aud_a"]
    empty = client.get("/api/v1/audit-logs", params={"category": "config"}).json()
    assert empty["items"] == [] and empty["total"] == 0
    unknown = client.get("/api/v1/audit-logs", params={"category": "nope"})
    assert unknown.status_code == 422
    assert "不支持的分类" in unknown.text
    counts = client.get("/api/v1/audit-logs/filter-counts").json()
    assert [group["key"] for group in counts["groups"]] == ["category"]
    measured = counts["groups"][0]["counts"]
    assert measured["__all__"] == 2
    assert measured["key"] == 1 and measured["user"] == 1
    assert measured["config"] == 0  # 没命中也要出现，是量出来的 0
    by_actor_counts = client.get(
        "/api/v1/audit-logs/filter-counts", params={"actor": "ALICE"}
    ).json()["groups"][0]["counts"]
    assert by_actor_counts["__all__"] == 1 and by_actor_counts["key"] == 1


def test_remaining_config_lists_share_the_envelope(client, engine_and_sessionmaker):
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    for path in (
        "/api/v1/upstream-models",
        "/api/v1/public-models",
        "/api/v1/model-targets",
        "/api/v1/availability-rules",
        "/api/v1/api-keys",
        "/api/v1/users",
        "/api/v1/my/models",
        "/api/v1/config/revisions",
    ):
        response = client.get(path)
        assert response.status_code == 200, (path, response.text)
        body = response.json()
        assert set(body) == {"items", "total", "total_capped", "next_offset"}, path
        assert isinstance(body["items"], list), path
        assert isinstance(body["total"], int), path
        assert isinstance(body["total_capped"], bool), path


def test_log_list_envelope_adds_the_status_counts(client, engine_and_sessionmaker):
    """Ticket 147: the log page adds filter_counts to the shared envelope; nothing else moves.

    The counts ride on the page so the console stops asking a second endpoint for
    the same base total on every filter change.
    """
    engine, factory = engine_and_sessionmaker
    seed_channel(engine, factory)
    body = client.get("/api/v1/logs").json()
    assert set(body) == {"items", "total", "total_capped", "next_offset", "filter_counts"}
    assert [group["key"] for group in body["filter_counts"]["groups"]] == ["status"]
    counts = body["filter_counts"]["groups"][0]["counts"]
    assert counts["__all__"] == body["total"]
