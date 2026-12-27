"""Console authentication primitives: password hashing, DB sessions, throttling.

Security choices (ticket 02, unified accounts per ADR-019):
- scrypt (stdlib hashlib) with a per-password 16-byte salt; only the derived
  32-byte digest is stored. Legacy pbkdf2 hashes stay verifiable so existing
  seeded accounts keep working.
- Login checks `users.username` + `users.password_hash` (ADR-019: one user
  table); sessions live in `admin_sessions` and are addressed by a random
  token; the database stores only sha256(token), so a DB dump cannot be
  replayed. Expiry is absolute and revocation is a column write (logout /
  password change). session.admin_id IS the users.id since ADR-019.
- Login throttling is in-process (single control-plane process): N failures per
  window per username+IP, plus N failures per username alone (W10 ticket 33: a
  forged X-Forwarded-For can rotate the per-IP bucket when uvicorn trusts local
  proxy headers), plus per-source-IP and deployment-wide failure budgets
  (v4.2 D11). Every budget is checked before password hashing. The in-memory
  bucket table has a hard capacity, sweeps expired buckets, and protects
  per-account buckets from eviction by flooding. The response never reveals
  whether the username exists.
"""

from __future__ import annotations

import hashlib
import hmac
import math
import secrets
import string
import threading
import time
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.ids import new_id
from l01_core.settings import DEV_ADMIN_PASSWORD, get_settings
from l01_core.timeutil import now_ms
from l04_repo.orm import AdminSessionORM, UserORM
from l05_service import rbac, roles

GENERIC_LOGIN_ERROR = "用户名或密码错误"
THROTTLED_MESSAGE = "登录尝试过于频繁，请稍后再试"

_SCRYPT_N = 2**14  # ~16 MiB, ~40ms on a laptop; OWASP-acceptable interactive cost
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32
_SALT_BYTES = 16


def _scrypt_hash(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )


def hash_password(password: str) -> str:
    """One-way password hash: scrypt$N$r$p$salt_hex$digest_hex."""
    salt = secrets.token_bytes(_SALT_BYTES)
    digest = _scrypt_hash(password, salt)
    return "$".join(
        ("scrypt", str(_SCRYPT_N), str(_SCRYPT_R), str(_SCRYPT_P), salt.hex(), digest.hex())
    )


def verify_password(password: str, stored: str) -> bool:
    """Constant-time verification for scrypt (current) and pbkdf2 (legacy seed) rows."""
    if not stored:
        return False
    parts = stored.split("$")
    try:
        if parts[0] == "scrypt" and len(parts) == 6:
            n, r, p = int(parts[1]), int(parts[2]), int(parts[3])
            salt = bytes.fromhex(parts[4])
            expected = bytes.fromhex(parts[5])
            actual = hashlib.scrypt(
                password.encode("utf-8"), salt=salt, n=n, r=r, p=p, dklen=len(expected)
            )
            return hmac.compare_digest(actual, expected)
        if parts[0] == "pbkdf2" and len(parts) == 3:
            expected = bytes.fromhex(parts[2])
            actual = hashlib.pbkdf2_hmac(
                "sha256", password.encode("utf-8"), parts[1].encode(), 120_000
            )
            return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False
    return False


# A fixed hash verified when the username is unknown, so a miss costs the same
# scrypt work as a wrong password (no account enumeration through timing).
_DUMMY_HASH = hash_password("slipstream-dummy-password")


@dataclass(frozen=True, slots=True)
class _LoginAttempt:
    """One pending login counted against all budgets until it succeeds/fails."""

    stamp: float
    buckets: tuple[str, ...]


def token_hash(token: str) -> str:
    """Store/query key for a session token; the plaintext never touches the DB."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


@dataclass(frozen=True, slots=True)
class Principal:
    """The authenticated console identity attached to one request.

    admin_id IS the unified users.id (ADR-019); the parameter/column names keep
    their historical form because admin_sessions predates the unification.
    """

    admin_id: str
    username: str
    name: str
    role: str
    session_id: str
    expires_at_ms: int
    permissions: frozenset[str] = frozenset()


def create_session(
    session: Session,
    *,
    admin_id: str,
    ttl_seconds: int | None = None,
    user_agent: str = "",
    client_ip: str = "",
) -> tuple[str, AdminSessionORM]:
    """Mint a session row and return (plaintext token, row). Caller commits.

    admin_id is the users.id of the account (ADR-019).
    """
    settings = get_settings()
    ttl = settings.session_ttl_seconds if ttl_seconds is None else ttl_seconds
    now = now_ms()
    # W10 ticket 34: one live console session per account. Logging in replaces
    # the account's previous browser session(s), so a stolen or forgotten cookie
    # stops working the moment the legitimate user signs in again. Expired rows
    # are already dead and are left untouched; the caller commits the revokes
    # together with the new row.
    previous = session.scalars(
        select(AdminSessionORM).where(
            AdminSessionORM.admin_id == admin_id,
            AdminSessionORM.revoked_at_ms.is_(None),
            AdminSessionORM.expires_at_ms > now,
        )
    ).all()
    for stale in previous:
        stale.revoked_at_ms = now
    token = secrets.token_urlsafe(32)
    row = AdminSessionORM(
        id=new_id("ses"),
        admin_id=admin_id,
        token_hash=token_hash(token),
        created_at_ms=now,
        expires_at_ms=now + ttl * 1000,
        revoked_at_ms=None,
        last_seen_at_ms=now,
        user_agent=user_agent[:255],
        client_ip=client_ip[:64],
    )
    session.add(row)
    session.flush()
    return token, row


def resolve_session(session: Session, token: str | None) -> Principal | None:
    """Validate a cookie token; None for missing/forged/expired/revoked/disabled."""
    if not token:
        return None
    row = session.scalars(
        select(AdminSessionORM).where(AdminSessionORM.token_hash == token_hash(token))
    ).first()
    if row is None or row.revoked_at_ms is not None or row.expires_at_ms <= now_ms():
        return None
    user = session.get(UserORM, row.admin_id)
    if user is None or user.status != "active":
        return None
    role_key = user.role or rbac.BUILTIN_ROLE_CUSTOMER
    return Principal(
        admin_id=user.id,
        username=user.username or user.name,
        name=user.name or user.username or "",
        role=role_key,
        session_id=row.id,
        expires_at_ms=row.expires_at_ms,
        permissions=roles.permissions_for(session, role_key),
    )


def revoke_session(session: Session, token: str | None) -> bool:
    """Revoke one session; returns True when an active row was found."""
    if not token:
        return False
    row = session.scalars(
        select(AdminSessionORM).where(AdminSessionORM.token_hash == token_hash(token))
    ).first()
    if row is None or row.revoked_at_ms is not None:
        return False
    row.revoked_at_ms = now_ms()
    session.flush()
    return True


def revoke_sessions_for_admin(session: Session, admin_id: str) -> int:
    """Revoke every live session for one account (password change / disable / delete).

    admin_id is the unified users.id (ADR-019); the historical name stays
    because routers_ops still calls it.
    """
    rows = session.scalars(
        select(AdminSessionORM).where(
            AdminSessionORM.admin_id == admin_id, AdminSessionORM.revoked_at_ms.is_(None)
        )
    ).all()
    stamp = now_ms()
    for row in rows:
        row.revoked_at_ms = stamp
    session.flush()
    return len(rows)


def revoke_other_sessions(session: Session, keep_session_id: str, admin_id: str) -> int:
    """Revoke every live session of one account except the caller's own (self change)."""
    rows = session.scalars(
        select(AdminSessionORM).where(
            AdminSessionORM.admin_id == admin_id,
            AdminSessionORM.revoked_at_ms.is_(None),
            AdminSessionORM.id != keep_session_id,
        )
    ).all()
    stamp = now_ms()
    for row in rows:
        row.revoked_at_ms = stamp
    session.flush()
    return len(rows)


class _LoginThrottle:
    """Bounded in-process failure log keyed by account, source IP and deployment.

    Four kinds of buckets share one hard-capped ``_events`` table:

    * ``\\x00user:<name>`` - per-username counter, ignores the source address
      (W10 ticket 33); authoritative and never evicted while unexpired.
    * ``\\x00ip:<addr>`` - per-source budget from ``request.client.host``;
      authoritative and evicted only after auxiliary buckets and only when
      unsaturated.
    * ``\\x00global`` - deployment-wide failure budget; authoritative, never
      evicted while unexpired.
    * ``username|ip`` - auxiliary composite counter, the first choice for
      oldest-first eviction at capacity.

    Individual username buckets are limited to roughly half the capacity;
    further names share one bounded overflow bucket. A flood of fresh names can
    therefore neither evict nor crowd out an attacked account's own bucket, so
    the single-account limit cannot be reset by filling memory (v4.2 D11).

    Buckets are kept in insertion order of their last failure timestamp. Every
    operation drops expired buckets from the front, which is O(1) amortized per
    operation and also bounds stale one-off usernames after an attack stops.
    """

    #: The username-only key is prefixed with a NUL sentinel so it can never
    #: collide with the "username|ip" shape of the composite key.
    _USERNAME_KEY_PREFIX = "\x00user:"
    _IP_KEY_PREFIX = "\x00ip:"
    _GLOBAL_KEY = "\x00global"
    #: Shared by names beyond the individual-username quota; deliberately not
    #: under the normal username prefix so it is not counted as one of them.
    _OVERFLOW_USER_KEY = "\x00overflow:user"

    def __init__(self, max_buckets: int | None = None) -> None:
        self._events: dict[str, list[float]] = {}
        self._saturated: set[str] = set()
        self._user_bucket_count = 0
        self._fixed_max_buckets = max_buckets
        self._lock = threading.Lock()

    @staticmethod
    def key(username: str, client_ip: str) -> str:
        return (username or "").strip().lower() + "|" + (client_ip or "")

    @classmethod
    def username_key(cls, username: str) -> str:
        """Global bucket key: one counter per username, ignoring the source address."""
        return cls._USERNAME_KEY_PREFIX + (username or "").strip().lower()

    @classmethod
    def ip_key(cls, client_ip: str) -> str:
        """Per-source budget key (source = request.client.host, never a raw header)."""
        return cls._IP_KEY_PREFIX + (client_ip or "").strip()

    def _capacity(self) -> int:
        configured = (
            self._fixed_max_buckets
            if self._fixed_max_buckets is not None
            else get_settings().login_throttle_max_buckets
        )
        return max(1, int(configured))

    @staticmethod
    def _max_individual_usernames(capacity: int) -> int:
        # Leave at least half the table for global/IP/composite/overflow keys.
        return max(0, capacity // 2 - 1)

    @classmethod
    def _is_individual_username_key(cls, key: str) -> bool:
        return key.startswith(cls._USERNAME_KEY_PREFIX)

    @staticmethod
    def _per_bucket_event_cap() -> int:
        settings = get_settings()
        return max(
            1,
            int(settings.login_rate_limit_attempts),
            int(settings.login_rate_limit_ip_attempts),
            int(settings.login_rate_limit_global_attempts),
        )

    def _remove_locked(self, key: str) -> None:
        if key in self._events:
            self._events.pop(key)
            self._saturated.discard(key)
            if self._is_individual_username_key(key):
                self._user_bucket_count = max(0, self._user_bucket_count - 1)

    def _sweep_expired_locked(self, cutoff: float) -> None:
        # Ordering invariant: keys are inserted/moved to the end whenever a
        # failure is recorded, so the first key has the oldest last event.
        while self._events:
            key = next(iter(self._events))
            events = self._events[key]
            if events and events[-1] > cutoff:
                break
            self._remove_locked(key)

    def _resolve_storage_key_locked(self, key: str, capacity: int) -> str:
        if (
            self._is_individual_username_key(key)
            and key not in self._events
            and self._user_bucket_count >= self._max_individual_usernames(capacity)
        ):
            return self._OVERFLOW_USER_KEY
        return key

    def _make_room_locked(self, incoming: str) -> bool:
        """Evict oldest auxiliary (composite) bucket, then oldest unsaturated IP."""
        protected = {
            self._GLOBAL_KEY,
            self._OVERFLOW_USER_KEY,
        }
        for victim in list(self._events):
            if (
                victim in protected
                or victim.startswith(self._USERNAME_KEY_PREFIX)
                or victim.startswith(self._IP_KEY_PREFIX)
            ):
                continue
            self._remove_locked(victim)
            return True
        # Only authoritative buckets remain. Never evict per-username buckets;
        # an IP bucket may be recycled only when it is not enforcing its limit
        # (or when the incoming global/overflow/account budget must exist).
        force = incoming in protected or self._is_individual_username_key(incoming)
        for victim in list(self._events):
            if not victim.startswith(self._IP_KEY_PREFIX):
                continue
            if victim in self._saturated and not force:
                continue
            self._remove_locked(victim)
            return True
        return False

    def _prune_locked(self, key: str, cutoff: float) -> list[float]:
        fresh = [stamp for stamp in self._events.get(key, []) if stamp > cutoff]
        if fresh:
            self._events[key] = fresh
        else:
            self._remove_locked(key)
        return fresh

    def _record_locked(
        self,
        raw_key: str,
        now: float,
        cutoff: float,
        limit: int | None,
    ) -> None:
        capacity = self._capacity()
        key = self._resolve_storage_key_locked(raw_key, capacity)
        if key not in self._events and len(self._events) >= capacity:
            if not self._make_room_locked(key):
                return
        fresh = self._prune_locked(key, cutoff)
        still_present = bool(fresh)
        fresh.append(now)
        event_cap = max(1, int(limit)) if limit is not None else self._per_bucket_event_cap()
        if len(fresh) > event_cap:
            fresh = fresh[-event_cap:]
        if still_present:
            # Re-insert to keep dict order equal to last-failure order.
            self._events.pop(key)
        self._events[key] = fresh
        if self._is_individual_username_key(key) and not still_present:
            self._user_bucket_count += 1
        if limit is not None and len(fresh) >= max(1, int(limit)):
            self._saturated.add(key)

    def blocked(self, key: str, limit: int, window_seconds: float) -> bool:
        now = time.monotonic()
        cutoff = now - window_seconds
        limit = max(1, int(limit))
        with self._lock:
            self._sweep_expired_locked(cutoff)
            storage = self._resolve_storage_key_locked(key, self._capacity())
            fresh = self._prune_locked(storage, cutoff)
            if len(fresh) >= limit:
                self._saturated.add(storage)
                return True
            return False

    def retry_after_seconds(self, key: str, limit: int, window_seconds: float) -> int:
        """Whole seconds until ``key`` falls below ``limit`` again (0 if not blocked)."""
        now = time.monotonic()
        cutoff = now - window_seconds
        limit = max(1, int(limit))
        with self._lock:
            self._sweep_expired_locked(cutoff)
            storage = self._resolve_storage_key_locked(key, self._capacity())
            fresh = self._prune_locked(storage, cutoff)
            if len(fresh) < limit:
                return 0
            # Need this many oldest timestamps to expire before count < limit.
            expiries_needed = len(fresh) - limit + 1
            index = min(max(0, expiries_needed - 1), len(fresh) - 1)
            release_at = fresh[index] + window_seconds
            return max(1, math.ceil(release_at - now))

    @staticmethod
    def _retry_after_fresh(fresh: list[float], limit: int, now: float, window: float) -> int:
        expiries_needed = len(fresh) - limit + 1
        index = min(max(0, expiries_needed - 1), len(fresh) - 1)
        return max(1, math.ceil(fresh[index] + window - now))

    def acquire(
        self, entries: list[tuple[str, int]], window_seconds: float
    ) -> tuple[_LoginAttempt | None, int]:
        """Atomically check all budgets and reserve one attempt in each.

        Reserving before scrypt closes the concurrent check-then-verify race:
        a burst cannot all pass the limit check and then all pay the hash cost.
        A failure leaves the reservation as the recorded failure; a success
        removes its reservation from IP/global budgets and clears the account
        and composite buckets.
        """
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            self._sweep_expired_locked(cutoff)
            capacity = self._capacity()
            resolved: list[tuple[str, int]] = []
            seen: set[str] = set()
            retry_after = 0
            for raw_key, raw_limit in entries:
                limit = max(1, int(raw_limit))
                storage = self._resolve_storage_key_locked(raw_key, capacity)
                if storage in seen:
                    continue
                seen.add(storage)
                fresh = self._prune_locked(storage, cutoff)
                if len(fresh) >= limit:
                    self._saturated.add(storage)
                    retry_after = max(
                        retry_after,
                        self._retry_after_fresh(fresh, limit, now, window_seconds),
                    )
                resolved.append((storage, limit))
            if retry_after:
                return None, retry_after
            for storage, limit in resolved:
                self._record_locked(storage, now, cutoff, limit)
            return _LoginAttempt(now, tuple(storage for storage, _ in resolved)), 0

    def _remove_stamp_locked(self, attempt: _LoginAttempt, bucket: str) -> None:
        events = self._events.get(bucket)
        if not events:
            return
        try:
            events.remove(attempt.stamp)
        except ValueError:
            pass
        if events:
            self._events[bucket] = events
            self._saturated.discard(bucket)
        else:
            self._remove_locked(bucket)

    def release(self, attempt: _LoginAttempt) -> None:
        """Rollback an attempt that errored before becoming a success/failure."""
        with self._lock:
            for bucket in attempt.buckets:
                self._remove_stamp_locked(attempt, bucket)
            self._restore_order_locked()

    def succeed(self, attempt: _LoginAttempt, clear_keys: tuple[str, ...]) -> None:
        """Successful login: clear username+composite, drop its IP/global reservation."""
        with self._lock:
            for key in clear_keys:
                self._remove_locked(key)
            for bucket in attempt.buckets:
                self._remove_stamp_locked(attempt, bucket)
            self._restore_order_locked()

    def _restore_order_locked(self) -> None:
        # Removing a successful reservation can lower a bucket's last event
        # timestamp; re-sort only on success/rollback so expiry order stays true.
        self._events = dict(
            sorted(self._events.items(), key=lambda item: item[1][-1] if item[1] else 0.0)
        )

    def record(self, key: str, window_seconds: float, limit: int | None = None) -> None:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            self._sweep_expired_locked(cutoff)
            self._record_locked(key, now, cutoff, limit)

    def record_failure(self, entries: list[tuple[str, int]], window_seconds: float) -> None:
        """Record one failed login against all budgets atomically under one lock."""
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            self._sweep_expired_locked(cutoff)
            for key, limit in entries:
                self._record_locked(key, now, cutoff, limit)

    def clear(self, key: str) -> None:
        with self._lock:
            # Only an exact individual bucket is cleared. A username that fell
            # into the shared overflow bucket cannot clear other names' events.
            self._remove_locked(key)

    def reset(self) -> None:
        with self._lock:
            self._events.clear()
            self._saturated.clear()
            self._user_bucket_count = 0


_throttle = _LoginThrottle()


def reset_login_limits() -> None:
    """Test hook and operator escape hatch: forget all failure counters."""
    _throttle.reset()


def authenticate(session: Session, *, username: str, password: str, client_ip: str = "") -> UserORM:
    """Verify credentials or raise the unified 401/429 errors; never says which failed."""
    settings = get_settings()
    key = _LoginThrottle.key(username, client_ip)
    username_key = _LoginThrottle.username_key(username)
    window = settings.login_rate_limit_window_seconds
    limit = settings.login_rate_limit_attempts
    ip_limit = max(1, int(getattr(settings, "login_rate_limit_ip_attempts", 20)))
    global_limit = max(1, int(getattr(settings, "login_rate_limit_global_attempts", 100)))
    source_ip = (client_ip or "").strip()
    ip_key = _LoginThrottle.ip_key(source_ip) if source_ip else ""
    checks: list[tuple[str, int]] = [(_LoginThrottle._GLOBAL_KEY, global_limit)]
    checks.append((username_key, limit))
    if ip_key:
        checks.append((ip_key, ip_limit))
    checks.append((key, limit))
    # v4.2 D11: all budgets are checked before the DB lookup and before any
    # scrypt work. Rotating usernames cannot create unlimited password hashes:
    # the source IP budget and then the deployment-wide budget reject first.
    attempt, retry_after = _throttle.acquire(checks, window)
    if attempt is None:
        raise AppError(
            ErrorCode.RATE_LIMITED,
            THROTTLED_MESSAGE,
            details={"retry_after_seconds": max(1, retry_after)},
        )
    try:
        row = session.scalars(select(UserORM).where(UserORM.username == username)).first()
        # Verify against a dummy hash for unknown users so timing does not leak existence.
        password_ok = verify_password(
            password, row.password_hash if row is not None else _DUMMY_HASH
        )
    except BaseException:
        _throttle.release(attempt)
        raise
    if row is None or not password_ok or row.status != "active":
        # The pending reservation is already recorded against every budget; a
        # failed verification simply commits it as this attempt's failure.
        raise AppError(ErrorCode.UNAUTHORIZED, GENERIC_LOGIN_ERROR)
    # A successful login clears both buckets, exactly like the existing
    # per-username+IP counter (the caller gets a fresh window). Source and
    # global failure budgets are not reset by one valid account: otherwise an
    # attacker with a low-privilege login could erase the anonymous budget.
    _throttle.succeed(attempt, (key, username_key))
    return row


def to_public(user: UserORM, permissions: frozenset[str] | None = None) -> dict:
    """Shape returned by login and /api/v1/auth/me, with the live grant set."""
    role_key = user.role or rbac.BUILTIN_ROLE_CUSTOMER
    granted = permissions if permissions is not None else rbac.permissions_for_role_key(role_key)
    return {
        "id": user.id,
        "username": user.username,
        "name": user.name or user.username or "",
        "role": role_key,
        "status": user.status,
        "permissions": sorted(granted),
    }


# ADR-019: 12-char generated password, at least one of each class; the symbol
# set avoids the quote/backslash characters that break copy-paste in consoles.
GENERATED_PASSWORD_LENGTH = 12
_PASSWORD_UPPER = string.ascii_uppercase
_PASSWORD_LOWER = string.ascii_lowercase
_PASSWORD_DIGITS = string.digits
_PASSWORD_SYMBOLS = "!@#$%^&*-_=+"
_PASSWORD_ALL = _PASSWORD_UPPER + _PASSWORD_LOWER + _PASSWORD_DIGITS + _PASSWORD_SYMBOLS


def generate_password(length: int = GENERATED_PASSWORD_LENGTH) -> str:
    """Random password (default 12) guaranteed to contain upper/lower/digit/symbol."""
    if length < 4:
        raise AppError(ErrorCode.VALIDATION_ERROR, "密码长度至少 4 位")
    alphabet = [
        secrets.choice(_PASSWORD_UPPER),
        secrets.choice(_PASSWORD_LOWER),
        secrets.choice(_PASSWORD_DIGITS),
        secrets.choice(_PASSWORD_SYMBOLS),
    ]
    alphabet.extend(secrets.choice(_PASSWORD_ALL) for _ in range(length - 4))
    # Fisher-Yates with secrets: shuffle so the guaranteed classes are not in
    # predictable positions.
    for index in range(len(alphabet) - 1, 0, -1):
        swap = secrets.randbelow(index + 1)
        alphabet[index], alphabet[swap] = alphabet[swap], alphabet[index]
    return "".join(alphabet)


def ensure_bootstrap_admin(session: Session) -> bool:
    """ADR-019 .env bootstrap: seed the initial full-permission admin account.

    Fires ONLY while no admin-role user holds a password (i.e. nobody can log
    in as admin yet). The account is the tree root D itself — ADR-019 wants
    exactly one full-permission admin, not a second entity. Once a password
    exists, .env values never apply again.
    """
    from l05_service import user_tree

    existing = session.scalars(
        select(UserORM).where(UserORM.role == rbac.BUILTIN_ROLE_ADMIN, UserORM.password_hash != "")
    ).first()
    if existing is not None:
        return False
    settings = get_settings()
    username = settings.admin_username.strip()
    if not username:
        raise AppError(ErrorCode.VALIDATION_ERROR, "SLIPSTREAM_ADMIN_USERNAME 不能为空")
    if not settings.admin_password:
        raise AppError(ErrorCode.VALIDATION_ERROR, "SLIPSTREAM_ADMIN_PASSWORD 不能为空")
    taken = session.scalars(select(UserORM.username).where(UserORM.username == username)).first()
    suffix = 2
    while taken is not None:
        username = f"{settings.admin_username.strip()}-{suffix}"
        taken = session.scalars(
            select(UserORM.username).where(UserORM.username == username)
        ).first()
        suffix += 1
    root = user_tree.ensure_root_user(session)
    root.username = username
    root.password_hash = hash_password(settings.admin_password)
    root.role = rbac.BUILTIN_ROLE_ADMIN
    root.updated_at_ms = now_ms()
    session.flush()
    return True


#: Memoised answer to "is an enabled admin still on the shipped default?".
#: Keyed by a fingerprint of the active admins' password hashes, so a password
#: change invalidates it. scrypt is deliberately slow and this question is
#: answered on a page nobody has logged in to yet; re-probing every request
#: would hand anonymous callers a CPU lever.
#: ponytail: one process-local slot; a multi-worker deployment probes once per
#: worker. Move to a shared cache only if this endpoint ever gets hot.
_default_password_probe: tuple[str, bool] | None = None


def any_admin_uses_default_password(session: Session) -> bool:
    """True while an enabled admin still signs in with the shipped default (W16 票 150).

    The password value never leaves this function: the login page renders a
    warning before anyone logs in, so all it may learn is a boolean.
    """
    global _default_password_probe
    hashes = sorted(
        session.scalars(
            select(UserORM.password_hash).where(
                UserORM.role == rbac.BUILTIN_ROLE_ADMIN,
                UserORM.status == "active",
            )
        )
    )
    fingerprint = hashlib.sha256("\n".join(hashes).encode("utf-8")).hexdigest()
    cached = _default_password_probe
    if cached is not None and cached[0] == fingerprint:
        return cached[1]
    result = any(verify_password(DEV_ADMIN_PASSWORD, stored) for stored in hashes)
    _default_password_probe = (fingerprint, result)
    return result
