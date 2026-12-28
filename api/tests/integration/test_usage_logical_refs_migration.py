"""W6 ticket 70: migration 0003 turns the two model references into logical ones.

The delete request must not cascade through the usage history any more (see
ADR-033 and the W6 baseline numbers), so 0003 drops the two ON DELETE CASCADE
foreign keys of gateway_usage_events while keeping the api_key reference and the
full-text search exactly as 0002 built them.
"""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import func, select, text
from sqlalchemy.orm import sessionmaker
from tests import dialect

from l01_core.crypto import SecretBox
from l04_repo.base import ALEMBIC_INI, current_revision
from l04_repo.orm import GatewayUsageEventORM, UpstreamModelORM
from l05_service import crud, log_query

_T = 1_735_000_000_000


def _alembic_config(engine) -> Config:
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    config.attributes["sqlalchemy_url"] = engine.url.render_as_string(hide_password=False)
    return config


def _insert_legacy_event(
    engine,
    *,
    event_id: str,
    public_model: str = "",
    upstream_model: str = "",
    upstream_name: str = "",
    requested_model: str = "",
    correlation_key: str = "",
    upstream_model_id: str | None = None,
) -> None:
    """Insert a pre-0006 usage row; the ORM now carries review-12 columns."""
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO gateway_usage_events "
                "(event_id, started_at_ms, completed_at_ms, duration_ms, "
                "time_to_first_token_ms, http_status, requested_model, public_model, "
                "request_upstream_model, upstream_model, upstream_name, api_key_name, "
                "input_tokens, output_tokens, total_tokens, cache_read_tokens, "
                "cache_write_tokens, error, has_payload, is_stream, correlation_key, "
                "upstream_model_id, ingested_at_ms, cost_status, cost_currency, "
                "charge_status, charge_currency) "
                "VALUES (:event_id, :started, :started, 0, 0, 200, :requested, :public, "
                "'', :upstream, :upstream_name, '', 0, 0, 0, 0, 0, '', "
                ":has_payload, :is_stream, :corr, :model_id, :started, '', '', '', '')"
            ),
            {
                "event_id": event_id,
                "started": _T,
                "public": public_model,
                "upstream": upstream_model,
                "upstream_name": upstream_name,
                "requested": requested_model,
                "corr": correlation_key,
                "model_id": upstream_model_id,
                # PostgreSQL rejects integers for boolean columns; SQLite adapts bools.
                "has_payload": False,
                "is_stream": False,
            },
        )


def _referenced_tables(engine) -> set[str]:
    """Tables the event columns still point at through a database foreign key."""
    with engine.connect() as connection:
        if engine.dialect.name == "sqlite":
            rows = connection.execute(text("PRAGMA foreign_key_list(gateway_usage_events)"))
            return {row[2] for row in rows}
        rows = connection.execute(
            text(
                "SELECT target.relname FROM pg_constraint c "
                "JOIN pg_class source ON source.oid = c.conrelid "
                "JOIN pg_class target ON target.oid = c.confrelid "
                "WHERE source.relname = 'gateway_usage_events' AND c.contype = 'f'"
            )
        )
        return {row[0] for row in rows}


def _keyword_ids(engine, keyword: str) -> set[str]:
    factory = sessionmaker(bind=engine, expire_on_commit=False, future=True)
    clauses = log_query.keyword_filter_clauses([keyword], dialect=engine.dialect.name)
    with factory() as session:
        return set(session.scalars(select(GatewayUsageEventORM.event_id).where(*clauses)).all())


def test_0003_drops_the_two_model_foreign_keys_and_keeps_the_rest():
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0002")
        assert {"public_models", "upstream_models"} <= _referenced_tables(engine)

        command.upgrade(config, "0003")
        assert current_revision(engine) == "0003"
        tables = _referenced_tables(engine)
        assert "public_models" not in tables
        assert "upstream_models" not in tables
        # The connection-key reference is still enforced (SET NULL on delete).
        assert "api_keys" in tables

        # Downgrade restores the cascade (the SQLite path rebuilds the FTS too).
        command.downgrade(config, "0002")
        assert current_revision(engine) == "0002"
        assert {"public_models", "upstream_models"} <= _referenced_tables(engine)


def test_0003_rebuild_keeps_searching_rows_written_before_it():
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0002")
        _insert_legacy_event(
            engine,
            event_id="evt_before",
            public_model="历史公开名",
            upstream_model="历史上游模型",
            upstream_name="历史上游",
            requested_model="历史请求名",
            correlation_key="trace-before",
        )

        command.upgrade(config, "0003")
        assert _keyword_ids(engine, "历史上游模型") == {"evt_before"}
        assert _keyword_ids(engine, "trace-before") == {"evt_before"}


def test_deleting_the_model_row_leaves_the_history_in_place():
    """The split ADR-033 asks for: configuration goes, the event row stays."""
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        # ORM 行带全部当前列（W11 起含 modelsdev_*），必须升到 head 才能落库；
        # 0003 的「事件外键改逻辑引用」在 head 里原样保留，断言不受影响。
        command.upgrade(config, "head")
        factory = sessionmaker(bind=engine, expire_on_commit=False, future=True)
        with factory() as session:
            upstream = crud.create_upstream(
                session,
                base_url="https://api.example/v1",
                api_style="openai_chat",
                api_key="sk-upstream-secret",
                secret_box=SecretBox("test-secret"),
                actor="pytest",
            )
            model = UpstreamModelORM(
                id="umdl-logical",
                upstream_id=upstream.id,
                name="logical-ref-model",
                model_type="chat",
                created_at_ms=_T,
                updated_at_ms=_T,
            )
            session.add(model)
            session.commit()

        _insert_legacy_event(
            engine,
            event_id="evt_kept",
            upstream_model_id="umdl-logical",
            upstream_model="logical-ref-model",
        )

        with factory() as session:
            session.delete(session.get(UpstreamModelORM, "umdl-logical"))
            session.commit()

            assert session.scalar(select(func.count()).select_from(UpstreamModelORM)) == 0
            kept = session.scalar(
                select(GatewayUsageEventORM.upstream_model_id).where(
                    GatewayUsageEventORM.event_id == "evt_kept"
                )
            )
            assert kept == "umdl-logical"
