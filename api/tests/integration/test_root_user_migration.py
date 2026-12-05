"""0009：已有根用户的显示名从 D 改成 Admin，登录名与子树保持不变。

迁移只碰 parent_user_id IS NULL 的根行；普通用户（哪怕名字也叫 D）不能
被误改，否则会出现第二个“根”。
"""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.orm import sessionmaker
from tests import dialect

from l04_repo.base import ALEMBIC_INI, current_revision, head_revision
from l05_service import user_tree

_INSERT_USER = text(
    "INSERT INTO users ("
    "id, name, username, password_hash, balance_micro, role, parent_user_id, "
    "status, preferences_json, version, created_at_ms, updated_at_ms"
    ") VALUES ("
    ":id, :name, :username, '', 0, NULL, :parent, 'active', '{}', 1, 1, 1"
    ")"
)


def _alembic_config(engine) -> Config:
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    config.attributes["sqlalchemy_url"] = engine.url.render_as_string(hide_password=False)
    return config


def _users(engine) -> list[tuple[str, str, str | None, str | None]]:
    with engine.connect() as connection:
        return [
            (row.id, row.name, row.username, row.parent_user_id)
            for row in connection.execute(
                text("SELECT id, name, username, parent_user_id FROM users ORDER BY id")
            )
        ]


def test_database_is_at_the_shipped_head(engine_and_sessionmaker):
    """钉行为不钉编号：加新迁移时不需要回来改这个测试。"""
    engine, _ = engine_and_sessionmaker
    assert current_revision(engine) == head_revision()


def test_legacy_root_is_renamed_and_the_login_name_is_kept():
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0008")

        with engine.begin() as connection:
            connection.execute(
                _INSERT_USER,
                {
                    "id": "usr_root",
                    "name": "D",
                    "username": "admin",
                    "parent": None,
                },
            )
            # 普通用户也可以叫 D；迁移不能把它一起改掉。
            connection.execute(
                _INSERT_USER,
                {
                    "id": "usr_child",
                    "name": "D",
                    "username": "child-d",
                    "parent": "usr_root",
                },
            )

        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()

        assert _users(engine) == [
            ("usr_child", "D", "child-d", "usr_root"),
            ("usr_root", "Admin", "admin", None),
        ]

        # 服务启动流程再跑一次也不会造第二个根。
        factory = sessionmaker(bind=engine, expire_on_commit=False, future=True)
        with factory() as session:
            root = user_tree.ensure_root_user(session)
            session.commit()
            assert root.id == "usr_root"
            assert root.name == "Admin"
        assert [row[0] for row in _users(engine) if row[3] is None] == ["usr_root"]


def test_downgrade_restores_the_legacy_display_name():
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0008")
        with engine.begin() as connection:
            connection.execute(
                _INSERT_USER,
                {
                    "id": "usr_root",
                    "name": "D",
                    "username": "admin",
                    "parent": None,
                },
            )
        command.upgrade(config, "head")
        command.downgrade(config, "0008")
        assert current_revision(engine) == "0008"
        assert _users(engine) == [("usr_root", "D", "admin", None)]
