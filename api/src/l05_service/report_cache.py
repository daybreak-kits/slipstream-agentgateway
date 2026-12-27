"""Process-local report cache, refreshed by the usage pull (W6 ticket 71).

The dashboard's four cards pay for the same expensive scans every time they are
opened, and the numbers cannot change between two usage pulls: events only enter
the control plane through `l05_service.usage_pull` (the UI prints the actual
configured interval, default 10 seconds), so a result computed once stays
correct until the next successful pull clears this cache.

Invariants:

* **Key = every request parameter + the login's user id + the resolved user
  scope + the report's market context.** Two customers can never read each
  other's numbers, and an admin's "every user" scope (`"all"`) is a different
  key from any restricted scope, even for the same account. `scope_key` hashes
  the visible-id set so a permission change that widens or narrows the subtree
  misses instead of serving a stale slice. `market_key` adds the active report
  currency and a canonical digest of every effective USD rate, so a currency or
  FX change can never replay amounts converted under another context.
* **Only the payload is cached, never the permission-filtered body.** Amount
  keys are stripped per request by `l06_api.money_filter` from the caller's
  current permissions, so a role change takes effect on the next request even
  when the payload is a cache hit.
* **Cleared, not expired.** `clear_report_cache` runs after a successful
  usage pull, after a 待补价 reprice, after a background cleanup deleted rows,
  and when the report currency or any effective FX rate changes. Budget is a
  hard LRU count (`MAX_ENTRIES`), so a long-running process cannot grow without bound.

The cache is per process on purpose: the console runs as one API process, and a
multi-process deployment would still be correct, just with one copy per worker.
"""

from __future__ import annotations

import hashlib
import json
import threading
from collections import OrderedDict
from collections.abc import Iterable, Mapping
from typing import Any

#: Ticket 71: at most 200 payloads stay resident in one process.
MAX_ENTRIES = 200

#: Separator between the length-prefixed scope ids; the length prefix makes the
#: encoding injective, so no id content can imitate a second id.
_SCOPE_SEP = ","


class ReportCache:
    """A small thread-safe LRU: hit, put, clear, bounded by entry count.

    FastAPI runs synchronous endpoints in a thread pool, so every mutation
    takes the lock; reads return the stored object itself (payloads are only
    read after storage - routes build a fresh dict per computation).
    """

    def __init__(self, capacity: int = MAX_ENTRIES) -> None:
        if capacity < 1:
            raise ValueError("report cache capacity must be positive")
        self._capacity = int(capacity)
        self._lock = threading.Lock()
        self._items: OrderedDict[tuple[Any, ...], Any] = OrderedDict()

    @property
    def capacity(self) -> int:
        return self._capacity

    def get(self, key: tuple[Any, ...]) -> Any | None:
        with self._lock:
            try:
                value = self._items[key]
            except KeyError:
                return None
            self._items.move_to_end(key)
            return value

    def put(self, key: tuple[Any, ...], value: Any) -> None:
        with self._lock:
            self._items[key] = value
            self._items.move_to_end(key)
            while len(self._items) > self._capacity:
                self._items.popitem(last=False)

    def clear(self) -> None:
        with self._lock:
            self._items.clear()

    def __len__(self) -> int:
        with self._lock:
            return len(self._items)

    def keys(self) -> list[tuple[Any, ...]]:
        """Snapshot of the keys, oldest first (tests and diagnostics only)."""
        with self._lock:
            return list(self._items)


#: The process-wide cache the report routes read and the pull clears.
REPORT_CACHE = ReportCache()


def scope_key(visible_ids: Iterable[str] | None) -> str:
    """Stable fingerprint of one principal's user scope ("all" = unrestricted)."""
    if visible_ids is None:
        return "all"
    joined = _SCOPE_SEP.join(
        f"{len(text)}:{text}" for text in sorted(str(item) for item in visible_ids)
    )
    return "scope:" + hashlib.sha1(joined.encode("utf-8")).hexdigest()[:16]


def make_key(
    route: str,
    user_id: str,
    scope: str,
    params: Mapping[str, Any],
) -> tuple[Any, ...]:
    """Cache key: route, login id, scope fingerprint and every request parameter.

    Parameters are stringified so `0`/`"0"` and `None`/`""` stay
    distinct; the tuple is ordered by name so callers cannot build the same
    request into two keys by passing the arguments in another order.
    """
    return (
        route,
        str(user_id or ""),
        scope,
        tuple(sorted((str(name), str(value)) for name, value in params.items())),
    )


def market_key(report_currency: str, usd_rates: Mapping[str, int]) -> tuple[str, str]:
    """Report currency plus a canonical digest of all effective USD rates.

    Only effective rate values enter the digest: metadata such as ``as_of``
    or ``source`` cannot change converted numbers. Adding, removing or changing
    any stored quote changes the digest, even if no current event uses it.
    """
    currency = str(report_currency or "").strip().upper() or "USD"
    canonical = json.dumps(
        [[str(code), int(rate)] for code, rate in sorted(usd_rates.items())],
        separators=(",", ":"),
        ensure_ascii=False,
    )
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]
    return currency, digest


def get(key: tuple[Any, ...]) -> Any | None:
    return REPORT_CACHE.get(key)


def put(key: tuple[Any, ...], value: Any) -> Any:
    """Store and return the value, so routes can `return report_cache.put(...)`."""
    REPORT_CACHE.put(key, value)
    return value


def clear_report_cache() -> None:
    """Drop every cached report; the next request recomputes from the database."""
    REPORT_CACHE.clear()


def size() -> int:
    return len(REPORT_CACHE)
