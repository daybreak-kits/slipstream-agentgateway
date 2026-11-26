"""Ticket 46: keyword search is a dialect-independent substring index.

The corpus below is the same on SQLite and PostgreSQL (the suite runs once per
dialect; see tests/dialect.py). Every query asserts an explicit event-id set, so
a green run on either database proves the two engines return the same ids: the
expectations are not derived from the database under test.

SQLite delegates to the FTS5 trigram tables and drip triggers created by
migration 0002; PostgreSQL uses pg_trgm GIN indexes and ILIKE. Bare keywords are
continuous character fragments (not word tokens), Chinese included.
"""

from __future__ import annotations

import json

import pytest
from sqlalchemy import text
from tests import dialect
from tests.conftest import _app_client, make_admin, new_session_token

from l04_repo.orm import (
    ApiKeyORM,
    GatewayUsageEventORM,
    UsageEventPayloadORM,
    UserORM,
)
from l06_api.deps import SESSION_COOKIE

_T = 1_735_000_000_000

#: (query, expected event ids). The same table must hold for both databases.
_QUERIES: tuple[tuple[str, set[str]], ...] = (
    # English fragments, case-insensitive.
    ("glm-5.3", {"evt_cn"}),
    ("glm", {"evt_cn"}),
    ("gl", {"evt_cn", "evt_en", "evt_mixed"}),
    ("ENGLISH", {"evt_en", "evt_mixed"}),
    ("rate", {"evt_en"}),
    ("attachment", {"evt_en", "evt_mixed"}),
    ("alpha", {"evt_en"}),
    ("mixed", {"evt_mixed"}),
    ("qwen", {"evt_mixed"}),
    # Chinese fragments of one, two and three+ characters.
    ("中文", {"evt_cn", "evt_mixed"}),
    ("超时", {"evt_cn"}),
    ("中文错", {"evt_cn"}),
    ("中文关键词", {"evt_cn"}),
    ("附件", {"evt_cn", "evt_mixed"}),
    ("并行", {"evt_cn"}),
    ("不存在", set()),
    # Mixed Chinese/English fragments and AND-combined tokens.
    ("中文 glm", {"evt_cn"}),
    ("中文 English", {"evt_mixed"}),
    ("English 中文", {"evt_mixed"}),
    ("Chat-中文", {"evt_mixed"}),
    # Symbols and punctuation are literal fragments.
    ("0.002", {"evt_symbols"}),
    ("WXYZ", {"evt_symbols"}),
    ("sk-abcd", {"evt_symbols"}),
    ("/v2:beta", {"evt_symbols"}),
    ("gpt-4.1", {"evt_en", "evt_symbols"}),
    ("gpt-4.1-mini", {"evt_en"}),
    # Event text columns: names, ids, correlation keys, error text.
    ("prod-key", {"evt_cn", "evt_en"}),
    ("team-乙", {"evt_mixed", "evt_symbols"}),
    ("trace-", {"evt_cn", "evt_en", "evt_mixed", "evt_symbols"}),
    ("evt_cn", {"evt_cn"}),
    ("key_alice", {"evt_cn", "evt_en"}),
    ("bge", {"evt_empty"}),
    # The removed stream: token is no longer a filter; it is searched as text.
    ("stream:true", set()),
    # Field tokens keep working, alone and mixed with a keyword.
    ("model:flagship", {"evt_cn"}),
    ("user:alice", {"evt_cn", "evt_en"}),
    ("user:alice 中文", {"evt_cn"}),
    ("cache>50", {"evt_cn"}),
)


def _browser(factory):
    admin_id = make_admin(factory, username="search-owner", role="admin")
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
    return client


def _seed(factory) -> None:
    with factory() as session:
        session.add(UserORM(id="usr_alice", name="alice", created_at_ms=_T))
        session.add(UserORM(id="usr_bob", name="bob", created_at_ms=_T))
        session.add(
            ApiKeyORM(
                id="key_alice",
                user_id="usr_alice",
                name="prod-key",
                prefix="sk-abcd",
                key_hash="sha256:search-alice",
                key_enc="",
                key_suffix="WXYZ",
                status="active",
                created_at_ms=_T,
            )
        )
        session.add(
            ApiKeyORM(
                id="key_bob",
                user_id="usr_bob",
                name="team-乙",
                prefix="sk-efgh",
                key_hash="sha256:search-bob",
                key_enc="",
                key_suffix="QRST",
                status="active",
                created_at_ms=_T,
            )
        )
        rows = [
            # event_id, offset, status, requested, public, req_upstream, upstream,
            # provider, key_id, key_name, error, correlation, cache_read, input
            (
                "evt_cn",
                -5000,
                200,
                "中文模型",
                "flagship",
                "glm-5.3",
                "glm-5.3",
                "并行上游",
                "key_alice",
                "prod-key",
                "上游超时：中文错误",
                "trace-cn",
                800,
                1000,
            ),
            (
                "evt_en",
                -4000,
                429,
                "gpt-4.1-mini",
                "gpt-4.1-mini",
                "gpt-4.1",
                "gpt-4.1",
                "openai-main",
                "key_alice",
                "prod-key",
                "rate limit exceeded",
                "trace-en",
                0,
                100,
            ),
            (
                "evt_mixed",
                -3000,
                200,
                "chat-中文",
                "Chat-中文-Pro",
                "qwen-max",
                "qwen-max",
                "混合上游",
                "key_bob",
                "team-乙",
                "Mixed 中文 English error",
                "trace-mixed",
                0,
                50,
            ),
            (
                "evt_symbols",
                -2000,
                200,
                "model/v2:beta",
                "model/v2:beta",
                "gpt-4.1",
                "gpt-4.1",
                "openai-main",
                "key_bob",
                "team-乙",
                "",
                "trace-sym",
                0,
                0,
            ),
            (
                "evt_empty",
                -1000,
                204,
                "embed-small",
                "embed-small",
                "bge-m3",
                "bge-m3",
                "本地推理",
                None,
                "",
                "",
                "",
                0,
                0,
            ),
        ]
        payloads = {
            "evt_cn": {"note": "附件里的中文关键词"},
            "evt_en": {"note": "english attachment alpha"},
            "evt_mixed": {"note": "中英混合附件 attachment"},
            "evt_symbols": {"cost": 0.002, "tag": "sk-abcd...WXYZ"},
        }
        for (
            event_id,
            offset,
            status,
            requested,
            public,
            req_upstream,
            upstream,
            provider,
            key_id,
            key_name,
            error,
            correlation,
            cache_read,
            input_tokens,
        ) in rows:
            session.add(
                GatewayUsageEventORM(
                    event_id=event_id,
                    started_at_ms=_T + offset,
                    completed_at_ms=_T + offset + 10,
                    duration_ms=10,
                    time_to_first_token_ms=0,
                    http_status=status,
                    requested_model=requested,
                    public_model=public,
                    request_upstream_model=req_upstream,
                    upstream_model=upstream,
                    upstream_name=provider,
                    api_key_id=key_id,
                    api_key_name=key_name,
                    input_tokens=input_tokens,
                    output_tokens=0,
                    total_tokens=input_tokens,
                    cache_read_tokens=cache_read,
                    cache_write_tokens=0,
                    error=error,
                    has_payload=event_id in payloads,
                    is_stream=False,
                    correlation_key=correlation,
                )
            )
            if event_id in payloads:
                session.add(
                    UsageEventPayloadORM(
                        event_id=event_id,
                        payload=payloads[event_id],
                        bytes=len(json.dumps(payloads[event_id], ensure_ascii=False)),
                        created_at_ms=_T,
                    )
                )
        session.commit()


def _ids(client, query: str) -> set[str]:
    response = client.get("/api/v1/logs", params={"query": query, "page_size": 100})
    assert response.status_code == 200, (query, response.status_code, response.text)
    return {item["event_id"] for item in response.json()["items"]}


@pytest.mark.parametrize(("query", "expected"), _QUERIES, ids=[q for q, _ in _QUERIES])
def test_keyword_search_returns_the_same_ids_on_every_dialect(
    query, expected, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    _seed(factory)
    assert _ids(_browser(factory), query) == expected


def test_plain_english_and_chinese_keywords_do_not_500(client, engine_and_sessionmaker):
    """The original failure: PostgreSQL raised on a plain keyword search."""
    _, factory = engine_and_sessionmaker
    _seed(factory)
    for query in ("glm", "中文", "中文关键词", "attachment"):
        response = client.get("/api/v1/logs", params={"query": query})
        assert response.status_code == 200, (query, response.status_code, response.text)


@dialect.sqlite_only("FTS5 触发器是 SQLite 专属的索引同步机制")
def test_sqlite_triggers_follow_event_and_attachment_changes(client, engine_and_sessionmaker):
    """Insert/update/delete on both source tables must move the FTS index at once."""
    engine, factory = engine_and_sessionmaker

    def search(query: str) -> set[str]:
        response = client.get("/api/v1/logs", params={"query": query, "page_size": 50})
        assert response.status_code == 200, response.text
        return {item["event_id"] for item in response.json()["items"]}

    def fts_hits(table: str, query: str) -> int:
        quoted = '"' + query.replace('"', '""') + '"'
        with engine.connect() as connection:
            return connection.execute(
                text(f"SELECT count(*) FROM {table} WHERE {table} MATCH :q"), {"q": quoted}
            ).scalar_one()

    with factory() as session:
        session.add(
            GatewayUsageEventORM(
                event_id="evt_trigger",
                started_at_ms=_T,
                completed_at_ms=_T + 10,
                duration_ms=10,
                time_to_first_token_ms=0,
                http_status=200,
                requested_model="触发测试",
                public_model="flagship",
                upstream_model="glm-5.3",
                upstream_name="并行上游",
                api_key_name="prod-key",
                input_tokens=10,
                output_tokens=0,
                total_tokens=10,
                cache_read_tokens=0,
                cache_write_tokens=0,
                error="插入关键词Alpha",
                has_payload=True,
                is_stream=False,
                correlation_key="trace-trigger",
            )
        )
        session.add(
            UsageEventPayloadORM(
                event_id="evt_trigger",
                payload={"note": "附件甲"},
                bytes=12,
                created_at_ms=_T,
            )
        )
        session.commit()

    assert search("插入关键词") == {"evt_trigger"}
    assert search("附件甲") == {"evt_trigger"}
    assert fts_hits("usage_event_fts", "插入关键词") == 1
    assert fts_hits("usage_payload_fts", "附件甲") == 1

    with factory() as session:
        event = session.get(GatewayUsageEventORM, "evt_trigger")
        assert event is not None
        event.error = "更新关键词Beta"
        session.commit()

    assert search("插入关键词") == set()
    assert search("更新关键词") == {"evt_trigger"}
    assert search("附件甲") == {"evt_trigger"}

    with factory() as session:
        payload = session.get(UsageEventPayloadORM, "evt_trigger")
        assert payload is not None
        payload.payload = {"note": "附件乙"}
        session.commit()

    assert search("附件甲") == set()
    assert search("附件乙") == {"evt_trigger"}
    assert search("更新关键词") == {"evt_trigger"}

    with factory() as session:
        payload = session.get(UsageEventPayloadORM, "evt_trigger")
        assert payload is not None
        session.delete(payload)
        session.commit()

    assert search("附件乙") == set()
    assert search("更新关键词") == {"evt_trigger"}
    assert fts_hits("usage_payload_fts", "附件乙") == 0

    with factory() as session:
        event = session.get(GatewayUsageEventORM, "evt_trigger")
        assert event is not None
        session.delete(event)
        session.commit()

    assert search("更新关键词") == set()
    assert search("触发测试") == set()
    assert fts_hits("usage_event_fts", "更新关键词") == 0
