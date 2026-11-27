"""Unit coverage for the process-local report cache (W6 ticket 71)."""

from __future__ import annotations

import pytest

from l05_service import report_cache


def test_lru_evicts_the_oldest_entry_at_capacity() -> None:
    cache = report_cache.ReportCache(capacity=2)
    cache.put(("a",), 1)
    cache.put(("b",), 2)
    cache.put(("c",), 3)
    assert len(cache) == 2
    assert cache.get(("a",)) is None
    assert cache.get(("b",)) == 2
    assert cache.get(("c",)) == 3


def test_hit_counts_as_recent_so_the_other_entry_goes_first() -> None:
    cache = report_cache.ReportCache(capacity=2)
    cache.put(("a",), 1)
    cache.put(("b",), 2)
    assert cache.get(("a",)) == 1
    cache.put(("c",), 3)
    assert cache.get(("a",)) == 1
    assert cache.get(("b",)) is None


def test_default_capacity_is_the_ticket_budget() -> None:
    assert report_cache.MAX_ENTRIES == 200
    assert report_cache.ReportCache().capacity == 200


def test_clear_drops_everything() -> None:
    cache = report_cache.ReportCache()
    cache.put(("a",), 1)
    cache.clear()
    assert len(cache) == 0
    assert cache.get(("a",)) is None


def test_capacity_must_be_positive() -> None:
    with pytest.raises(ValueError):
        report_cache.ReportCache(capacity=0)


def test_scope_key_separates_unrestricted_and_each_subtree() -> None:
    unrestricted = report_cache.scope_key(None)
    one = report_cache.scope_key(frozenset({"usr_a"}))
    two = report_cache.scope_key(frozenset({"usr_a", "usr_b"}))
    assert len({unrestricted, one, two}) == 3
    # Order and container type never change the fingerprint; the empty scope is
    # its own value (a login whose user row vanished sees nothing).
    assert report_cache.scope_key({"usr_a"}) == one
    assert report_cache.scope_key(frozenset()) == report_cache.scope_key([])
    assert report_cache.scope_key(frozenset()) not in (unrestricted, one)


def test_scope_key_never_collides_on_the_join_separator() -> None:
    """Length-prefixed ids: no id content can imitate a second id."""
    assert report_cache.scope_key({"a", "b"}) != report_cache.scope_key(
        {"a" + report_cache._SCOPE_SEP + "1:b"}
    )


def test_make_key_carries_route_user_scope_and_every_parameter() -> None:
    base = report_cache.make_key("overview", "usr_a", "all", {"from_ms": 0, "to_ms": 1})
    assert report_cache.make_key("latency", "usr_a", "all", {"from_ms": 0, "to_ms": 1}) != base
    assert report_cache.make_key("overview", "usr_b", "all", {"from_ms": 0, "to_ms": 1}) != base
    assert report_cache.make_key("overview", "usr_a", "scope:x", {"from_ms": 0, "to_ms": 1}) != base
    assert report_cache.make_key("overview", "usr_a", "all", {"from_ms": 0, "to_ms": 2}) != base
    # Parameter order does not create a second key for the same request.
    assert report_cache.make_key(
        "overview", "usr_a", "all", {"to_ms": 1, "from_ms": 0}
    ) == base
