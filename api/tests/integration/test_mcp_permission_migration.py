"""Ticket 01 migration 0018: existing custom roles gain mcp:use once and keep their grants."""

from __future__ import annotations

import json

from alembic import command
from alembic.config import Config
from sqlalchemy import text
from tests import dialect

from l04_repo.base import ALEMBIC_INI, current_revision, head_revision

_INSERT_ROLE = text(
    "INSERT INTO admin_roles ("
    "id, key, name, description, builtin, all_permissions, permissions_json, "
    "version, created_at_ms, updated_at_ms"
    ") VALUES ("
    ":id, :key, :name, '', :builtin, 0, :permissions_json, 1, 0, 0"
    ")"
)


def _alembic_config(engine) -> Config:
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    config.attributes["sqlalchemy_url"] = engine.url.render_as_string(hide_password=False)
    return config


def _roles(engine) -> dict[str, list[str]]:
    with engine.connect() as connection:
        rows = connection.execute(
            text("SELECT key, permissions_json FROM admin_roles ORDER BY key")
        ).all()
    return {row.key: json.loads(row.permissions_json) for row in rows}


def _insert_role(connection, *, role_id: str, key: str, name: str, builtin: bool, permissions):
    connection.execute(
        _INSERT_ROLE,
        {
            "id": role_id,
            "key": key,
            "name": name,
            "builtin": builtin,
            "permissions_json": json.dumps(sorted(permissions)),
        },
    )


def test_0018_grants_existing_custom_roles_mcp_use_once_and_preserves_other_grants():
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0017")
        with engine.begin() as connection:
            _insert_role(
                connection,
                role_id="rol_custom",
                key="custom_finance",
                name="财务只读",
                builtin=False,
                permissions=["billing:cost", "reports:read"],
            )
            _insert_role(
                connection,
                role_id="rol_empty",
                key="custom_empty",
                name="空白自定义角色",
                builtin=False,
                permissions=[],
            )
            _insert_role(
                connection,
                role_id="rol_customer",
                key="customer",
                name="客户旧行",
                builtin=True,
                permissions=["public_models:read"],
            )

        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        migrated = _roles(engine)
        assert migrated["custom_finance"] == ["billing:cost", "mcp:use", "reports:read"]
        assert migrated["custom_empty"] == ["mcp:use"]
        # 内置角色的默认集合由代码定义与启动同步负责，数据迁移不改内置行。
        assert migrated["customer"] == ["public_models:read"]

        # 同一数据迁移再次执行（把版本标回 0017 再升级）不得重复追加 mcp:use。
        command.stamp(config, "0017")
        command.upgrade(config, "head")
        assert _roles(engine) == migrated
        assert migrated["custom_finance"].count("mcp:use") == 1
        assert migrated["custom_empty"].count("mcp:use") == 1

        command.downgrade(config, "0017")
        downgraded = _roles(engine)
        assert downgraded["custom_finance"] == ["billing:cost", "reports:read"]
        assert downgraded["custom_empty"] == []
        command.upgrade(config, "head")
        assert _roles(engine) == migrated
