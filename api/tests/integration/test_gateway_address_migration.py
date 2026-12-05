"""W10 票 04：旧库升级到 head 后三地址设置仍可用。

Ticket 04 要求覆盖 0006/0007 旧库迁移到 head 的兼容性：已有设置行
必须保留原来的公开接入地址，新增的网关内网/管理地址列以空串落库，并继续
走解析回退链。测试复用现有 Alembic + dialect.empty_control_plane_engine()
模式，不另建迁移框架。
"""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import inspect, text
from sqlalchemy.orm import sessionmaker
from tests import dialect

from l01_core.settings import Settings
from l04_repo.base import ALEMBIC_INI, current_revision, head_revision
from l04_repo.orm import SettingsORM
from l05_service.gateway_addresses import (
    resolve_admin_address,
    resolve_internal_address,
    resolve_public_address,
)

#: 0006 的设置行：0001 baseline 的全部 NOT NULL 列加上 0005 的作业间隔。
_INSERT_0006 = text(
    "INSERT INTO settings ("
    "id, report_currency, timezone, log_retention_days, audit_retention_days, "
    "payload_logging, gateway_base_url, revision_keep_full, fx_mode, fx_api_url, "
    "fx_extract_mode, fx_rules_json, fx_rates_json, policy_json, guardrail_json, "
    "mcp_json, ops_version, policy_version, guardrail_version, mcp_version, "
    "updated_at_ms, job_interval_seconds"
    ") VALUES ("
    ":id, 'USD', 'Asia/Shanghai', 30, 180, 'metadata', :base_url, 200, 'manual', '', "
    "'field', '{}', '{}', '{}', '{}', '{}', 1, 1, 1, 1, 1, 10"
    ")"
)

#: 0007 多出管理地址列，但还没有内网地址列。
_INSERT_0007 = text(
    "INSERT INTO settings ("
    "id, report_currency, timezone, log_retention_days, audit_retention_days, "
    "payload_logging, gateway_base_url, revision_keep_full, fx_mode, fx_api_url, "
    "fx_extract_mode, fx_rules_json, fx_rates_json, policy_json, guardrail_json, "
    "mcp_json, ops_version, policy_version, guardrail_version, mcp_version, "
    "updated_at_ms, job_interval_seconds, gateway_admin_url"
    ") VALUES ("
    ":id, 'USD', 'Asia/Shanghai', 30, 180, 'metadata', :base_url, 200, 'manual', '', "
    "'field', '{}', '{}', '{}', '{}', '{}', 1, 1, 1, 1, 1, 10, :admin_url"
    ")"
)


def _alembic_config(engine) -> Config:
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    config.attributes["sqlalchemy_url"] = engine.url.render_as_string(hide_password=False)
    return config


def _deployment(**overrides) -> Settings:
    values = {
        "admin_addr": "127.0.0.1:15000",
        "admin_url": "",
        "data_plane_base_url": "",
    }
    values.update(overrides)
    return Settings(_env_file=None, **values)


def _contract():
    return type("Contract", (), {"default_port": 3600, "scheme": "http"})()


def _settings_row(engine) -> SettingsORM:
    factory = sessionmaker(bind=engine, expire_on_commit=False, future=True)
    with factory() as session:
        return session.get(SettingsORM, 1)


def _column_names(engine) -> set[str]:
    return {column["name"] for column in inspect(engine).get_columns("settings")}


def test_database_is_at_the_shipped_head(engine_and_sessionmaker):
    """钉行为不钉编号：加新迁移时不需要回来改这个测试。"""
    engine, _ = engine_and_sessionmaker
    assert current_revision(engine) == head_revision()


def test_a_0006_database_upgrades_and_keeps_the_public_address():
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0006")
        assert current_revision(engine) == "0006"

        with engine.begin() as connection:
            connection.execute(
                _INSERT_0006,
                {"id": 1, "base_url": "https://old.example.com/gw"},
            )

        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()

        columns = _column_names(engine)
        assert {"gateway_base_url", "gateway_internal_url", "gateway_admin_url"} <= columns

        row = _settings_row(engine)
        assert row.gateway_base_url == "https://old.example.com/gw"
        # 新列以空串落库，旧行的值不受影响。
        assert row.gateway_internal_url == ""
        assert row.gateway_admin_url == ""


def test_a_0007_database_keeps_its_management_setting_and_defaults_the_new_one():
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0007")
        assert current_revision(engine) == "0007"

        with engine.begin() as connection:
            connection.execute(
                _INSERT_0007,
                {
                    "id": 1,
                    "base_url": "https://old.example.com/gw",
                    "admin_url": "http://ops.example.com:15001",
                },
            )

        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()

        row = _settings_row(engine)
        assert row.gateway_base_url == "https://old.example.com/gw"
        assert row.gateway_admin_url == "http://ops.example.com:15001"
        assert row.gateway_internal_url == ""


def test_empty_new_columns_keep_the_documented_fallback_chain():
    """升级后新列留空：内网回退已保存的公开地址，管理回退本机 15000。"""
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0006")
        with engine.begin() as connection:
            connection.execute(
                _INSERT_0006,
                {"id": 1, "base_url": "https://old.example.com/gw"},
            )
        command.upgrade(config, "head")

        row = _settings_row(engine)
        deployment = _deployment()
        contract = _contract()

        public = resolve_public_address(row)
        assert public.effective == "https://old.example.com/gw"
        assert public.source == "setting"

        internal = resolve_internal_address(row, deployment, contract)
        assert internal.effective == "https://old.example.com/gw"
        assert internal.source == "public"

        admin = resolve_admin_address(row, deployment)
        assert admin.effective == "http://127.0.0.1:15000"
        assert admin.source == "bind"


def test_downgrade_from_head_keeps_the_public_address_and_drops_new_columns():
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "head")
        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO settings ("
                    "id, report_currency, timezone, log_retention_days, audit_retention_days, "
                    "payload_logging, gateway_base_url, revision_keep_full, fx_mode, fx_api_url, "
                    "fx_extract_mode, fx_rules_json, fx_rates_json, policy_json, guardrail_json, "
                    "mcp_json, ops_version, policy_version, guardrail_version, mcp_version, "
                    "updated_at_ms, job_interval_seconds, gateway_admin_url, gateway_internal_url"
                    ") VALUES ("
                    "1, 'USD', 'Asia/Shanghai', 30, 180, 'metadata', :base_url, 200, 'manual', '', "
                    "'field', '{}', '{}', '{}', '{}', '{}', 1, 1, 1, 1, 1, 10, '', ''"
                    ")"
                ),
                {"base_url": "https://old.example.com/gw"},
            )

        command.downgrade(config, "0006")
        assert current_revision(engine) == "0006"
        columns = _column_names(engine)
        assert "gateway_base_url" in columns
        assert "gateway_internal_url" not in columns
        assert "gateway_admin_url" not in columns

        with engine.connect() as connection:
            base = connection.execute(
                text("SELECT gateway_base_url FROM settings WHERE id = 1")
            ).scalar_one()
        assert base == "https://old.example.com/gw"
