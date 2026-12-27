"""Process-local TTL cache for the derived notification list (W16 ticket 146).

The notification list is derived from facts on every request (config revisions,
job rows, usage events, users). Two of those reads walk the largest table in the
deployment (the 待补价 count and its newest timestamp), so a console that asks
once a minute pays for the same scans once a minute even when nothing changed.

Shape follows `l05_service.report_cache` - one process-wide object, a lock on
every access - but the expiry rule is deliberately different: the report cache
is cleared explicitly and never expires, this one also drops its entry after
`TTL_MS` on its own, so a fact nobody remembered to invalidate still goes away.
Both rules run: the write paths that change a notification clear it immediately
(usage pull, reprice, config apply/rollback, balance movement, job run), and
anything else lives at most `TTL_MS`.

The cache is keyed (ADR-072): the global admin list and each member's scoped
subtree list live in separate entries, so a member can never hit the global
entry (or another role's/tenant's entry). The default key keeps direct unit
tests and legacy callers on the global entry. Every entry stores the computed
list; callers get a copy so a route cannot mutate what the next request reads.
"""

from __future__ import annotations

import threading
from collections.abc import Hashable
from typing import Any

#: The deployment-wide list (all-permission/admin scope); direct callers use it too.
GLOBAL_KEY: Hashable = ("global",)

#: W16 ticket 146 asks for 30 to 60 seconds; the short end keeps an unhandled
#: change (nothing cleared the cache) visible sooner.
TTL_MS = 30_000


class NotificationCache:
    """A keyed TTL cache; each entry expires `ttl_ms` after it was written.

    FastAPI runs synchronous endpoints in a thread pool, so every access takes
    the lock. `get` needs the caller's clock: tests drive time explicitly and
    the production path passes `now_ms()`, so nothing here reads a clock.
    """

    def __init__(self, ttl_ms: int = TTL_MS) -> None:
        if ttl_ms < 1:
            raise ValueError("notification cache ttl must be positive")
        self._ttl_ms = int(ttl_ms)
        self._lock = threading.Lock()
        self._entries: dict[Hashable, tuple[int, Any]] = {}

    @property
    def ttl_ms(self) -> int:
        return self._ttl_ms

    def get(self, now: int, key: Hashable = GLOBAL_KEY) -> Any | None:
        """The stored value, or None once `now` reached its expiry."""
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                return None
            expires_at, value = entry
            if int(now) >= expires_at:
                self._entries.pop(key, None)
                return None
            return value

    def put(self, now: int, value: Any, key: Hashable = GLOBAL_KEY) -> None:
        with self._lock:
            self._entries[key] = (int(now) + self._ttl_ms, value)

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()

    def __len__(self) -> int:
        with self._lock:
            return len(self._entries)


#: The process-wide keyed cache the notification routes read and writes clear as a whole.
NOTIFICATION_CACHE = NotificationCache()


def clear_notification_cache() -> None:
    """Drop the cached list; the next request recomputes from the database."""
    NOTIFICATION_CACHE.clear()


def size() -> int:
    return len(NOTIFICATION_CACHE)
