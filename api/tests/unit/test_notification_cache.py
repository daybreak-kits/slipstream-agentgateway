"""The notification TTL cache itself (W16 ticket 146).

The integration tests drive it through the routes; this one pins the rule the
routes cannot show in-process: an entry lives exactly ttl_ms and then goes
away on its own, so a fact nobody invalidated still stops being served. The
clock is an argument, never read from the wall, which is why these assertions
need no sleeping.
"""

from __future__ import annotations

import pytest

from l05_service.notification_cache import TTL_MS, NotificationCache


def test_an_entry_is_served_until_its_ttl_ends():
    cache = NotificationCache(ttl_ms=30_000)
    cache.put(1_000, ["a"])

    assert cache.get(1_000) == ["a"]
    assert cache.get(30_999) == ["a"]
    assert cache.get(31_000) is None, "到期时刻起不再提供旧值"
    assert len(cache) == 0, "过期条目在读取时被丢弃"


def test_clear_drops_the_entry_immediately():
    cache = NotificationCache()
    cache.put(0, ["a"])
    assert len(cache) == 1

    cache.clear()

    assert cache.get(0) is None
    assert len(cache) == 0


def test_a_new_value_replaces_the_old_one_and_restarts_the_ttl():
    cache = NotificationCache(ttl_ms=10)
    cache.put(0, ["a"])
    cache.put(5, ["b"])

    assert cache.get(5) == ["b"]
    assert cache.get(14) == ["b"]
    assert cache.get(15) is None


def test_the_default_ttl_stays_inside_the_ticket_window():
    """The ticket asks for 30 to 60 seconds; the short end shows changes sooner."""
    assert 30_000 <= TTL_MS <= 60_000


def test_a_non_positive_ttl_is_refused():
    with pytest.raises(ValueError):
        NotificationCache(ttl_ms=0)
