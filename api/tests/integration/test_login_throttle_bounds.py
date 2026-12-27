"""v4.2 D11 / Round4 w4-r21: 登录限流的资源上界与来源/全局预算。

真实 authenticate 与登录路由；只在批量探测用例里替换 verify_password 为计数器
（不跑几千次真实 scrypt），正常登录/失败消息/HTTP 头/reset 都走真实代码路径。
"""

from __future__ import annotations

import threading
import time
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest
from tests.conftest import DEMO_PASSWORD, make_admin

from l01_core.errors import AppError, ErrorCode
from l05_service import auth

LOGIN_URL = "/api/v1/auth/login"


class _Clock:
    def __init__(self) -> None:
        self.now = 1_000.0


def _install_fake_verify(monkeypatch, *, correct_password: str = DEMO_PASSWORD):
    calls: list[str] = []

    def fake_verify(password: str, stored: str) -> bool:
        calls.append(stored)
        # 真实用户的 hash 不等于 _DUMMY_HASH；未知用户固定用 dummy hash。
        return password == correct_password and stored != auth._DUMMY_HASH

    monkeypatch.setattr(auth, "verify_password", fake_verify)
    return calls


def _fail_login(session, *, username: str, client_ip: str, password: str = "wrong-password"):
    with pytest.raises(AppError) as caught:
        auth.authenticate(session, username=username, password=password, client_ip=client_ip)
    return caught.value


def test_rotating_unknown_usernames_stop_at_global_budget_before_scrypt(
    engine_and_sessionmaker, monkeypatch
):
    _, factory = engine_and_sessionmaker
    calls = _install_fake_verify(monkeypatch)
    settings = auth.get_settings()
    global_limit = getattr(settings, "login_rate_limit_global_attempts", 100)
    max_buckets = getattr(settings, "login_throttle_max_buckets", 2048)
    assert global_limit > 0 and max_buckets > 0

    with factory() as session:
        first_100 = []
        rest = []
        for index in range(300):
            # 每个请求换一个来源 IP，绕过按 IP 预算的只有全局预算能挡住。
            ip = f"203.0.{index // 250}.{index % 250 + 1}"
            err = _fail_login(session, username=f"ghost-{index}", client_ip=ip)
            if index < global_limit:
                first_100.append(err.code)
            else:
                rest.append(err)
            if index >= global_limit:
                break
        assert first_100 == [ErrorCode.UNAUTHORIZED] * global_limit
        assert len(calls) == global_limit, "超过全局失败预算后绝不能再进 scrypt"
        assert len(rest) == 1
        assert rest[0].code is ErrorCode.RATE_LIMITED
        assert rest[0].message == auth.THROTTLED_MESSAGE
        assert rest[0].details.get("retry_after_seconds", 0) >= 1
        assert len(auth._throttle._events) <= max_buckets
        assert len(calls) == global_limit

    auth.reset_login_limits()
    assert len(auth._throttle._events) == 0
    with factory() as session:
        again = _fail_login(session, username="ghost-after-reset", client_ip="198.51.100.200")
        assert again.code is ErrorCode.UNAUTHORIZED
        assert len(calls) == global_limit + 1


def test_source_ip_budget_is_checked_before_scrypt(engine_and_sessionmaker, monkeypatch):
    _, factory = engine_and_sessionmaker
    calls = _install_fake_verify(monkeypatch)
    settings = auth.get_settings()
    ip_limit = getattr(settings, "login_rate_limit_ip_attempts", 20)
    assert ip_limit > 0

    with factory() as session:
        for index in range(ip_limit):
            err = _fail_login(session, username=f"ip-ghost-{index}", client_ip="198.51.100.7")
            assert err.code is ErrorCode.UNAUTHORIZED
        assert len(calls) == ip_limit

        blocked = _fail_login(session, username="ip-ghost-next", client_ip="198.51.100.7")
        assert blocked.code is ErrorCode.RATE_LIMITED
        assert blocked.message == auth.THROTTLED_MESSAGE
        assert blocked.details.get("retry_after_seconds", 0) >= 1
        assert len(calls) == ip_limit, "来源 IP 预算耗尽后应在 scrypt 之前拒绝"

        # 另一个来源地址仍有预算（全局 20 余量还很多），正常失败一次花一次校验。
        other = _fail_login(session, username="ip-ghost-other", client_ip="198.51.100.8")
        assert other.code is ErrorCode.UNAUTHORIZED
        assert len(calls) == ip_limit + 1


def test_throttle_capacity_evicts_oldest_auxiliary_and_sweeps_expired(monkeypatch):
    clock = _Clock()
    monkeypatch.setattr(auth, "time", SimpleNamespace(monotonic=lambda: clock.now))
    throttle = auth._LoginThrottle(max_buckets=8)
    assert len(throttle._events) == 0

    for index in range(2_000):
        clock.now = 1_000.0 + index * 0.001
        throttle.record(f"flood-key-{index}", 60)
        assert len(throttle._events) <= 8
    assert len(throttle._events) == 8
    assert "flood-key-0" not in throttle._events, "容量满时应淘汰最旧的非账号辅助桶"
    assert "flood-key-1999" in throttle._events

    # 一次性越过整个窗口：下一次操作应把全部过期桶扫掉，而不是等它们再被访问。
    clock.now = 2_000.0
    assert throttle.blocked("some-new-key", 5, 60) is False
    assert len(throttle._events) == 0


def test_capacity_pressure_does_not_reset_attacked_account_bucket(
    engine_and_sessionmaker, monkeypatch
):
    _, factory = engine_and_sessionmaker
    make_admin(factory, username="victim", password=DEMO_PASSWORD, role="customer")
    calls = _install_fake_verify(monkeypatch)
    clock = _Clock()
    monkeypatch.setattr(auth, "time", SimpleNamespace(monotonic=lambda: clock.now))
    throttle = auth._LoginThrottle(max_buckets=24)
    monkeypatch.setattr(auth, "_throttle", throttle)

    with factory() as session:
        for index in range(4):
            clock.now += 1
            err = _fail_login(session, username="victim", client_ip=f"203.0.113.{index + 1}")
            assert err.code is ErrorCode.UNAUTHORIZED
        assert len(calls) == 4
        victim_key = auth._LoginThrottle.username_key("victim")
        assert victim_key in throttle._events and len(throttle._events[victim_key]) == 4

        # 用大量新的复合键把容量灌满；账号桶不能被冲掉。
        for index in range(500):
            clock.now += 0.001
            throttle.record(f"flood-{index}", 60)
        assert len(throttle._events) <= 24
        assert victim_key in throttle._events
        assert len(throttle._events[victim_key]) == 4

        clock.now += 1
        fifth = _fail_login(session, username="victim", client_ip="198.51.100.5")
        assert fifth.code is ErrorCode.UNAUTHORIZED
        assert len(calls) == 5

        for index in range(100):
            clock.now += 0.001
            throttle.record(f"flood-after-{index}", 60)
        assert len(throttle._events) <= 24

        clock.now += 1
        sixth = _fail_login(session, username="victim", client_ip="198.51.100.6")
        assert sixth.code is ErrorCode.RATE_LIMITED, "灌桶后第 6 次仍必须被单账号限流拦住"
        assert sixth.details.get("retry_after_seconds", 0) >= 1
        assert len(calls) == 5, "第 6 次被限流后不能再进 scrypt"


def test_login_route_returns_retry_after_and_respects_reset(
    anon_client, engine_and_sessionmaker, monkeypatch
):
    calls = _install_fake_verify(monkeypatch)
    # X-Forwarded-For 不断变化，但同一个 TestClient 的真实来源仍是同一 host；
    # 不应把伪造头当作新的来源预算（现有 _client_ip 只用 request.client.host）。
    for index in range(20):
        response = anon_client.post(
            LOGIN_URL,
            json={"username": f"http-ghost-{index}", "password": "wrong-password"},
            headers={"X-Forwarded-For": f"203.0.113.{index + 1}"},
        )
        assert response.status_code == 401, response.text
    assert len(calls) == 20

    blocked = anon_client.post(
        LOGIN_URL,
        json={"username": "http-ghost-next", "password": "wrong-password"},
        headers={"X-Forwarded-For": "198.51.100.99"},
    )
    assert blocked.status_code == 429, blocked.text
    body = blocked.json()
    assert body["code"] == "RATE_LIMITED"
    assert body["message"] == auth.THROTTLED_MESSAGE
    assert body["details"].get("retry_after_seconds", 0) >= 1
    assert blocked.headers.get("x-request-id") == body["request_id"]
    retry_after = blocked.headers.get("retry-after")
    assert retry_after is not None and retry_after.isdigit()
    assert 1 <= int(retry_after) <= 60
    assert len(calls) == 20

    auth.reset_login_limits()
    recovered = anon_client.post(
        LOGIN_URL,
        json={"username": "http-ghost-after-reset", "password": "wrong-password"},
    )
    assert recovered.status_code == 401, recovered.text
    assert len(calls) == 21


def test_existing_and_unknown_fail_identically_and_one_verify_each(
    anon_client, engine_and_sessionmaker, monkeypatch
):
    _, factory = engine_and_sessionmaker
    make_admin(factory, username="alice", password=DEMO_PASSWORD, role="customer")
    calls = _install_fake_verify(monkeypatch)

    existing = anon_client.post(
        LOGIN_URL, json={"username": "alice", "password": "not-the-password"}
    )
    unknown = anon_client.post(
        LOGIN_URL, json={"username": "no-such-person", "password": "not-the-password"}
    )
    assert existing.status_code == unknown.status_code == 401
    assert existing.json()["code"] == unknown.json()["code"] == "UNAUTHORIZED"
    assert existing.json()["message"] == unknown.json()["message"] == auth.GENERIC_LOGIN_ERROR
    assert existing.json()["details"] == unknown.json()["details"] == {}
    assert len(calls) == 2, "存在与不存在的账号都必须各做一次等价的密码校验"

    good = anon_client.post(LOGIN_URL, json={"username": "alice", "password": DEMO_PASSWORD})
    assert good.status_code == 200, good.text
    assert good.json()["user"]["username"] == "alice"


def test_concurrent_burst_cannot_overshoot_source_ip_budget_before_scrypt(
    engine_and_sessionmaker, monkeypatch
):
    _, factory = engine_and_sessionmaker
    settings = auth.get_settings()
    ip_limit = getattr(settings, "login_rate_limit_ip_attempts", 20)
    burst = ip_limit + 15
    barrier = threading.Barrier(burst)
    count_lock = threading.Lock()
    calls: list[str] = []

    def slow_verify(password: str, stored: str) -> bool:
        with count_lock:
            calls.append(stored)
        # 撑开检查与记失败之间的窗口：旧实现会让整批线程同时通过检查后都跑 scrypt。
        time.sleep(0.05)
        return False

    monkeypatch.setattr(auth, "verify_password", slow_verify)

    def worker(index: int) -> ErrorCode:
        barrier.wait()
        with factory() as session:
            try:
                auth.authenticate(
                    session,
                    username=f"burst-ghost-{index}",
                    password="wrong-password",
                    client_ip="198.51.100.77",
                )
            except AppError as exc:
                return exc.code
            raise AssertionError("fake verify always fails")

    with ThreadPoolExecutor(max_workers=burst) as pool:
        codes = list(pool.map(worker, range(burst)))

    assert codes.count(ErrorCode.UNAUTHORIZED) == ip_limit
    assert codes.count(ErrorCode.RATE_LIMITED) == burst - ip_limit
    assert len(calls) == ip_limit, "并发突发也只能有预算内的请求进入 scrypt"
    assert len(auth._throttle._events) <= getattr(settings, "login_throttle_max_buckets", 2048)
