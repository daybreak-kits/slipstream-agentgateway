"""Migration 0024: named single-column CHECK protection for new MCP core tables."""

from __future__ import annotations

import pytest
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from sqlalchemy import event, inspect, text
from sqlalchemy.exc import IntegrityError
from tests import dialect

from l04_repo.base import ALEMBIC_INI, current_revision, head_revision
from l04_repo.orm import Base, McpServiceORM, McpServiceVersionORM

MCP_TABLES = (
    "mcp_services",
    "mcp_service_versions",
    "mcp_secret_bindings",
    "mcp_audience_roles",
    "mcp_audience_users",
)
SERVICE_CHECKS = {
    "ck_mcp_services_version_positive",
    "ck_mcp_services_binding_revision_nonnegative",
    "ck_mcp_services_runtime_config_revision_nonnegative",
    "ck_mcp_services_lifecycle_started_at_ms_nonnegative",
    "ck_mcp_services_desired_state_valid",
    "ck_mcp_services_cleanup_state_valid",
    "ck_mcp_services_audience_mode_valid",
}
VERSION_CHECKS = {
    "ck_mcp_service_versions_version_positive",
    "ck_mcp_service_versions_desired_state_valid",
    "ck_mcp_service_versions_audience_mode_valid",
}


def _alembic_config(engine) -> Config:
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    config.attributes["sqlalchemy_url"] = engine.url.render_as_string(hide_password=False)
    return config


def _enforce_sqlite_foreign_keys(engine) -> None:
    if engine.dialect.name != "sqlite":
        return

    @event.listens_for(engine, "connect")
    def _foreign_keys_on(dbapi_connection, _record) -> None:
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("PRAGMA foreign_keys=ON")
        finally:
            cursor.close()

    engine.dispose()


def _check_names(engine, table: str) -> set[str]:
    return {
        item["name"] for item in inspect(engine).get_check_constraints(table) if item.get("name")
    }


def _orm_check_names(orm) -> set[str]:
    return {
        constraint.name
        for constraint in orm.__table__.constraints
        if constraint.__class__.__name__ == "CheckConstraint"
    }


def _stock_rows(engine) -> None:
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO mcp_services (id, name, description, source_id, source_version, "
                "params_json, desired_state, cleanup_state, runtime_instance_ref, "
                "runtime_generation, binding_revision, lifecycle_token, "
                "lifecycle_started_at_ms, version, created_by, updated_by, "
                "created_at_ms, updated_at_ms, audience_mode, runtime_config_revision) "
                "VALUES ('mcp_stock', '合法存量', '升级保留', 'official-docs', '1.2.0', "
                "'{\"collection\": \"handbook\"}', 'enabled', 'none', 'fake-inst:mcp_stock', "
                ":generation, 3, '', 0, 3, 'admin', 'admin', 10, 20, 'restricted', 3)"
            ),
            {"generation": "g" * 64},
        )
        connection.execute(
            text(
                "INSERT INTO mcp_service_versions (id, service_id, version, name, description, "
                "source_id, source_version, params_json, desired_state, changed_by, "
                "created_at_ms, audience_mode) VALUES ('mcpv_stock_3', 'mcp_stock', 3, "
                "'合法存量', '升级保留', 'official-docs', '1.2.0', "
                "'{\"collection\": \"handbook\"}', 'enabled', 'admin', 20, 'restricted')"
            )
        )
        connection.execute(
            text(
                "INSERT INTO mcp_secret_bindings (id, service_id, service_version, slot_key, "
                "source_id, source_version, ciphertext, crypto_version, version, version_id, "
                "revoked_at_ms, created_by, updated_by, created_at_ms, updated_at_ms) "
                "VALUES ('mcps_stock', 'mcp_stock', 3, 'access_token', 'official-docs', "
                "'1.2.0', 'synthetic-ciphertext', 'v1', 1, 'synthetic-version-id', NULL, "
                "'admin', 'admin', 20, 20)"
            )
        )


def _service_row(engine):
    with engine.connect() as connection:
        return tuple(
            connection.execute(
                text(
                    "SELECT name, desired_state, cleanup_state, audience_mode, version, "
                    "binding_revision, runtime_config_revision, lifecycle_started_at_ms, "
                    "runtime_instance_ref, source_id, source_version, params_json "
                    "FROM mcp_services WHERE id = 'mcp_stock'"
                )
            ).one()
        )


def _assert_service_insert_rejected(engine, suffix: str, column: str, value) -> None:
    expected = {
        "version": "ck_mcp_services_version_positive",
        "binding_revision": "ck_mcp_services_binding_revision_nonnegative",
        "runtime_config_revision": "ck_mcp_services_runtime_config_revision_nonnegative",
        "lifecycle_started_at_ms": "ck_mcp_services_lifecycle_started_at_ms_nonnegative",
        "desired_state": "ck_mcp_services_desired_state_valid",
        "cleanup_state": "ck_mcp_services_cleanup_state_valid",
        "audience_mode": "ck_mcp_services_audience_mode_valid",
    }[column]
    statement = text(
        f"INSERT INTO mcp_services (id, name, source_id, source_version, {column}) "
        f"VALUES (:id, :name, 'synthetic-source', '1.0.0', :value)"
    )
    with pytest.raises(IntegrityError) as excinfo:
        with engine.begin() as connection:
            connection.execute(
                statement, {"id": f"mcp_bad_{suffix}", "name": f"bad-{suffix}", "value": value}
            )
    assert expected in str(excinfo.value)


def _assert_version_insert_rejected(engine, suffix: str, column: str, value, version: int) -> None:
    expected = {
        "version": "ck_mcp_service_versions_version_positive",
        "desired_state": "ck_mcp_service_versions_desired_state_valid",
        "audience_mode": "ck_mcp_service_versions_audience_mode_valid",
    }[column]
    statement = text(
        f"INSERT INTO mcp_service_versions (id, service_id, version, name, source_id, "
        f"source_version, {column}) VALUES (:id, 'mcp_stock', :version, 'bad', "
        f"'synthetic-source', '1.0.0', :value)"
    )
    with pytest.raises(IntegrityError) as excinfo:
        with engine.begin() as connection:
            connection.execute(
                statement, {"id": f"mcpv_bad_{suffix}", "version": version, "value": value}
            )
    assert expected in str(excinfo.value)


def _assert_checks(engine) -> None:
    assert _check_names(engine, "mcp_services") == SERVICE_CHECKS
    assert _check_names(engine, "mcp_service_versions") == VERSION_CHECKS
    assert _orm_check_names(McpServiceORM) == SERVICE_CHECKS
    assert _orm_check_names(McpServiceVersionORM) == VERSION_CHECKS


def _mentions_mcp_table(item) -> bool:
    if isinstance(item, (tuple, list)):
        return any(_mentions_mcp_table(part) for part in item)
    if isinstance(item, str):
        return any(table in item for table in MCP_TABLES)
    table = getattr(item, "table", None)
    if getattr(table, "name", None) in MCP_TABLES:
        return True
    return getattr(item, "table_name", None) in MCP_TABLES


def test_0024_upgrades_legal_stock_rejects_invalid_writes_and_downgrades_cleanly():
    with dialect.empty_control_plane_engine() as engine:
        _enforce_sqlite_foreign_keys(engine)
        config = _alembic_config(engine)
        command.upgrade(config, "0023")
        _stock_rows(engine)
        preserved = _service_row(engine)

        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        _assert_checks(engine)
        assert _service_row(engine) == preserved
        with engine.connect() as connection:
            assert tuple(
                connection.execute(
                    text(
                        "SELECT desired_state, audience_mode, version FROM "
                        "mcp_service_versions WHERE id = 'mcpv_stock_3'"
                    )
                ).one()
            ) == ("enabled", "restricted", 3)

        for column, bad_value in (
            ("version", 0),
            ("binding_revision", -1),
            ("runtime_config_revision", -1),
            ("lifecycle_started_at_ms", -1),
            ("desired_state", "banana"),
            ("cleanup_state", "mystery"),
            ("audience_mode", "nonsense"),
        ):
            _assert_service_insert_rejected(engine, column, column, bad_value)
        for column, bad_value, version in (
            ("version", 0, 0),
            ("desired_state", "banana", 90),
            ("audience_mode", "nonsense", 91),
        ):
            _assert_version_insert_rejected(engine, column, column, bad_value, version)

        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO mcp_services (id, name, source_id, source_version) "
                    "VALUES ('mcp_valid_defaults', 'valid-defaults', 'synthetic-source', '1.0.0')"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO mcp_services (id, name, source_id, source_version, version, "
                    "binding_revision, lifecycle_started_at_ms, desired_state, cleanup_state, "
                    "audience_mode, runtime_config_revision) VALUES ('mcp_valid_alt', "
                    "'valid-alt', 'synthetic-source', '1.0.0', 2, 0, 123, 'enabled', "
                    "'pending_delete', 'restricted', 0)"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO mcp_service_versions (id, service_id, version, name, source_id, "
                    "source_version, desired_state, audience_mode) VALUES "
                    "('mcpv_valid', 'mcp_stock', 1, 'valid', 'synthetic-source', '1.0.0', "
                    "'enabled', 'restricted')"
                )
            )

        fks = inspect(engine).get_foreign_keys("mcp_service_versions")
        assert any(
            fk["constrained_columns"] == ["service_id"]
            and fk["referred_table"] == "mcp_services"
            and (fk.get("options") or {}).get("ondelete") == "CASCADE"
            for fk in fks
        ), fks
        binding_fks = inspect(engine).get_foreign_keys("mcp_secret_bindings")
        assert any(
            set(fk["constrained_columns"]) == {"service_id", "service_version"}
            for fk in binding_fks
        )

        with engine.connect() as connection:
            context = MigrationContext.configure(connection, opts={"compare_type": True})
            diffs = [
                diff
                for diff in compare_metadata(context, Base.metadata)
                if _mentions_mcp_table(diff)
            ]
        assert diffs == []

        command.downgrade(config, "0023")
        assert current_revision(engine) == "0023"
        assert _check_names(engine, "mcp_services") == set()
        assert _check_names(engine, "mcp_service_versions") == set()
        assert _service_row(engine) == preserved
        fks = inspect(engine).get_foreign_keys("mcp_service_versions")
        assert any(
            fk["constrained_columns"] == ["service_id"]
            and fk["referred_table"] == "mcp_services"
            and (fk.get("options") or {}).get("ondelete") == "CASCADE"
            for fk in fks
        ), fks

        command.upgrade(config, "head")
        _assert_checks(engine)
        assert _service_row(engine) == preserved
        with engine.begin() as connection:
            connection.execute(text("DELETE FROM mcp_services WHERE id = 'mcp_stock'"))
            assert (
                connection.execute(
                    text("SELECT count(*) FROM mcp_service_versions WHERE service_id = 'mcp_stock'")
                ).scalar_one()
                == 0
            )
            assert (
                connection.execute(
                    text("SELECT count(*) FROM mcp_secret_bindings WHERE service_id = 'mcp_stock'")
                ).scalar_one()
                == 0
            )


def test_0024_fresh_head_has_checks_and_no_mcp_metadata_drift():
    with dialect.empty_control_plane_engine() as engine:
        _enforce_sqlite_foreign_keys(engine)
        config = _alembic_config(engine)
        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        _assert_checks(engine)
        _assert_service_insert_rejected(engine, "fresh", "audience_mode", "nonsense")
        _assert_version_insert_rejected(engine, "fresh", "desired_state", "banana", 1)
        with engine.connect() as connection:
            context = MigrationContext.configure(connection, opts={"compare_type": True})
            diffs = [
                diff
                for diff in compare_metadata(context, Base.metadata)
                if _mentions_mcp_table(diff)
            ]
        assert diffs == []
