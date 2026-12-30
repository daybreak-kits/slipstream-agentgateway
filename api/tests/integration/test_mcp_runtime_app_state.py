"""Explicit fake runtime keeps per-app state across real HTTP requests and apps."""

from __future__ import annotations

from uuid import uuid4

from fastapi.testclient import TestClient
from tests.conftest import make_admin, new_session_token

from l01_core.settings import reset_settings_cache
from l04_repo.base import init_db, make_engine, make_sessionmaker
from l06_api.app import create_app
from l06_api.deps import SESSION_COOKIE


def _fake_client(tmp_path, monkeypatch):
    monkeypatch.setenv("SLIPSTREAM_MCP_RUNTIME_ADAPTER", "fake")
    reset_settings_cache()
    db_file = tmp_path / f"mcp-runtime-{uuid4().hex[:8]}.sqlite3"
    engine = make_engine("sqlite:///" + db_file.as_posix())
    init_db(engine)
    factory = make_sessionmaker(engine)
    app = create_app(session_factory=factory, init_tables=False)
    client = TestClient(app, raise_server_exceptions=True)
    admin_id = make_admin(factory, username="mcp-app-admin", role="admin")
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
    return app, client, engine


def test_explicit_fake_runtime_is_app_scoped_and_lifecycle_survives_independent_requests(
    tmp_path, monkeypatch
):
    app, client, engine = _fake_client(tmp_path, monkeypatch)
    other_app, other_client, other_engine = _fake_client(tmp_path, monkeypatch)
    try:
        assert app.state.mcp_runtime is not other_app.state.mcp_runtime
        created = client.post(
            "/api/v1/mcp/admin/services",
            json={
                "name": "假运行时结果留存",
                "description": "真实 FastAPI + 临时 SQLite，无依赖覆盖",
                "source_id": "official-docs",
                "source_version": "1.2.0",
                "params": {"collection": "handbook"},
            },
        )
        assert created.status_code == 201, created.text
        service_id = created.json()["id"]
        assert created.json()["desired_state"] == "disabled"

        secret = client.put(
            f"/api/v1/mcp/admin/services/{service_id}/secret-bindings",
            json={
                "version": 1,
                "changes": [
                    {
                        "slot_key": "access_token",
                        "action": "set",
                        "value": "tok_APP_SCOPE_FAKE_RUNTIME_0123456789",
                    }
                ],
            },
        )
        assert secret.status_code == 200, secret.text
        assert secret.json()["version"] == 1

        enabled = client.post(
            f"/api/v1/mcp/admin/services/{service_id}/enable", json={"version": 1}
        )
        assert enabled.status_code == 200, enabled.text
        assert enabled.json()["effective_state"] == "enabled_ready"
        assert enabled.json()["usable"] is True

        observed = client.get(f"/api/v1/mcp/admin/services/{service_id}")
        assert observed.status_code == 200, observed.text
        assert observed.json()["effective_state"] == "enabled_ready"
        assert observed.json()["usable"] is True
        assert observed.json()["observation"]["ready"] is True
        assert observed.json()["observation"]["tools"]

        catalog = client.get("/api/v1/mcp/catalog")
        assert catalog.status_code == 200, catalog.text
        assert catalog.json()["total"] == 1
        names = [tool["name"] for tool in catalog.json()["items"][0]["tools"]]
        assert "search_docs" in names

        # Another app has its own fake runtime and database; nothing leaks across apps.
        other_observation = other_client.get(f"/api/v1/mcp/admin/services/{service_id}")
        assert other_observation.status_code == 404, other_observation.text
        assert other_client.get("/api/v1/mcp/catalog").json()["total"] == 0

        disabled = client.post(
            f"/api/v1/mcp/admin/services/{service_id}/disable", json={"version": 2}
        )
        assert disabled.status_code == 200, disabled.text
        assert disabled.json()["desired_state"] == "disabled"
        assert disabled.json()["cleanup_state"] == "none"
        assert disabled.json()["usable"] is False
        assert client.get("/api/v1/mcp/catalog").json()["total"] == 0

        deleted = client.request(
            "DELETE",
            f"/api/v1/mcp/admin/services/{service_id}",
            json={"version": disabled.json()["version"]},
        )
        assert deleted.status_code == 200, deleted.text
        assert deleted.json()["deleted"] is True
        assert client.get(f"/api/v1/mcp/admin/services/{service_id}").status_code == 404
    finally:
        client.close()
        other_client.close()
        engine.dispose()
        other_engine.dispose()
        monkeypatch.delenv("SLIPSTREAM_MCP_RUNTIME_ADAPTER", raising=False)
        reset_settings_cache()
