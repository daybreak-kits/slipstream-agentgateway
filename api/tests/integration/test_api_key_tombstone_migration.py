"""Migration 0015: deleted key tombstones free the per-user name unique slot."""

from __future__ import annotations

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import delete, inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from tests import dialect

from l04_repo.base import ALEMBIC_INI, current_revision, head_revision
from l04_repo.orm import ApiKeyORM, UserORM


def _alembic_config(engine) -> Config:
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    config.attributes["sqlalchemy_url"] = engine.url.render_as_string(hide_password=False)
    return config


def test_0015_partial_unique_index_and_downgrade_roundtrip() -> None:
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0014")
        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        inspector = inspect(engine)
        assert not any(
            set(item["column_names"]) == {"user_id", "name"}
            for item in inspector.get_unique_constraints("api_keys")
        )
        index = next(
            item
            for item in inspector.get_indexes("api_keys")
            if item["name"] == "uq_api_keys_user_name"
        )
        assert index["unique"]
        assert set(index["column_names"]) == {"user_id", "name"}
        with engine.connect() as connection:
            ddl = connection.execute(
                text(
                    "SELECT sql FROM sqlite_master "
                    "WHERE type = 'index' AND name = 'uq_api_keys_user_name'"
                )
            ).scalar_one()
        assert "deleted" in ddl

        with Session(engine) as session:
            session.add(UserORM(id="usr_mig", name="迁移测试", created_at_ms=0))
            session.flush()
            session.add_all(
                [
                    ApiKeyORM(
                        id="key_old",
                        user_id="usr_mig",
                        name="密钥 1",
                        prefix="sk-",
                        key_hash="sha256:old",
                        key_suffix="0001",
                        status="deleted",
                        created_at_ms=1,
                    ),
                    ApiKeyORM(
                        id="key_new",
                        user_id="usr_mig",
                        name="密钥 1",
                        prefix="sk-",
                        key_hash="sha256:new",
                        key_suffix="0002",
                        status="active",
                        created_at_ms=2,
                    ),
                ]
            )
            session.commit()
            session.add(
                ApiKeyORM(
                    id="key_dup",
                    user_id="usr_mig",
                    name="密钥 1",
                    prefix="sk-",
                    key_hash="sha256:dup",
                    key_suffix="0003",
                    status="active",
                    created_at_ms=3,
                )
            )
            with pytest.raises(IntegrityError):
                session.commit()
            session.rollback()
            session.execute(delete(ApiKeyORM))
            session.execute(delete(UserORM).where(UserORM.id == "usr_mig"))
            session.commit()

        command.downgrade(config, "0014")
        assert current_revision(engine) == "0014"
        assert any(
            set(item["column_names"]) == {"user_id", "name"}
            for item in inspect(engine).get_unique_constraints("api_keys")
        )
        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
