"""Shared fixtures: in-memory SQLite, injected sessionmaker, app client, seeded data.

W10 ticket 26: the control-plane database follows the dialect switch in
``tests/dialect.py``. Unset (the default) it is the in-memory SQLite database
this file has always built; set ``SLIPSTREAM_TEST_DATABASE_URL`` to a
PostgreSQL maintenance connection and every test gets its own throw-away
PostgreSQL database instead.
"""

from __future__ import annotations

import os
import shutil
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

import dialect
from l01_core.crypto import AesGcmBox, SecretBox
from l01_core.settings import reset_settings_cache
from l03_adapters.agentgateway.deployment import reset_deployment_cache
from l04_repo.orm import (
    ModelTargetORM,
    PublicModelORM,
    UpstreamModelORM,
    UpstreamORM,
    UserORM,
)
from l05_service import auth, balances
from l05_service.client_keys import issue_client_key
from l06_api.app import create_app
from l06_api.deps import SESSION_COOKIE

TEST_DB = "sqlite:///:memory:"
DEMO_PASSWORD = "Adm1n-pw-2026"
TEST_TMP_ROOT = Path(__file__).resolve().parents[1]


def _rmtree_retry(path: str, attempts: int = 12, delay: float = 0.05) -> None:
    """Remove a test artefact dir; Windows can hold the last handle briefly.

    Plain shutil.rmtree(ignore_errors=True) can empty the tree but leave the empty
    directory behind, so retry rmtree, then rmdir, with a longer backoff.
    """

    for attempt in range(attempts):
        if not os.path.exists(path):
            return
        shutil.rmtree(path, ignore_errors=True)
        if not os.path.exists(path):
            return
        try:
            os.rmdir(path)
        except OSError:
            pass
        if not os.path.exists(path):
            return
        time.sleep(min(delay * (attempt + 1), 0.5))


_TEST_TMP_PATTERNS = (
    ".tmp-ag-test-*",
    ".tmp-ag-contract-*",
    ".tmp-status-*",
    ".tmp-ag-config-check",
    ".tmp-pytest-*",
)

_LOCK_NAME = ".ag-dir.lock"


def _open_live_lock(path: Path):
    """Acquire the exclusive live-lock on <path>/<lock>; the fh is returned.

    Windows uses msvcrt byte-range locks, POSIX fcntl.flock; both are released
    by the OS when the owning process dies, so a stale dir from a crashed run
    is sweepable again. The lock file lives inside the dir, so it must be
    closed before the dir is removed.
    """
    fh = open(path / _LOCK_NAME, "a+b")
    try:
        if os.name == "nt":
            import msvcrt

            fh.seek(0)
            fh.write(b"\0")
            fh.flush()
            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        fh.close()
        raise
    return fh


@contextmanager
def _hold_dir_lock(path: Path):
    """Hold an exclusive lock on <path>/<lock> so other pytest processes skip
    sweeping this dir (W6: parallel pytest race — one session's cleanup must
    not delete another process's live AG_CONFIG_DIR).

    The lock cannot close one window by itself: callers create the directory a
    moment before the lock file exists, and a sibling worker's sweep sees a dir
    with no lock as stale and removes it in between (2026-12-11 flake under
    `-n 8`: `FileNotFoundError: .../.ag-dir.lock` in fixture setup). Recreate
    the directory and retry instead of failing the test.
    """
    for attempt in range(5):
        try:
            fh = _open_live_lock(path)
            break
        except FileNotFoundError:
            if attempt == 4:
                raise
            time.sleep(0.02 * (attempt + 1))
            path.mkdir(parents=True, exist_ok=True)
    try:
        yield
    finally:
        try:
            if os.name == "nt":
                import msvcrt

                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl

                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
        except OSError:
            pass
        fh.close()


def _dir_is_live(path: Path) -> bool:
    """True when another pytest process holds the dir lock (or the lock file
    cannot be opened); such dirs are never swept."""
    lock_path = path / _LOCK_NAME
    if not lock_path.exists():
        return False
    try:
        fh = open(lock_path, "a+b")
    except OSError:
        return True
    try:
        try:
            if os.name == "nt":
                import msvcrt

                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            return True  # locked by a live owner
        return False
    finally:
        fh.close()


def _sweep_repo_local_test_dirs() -> None:
    for pattern in _TEST_TMP_PATTERNS:
        for path in TEST_TMP_ROOT.glob(pattern):
            if path.is_dir() and not _dir_is_live(path):
                _rmtree_retry(str(path))


@pytest.fixture(scope="session", autouse=True)
def _cleanup_repo_local_test_dirs():
    """Tests create short-lived dirs inside the repo (sandbox-friendly); sweep leftovers."""

    _sweep_repo_local_test_dirs()
    yield
    _sweep_repo_local_test_dirs()


@pytest.fixture(scope="session", autouse=True)
def _writable_process_temp(_cleanup_repo_local_test_dirs):
    """全进程改用仓库内的临时目录。

    Windows 文件沙箱拒绝写系统 TEMP，Python 的 tempfile 会退回当前目录，
    但 SQLite 自己按 TEMP/TMP 找临时文件：批量插入触发 FTS5 排序时
    直接 SQLITE_CANTOPEN（unable to open database file）。造数、批量 500 行
    导入和 seed_demo 都会踩到。这里把 TEMP/TMP 和 tempfile 缓存都指到仓库内
    已有 ACL 的目录，子进程（seed 脚本）也继承同一位置。
    """

    # 每个进程一份，并挂上活目录锁：共用一份时先收尾的 worker 会 rmtree 掉
    # 别的 worker 正在用的目录，SQLite 取临时文件随即报 unable to open database file
    # （2026-12-15 全量门禁 -n 8 实测：test_usage_ingest_queries 的 500 行批量）。
    process_temp_root = TEST_TMP_ROOT / (".tmp-pytest-temp-" + uuid4().hex[:8])
    process_temp_root.mkdir(parents=True, exist_ok=True)
    with _hold_dir_lock(process_temp_root):
        previous = {name: os.environ.get(name) for name in ("TEMP", "TMP")}
        previous_tempdir = tempfile.tempdir
        os.environ["TEMP"] = str(process_temp_root)
        os.environ["TMP"] = str(process_temp_root)
        tempfile.tempdir = str(process_temp_root)
        try:
            yield
        finally:
            for name, value in previous.items():
                if value is None:
                    os.environ.pop(name, None)
                else:
                    os.environ[name] = value
            tempfile.tempdir = previous_tempdir
    _rmtree_retry(str(process_temp_root))


@pytest.fixture(scope="session", autouse=True)
def _postgres_session_cleanup():
    """PostgreSQL runs: sweep the databases an interrupted run left behind.

    The switch is off by default, so this fixture does nothing on SQLite.
    """

    dialect.cleanup_leftover_databases()
    yield
    dialect.shutdown()


class _RepoPathFactory:
    """pytest's tmp dirs use mode=0700, which the Windows file sandbox makes
    unreadable after creation. Keep test temp trees inside the repo with the
    default ACL instead; the conftest sweep pattern removes leftovers."""

    def __init__(self) -> None:
        self.root = TEST_TMP_ROOT / (".tmp-pytest-repo-" + uuid4().hex[:8])
        self.root.mkdir()
        # Parallel pytest sessions sweep each other's .tmp-* leftovers (the W6
        # race the engine dirs already guard against); hold the same live-lock
        # so a sibling session's sweep never deletes THIS session's live root.
        self._lock_fh = _open_live_lock(self.root)

    def mktemp(self, basename: str = "tmp", *, numbered: bool = True) -> Path:
        del numbered
        path = self.root / (basename + "-" + uuid4().hex[:8])
        path.mkdir()
        return path

    def getbasetemp(self) -> Path:
        return self.root

    def cleanup(self) -> None:
        try:
            if os.name == "nt":
                import msvcrt

                self._lock_fh.seek(0)
                msvcrt.locking(self._lock_fh.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl

                fcntl.flock(self._lock_fh.fileno(), fcntl.LOCK_UN)
        except OSError:
            pass
        # Close before removal: the lock file lives inside the dir.
        self._lock_fh.close()
        _rmtree_retry(str(self.root))


@pytest.fixture(scope="session")
def tmp_path_factory():
    """Sandbox-safe replacement for pytest's mode=0700 temp root."""
    factory = _RepoPathFactory()
    try:
        yield factory
    finally:
        factory.cleanup()


@pytest.fixture()
def tmp_path(tmp_path_factory) -> Path:
    """Per-test repo-local temp dir (same contract as pytest's tmp_path)."""
    return tmp_path_factory.mktemp("test")


@pytest.fixture()
def control_plane_engine():
    """Control-plane engine for the active dialect (see tests/dialect.py).

    Tests that build their own engine (instead of using
    ``engine_and_sessionmaker``) take this fixture so they follow the
    PostgreSQL switch too.
    """

    with dialect.control_plane_engine() as engine:
        yield engine


@pytest.fixture()
def engine_and_sessionmaker():
    os.environ["SLIPSTREAM_SECRET_KEY"] = "test-secret"
    # Inside the repo, plain makedirs: the host sandbox denies writes inside
    # mkdtemp'd directories, and the system temp area entirely.
    ag_dir = str(TEST_TMP_ROOT / (".tmp-ag-test-" + uuid4().hex[:8]))
    os.makedirs(ag_dir, exist_ok=True)
    os.environ["SLIPSTREAM_AG_CONFIG_DIR"] = ag_dir
    # models.dev snapshot is a file under the state dir; isolate it per test too.
    os.environ["SLIPSTREAM_STATE_DIR"] = ag_dir
    # Hermetic tests: never invoke an installed gateway binary from the HTTP
    # layer; the real --validate-only path has its own opt-in test.
    os.environ["SLIPSTREAM_AG_BINARY"] = ""
    # 票 55：运行态探测默认关（off），任何测试都不会去敲宿主机 15000 上可能
    # 正在运行的真实基座网关；要测探测的用例自己设 SLIPSTREAM_AG_ADMIN_ADDR。
    # 记下旧值并在用例后还原：render/settings 的默认值断言要求环境里没有这个变量。
    _previous_admin_addr = os.environ.get("SLIPSTREAM_AG_ADMIN_ADDR")
    os.environ["SLIPSTREAM_AG_ADMIN_ADDR"] = "off"
    reset_settings_cache()
    # The adapter deployment namespace caches its own env read (ADR-029 t04);
    # keep it in step with the settings cache so each test sees its env.
    reset_deployment_cache()
    # The control-plane DB follows the dialect switch: in-memory SQLite (one
    # shared connection across threads, because TestClient runs sync endpoints
    # in a threadpool) by default, a private PostgreSQL database when
    # SLIPSTREAM_TEST_DATABASE_URL is set.
    with dialect.control_plane_engine() as engine:
        factory = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False, future=True)
        # The operations timezone stays at the app default (Asia/Shanghai, same as
        # the reports). Availability tests that assert fixed window instants pin
        # timezone to UTC per-module via _pin_utc().
        # Hold the dir lock across the test so concurrent sessions cannot sweep it.
        with _hold_dir_lock(Path(ag_dir)):
            yield engine, factory
    _rmtree_retry(ag_dir)
    if _previous_admin_addr is None:
        os.environ.pop("SLIPSTREAM_AG_ADMIN_ADDR", None)
    else:
        os.environ["SLIPSTREAM_AG_ADMIN_ADDR"] = _previous_admin_addr
    reset_settings_cache()
    reset_deployment_cache()


def make_admin(
    factory,
    *,
    username: str,
    password: str = DEMO_PASSWORD,
    role: str = "admin",
    status: str = "active",
    display_name: str = "",
    user_id: str = "",
) -> str:
    """Insert one unified user account (ADR-019) with a real scrypt hash.

    Returns the users.id, which is also the session identity (session.admin_id
    IS users.id since ADR-019). user_id pins a stable id for tests that assert
    specific node ids in the user tree.
    """
    from l01_core.ids import new_id
    from l01_core.timeutil import now_ms
    from l05_service import roles

    with factory() as session:
        roles.ensure_builtin_roles(session)
        row = UserORM(
            id=user_id or new_id("user"),
            username=username,
            password_hash=auth.hash_password(password),
            name=display_name or username,
            role=role,
            status=status,
            created_at_ms=now_ms(),
            updated_at_ms=now_ms(),
        )
        session.add(row)
        session.commit()
        return row.id


def new_session_token(factory, admin_id: str, ttl_seconds: int = 3600) -> str:
    """Create a server-side session directly and return the plaintext cookie token."""
    with factory() as session:
        token, _row = auth.create_session(session, admin_id=admin_id, ttl_seconds=ttl_seconds)
        session.commit()
        return token


# Older tests called this name; both mean "mint a session row without HTTP".
seed_login_session = new_session_token


def give_funded_key(
    session_factory,
    user_id: str,
    *,
    balance_micro: int = 50_000_000,
    name: str = "",
) -> dict:
    """Fund one account and issue one active client key (W10 ticket 45).

    The top-up walks the real ledger, so balance-driven checks read a consistent
    user row. Returns the new key's id/plaintext/hash; tests assert the data
    plane received exactly this operator's own key (ADR-036).
    """
    with session_factory() as session:
        if balance_micro > 0:
            balances.record_topup(
                session,
                user_id=user_id,
                amount_micro=balance_micro,
                currency="USD",
                created_by="pytest",
                note="w10 ticket 45 fixture",
            )
        issued = issue_client_key(
            session, user_id=user_id, box=AesGcmBox("test-secret"), name=name or None
        )
        session.commit()
        return {
            "key_id": issued.key_id,
            "plaintext": issued.plaintext,
            "key_hash": issued.key_hash,
        }


def _app_client(factory) -> TestClient:
    # jobs=False: background tasks must never race a test's own DB writes; the
    # job wiring has its own test that turns them on explicitly.
    app = create_app(session_factory=factory, init_tables=False)
    return TestClient(app, raise_server_exceptions=True)


def _authenticated_client(factory, role: str) -> TestClient:
    admin_id = make_admin(factory, username="test-" + role + "-" + uuid4().hex[:6], role=role)
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, admin_id))
    return client


@pytest.fixture(autouse=True)
def _fresh_login_limiter():
    """Login throttling is process-global; never let one test starve another."""
    auth.reset_login_limits()
    yield
    auth.reset_login_limits()


@pytest.fixture(autouse=True)
def _fresh_report_cache():
    """The report cache is process-global (W6 ticket 71); isolate every test."""
    from l05_service import report_cache

    report_cache.clear_report_cache()
    yield
    report_cache.clear_report_cache()


@pytest.fixture(autouse=True)
def _fresh_notification_cache():
    """The notification cache is process-global (W16 ticket 146); isolate every test."""
    from l05_service import notification_cache

    notification_cache.clear_notification_cache()
    yield
    notification_cache.clear_notification_cache()


@pytest.fixture()
def client(engine_and_sessionmaker, monkeypatch):
    """Authenticated as a default admin; RBAC tests switch roles via login_cookies."""
    # Legacy tests seed and assert CNY amounts; the product default is USD.
    # Pin the process-wide setting for this test only (restored by monkeypatch).
    from l01_core.settings import get_settings

    monkeypatch.setattr(get_settings(), "report_currency", "CNY")
    _, factory = engine_and_sessionmaker
    return _authenticated_client(factory, "admin")


@pytest.fixture()
def anon_client(engine_and_sessionmaker):
    """A browser with no session cookie (401/forgery/login tests)."""
    _, factory = engine_and_sessionmaker
    return _app_client(factory)


@pytest.fixture()
def login_cookies(engine_and_sessionmaker):
    """Factory: role -> per-request cookie dict for a dedicated account of that role."""

    _, factory = engine_and_sessionmaker

    def _login(role: str = "admin") -> dict[str, str]:
        admin_id = make_admin(factory, username="test-" + role + "-" + uuid4().hex[:6], role=role)
        return {SESSION_COOKIE: new_session_token(factory, admin_id)}

    return _login


def seed_chat_upstream_model(session, *, model_id: str = "umdl_chat") -> str:
    """Upstream + one chat-typed upstream model row; returns the model id.

    票 180：延迟分位只统计 chat 类型，事件必须能 join 到一条 chat 上游模型行才进
    分位（关联不到 = 判不出类型 = 不进）。报表类用例的事件大多只关心数值，用这个
    助手把「这条事件是 chat」补上，省得每个用例自己建三张行。
    """
    if session.get(UpstreamModelORM, model_id) is None:
        upstream_id = "ups_" + model_id
        if session.get(UpstreamORM, upstream_id) is None:
            session.add(
                UpstreamORM(
                    id=upstream_id,
                    name="upstream-" + model_id,
                    base_url="https://upstream.example/v1",
                    created_at_ms=0,
                )
            )
        session.add(
            UpstreamModelORM(
                id=model_id,
                upstream_id=upstream_id,
                name=model_id,
                model_type="chat",
                created_at_ms=0,
            )
        )
    return model_id


def seed_channel(engine, session_factory, *, transforms=None) -> dict:
    """Seed upstream(+transforms) + model chain + one user/key; returns ids.

    ADR-030: no vendor dimension - the upstream name derives from the base_url.
    """
    from l01_core.timeutil import now_ms

    with session_factory() as session:
        import json

        from l05_service.upstream_ops import UpstreamKey

        secret_box = SecretBox("test-secret")
        key = UpstreamKey(
            id="upk_test",
            label="密钥 1",
            key_enc=secret_box.encrypt("raw-upstream-key"),
            key_suffix="-key",
            created_at_ms=now_ms(),
        )
        # ADR-026/032: credentials live on the upstream row as keys_json.
        upstream = UpstreamORM(
            id="ups_test",
            name="upstream-example",
            base_url="https://upstream.example/v1",
            api_style="openai_chat",
            keys_json=json.dumps([key.as_json()], ensure_ascii=False),
            transforms_json=transforms or "",
            created_at_ms=now_ms(),
        )
        session.add(upstream)
        model = UpstreamModelORM(
            id="umdl_test",
            upstream_id=upstream.id,
            name="glm-5.3",
            model_type="chat",
            created_at_ms=now_ms(),
        )
        session.add(model)
        public = PublicModelORM(id="pmdl_test", name="flagship", created_at_ms=now_ms())
        session.add(public)
        session.add(
            ModelTargetORM(
                id="mt_test",
                public_model_id=public.id,
                upstream_model_id=model.id,
                priority=1,
                created_at_ms=now_ms(),
            )
        )
        user = UserORM(
            id="usr_test", name="alice", balance_micro=50_000_000, created_at_ms=now_ms()
        )
        session.add(user)
        session.flush()
        issued = issue_client_key(session, user_id=user.id, box=AesGcmBox("test-secret"))
        session.commit()
        return {
            "upstream_id": upstream.id,
            "upstream_model_id": model.id,
            "public_id": public.id,
            "user_id": user.id,
            "key_id": issued.key_id,
            "key_plaintext": issued.plaintext,
            "key_hash": issued.key_hash,
        }
