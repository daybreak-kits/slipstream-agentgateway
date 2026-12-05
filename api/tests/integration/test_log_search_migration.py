"""Ticket 46: migration 0002 builds the full-text index on empty and existing 0001 schemas.

The suite exercises both database dialects (tests/dialect.py). The same test
therefore upgrades an empty SQLite file and an empty PostgreSQL database to
0001, seeds rows, upgrades to head, and checks that the new index finds the rows
that predate it - a backfill, not just a trigger on future writes.
"""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import insert, select, text
from sqlalchemy.orm import sessionmaker
from tests import dialect

from l04_repo.base import ALEMBIC_INI, current_revision, head_revision, init_db
from l04_repo.orm import GatewayUsageEventORM, UsageEventPayloadORM
from l05_service import log_query

_T = 1_735_000_000_000


def _alembic_config(engine) -> Config:
    config = Config(str(ALEMBIC_INI))
    config.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
    config.attributes["sqlalchemy_url"] = engine.url.render_as_string(hide_password=False)
    return config


def _insert_legacy_event(
    engine, *, event_id: str, correlation_key: str, requested_model: str
) -> None:
    """Insert a 0001/0002-era usage row without the review-12 columns.

    The ORM now carries is_auth_failure/source fields, but this row must exist
    before migration 0006 so the test still proves the FTS backfill, not a
    post-head insert.
    """
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO gateway_usage_events "
                "(event_id, started_at_ms, completed_at_ms, duration_ms, "
                "time_to_first_token_ms, http_status, requested_model, public_model, "
                "request_upstream_model, upstream_model, upstream_name, api_key_name, "
                "input_tokens, output_tokens, total_tokens, cache_read_tokens, "
                "cache_write_tokens, error, has_payload, is_stream, correlation_key, "
                "ingested_at_ms, cost_status, cost_currency, charge_status, charge_currency) "
                "VALUES (:event_id, :started, :completed, 10, 0, 200, :requested, "
                "'legacy-flagship', '', 'glm-5.3', '旧上游', '', 1, 0, 1, 0, 0, "
                "'升级前错误', :has_payload, :is_stream, :corr, :started, '', '', '', '')"
            ),
            {
                "event_id": event_id,
                "started": _T,
                "completed": _T + 10,
                "requested": requested_model,
                "corr": correlation_key,
                # PostgreSQL rejects integers for boolean columns; SQLite adapts bools.
                "has_payload": True,
                "is_stream": False,
            },
        )


def _keyword_ids(engine, keyword: str) -> set[str]:
    factory = sessionmaker(bind=engine, expire_on_commit=False, future=True)
    clauses = log_query.keyword_filter_clauses([keyword], dialect=engine.dialect.name)
    with factory() as session:
        return set(session.scalars(select(GatewayUsageEventORM.event_id).where(*clauses)).all())


def _index_names(engine) -> set[str]:
    with engine.connect() as connection:
        if engine.dialect.name == "sqlite":
            rows = connection.execute(
                text("SELECT name FROM sqlite_master WHERE type IN ('table', 'trigger', 'index')")
            )
            return {row[0] for row in rows}
        rows = connection.execute(text("SELECT indexname FROM pg_indexes"))
        return {row[0] for row in rows}


def _index_columns(engine, name: str) -> list[str]:
    """Column list of one B-tree index, in definition order, on both dialects."""
    with engine.connect() as connection:
        if engine.dialect.name == "sqlite":
            rows = connection.execute(text(f"PRAGMA index_info({name})")).all()
            return [row[2] for row in rows]
        definition = connection.execute(
            text("SELECT indexdef FROM pg_indexes WHERE indexname = :name"), {"name": name}
        ).scalar_one()
        inside = definition.split("(", 1)[1].rsplit(")", 1)[0]
        return [part.strip() for part in inside.split(",")]


def test_migration_head_matches_the_initialized_database(engine_and_sessionmaker):
    engine, _ = engine_and_sessionmaker
    assert current_revision(engine) == head_revision()


def test_upgrade_from_0001_backfills_the_index():
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0001")
        assert current_revision(engine) == "0001"

        _insert_legacy_event(
            engine,
            event_id="evt_old",
            correlation_key="trace-old",
            requested_model="迁移前中文记录",
        )
        # 只升到 0001 时不能用 ORM 写行（ORM 行带全部当前列）；用 Core insert
        # 只给 0001 就存在的列，JSON 列仍按方言正确绑定。
        with engine.begin() as connection:
            connection.execute(
                insert(UsageEventPayloadORM).values(
                    event_id="evt_old",
                    payload={"note": "迁移前附件正文"},
                    bytes=24,
                    created_at_ms=_T,
                )
            )

        command.upgrade(config, "head")
        assert current_revision(engine) == head_revision()

        names = _index_names(engine)
        if engine.dialect.name == "sqlite":
            assert "usage_event_fts" in names
            assert "usage_payload_fts" in names
            assert "gateway_usage_events_fts_ai" in names
            assert "gateway_usage_events_fts_au" in names
            assert "gateway_usage_events_fts_ad" in names
            assert "usage_event_payloads_fts_ai" in names
            assert "usage_event_payloads_fts_au" in names
            assert "usage_event_payloads_fts_ad" in names
        else:
            with engine.connect() as connection:
                assert (
                    connection.execute(
                        text("SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm'")
                    ).scalar_one()
                    == 1
                )
            expected = {
                "ix_gateway_usage_events_trgm_requested_model",
                "ix_gateway_usage_events_trgm_public_model",
                "ix_gateway_usage_events_trgm_request_upstream_model",
                "ix_gateway_usage_events_trgm_upstream_model",
                "ix_gateway_usage_events_trgm_upstream_name",
                "ix_gateway_usage_events_trgm_api_key_id",
                "ix_gateway_usage_events_trgm_api_key_name",
                "ix_gateway_usage_events_trgm_error",
                "ix_gateway_usage_events_trgm_correlation_key",
                "ix_gateway_usage_events_trgm_event_id",
                "ix_usage_event_payloads_trgm_payload",
            }
            assert expected <= names

        # Rows written before the index existed are found after the upgrade.
        assert _keyword_ids(engine, "迁移前中文") == {"evt_old"}
        assert _keyword_ids(engine, "迁移前附件") == {"evt_old"}
        assert _keyword_ids(engine, "legacy") == {"evt_old"}

        # Writes after the upgrade are indexed too (trigger on SQLite, GIN on PG).
        factory = sessionmaker(bind=engine, expire_on_commit=False, future=True)
        with factory() as session:
            session.add(
                GatewayUsageEventORM(
                    event_id="evt_new",
                    started_at_ms=_T + 1,
                    completed_at_ms=_T + 11,
                    duration_ms=10,
                    time_to_first_token_ms=0,
                    http_status=200,
                    requested_model="升级后中文记录",
                    public_model="glm-5.3",
                    upstream_model="glm-5.3",
                    upstream_name="新上游",
                    input_tokens=1,
                    output_tokens=0,
                    total_tokens=1,
                    error="",
                    has_payload=False,
                    correlation_key="trace-new",
                )
            )
            session.commit()
        assert _keyword_ids(engine, "升级后中文") == {"evt_new"}


def test_0002_adds_the_my_spend_index_and_removes_it_on_downgrade():
    """票47 丙-2: the report index ships in the same 0002 revision as the search index.

    It serves bills.my_spend: every one of its four GROUP BY queries filters the
    window on started_at_ms and, for a scoped caller, charges a visible-user list
    on charge_user_id - a composite (charge_user_id, started_at_ms) index answers
    that as one seek per user instead of a full scan of the window.
    """
    with dialect.empty_control_plane_engine() as engine:
        config = _alembic_config(engine)
        command.upgrade(config, "0001")
        assert "ix_gateway_usage_events_charge_user_started" not in _index_names(engine)

        command.upgrade(config, "head")
        names = _index_names(engine)
        assert "ix_gateway_usage_events_charge_user_started" in names
        assert _index_columns(engine, "ix_gateway_usage_events_charge_user_started") == [
            "charge_user_id",
            "started_at_ms",
        ]

        command.downgrade(config, "0001")
        assert "ix_gateway_usage_events_charge_user_started" not in _index_names(engine)
        assert current_revision(engine) == "0001"


def test_empty_database_upgrades_straight_to_the_search_index():
    with dialect.empty_control_plane_engine() as engine:
        init_db(engine)
        assert current_revision(engine) == head_revision()
        names = _index_names(engine)
        if engine.dialect.name == "sqlite":
            assert {"usage_event_fts", "usage_payload_fts"} <= names
        else:
            assert "ix_usage_event_payloads_trgm_payload" in names
