"""迁移 0014：OIDC 配置、外部身份绑定、一次性授权状态三表可升级可降级。"""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import inspect
from tests import dialect

from l04_repo.base import ALEMBIC_INI, current_revision, head_revision

TABLES = ("oidc_config", "oidc_identities", "oidc_flow_states")


def _alembic_config(engine) -> Config:
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    config.attributes["sqlalchemy_url"] = engine.url.render_as_string(hide_password=False)
    return config


def test_0014_adds_oidc_tables_and_downgrade_drops_them() -> None:
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0013")
        inspector = inspect(engine)
        assert not set(TABLES) & set(inspector.get_table_names())

        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        inspector = inspect(engine)
        tables = set(inspector.get_table_names())
        assert set(TABLES) <= tables
        config_columns = {col["name"] for col in inspector.get_columns("oidc_config")}
        assert {
            "id",
            "enabled",
            "issuer",
            "client_id",
            "client_secret_enc",
            "scopes",
            "metadata_json",
            "tested_at_ms",
            "test_ok",
            "test_fingerprint",
            "test_error",
            "updated_at_ms",
        } <= config_columns
        identity_columns = {col["name"] for col in inspector.get_columns("oidc_identities")}
        assert {"id", "issuer", "subject", "user_id", "created_at_ms"} <= identity_columns
        assert any(
            set(item["column_names"]) == {"issuer", "subject"}
            for item in inspector.get_unique_constraints("oidc_identities")
        )
        flow_columns = {col["name"] for col in inspector.get_columns("oidc_flow_states")}
        assert {
            "id",
            "state_hash",
            "mode",
            "user_id",
            "nonce",
            "code_verifier",
            "redirect_uri",
            "issuer",
            "metadata_json",
            "expires_at_ms",
            "consumed_at_ms",
        } <= flow_columns

        command.downgrade(config, "0013")
        assert current_revision(engine) == "0013"
        assert not set(TABLES) & set(inspect(engine).get_table_names())
