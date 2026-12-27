"""Migration 0016: stable ownership column for auto-generated public aliases."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import inspect, text
from tests import dialect

from l04_repo.base import ALEMBIC_INI, current_revision, head_revision

COLUMN = "auto_source_upstream_model_id"
FK_NAME = "fk_public_models_auto_source_upstream_model_id"
INDEX_NAME = "ix_public_models_auto_source_upstream_model_id"


def _alembic_config(engine) -> Config:
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    config.attributes["sqlalchemy_url"] = engine.url.render_as_string(hide_password=False)
    return config


def _insert_legacy_fixture(engine) -> None:
    with engine.begin() as connection:
        for upstream_id, name in (
            ("ups_alpha", "up-alpha"),
            ("ups_beta", "up-beta"),
        ):
            connection.execute(
                text(
                    "INSERT INTO upstreams "
                    "(id, name, alias, base_url, api_style, transforms_json, "
                    "max_buffer_bytes, enabled, keys_json, last_probe_json, version, "
                    "updated_at_ms, created_at_ms) VALUES "
                    "(:id, :name, '', 'https://legacy.example/v1', 'openai_chat', '', "
                    "2097152, 1, '[]', '', 1, 0, 0)"
                ),
                {"id": upstream_id, "name": name},
            )
        models = (
            ("umdl_ok", "ups_alpha", "model-x"),
            ("umdl_multi", "ups_alpha", "model-multi"),
            ("umdl_manual", "ups_alpha", "manual-canonical"),
            ("umdl_zero", "ups_alpha", "zero"),
            ("umdl_renamed", "ups_alpha", "renamed-model"),
            ("umdl_stale", "ups_beta", "stale-model"),
        )
        for model_id, upstream_id, name in models:
            connection.execute(
                text(
                    "INSERT INTO upstream_models "
                    "(id, upstream_id, name, model_type, model_type_source, "
                    "parameters_json, params_source, modelsdev_provider, "
                    "modelsdev_model, enabled, cost_input_per_1m_micro, "
                    "cost_output_per_1m_micro, cache_read_per_1m_micro, "
                    "cache_write_per_1m_micro, markup_bp, version, updated_at_ms, "
                    "created_at_ms) VALUES "
                    "(:id, :upstream_id, :name, 'chat', 'default', '', 'manual', '', '', "
                    "1, NULL, NULL, NULL, NULL, 12000, 1, 0, 0)"
                ),
                {"id": model_id, "upstream_id": upstream_id, "name": name},
            )
        # auto_generated rows in every legacy shape the old name-based logic
        # could produce; only pm_ok is provably the old managed direct alias.
        publics = (
            ("pm_ok", "up-alpha/model-x", 1),
            ("pm_multi", "up-alpha/model-multi", 1),
            ("pm_renamed", "operator-renamed", 1),
            ("pm_manual", "up-alpha/manual-canonical", 0),
            ("pm_zero", "up-alpha/zero", 1),
            ("pm_stale", "up-alpha/stale-model", 1),
        )
        for public_id, name, auto_generated in publics:
            connection.execute(
                text(
                    "INSERT INTO public_models "
                    "(id, name, routing_mode, enabled, note, auto_generated, "
                    "disabled_by_upstream, version, updated_at_ms, created_at_ms) "
                    "VALUES (:id, :name, 'failover', 1, '', :auto_generated, 0, 1, 0, 0)"
                ),
                {"id": public_id, "name": name, "auto_generated": auto_generated},
            )
        targets = (
            ("mt_ok", "pm_ok", "umdl_ok"),
            ("mt_multi_owner", "pm_multi", "umdl_multi"),
            ("mt_multi_other", "pm_multi", "umdl_ok"),
            ("mt_renamed", "pm_renamed", "umdl_renamed"),
            ("mt_manual", "pm_manual", "umdl_manual"),
            ("mt_stale", "pm_stale", "umdl_stale"),
        )
        for target_id, public_id, model_id in targets:
            connection.execute(
                text(
                    "INSERT INTO model_targets "
                    "(id, public_model_id, upstream_model_id, priority, weight, "
                    "when_expr, enabled, created_at_ms) "
                    "VALUES (:id, :public_id, :model_id, 0, 0, '', 1, 0)"
                ),
                {"id": target_id, "public_id": public_id, "model_id": model_id},
            )


def test_0016_backfill_roundtrip_and_foreign_key() -> None:
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        columns = {item["name"] for item in inspect(engine).get_columns("public_models")}
        assert COLUMN in columns
        fk = next(
            item
            for item in inspect(engine).get_foreign_keys("public_models")
            if item["constrained_columns"] == [COLUMN]
        )
        assert fk["name"] == FK_NAME
        assert fk["referred_table"] == "upstream_models"
        assert fk["referred_columns"] == ["id"]
        assert (fk.get("options") or {}).get("ondelete") == "SET NULL"
        index = next(
            item
            for item in inspect(engine).get_indexes("public_models")
            if item["name"] == INDEX_NAME
        )
        assert index["column_names"] == [COLUMN] and not index["unique"]

        command.downgrade(config, "0015")
        assert current_revision(engine) == "0015"
        downgraded = inspect(engine)
        assert COLUMN not in {item["name"] for item in downgraded.get_columns("public_models")}
        assert not any(
            item["name"] == INDEX_NAME for item in downgraded.get_indexes("public_models")
        )
        assert not any(
            item["name"] == FK_NAME for item in downgraded.get_foreign_keys("public_models")
        )

        _insert_legacy_fixture(engine)
        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        with engine.connect() as connection:
            rows = dict(
                connection.execute(
                    text(f"SELECT id, {COLUMN} FROM public_models ORDER BY id")
                ).all()
            )
        assert rows == {
            "pm_ok": "umdl_ok",  # canonical name + exactly one member -> provable
            "pm_manual": None,  # never auto_generated: manual stays manual
            "pm_multi": None,  # already a combination: custom, do not claim
            "pm_renamed": None,  # operator-renamed or stale: ambiguous -> custom
            "pm_stale": None,  # old alias left behind by a past upstream rename
            "pm_zero": None,  # dangling auto row without members: conservative
        }
        # Re-running downgrade/upgrade remains lossless for ordinary columns
        # and recomputes the same deterministic backfill.
        command.downgrade(config, "0015")
        assert current_revision(engine) == "0015"
        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        with engine.connect() as connection:
            again = dict(
                connection.execute(
                    text(f"SELECT id, {COLUMN} FROM public_models ORDER BY id")
                ).all()
            )
        assert again == rows
