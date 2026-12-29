"""Ticket 04 migration 0021: independent encrypted MCP secret bindings."""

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


def test_0021_adds_encrypted_binding_table_without_touching_existing_tables_or_roles():
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0020")
        tables_before = set(inspect(engine).get_table_names())
        assert "mcp_secret_bindings" not in tables_before
        assert {"mcp_services", "mcp_service_versions", "settings", "admin_roles"} <= tables_before
        with engine.connect() as connection:
            settings_columns_before = {
                col["name"] for col in inspect(connection).get_columns("settings")
            }
            service_columns_before = {
                col["name"] for col in inspect(connection).get_columns("mcp_services")
            }
            role_count_before = connection.exec_driver_sql(
                "SELECT count(*) FROM admin_roles"
            ).scalar_one()

        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        inspector = inspect(engine)
        assert "mcp_secret_bindings" in set(inspector.get_table_names())
        columns = {col["name"] for col in inspector.get_columns("mcp_secret_bindings")}
        assert {
            "id",
            "service_id",
            "service_version",
            "slot_key",
            "source_id",
            "source_version",
            "ciphertext",
            "crypto_version",
            "version",
            "version_id",
            "revoked_at_ms",
            "created_by",
            "updated_by",
            "created_at_ms",
            "updated_at_ms",
        } <= columns
        # The independent encrypted table must never carry a plaintext or reversible mask column.
        forbidden = {
            "value",
            "plaintext",
            "secret",
            "secret_value",
            "secret_values",
            "mask",
            "masked",
            "last4",
            "prefix",
            "suffix",
            "hint",
            "cmd",
            "args",
            "env",
        }
        assert not (forbidden & columns)
        uniques = {
            tuple(item["column_names"])
            for item in inspector.get_unique_constraints("mcp_secret_bindings")
        }
        assert ("service_id", "service_version", "slot_key") in uniques
        foreign_keys = inspector.get_foreign_keys("mcp_secret_bindings")
        assert any(
            fk["constrained_columns"] == ["service_id", "service_version"]
            and fk["referred_table"] == "mcp_service_versions"
            and fk["referred_columns"] == ["service_id", "version"]
            and (fk.get("options") or {}).get("ondelete") == "CASCADE"
            for fk in foreign_keys
        ), foreign_keys
        indexes = {item["name"] for item in inspector.get_indexes("mcp_secret_bindings")}
        assert "ix_mcp_secret_bindings_service_id" in indexes
        with engine.connect() as connection:
            assert (
                connection.exec_driver_sql("SELECT count(*) FROM mcp_secret_bindings").scalar_one()
                == 0
            )
            assert connection.exec_driver_sql("SELECT count(*) FROM mcp_services").scalar_one() == 0
            assert (
                connection.exec_driver_sql("SELECT count(*) FROM mcp_service_versions").scalar_one()
                == 0
            )
            assert (
                role_count_before
                == connection.exec_driver_sql("SELECT count(*) FROM admin_roles").scalar_one()
            ), "migration must not grant or alter roles"
            settings_columns_after = {
                col["name"] for col in inspect(connection).get_columns("settings")
            }
            service_columns_after = {
                col["name"] for col in inspect(connection).get_columns("mcp_services")
            }
            version_columns = {
                col["name"] for col in inspect(connection).get_columns("mcp_service_versions")
            }
        assert settings_columns_after == settings_columns_before
        # Ticket 05 migration 0022 adds only non-sensitive lifecycle bookkeeping;
        # ticket 07 migration 0023 adds the audience mode and the separate runtime
        # configuration revision (never secret/plaintext/command columns).
        assert service_columns_after - service_columns_before <= {
            "cleanup_state",
            "runtime_instance_ref",
            "binding_revision",
            "lifecycle_token",
            "lifecycle_started_at_ms",
            "runtime_generation",
            "audience_mode",
            "runtime_config_revision",
        }
        assert service_columns_before <= service_columns_after
        assert not (forbidden & service_columns_after)
        assert not (forbidden & version_columns)
        assert not ({"ciphertext", "version_id", "revoked_at_ms"} & service_columns_after)

        command.downgrade(config, "0020")
        downgraded = set(inspect(engine).get_table_names())
        assert "mcp_secret_bindings" not in downgraded
        assert {"mcp_services", "mcp_service_versions", "settings", "admin_roles"} <= downgraded
        command.upgrade(config, "head")
        assert "mcp_secret_bindings" in set(inspect(engine).get_table_names())
