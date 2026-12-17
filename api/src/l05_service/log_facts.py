"""Neutral facts read from a normalized usage row.

These helpers sit between the repository rows and both the log query matcher
and the HTTP item assembly. They contain no SQL pushdown and no query syntax;
the other consumers (item mapping, detail drawer, parity tests) read the same
facts without re-deriving them.
"""

from __future__ import annotations

import json

from sqlalchemy import select
from sqlalchemy.orm import Session

from l04_repo.orm import ApiKeyORM, GatewayUsageEventORM, UserORM
from l05_service import client_keys


def raw_of(payload: str | dict | None) -> dict:
    """Parsed raw attachment; {} when absent or malformed.

    Payloads live in usage_event_payloads as JSON (JSONB on PostgreSQL), so the
    caller may pass either the decoded object or its JSON text. Diagnostic
    attachment only (ADR-029): keyword search rides it, but every product fact
    below is a neutral column the adapter normalized at ingest time.
    """
    if isinstance(payload, dict):
        return payload
    try:
        value = json.loads(payload or "{}")
    except (TypeError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def stream_verdict(row: GatewayUsageEventORM) -> bool:
    """Adapter verdict wins; without one, a TTFT marks the stream (neutral rule)."""
    if row.is_stream is not None:
        return bool(row.is_stream)
    return (row.time_to_first_token_ms or 0) > 0


def cache_ratio_tenths(
    input_tokens: int | None,
    cache_read_tokens: int | None,
    cache_write_tokens: int | None,
) -> int | None:
    """Cache hit ratio in tenths of a percent, or None when nothing was cached.

    Ruling 2026-12-17 (ticket 190): the cache column is read + write, and the
    value is rounded half away from zero (half-up). The integer expression below
    is floor(cache*1000/denominator + 0.5) for positive counts, so the same
    rounded value can be rendered in SQL (log_query._cache_min_clause) and in
    Python without the two sides disagreeing on a tie: round(6.25, 1) is 6.2
    (banker's) while the SQL filter has always scored the tie as 63 tenths.

    Denominator basis (GLOSSARY §5 缓存命中率: 缓 ÷（入 + 缓）, 入为净输入):
    input_tokens is the cache-folded figure (input = net + cache), so the
    denominator is input itself — net input plus the read+write cache. Only when
    a vendor reports cache in parallel (cache > input) is input already the net
    figure and the denominator adds the cache, exactly the ledger's containment
    rule that cache_ratio() has always followed.
    """
    cached = (cache_read_tokens or 0) + (cache_write_tokens or 0)
    if cached <= 0:
        return None
    prompt = input_tokens or 0
    denominator = prompt if prompt >= cached else prompt + cached
    if denominator <= 0:
        return None
    # floor(cache*1000/denominator + 0.5) without float rounding.
    return (cached * 2000 + denominator) // (2 * denominator)


def cache_ratio_of(
    input_tokens: int | None,
    cache_read_tokens: int | None,
    cache_write_tokens: int | None,
) -> float | None:
    """The same ratio in percent, for a row or an already-summed report window."""
    tenths = cache_ratio_tenths(input_tokens, cache_read_tokens, cache_write_tokens)
    return None if tenths is None else tenths / 10.0


def cache_ratio(row: GatewayUsageEventORM) -> float | None:
    """Cache hit ratio in percent; the row field and the cache>N filter share it."""
    return cache_ratio_of(row.input_tokens, row.cache_read_tokens, row.cache_write_tokens)


def identity_tables(session: Session) -> tuple[dict[str, ApiKeyORM], dict[str, UserORM]]:
    keys = {row.id: row for row in session.scalars(select(ApiKeyORM)).all()}
    users = {row.id: row for row in session.scalars(select(UserORM)).all()}
    return keys, users


def identity_of(
    event_key_id: str | None,
    keys: dict[str, ApiKeyORM],
    users: dict[str, UserORM],
) -> tuple[str, str, str]:
    """(user_id, user_name, masked key) for one event; blanks when the key is gone."""
    key = keys.get(event_key_id or "")
    if key is None:
        return "", "", ""
    user = users.get(key.user_id)
    return (
        key.user_id,
        user.name if user is not None else "",
        client_keys.mask_of(key.prefix, key.key_suffix),
    )
