"""Ticket 02 migration 0019: legacy raw MCP rows become inert, non-displayable tombstones.

Starts at 0018 (ticket 01 head), seeds synthetic legacy command/env/remote
values directly in the settings row, then upgrades through Alembic to head and
drives the real HTTP app against that upgraded database.
"""

from __future__ import annotations

import json

from alembic import command
from alembic.config import Config
from sqlalchemy import text
from tests import dialect
from tests.conftest import _app_client, make_admin, new_session_token

from l04_repo.base import ALEMBIC_INI, current_revision, head_revision, make_sessionmaker
from l04_repo.orm import SettingsORM
from l04_repo.repository import ensure_settings_row
from l06_api.deps import SESSION_COOKIE

CMD_MARKER = "/opt/legacy-mcp-cmd-8f31 --danger"
ENV_VALUE = "mcp-env-secret-4b2c"
REMOTE_HOST = "https://legacy-mcp-remote.invalid/sse"
MARKERS = (CMD_MARKER, ENV_VALUE, REMOTE_HOST, "legacy-stdio-marker", "LEGACY_ENV_KEY")

LEGACY_MCP = {
    "servers": [
        {
            "name": "legacy-stdio-marker",
            "transport": "stdio",
            "cmd": CMD_MARKER,
            "args": ["--legacy-arg-marker"],
            "env": {"LEGACY_ENV_KEY": ENV_VALUE},
        },
        {
            "name": "legacy-remote-marker",
            "transport": "sse",
            "host": REMOTE_HOST,
        },
    ],
    "port": 6555,
}


def _alembic_config(engine) -> Config:
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    config.attributes["sqlalchemy_url"] = engine.url.render_as_string(hide_password=False)
    return config


def _raw_mcp(engine) -> str:
    with engine.connect() as connection:
        value = connection.execute(text("SELECT mcp_json FROM settings WHERE id = 1")).scalar_one()
    return str(value)


def test_0019_scrubs_legacy_mcp_to_an_inert_tombstone_and_keeps_policy_documents(
    engine_and_sessionmaker,
):
    _ = engine_and_sessionmaker  # only for hermetic environment settings
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0018")
        factory = make_sessionmaker(engine)
        with factory() as session:
            row = ensure_settings_row(session)
            row.policy_json = json.dumps({"timeout": {"request_timeout": "9s"}})
            row.guardrail_json = json.dumps(
                {"streaming": "Disabled", "request": [], "response": []}
            )
            row.mcp_json = json.dumps(LEGACY_MCP, ensure_ascii=False)
            row.mcp_version = 4
            session.commit()

        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        tombstone_raw = _raw_mcp(engine)
        for marker in MARKERS:
            assert marker not in tombstone_raw, marker
        tombstone = json.loads(tombstone_raw)
        assert tombstone["retired"] is True
        assert tombstone["legacy_present"] is True
        assert tombstone["servers"] == []
        assert tombstone["port"] is None

        # Re-running the data migration is idempotent and keeps the tombstone flag.
        command.stamp(config, "0018")
        command.upgrade(config, "head")
        assert _raw_mcp(engine) == tombstone_raw

        # Downgrade cannot resurrect scrubbed values; it only resets the column to an empty doc.
        command.downgrade(config, "0018")
        downgraded = _raw_mcp(engine)
        for marker in MARKERS:
            assert marker not in downgraded
        parsed_down = json.loads(downgraded)
        assert parsed_down.get("servers") == []
        assert parsed_down.get("port") is None
        command.upgrade(config, "head")

        admin_id = make_admin(factory, username="migration-admin")
        client = _app_client(factory)
        try:
            client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
            for path in ("/api/v1/policies", "/api/v1/guardrails", "/api/v1/settings"):
                response = client.get(path)
                assert response.status_code == 200, (path, response.text)
                for marker in MARKERS:
                    assert marker not in response.text, (path, marker)
                assert '"mcp"' not in response.text, path
            assert client.get("/api/v1/policies").json()["config"]["timeout"][
                "request_timeout"
            ] == "9s"
            for method, path, kwargs in (
                ("GET", "/api/v1/mcp-servers", {}),
                ("PUT", "/api/v1/mcp-servers", {"json": LEGACY_MCP}),
                ("POST", "/api/v1/mcp-servers/validate", {"json": LEGACY_MCP}),
            ):
                response = client.request(method, path, **kwargs)
                assert response.status_code == 410, (path, response.status_code, response.text)
                assert response.json()["code"] == "ENDPOINT_RETIRED"
                for marker in MARKERS:
                    assert marker not in response.text, marker
            with factory() as session:
                row = session.get(SettingsORM, 1)
                assert row is not None
                assert json.loads(row.mcp_json)["retired"] is True
                assert json.loads(row.policy_json)["timeout"]["request_timeout"] == "9s"
                assert int(row.mcp_version) == 4, "旧版本号仅保留为不可展示的历史行"
        finally:
            client.close()
