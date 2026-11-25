"""W10 ticket 34: logging in again invalidates the account's previous session."""

from __future__ import annotations

from tests.conftest import DEMO_PASSWORD, _app_client, make_admin


def _login(browser, username: str) -> None:
    response = browser.post(
        "/admin/auth/login", json={"username": username, "password": DEMO_PASSWORD}
    )
    assert response.status_code == 200, response.text


def test_second_login_revokes_the_first_browser_session(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    make_admin(factory, username="relogin-alice", password=DEMO_PASSWORD, role="admin")

    first = _app_client(factory)
    second = _app_client(factory)
    _login(first, "relogin-alice")
    assert first.get("/admin/auth/me").status_code == 200

    _login(second, "relogin-alice")
    assert second.get("/admin/auth/me").status_code == 200
    # The first browser's cookie must be dead after the account signed in again.
    assert first.get("/admin/auth/me").status_code == 401


def test_relogin_does_not_revoke_another_account(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    make_admin(factory, username="relogin-bob", password=DEMO_PASSWORD, role="admin")
    make_admin(factory, username="relogin-carol", password=DEMO_PASSWORD, role="customer")

    bob = _app_client(factory)
    carol = _app_client(factory)
    bob_again = _app_client(factory)
    _login(bob, "relogin-bob")
    _login(carol, "relogin-carol")
    _login(bob_again, "relogin-bob")

    assert bob.get("/admin/auth/me").status_code == 401
    assert bob_again.get("/admin/auth/me").status_code == 200
    assert carol.get("/admin/auth/me").status_code == 200
