"""Delete intent revokes restricted audience lists at pending_delete, not at purge."""

from __future__ import annotations

from sqlalchemy import func, select
from tests.conftest import make_admin

from l03_adapters.fake_mcp_runtime import FakeMcpRuntime
from l04_repo.orm import (
    McpAudienceRoleORM,
    McpAudienceUserORM,
    McpServiceORM,
    McpServiceVersionORM,
)
from l06_api.mcp_runtime_factory import get_mcp_runtime


def _use_runtime(client, runtime) -> None:
    client.app.dependency_overrides[get_mcp_runtime] = lambda: runtime


def _audience_counts(factory, service_id: str) -> tuple[int, int]:
    with factory() as session:
        roles = int(
            session.scalar(
                select(func.count())
                .select_from(McpAudienceRoleORM)
                .where(McpAudienceRoleORM.service_id == service_id)
            )
            or 0
        )
        users = int(
            session.scalar(
                select(func.count())
                .select_from(McpAudienceUserORM)
                .where(McpAudienceUserORM.service_id == service_id)
            )
            or 0
        )
    return roles, users


def test_pending_delete_revokes_audience_lists_in_first_transaction_and_retry_purges(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    target_user = make_admin(factory, username="pending-delete-target", role="customer")
    runtime = FakeMcpRuntime()
    _use_runtime(client, runtime)
    created = client.post(
        "/api/v1/mcp/admin/services",
        json={
            "name": "回收未确认的受限服务",
            "description": "删除意图即撤销受众",
            "source_id": "official-docs",
            "source_version": "1.2.0",
            "params": {"collection": "handbook"},
        },
    )
    assert created.status_code == 201, created.text
    service_id = created.json()["id"]
    restricted = client.put(
        f"/api/v1/mcp/admin/services/{service_id}/audience",
        json={
            "version": 1,
            "mode": "restricted",
            "role_keys": ["reseller"],
            "user_ids": [target_user],
        },
    )
    assert restricted.status_code == 200, restricted.text
    assert restricted.json()["version"] == 2
    assert restricted.json()["audience_roles"] == ["reseller"]
    assert restricted.json()["audience_users"] == [target_user]
    assert _audience_counts(factory, service_id) == (1, 1)

    # Runtime cannot confirm recycling: the service stays pending_delete and is non-consumable.
    runtime.set_recycle_behavior("raise")
    pending = client.request(
        "DELETE",
        f"/api/v1/mcp/admin/services/{service_id}",
        json={"version": 2},
    )
    assert pending.status_code == 200, pending.text
    body = pending.json()
    assert body["deleted"] is False
    service = body["service"]
    assert service["cleanup_state"] == "pending_delete"
    assert service["effective_state"] == "pending_delete"
    assert service["usable"] is False
    assert service["version"] == 3
    assert service["audience_mode"] == "restricted"
    assert service["audience_roles"] == []
    assert service["audience_users"] == []
    diagnostics = service["audience_diagnostics"]
    assert diagnostics == {
        "unknown_roles": [],
        "roles_without_use_permission": [],
        "missing_users": [],
        "inactive_users": [],
        "users_without_use_permission": [],
    }
    assert "reseller" not in str(service.get("audience_roles"))
    assert _audience_counts(factory, service_id) == (0, 0)
    with factory() as session:
        row = session.get(McpServiceORM, service_id)
        assert row is not None and row.cleanup_state == "pending_delete"
        snapshot = session.scalars(
            select(McpServiceVersionORM)
            .where(McpServiceVersionORM.service_id == service_id)
            .order_by(McpServiceVersionORM.version.desc())
        ).first()
        assert snapshot is not None
        assert snapshot.version == 3
        assert snapshot.audience_mode == "restricted"
    assert client.get(f"/api/v1/mcp/admin/services/{service_id}").json()["audience_roles"] == []
    assert client.get(f"/api/v1/mcp/admin/services/{service_id}").json()["audience_users"] == []
    assert client.get("/api/v1/mcp/catalog").json()["total"] == 0

    runtime.set_recycle_behavior("reclaimed")
    completed = client.request(
        "DELETE",
        f"/api/v1/mcp/admin/services/{service_id}",
        json={"version": 3},
    )
    assert completed.status_code == 200, completed.text
    assert completed.json()["deleted"] is True
    assert completed.json()["cleanup_complete"] is True
    assert client.get(f"/api/v1/mcp/admin/services/{service_id}").status_code == 404
    assert _audience_counts(factory, service_id) == (0, 0)
