"""Ticket 03 migration 0020: independent MCP service/draft-version tables."""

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


def test_0020_adds_and_drops_independent_mcp_service_tables_without_touching_settings_or_roles():
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0019")
        tables_before = set(inspect(engine).get_table_names())
        assert "mcp_services" not in tables_before
        assert "mcp_service_versions" not in tables_before
        assert {"settings", "admin_roles", "audit_logs", "config_revisions"} <= tables_before
        with engine.connect() as connection:
            settings_columns_before = {
                col["name"] for col in inspect(connection).get_columns("settings")
            }
            role_count_before = connection.exec_driver_sql(
                "SELECT count(*) FROM admin_roles"
            ).scalar_one()

        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        inspector = inspect(engine)
        tables_after = set(inspector.get_table_names())
        assert {"mcp_services", "mcp_service_versions"} <= tables_after
        service_columns = {col["name"] for col in inspector.get_columns("mcp_services")}
        assert {
            "id",
            "name",
            "description",
            "source_id",
            "source_version",
            "params_json",
            "desired_state",
            "version",
            "created_by",
            "updated_by",
            "created_at_ms",
            "updated_at_ms",
        } <= service_columns
        assert not ({"cmd", "args", "env", "secret", "secret_values"} & service_columns)
        version_columns = {col["name"] for col in inspector.get_columns("mcp_service_versions")}
        assert {
            "id",
            "service_id",
            "version",
            "name",
            "description",
            "source_id",
            "source_version",
            "params_json",
            "desired_state",
            "changed_by",
            "created_at_ms",
        } <= version_columns
        assert not ({"cmd", "args", "env", "secret", "secret_values"} & version_columns)
        uniques = {
            tuple(item["column_names"]) for item in inspector.get_unique_constraints("mcp_services")
        }
        assert ("name",) in uniques
        version_uniques = {
            tuple(item["column_names"])
            for item in inspector.get_unique_constraints("mcp_service_versions")
        }
        assert ("service_id", "version") in version_uniques
        foreign_keys = inspector.get_foreign_keys("mcp_service_versions")
        assert any(
            fk["constrained_columns"] == ["service_id"] and fk["referred_table"] == "mcp_services"
            for fk in foreign_keys
        )
        with engine.connect() as connection:
            settings_columns_after = {
                col["name"] for col in inspect(connection).get_columns("settings")
            }
            role_count_after = connection.exec_driver_sql(
                "SELECT count(*) FROM admin_roles"
            ).scalar_one()
            assert connection.exec_driver_sql("SELECT count(*) FROM mcp_services").scalar_one() == 0
            assert (
                connection.exec_driver_sql("SELECT count(*) FROM mcp_service_versions").scalar_one()
                == 0
            )
        assert settings_columns_after == settings_columns_before
        assert role_count_after == role_count_before

        command.downgrade(config, "0019")
        downgraded = set(inspect(engine).get_table_names())
        assert "mcp_services" not in downgraded
        assert "mcp_service_versions" not in downgraded
        assert {"settings", "admin_roles"} <= downgraded
        command.upgrade(config, "head")
        assert {"mcp_services", "mcp_service_versions"} <= set(inspect(engine).get_table_names())
