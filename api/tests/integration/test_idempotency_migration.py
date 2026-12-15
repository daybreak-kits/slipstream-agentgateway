"""票 172：迁移 0013 建幂等键表，降级可回滚。

表是「按操作者 + 键」唯一的一次写入结果存根：重建之后同一张表还成立，
所以降级只删表、不删数据以外的结构。这里同时钉住表名与索引名，
迁移与 ORM 声明不一致时先红。
"""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import inspect, text
from tests import dialect

from l04_repo.base import ALEMBIC_INI, current_revision, head_revision

TABLE = "idempotency_keys"
TTL_INDEX = "ix_idempotency_keys_expires"


def _alembic_config(engine) -> Config:
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    config.attributes["sqlalchemy_url"] = engine.url.render_as_string(hide_password=False)
    return config


def _table_names(engine) -> set[str]:
    return set(inspect(engine).get_table_names())


def _index_names(engine) -> set[str]:
    with engine.connect() as connection:
        if engine.dialect.name == "sqlite":
            rows = connection.execute(text("PRAGMA index_list(" + TABLE + ")"))
            return {row[1] for row in rows}
        rows = connection.execute(
            text("SELECT indexname FROM pg_indexes WHERE tablename = '" + TABLE + "'")
        )
        return {row[0] for row in rows}


def test_0013_adds_the_idempotency_table_and_downgrade_drops_it() -> None:
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0012")
        assert TABLE not in _table_names(engine)

        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()
        assert TABLE in _table_names(engine)
        columns = {column["name"] for column in inspect(engine).get_columns(TABLE)}
        assert {"id", "actor_id", "key", "operation", "fingerprint", "response_json"} <= columns
        assert {"created_at_ms", "expires_at_ms"} <= columns
        assert TTL_INDEX in _index_names(engine)

        command.downgrade(config, "0012")
        assert current_revision(engine) == "0012"
        assert TABLE not in _table_names(engine)
