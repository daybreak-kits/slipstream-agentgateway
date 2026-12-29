"""Non-executing draft edits stay possible while the controlled runtime cannot verify sources."""

from __future__ import annotations

import dataclasses

from sqlalchemy import func, select

from l02_domain.mcp import (
    McpParamKind,
    McpParamSpec,
    McpRuntimeState,
)
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime, default_fake_sources
from l04_repo.orm import AuditLogORM, McpServiceORM, McpServiceVersionORM
from l06_api.mcp_runtime_factory import get_mcp_runtime

UNAVAILABLE_STATE = McpRuntimeState(
    capability_enabled=False,
    available=False,
    runtime_id="unavailable",
    simulated=False,
    reason="受控运行时暂不可用，无法读取批准来源目录。",
    observed_at_ms=1,
)


def _use_runtime(client, runtime) -> None:
    client.app.dependency_overrides[get_mcp_runtime] = lambda: runtime


def _doc_source():
    return next(source for source in default_fake_sources() if source.source_id == "official-docs")


def _create(client, *, name: str = "离线可编辑草稿") -> dict:
    created = client.post(
        "/api/v1/mcp/admin/services",
        json={
            "name": name,
            "description": "原说明",
            "source_id": "official-docs",
            "source_version": "1.2.0",
            "params": {"collection": "handbook"},
        },
    )
    assert created.status_code == 201, created.text
    return created.json()


def _full_edit_body(draft: dict, **overrides) -> dict:
    body = {
        "version": draft["version"],
        "name": draft["name"],
        "description": draft["description"],
        "source_id": draft["source_id"],
        "source_version": draft["source_version"],
        # The admin UI submits its whole form, including defaults normalized by the server.
        "params": dict(draft["params"]),
    }
    body.update(overrides)
    return body


def _counts(factory) -> tuple[int, int, int]:
    with factory() as session:
        return (
            int(session.scalar(select(func.count()).select_from(McpServiceORM)) or 0),
            int(session.scalar(select(func.count()).select_from(McpServiceVersionORM)) or 0),
            int(session.scalar(select(func.count()).select_from(AuditLogORM)) or 0),
        )


def _forbid_lifecycle_calls(runtime: FakeMcpRuntime, calls: list[str]):
    def forbidden(name):
        def inner(*args, **kwargs):
            calls.append(name)
            raise AssertionError(f"draft save must not call {name}")

        return inner

    runtime.ensure_instance = forbidden("ensure_instance")
    runtime.recycle_instance = forbidden("recycle_instance")


def test_catalog_unavailable_still_saves_name_and_description_without_partial_or_runtime_writes(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    calls: list[str] = []
    _forbid_lifecycle_calls(runtime, calls)
    _use_runtime(client, runtime)
    draft = _create(client)
    before_counts = _counts(factory)

    runtime.set_state(UNAVAILABLE_STATE)
    runtime.set_catalog_behavior("raise")
    saved = client.patch(
        f"/api/v1/mcp/admin/services/{draft['id']}",
        json=_full_edit_body(draft, name="断线时改名", description="断线时更新说明"),
    )
    assert saved.status_code == 200, saved.text
    payload = saved.json()
    assert payload["name"] == "断线时改名"
    assert payload["description"] == "断线时更新说明"
    assert payload["version"] == draft["version"] + 1
    assert payload["params"] == draft["params"]
    assert payload["desired_state"] == "disabled"
    assert payload["usable"] is False
    assert payload["effective_state"] == "disabled"
    assert payload["source_state"] == "unavailable"
    assert payload["source_state_reason"]
    assert calls == []
    assert _counts(factory) == (before_counts[0], before_counts[1] + 1, before_counts[2] + 1)

    # A name/description change mixed with modified unverified params is rejected atomically.
    current = client.get(f"/api/v1/mcp/admin/services/{draft['id']}").json()
    after_save_counts = _counts(factory)
    changed_params = client.patch(
        f"/api/v1/mcp/admin/services/{draft['id']}",
        json=_full_edit_body(
            current,
            name="不能部分写入的名字",
            params={**current["params"], "collection": "not-approved-offline"},
        ),
    )
    assert changed_params.status_code == 422, changed_params.text
    assert "params" in changed_params.json()["details"]["field_errors"]
    changed_source = client.patch(
        f"/api/v1/mcp/admin/services/{draft['id']}",
        json=_full_edit_body(current, name="不能部分写入的名字", source_version="9.9.9"),
    )
    assert changed_source.status_code == 422, changed_source.text
    errors = changed_source.json()["details"]["field_errors"]
    assert "source_id" in errors or "source_version" in errors
    unchanged = client.get(f"/api/v1/mcp/admin/services/{draft['id']}").json()
    assert unchanged["name"] == "断线时改名"
    assert unchanged["version"] == current["version"]
    assert unchanged["params"] == draft["params"]
    assert _counts(factory) == after_save_counts
    assert calls == []


def test_revoked_source_allows_metadata_only_edit_but_fresh_enable_and_consumption_stay_closed(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    runtime = FakeMcpRuntime()
    calls: list[str] = []
    _use_runtime(client, runtime)
    draft = _create(client, name="撤销来源草稿")
    original_sources = default_fake_sources()
    partner_only = tuple(
        source for source in original_sources if source.source_id != "official-docs"
    )
    runtime.set_sources(partner_only)
    _forbid_lifecycle_calls(runtime, calls)

    saved = client.patch(
        f"/api/v1/mcp/admin/services/{draft['id']}",
        json=_full_edit_body(draft, name="撤销后仍保存说明", description="等待来源恢复"),
    )
    assert saved.status_code == 200, saved.text
    payload = saved.json()
    assert payload["name"] == "撤销后仍保存说明"
    assert payload["params"] == draft["params"]
    assert payload["source_state"] == "unapproved"
    assert payload["desired_state"] == "disabled"
    assert payload["usable"] is False
    assert calls == []

    enabled = client.post(
        f"/api/v1/mcp/admin/services/{draft['id']}/enable",
        json={"version": payload["version"]},
    )
    assert enabled.status_code == 409, enabled.text
    assert enabled.json()["details"]["reason"] == "source_unapproved"
    assert calls == []
    assert client.get("/api/v1/mcp/catalog").json()["total"] == 0
    persisted = client.get(f"/api/v1/mcp/admin/services/{draft['id']}").json()
    assert persisted["desired_state"] == "disabled"
    assert persisted["usable"] is False
    assert persisted["source_state"] == "unapproved"


def test_runtime_recovery_revalidates_changed_template_before_enabling(client):
    runtime = FakeMcpRuntime()
    _use_runtime(client, runtime)
    draft = _create(client, name="模板变化草稿")
    runtime.set_state(UNAVAILABLE_STATE)
    saved = client.patch(
        f"/api/v1/mcp/admin/services/{draft['id']}",
        json=_full_edit_body(draft, description="运行时维护期间修改说明"),
    )
    assert saved.status_code == 200, saved.text

    base = _doc_source()
    changed = dataclasses.replace(
        base,
        param_schema=base.param_schema
        + (
            McpParamSpec(
                key="tenant_code",
                label="租户编码",
                kind=McpParamKind.STRING,
                required=True,
                min_length=2,
                max_length=32,
            ),
        ),
    )
    runtime.set_state(
        McpRuntimeState(
            capability_enabled=True,
            available=True,
            runtime_id="fake-mcp-runtime",
            simulated=True,
            reason="已恢复",
            observed_at_ms=1,
        )
    )
    runtime.set_sources((changed,))
    enabled = client.post(
        f"/api/v1/mcp/admin/services/{draft['id']}/enable",
        json={"version": saved.json()["version"]},
    )
    assert enabled.status_code == 409, enabled.text
    details = enabled.json()["details"]
    assert details["reason"] == "params_incomplete"
    assert "params.tenant_code" in details["field_errors"]
    current = client.get(f"/api/v1/mcp/admin/services/{draft['id']}").json()
    assert current["desired_state"] == "disabled"
    assert current["usable"] is False
    assert current["version"] == saved.json()["version"]
    assert client.get("/api/v1/mcp/catalog").json()["total"] == 0


def test_new_draft_registration_still_requires_a_currently_approved_source(client):
    runtime = FakeMcpRuntime(state=UNAVAILABLE_STATE)
    _use_runtime(client, runtime)
    rejected = client.post(
        "/api/v1/mcp/admin/services",
        json={
            "name": "断线时新登记",
            "description": "不能伪造批准来源",
            "source_id": "official-docs",
            "source_version": "1.2.0",
            "params": {"collection": "handbook"},
        },
    )
    assert rejected.status_code == 422, rejected.text
    assert "source_id" in rejected.json()["details"]["field_errors"]


def test_shared_field_validation_matches_between_create_and_edit(client):
    """The create and edit entry points reject the same invalid fields identically."""
    runtime = FakeMcpRuntime()
    _use_runtime(client, runtime)
    baseline = _create(client)
    valid = {
        "name": "校验一致性",
        "description": "说明",
        "source_id": "official-docs",
        "source_version": "1.2.0",
        "params": {"collection": "handbook"},
    }
    cases = {
        "blank-name": ({"name": "   "}, "name"),
        "unknown-source": ({"source_id": "not-approved"}, "source_id"),
        "old-version": ({"source_version": "0.1.0"}, "source_version"),
        "params-not-object": ({"params": ["not", "an", "object"]}, "params"),
        "unknown-param": ({"params": {"collection": "handbook", "extra": "x"}}, "params.extra"),
        "bad-int": (
            {"params": {"collection": "handbook", "max_results": "five"}},
            "params.max_results",
        ),
        "missing-required": ({"params": {}}, "params.collection"),
    }
    for label, (change, expected_key) in cases.items():
        body = {**valid, **change}
        create_body = {
            **body,
            "name": body["name"] if label == "blank-name" else "创建校验-" + label,
        }
        created = client.post("/api/v1/mcp/admin/services", json=create_body)
        assert created.status_code == 422, (label, created.text)
        created_errors = created.json()["details"]["field_errors"]
        patched = client.patch(
            f"/api/v1/mcp/admin/services/{baseline['id']}",
            json={"version": baseline["version"], **change},
        )
        assert patched.status_code == 422, (label, patched.text)
        patched_errors = patched.json()["details"]["field_errors"]
        assert expected_key in created_errors, (label, created_errors)
        assert created_errors == patched_errors, label
        # A rejected edit leaves the baseline untouched for the next case.
        assert (
            client.get(f"/api/v1/mcp/admin/services/{baseline['id']}").json()["version"]
            == baseline["version"]
        )
