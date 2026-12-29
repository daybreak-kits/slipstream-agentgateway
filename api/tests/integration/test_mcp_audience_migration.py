"""Ticket 07 migration 0023: per-service audience mode, allowlist tables and runtime revision."""

from __future__ import annotations

import sqlalchemy as sa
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


CIPHERTEXT = "synthetic-ciphertext-ticket07-migration"
VERSION_ID = "synthetic-version-id-ticket07-migration"


def test_0023_adds_audience_and_runtime_revision_with_safe_defaults_and_downgrades_cleanly():
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0022")
        inspector = inspect(engine)
        service_columns_before = {col["name"] for col in inspector.get_columns("mcp_services")}
        version_columns_before = {
            col["name"] for col in inspector.get_columns("mcp_service_versions")
        }
        tables_before = set(inspector.get_table_names())
        assert "audience_mode" not in service_columns_before
        assert "runtime_config_revision" not in service_columns_before
        assert "audience_mode" not in version_columns_before
        assert "mcp_audience_roles" not in tables_before
        assert "mcp_audience_users" not in tables_before

        with engine.begin() as connection:
            connection.execute(
                sa.text(
                    "INSERT INTO admin_roles (id, key, name, description, builtin, "
                    "all_permissions, permissions_json, version, created_at_ms, updated_at_ms) "
                    "VALUES (:id, :key, :name, '', :builtin, :all_permissions, :perms, 1, 1, 1)"
                ),
                [
                    {
                        "id": "rol_admin",
                        "key": "admin",
                        "name": "管理用户",
                        "builtin": True,
                        "all_permissions": True,
                        "perms": "[]",
                    },
                    {
                        "id": "rol_customer",
                        "key": "customer",
                        "name": "客户",
                        "builtin": True,
                        "all_permissions": False,
                        "perms": '["mcp:use"]',
                    },
                    {
                        "id": "rol_support",
                        "key": "custom_support",
                        "name": "支持值班",
                        "builtin": False,
                        "all_permissions": False,
                        "perms": '["mcp:use"]',
                    },
                ],
            )
            connection.execute(
                sa.text(
                    "INSERT INTO users (id, name, username, password_hash, balance_micro, role, "
                    "status, preferences_json, version, created_at_ms, updated_at_ms) "
                    "VALUES ('user_legacy', '旧账号', 'legacy', 'not-a-real-hash', 0, "
                    "'custom_support', 'active', '{}', 1, 1, 1)"
                )
            )
            connection.execute(
                sa.text(
                    "INSERT INTO mcp_services (id, name, description, source_id, source_version, "
                    "params_json, desired_state, cleanup_state, runtime_instance_ref, "
                    "runtime_generation, binding_revision, lifecycle_token, "
                    "lifecycle_started_at_ms, version, created_by, updated_by, "
                    "created_at_ms, updated_at_ms) VALUES ('mcp_legacy', '存量文档', "
                    "'升级前已启用就绪', 'official-docs', '1.2.0', "
                    "'{\"collection\": \"handbook\"}', 'enabled', 'none', "
                    "'fake-inst:mcp_legacy', :generation, 3, '', 0, 3, 'admin', 'admin', 10, 20)"
                ),
                {"generation": "g" * 64},
            )
            connection.execute(
                sa.text(
                    "INSERT INTO mcp_service_versions (id, service_id, version, name, "
                    "description, source_id, source_version, params_json, desired_state, "
                    "changed_by, created_at_ms) VALUES ('mcpv_legacy_3', 'mcp_legacy', 3, "
                    "'存量文档', '升级前已启用就绪', 'official-docs', '1.2.0', "
                    "'{\"collection\": \"handbook\"}', 'enabled', 'admin', 20)"
                )
            )
            connection.execute(
                sa.text(
                    "INSERT INTO mcp_secret_bindings (id, service_id, service_version, slot_key, "
                    "source_id, source_version, ciphertext, crypto_version, version, version_id, "
                    "revoked_at_ms, created_by, updated_by, created_at_ms, updated_at_ms) "
                    "VALUES ('mcps_legacy', 'mcp_legacy', 3, 'access_token', 'official-docs', "
                    "'1.2.0', :ciphertext, 'v1', 1, :version_id, NULL, 'admin', 'admin', 20, 20)"
                ),
                {"ciphertext": CIPHERTEXT, "version_id": VERSION_ID},
            )
            role_count_before = connection.execute(
                sa.text("SELECT count(*) FROM admin_roles")
            ).scalar_one()
            user_count_before = connection.execute(
                sa.text("SELECT count(*) FROM users")
            ).scalar_one()
            audit_count_before = connection.execute(
                sa.text("SELECT count(*) FROM audit_logs")
            ).scalar_one()

        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        inspector = inspect(engine)
        tables_after = set(inspector.get_table_names())
        service_columns = {col["name"] for col in inspector.get_columns("mcp_services")}
        version_columns = {col["name"] for col in inspector.get_columns("mcp_service_versions")}
        assert service_columns_before <= service_columns
        assert service_columns - service_columns_before == {
            "audience_mode",
            "runtime_config_revision",
        }
        assert version_columns - version_columns_before == {"audience_mode"}
        forbidden = {
            "secret",
            "secret_values",
            "plaintext",
            "ciphertext",
            "cmd",
            "args",
            "env",
            "mask",
            "allow_all",
        }
        assert not (forbidden & service_columns)
        assert not (forbidden & version_columns)
        assert {"mcp_audience_roles", "mcp_audience_users"} <= tables_after

        role_columns = {col["name"] for col in inspector.get_columns("mcp_audience_roles")}
        assert {"service_id", "role_key"} <= role_columns
        assert not (forbidden & role_columns)
        user_columns = {col["name"] for col in inspector.get_columns("mcp_audience_users")}
        assert {"service_id", "user_id"} <= user_columns
        assert not (forbidden & user_columns)
        role_fks = inspector.get_foreign_keys("mcp_audience_roles")
        assert any(
            fk["constrained_columns"] == ["service_id"]
            and fk["referred_table"] == "mcp_services"
            and (fk.get("options") or {}).get("ondelete") == "CASCADE"
            for fk in role_fks
        ), role_fks
        assert any(
            fk["constrained_columns"] == ["role_key"]
            and fk["referred_table"] == "admin_roles"
            and (fk.get("options") or {}).get("ondelete") == "CASCADE"
            for fk in role_fks
        ), role_fks
        user_fks = inspector.get_foreign_keys("mcp_audience_users")
        assert any(
            fk["constrained_columns"] == ["service_id"]
            and fk["referred_table"] == "mcp_services"
            and (fk.get("options") or {}).get("ondelete") == "CASCADE"
            for fk in user_fks
        ), user_fks
        assert any(
            fk["constrained_columns"] == ["user_id"]
            and fk["referred_table"] == "users"
            and (fk.get("options") or {}).get("ondelete") == "CASCADE"
            for fk in user_fks
        ), user_fks

        with engine.connect() as connection:
            legacy = connection.execute(
                sa.text(
                    "SELECT audience_mode, runtime_config_revision, desired_state, "
                    "cleanup_state, runtime_instance_ref, runtime_generation, "
                    "source_id, source_version, params_json, binding_revision, version "
                    "FROM mcp_services WHERE id = 'mcp_legacy'"
                )
            ).one()
            assert tuple(legacy) == (
                "all_active_users",
                3,
                "enabled",
                "none",
                "fake-inst:mcp_legacy",
                "g" * 64,
                "official-docs",
                "1.2.0",
                '{"collection": "handbook"}',
                3,
                3,
            )
            snapshot = connection.execute(
                sa.text(
                    "SELECT audience_mode, desired_state, version FROM mcp_service_versions "
                    "WHERE id = 'mcpv_legacy_3'"
                )
            ).one()
            assert tuple(snapshot) == ("all_active_users", "enabled", 3)
            binding = connection.execute(
                sa.text(
                    "SELECT service_version, slot_key, ciphertext, version, version_id, "
                    "revoked_at_ms FROM mcp_secret_bindings WHERE id = 'mcps_legacy'"
                )
            ).one()
            assert tuple(binding) == (3, "access_token", CIPHERTEXT, 1, VERSION_ID, None)
            assert (
                connection.execute(sa.text("SELECT count(*) FROM mcp_audience_roles")).scalar_one()
                == 0
            )
            assert (
                connection.execute(sa.text("SELECT count(*) FROM mcp_audience_users")).scalar_one()
                == 0
            )
            assert (
                connection.execute(sa.text("SELECT count(*) FROM admin_roles")).scalar_one()
                == role_count_before
            )
            assert (
                connection.execute(sa.text("SELECT count(*) FROM users")).scalar_one()
                == user_count_before
            )
            assert (
                connection.execute(sa.text("SELECT count(*) FROM audit_logs")).scalar_one()
                == audit_count_before
            )
            config_revisions = connection.execute(
                sa.text("SELECT count(*) FROM config_revisions")
            ).scalar_one()

        # New rows written raw after the migration get the safe defaults too.
        with engine.begin() as connection:
            connection.execute(
                sa.text(
                    "INSERT INTO mcp_services (id, name, description, source_id, source_version, "
                    "params_json, desired_state, version, created_by, updated_by, "
                    "created_at_ms, updated_at_ms) VALUES ('mcp_post', '新草稿', '', "
                    "'official-docs', '1.2.0', '{}', 'disabled', 1, 'admin', 'admin', 30, 30)"
                )
            )
        with engine.connect() as connection:
            fresh = connection.execute(
                sa.text(
                    "SELECT audience_mode, runtime_config_revision FROM mcp_services "
                    "WHERE id = 'mcp_post'"
                )
            ).one()
            assert tuple(fresh) == ("all_active_users", 0)
            assert (
                connection.execute(sa.text("SELECT count(*) FROM config_revisions")).scalar_one()
                == config_revisions
            )

        command.downgrade(config, "0022")
        downgraded_tables = set(inspect(engine).get_table_names())
        assert "mcp_audience_roles" not in downgraded_tables
        assert "mcp_audience_users" not in downgraded_tables
        downgraded_service_columns = {
            col["name"] for col in inspect(engine).get_columns("mcp_services")
        }
        downgraded_version_columns = {
            col["name"] for col in inspect(engine).get_columns("mcp_service_versions")
        }
        assert "audience_mode" not in downgraded_service_columns
        assert "runtime_config_revision" not in downgraded_service_columns
        assert "audience_mode" not in downgraded_version_columns
        assert service_columns_before <= downgraded_service_columns
        assert version_columns_before <= downgraded_version_columns
        with engine.connect() as connection:
            # Downgrade only drops the audience columns/tables; existing service,
            # snapshot and secret-binding rows are preserved as they were.
            assert connection.execute(
                sa.text(
                    "SELECT desired_state, version, runtime_instance_ref FROM mcp_services "
                    "WHERE id = 'mcp_legacy'"
                )
            ).one() == ("enabled", 3, "fake-inst:mcp_legacy")
            assert connection.execute(
                sa.text(
                    "SELECT ciphertext, version_id FROM mcp_secret_bindings "
                    "WHERE id = 'mcps_legacy'"
                )
            ).one() == (CIPHERTEXT, VERSION_ID)
            assert (
                connection.execute(
                    sa.text(
                        "SELECT count(*) FROM mcp_service_versions WHERE service_id = 'mcp_legacy'"
                    )
                ).scalar_one()
                == 1
            )
        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        with engine.connect() as connection:
            replayed = connection.execute(
                sa.text(
                    "SELECT audience_mode, runtime_config_revision FROM mcp_services "
                    "WHERE id = 'mcp_legacy'"
                )
            ).one()
            # Re-upgrade re-applies the additive default: the legacy enabled row is
            # back on the default-open audience with runtime revision equal to version.
            assert tuple(replayed) == ("all_active_users", 3)
