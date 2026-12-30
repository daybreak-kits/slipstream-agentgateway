"""Migration 0024: named single-column CHECK protection for new MCP core tables."""

from __future__ import annotations

import json
import time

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


def _binding_snapshot(engine, binding_id: str) -> dict:
    with engine.connect() as connection:
        row = (
            connection.execute(
                text(
                    "SELECT id, service_version, slot_key, source_id, source_version, "
                    "ciphertext, crypto_version, version, version_id, revoked_at_ms, "
                    "created_by, updated_by, created_at_ms, updated_at_ms "
                    "FROM mcp_secret_bindings WHERE id = :id"
                ),
                {"id": binding_id},
            )
            .mappings()
            .one()
        )
        return dict(row)


def test_0024_upgrade_cleans_legacy_active_orphans_across_old_snapshots_only():
    with dialect.empty_control_plane_engine() as engine:
        _enforce_sqlite_foreign_keys(engine)
        config = _alembic_config(engine)
        command.upgrade(config, "0023")
        assert current_revision(engine) == "0023"
        with engine.begin() as connection:
            for service_id, name, version, revision, updated_by, updated_at, source in (
                ("mcp_legacy_a", "legacy-a", 2, 5, "admin-a", 111, "current-source-a"),
                ("mcp_legacy_b", "legacy-b", 3, 2, "admin-b", 222, "current-source-b"),
                ("mcp_legacy_c", "legacy-c", 2, 7, "admin-c", 333, "current-source-c"),
            ):
                connection.execute(
                    text(
                        "INSERT INTO mcp_services (id, name, description, source_id, "
                        "source_version, params_json, desired_state, cleanup_state, "
                        "runtime_instance_ref, runtime_generation, binding_revision, "
                        "lifecycle_token, lifecycle_started_at_ms, version, created_by, "
                        "updated_by, created_at_ms, updated_at_ms, audience_mode, "
                        "runtime_config_revision) VALUES (:id, :name, 'legacy fixture', "
                        ":source, '2.0.0', '{}', 'disabled', 'none', '', '', :revision, "
                        "'', 0, :version, 'admin', :updated_by, 10, :updated_at, "
                        "'all_active_users', :version)"
                    ),
                    {
                        "id": service_id,
                        "name": name,
                        "source": source,
                        "revision": revision,
                        "version": version,
                        "updated_by": updated_by,
                        "updated_at": updated_at,
                    },
                )
            snapshots = (
                ("mcpv_la1", "mcp_legacy_a", 1, "legacy-old-a", "1.0.0"),
                ("mcpv_la2", "mcp_legacy_a", 2, "current-source-a", "2.0.0"),
                ("mcpv_lb1", "mcp_legacy_b", 1, "legacy-old-b", "0.9.0"),
                ("mcpv_lb2", "mcp_legacy_b", 2, "legacy-old-b", "1.0.0"),
                ("mcpv_lb3", "mcp_legacy_b", 3, "current-source-b", "3.0.0"),
                ("mcpv_lc1", "mcp_legacy_c", 1, "legacy-old-c", "0.5.0"),
                ("mcpv_lc2", "mcp_legacy_c", 2, "current-source-c", "2.0.0"),
            )
            for snapshot_id, service_id, version, source_id, source_version in snapshots:
                connection.execute(
                    text(
                        "INSERT INTO mcp_service_versions (id, service_id, version, name, "
                        "description, source_id, source_version, params_json, desired_state, "
                        "changed_by, created_at_ms, audience_mode) VALUES (:id, :service_id, "
                        ":version, 'legacy snapshot', '', :source_id, :source_version, '{}', "
                        "'disabled', 'admin', 10, 'all_active_users')"
                    ),
                    {
                        "id": snapshot_id,
                        "service_id": service_id,
                        "version": version,
                        "source_id": source_id,
                        "source_version": source_version,
                    },
                )
            bindings = (
                (
                    "mcps_la1",
                    "mcp_legacy_a",
                    1,
                    "access_token",
                    "legacy-old-a",
                    "1.0.0",
                    "synthetic-legacy-orphan-cipher-A1",
                    2,
                    "v1_legacy_orphan_tag_a1",
                    None,
                    "admin-a",
                    "admin-a",
                    100,
                    200,
                ),
                (
                    "mcps_la2",
                    "mcp_legacy_a",
                    1,
                    "refresh_token",
                    "legacy-old-a",
                    "1.0.0",
                    "synthetic-legacy-orphan-cipher-A2",
                    1,
                    "v1_legacy_orphan_tag_a2",
                    None,
                    "admin-a",
                    "admin-a",
                    101,
                    201,
                ),
                (
                    "mcps_la_current",
                    "mcp_legacy_a",
                    2,
                    "access_token",
                    "current-source-a",
                    "2.0.0",
                    "synthetic-current-cipher-A",
                    3,
                    "v1_current_tag_a",
                    None,
                    "admin-a",
                    "admin-a",
                    300,
                    400,
                ),
                (
                    "mcps_la_revoked",
                    "mcp_legacy_a",
                    1,
                    "old_slot",
                    "legacy-old-a",
                    "1.0.0",
                    "",
                    1,
                    "",
                    50,
                    "admin-a",
                    "earlier-admin",
                    90,
                    50,
                ),
                (
                    "mcps_lb1",
                    "mcp_legacy_b",
                    1,
                    "api_key",
                    "legacy-old-b",
                    "0.9.0",
                    "synthetic-legacy-orphan-cipher-B1",
                    1,
                    "v1_legacy_orphan_tag_b1",
                    None,
                    "admin-b",
                    "admin-b",
                    110,
                    210,
                ),
                (
                    "mcps_lb2",
                    "mcp_legacy_b",
                    2,
                    "access_token",
                    "legacy-old-b",
                    "1.0.0",
                    "synthetic-legacy-orphan-cipher-B2",
                    3,
                    "v1_legacy_orphan_tag_b2",
                    None,
                    "admin-b",
                    "admin-b",
                    120,
                    220,
                ),
                (
                    "mcps_lc_current",
                    "mcp_legacy_c",
                    2,
                    "access_token",
                    "current-source-c",
                    "2.0.0",
                    "synthetic-current-cipher-C",
                    1,
                    "v1_current_tag_c",
                    None,
                    "admin-c",
                    "admin-c",
                    130,
                    230,
                ),
            )
            for (
                binding_id,
                service_id,
                service_version,
                slot_key,
                source_id,
                source_version,
                ciphertext,
                version,
                version_id,
                revoked_at,
                created_by,
                updated_by,
                created_at,
                updated_at,
            ) in bindings:
                connection.execute(
                    text(
                        "INSERT INTO mcp_secret_bindings (id, service_id, service_version, "
                        "slot_key, source_id, source_version, ciphertext, crypto_version, "
                        "version, version_id, revoked_at_ms, created_by, updated_by, "
                        "created_at_ms, updated_at_ms) VALUES (:id, :service_id, "
                        ":service_version, :slot_key, :source_id, :source_version, "
                        ":ciphertext, 'v1', :version, :version_id, :revoked_at, "
                        ":created_by, :updated_by, :created_at, :updated_at)"
                    ),
                    {
                        "id": binding_id,
                        "service_id": service_id,
                        "service_version": service_version,
                        "slot_key": slot_key,
                        "source_id": source_id,
                        "source_version": source_version,
                        "ciphertext": ciphertext,
                        "version": version,
                        "version_id": version_id,
                        "revoked_at": revoked_at,
                        "created_by": created_by,
                        "updated_by": updated_by,
                        "created_at": created_at,
                        "updated_at": updated_at,
                    },
                )
        unchanged_ids = ("mcps_la_current", "mcps_la_revoked", "mcps_lc_current")
        unchanged_before = {row_id: _binding_snapshot(engine, row_id) for row_id in unchanged_ids}
        orphan_before = {
            row_id: _binding_snapshot(engine, row_id)
            for row_id in ("mcps_la1", "mcps_la2", "mcps_lb1", "mcps_lb2")
        }
        before_ms = int(time.time() * 1000)
        command.upgrade(config, "head")
        after_ms = int(time.time() * 1000) + 1
        assert current_revision(engine) == head_revision()
        _assert_checks(engine)

        cleaned: dict[str, dict] = {}
        for binding_id, old in orphan_before.items():
            row = _binding_snapshot(engine, binding_id)
            cleaned[binding_id] = row
            assert row["revoked_at_ms"] is not None
            assert before_ms <= row["revoked_at_ms"] <= after_ms
            assert row["ciphertext"] == "" and row["version_id"] == ""
            assert row["updated_by"] == "system:migration:0024"
            assert row["updated_at_ms"] == row["revoked_at_ms"]
            assert row["crypto_version"] == old["crypto_version"] == "v1"
            assert row["version"] == old["version"]
            for column in (
                "service_version",
                "slot_key",
                "source_id",
                "source_version",
                "created_by",
                "created_at_ms",
            ):
                assert row[column] == old[column]
            assert old["ciphertext"] not in str(row.values())
        for binding_id, expected in unchanged_before.items():
            assert _binding_snapshot(engine, binding_id) == expected
        assert (
            _binding_snapshot(engine, "mcps_la_current")["ciphertext"]
            == "synthetic-current-cipher-A"
        )
        assert _binding_snapshot(engine, "mcps_lc_current")["version_id"] == "v1_current_tag_c"
        assert _binding_snapshot(engine, "mcps_la_revoked")["updated_by"] == "earlier-admin"

        with engine.connect() as connection:
            revisions = dict(
                connection.execute(text("SELECT id, binding_revision FROM mcp_services")).all()
            )
            assert revisions == {"mcp_legacy_a": 6, "mcp_legacy_b": 3, "mcp_legacy_c": 7}
            audits = (
                connection.execute(
                    text(
                        "SELECT id, actor, action, entity_type, entity_id, detail_json, "
                        "created_at_ms FROM audit_logs"
                    )
                )
                .mappings()
                .all()
            )
        assert len(audits) == 4
        stamp = next(iter(cleaned.values()))["revoked_at_ms"]
        assert all(row["revoked_at_ms"] == stamp for row in cleaned.values())
        audits_by_key = {}
        for audit in audits:
            detail = json.loads(audit["detail_json"])
            key = (audit["entity_id"], detail["service_version"], detail["slot_key"])
            audits_by_key[key] = (audit, detail)
            assert audit["id"].startswith("aud_mig0024_") and len(audit["id"]) <= 64
            assert audit["actor"] == "system:migration:0024"
            assert audit["action"] == "revoke_secret" and audit["entity_type"] == "mcp_service"
            assert audit["created_at_ms"] == stamp
            assert detail["result"] == "success" and detail["operation"] == "revoke"
            assert detail["reason"] == "legacy_orphan_cleanup"
            assert detail["migration"] == "0024_mcp_integrity_checks"
            assert detail["updated_at_ms"] == stamp
            assert "ciphertext" not in detail
        assert set(audits_by_key) == {
            ("mcp_legacy_a", 1, "access_token"),
            ("mcp_legacy_a", 1, "refresh_token"),
            ("mcp_legacy_b", 1, "api_key"),
            ("mcp_legacy_b", 2, "access_token"),
        }
        expected_current = {
            "mcp_legacy_a": 2,
            "mcp_legacy_b": 3,
            "mcp_legacy_c": 2,
        }
        expected_old = {
            ("mcp_legacy_a", 1, "access_token"): orphan_before["mcps_la1"],
            ("mcp_legacy_a", 1, "refresh_token"): orphan_before["mcps_la2"],
            ("mcp_legacy_b", 1, "api_key"): orphan_before["mcps_lb1"],
            ("mcp_legacy_b", 2, "access_token"): orphan_before["mcps_lb2"],
        }
        for (entity_id, original_version, slot_key), (audit, detail) in audits_by_key.items():
            old = expected_old[(entity_id, original_version, slot_key)]
            assert detail["source_id"] == old["source_id"]
            assert detail["source_version"] == old["source_version"]
            assert detail["binding_version"] == old["version"]
            assert detail["version_id"] == old["version_id"]
            assert detail["current_service_version"] == expected_current[entity_id]
            assert old["ciphertext"] not in audit["detail_json"]
            assert old["ciphertext"] not in {str(value) for value in detail.values()}
            assert old["ciphertext"] not in str(cleaned.values())

        # Cleanup is forward-only: downgrade removes CHECKs but never restores secrets.
        command.downgrade(config, "0023")
        assert current_revision(engine) == "0023"
        assert _check_names(engine, "mcp_services") == set()
        after_downgrade = {row_id: _binding_snapshot(engine, row_id) for row_id in orphan_before}
        assert after_downgrade == cleaned
        command.upgrade(config, "head")
        _assert_checks(engine)
        assert {row_id: _binding_snapshot(engine, row_id) for row_id in orphan_before} == cleaned
        with engine.connect() as connection:
            assert connection.execute(text("SELECT count(*) FROM audit_logs")).scalar_one() == 4
            assert (
                dict(
                    connection.execute(text("SELECT id, binding_revision FROM mcp_services")).all()
                )
                == revisions
            )
            binding_fks = inspect(engine).get_foreign_keys("mcp_secret_bindings")
            assert any(
                set(fk["constrained_columns"]) == {"service_id", "service_version"}
                for fk in binding_fks
            )
