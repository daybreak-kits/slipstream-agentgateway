"""Ticket 05 migration 0022: lifecycle columns on mcp_services without touching secrets/roles."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import inspect
from tests import dialect

from l04_repo.base import ALEMBIC_INI, current_revision, head_revision


def _alembic_config(engine) -> Config:
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    config.attributes["sqlalchemy_url"] = engine.url.render_as_string(hide_password=False)
    return config


def test_0022_adds_lifecycle_columns_with_safe_defaults_and_downgrades_cleanly():
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0021")
        inspector = inspect(engine)
        columns_before = {col["name"] for col in inspector.get_columns("mcp_services")}
        assert "cleanup_state" not in columns_before
        assert "runtime_instance_ref" not in columns_before
        assert not (
            {
                "binding_revision",
                "lifecycle_token",
                "lifecycle_started_at_ms",
                "runtime_generation",
            }
            & columns_before
        )
        with engine.begin() as connection:
            connection.exec_driver_sql(
                "INSERT INTO mcp_services (id, name, description, source_id, source_version, "
                "params_json, desired_state, version, created_by, updated_by, created_at_ms, "
                "updated_at_ms) VALUES ('mcp_legacy', '旧草稿', '', 'official-docs', '1.2.0', "
                "'{}', 'disabled', 1, 'admin', 'admin', 1, 1)"
            )
            role_count_before = connection.exec_driver_sql(
                "SELECT count(*) FROM admin_roles"
            ).scalar_one()
            binding_columns_before = {
                col["name"] for col in inspect(connection).get_columns("mcp_secret_bindings")
            }

        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        inspector = inspect(engine)
        service_columns = {col["name"] for col in inspector.get_columns("mcp_services")}
        lifecycle_columns = {
            "cleanup_state",
            "runtime_instance_ref",
            "binding_revision",
            "lifecycle_token",
            "lifecycle_started_at_ms",
            "runtime_generation",
        }
        assert lifecycle_columns <= service_columns
        # No secret/command/plaintext/environment columns may arrive with lifecycle state.
        assert not (
            {"secret", "secret_values", "plaintext", "ciphertext", "cmd", "args", "env", "mask"}
            & service_columns
        )
        with engine.connect() as connection:
            legacy = connection.exec_driver_sql(
                "SELECT cleanup_state, runtime_instance_ref, binding_revision, lifecycle_token, "
                "lifecycle_started_at_ms, runtime_generation FROM mcp_services "
                "WHERE id = 'mcp_legacy'"
            ).one()
            assert tuple(legacy) == ("none", "", 0, "", 0, "")
            assert (
                connection.exec_driver_sql("SELECT count(*) FROM admin_roles").scalar_one()
                == role_count_before
            )
            binding_columns_after = {
                col["name"] for col in inspect(connection).get_columns("mcp_secret_bindings")
            }
            version_columns_after = {
                col["name"] for col in inspect(connection).get_columns("mcp_service_versions")
            }
        assert binding_columns_after == binding_columns_before
        assert not (lifecycle_columns & version_columns_after)

        command.downgrade(config, "0021")
        downgraded = {col["name"] for col in inspect(engine).get_columns("mcp_services")}
        assert not (lifecycle_columns & downgraded)
        assert {"id", "name", "desired_state", "version"} <= downgraded
        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        assert lifecycle_columns <= {
            col["name"] for col in inspect(engine).get_columns("mcp_services")
        }
