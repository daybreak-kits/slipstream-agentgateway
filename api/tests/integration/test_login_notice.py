"""登录页的默认口令提示（W16 票 150）。

GET /api/v1/auth/login-notice 是登录页唯一能读到的免登录事实：只回一个布尔，
说明实例里还有没有启用中的管理员在用出厂默认口令。

免登录可读是为了让提示出现在登录之前（票面第一条）；也正因为免登录，返回值被
压到最小：没有账号名、没有口令值、没有部署细节。「不写明文值」因此在接口层就
成立：比对在服务端完成，前端只拿到布尔。
"""

from __future__ import annotations

from uuid import uuid4

from tests.conftest import SESSION_COOKIE, _app_client, make_admin, new_session_token

from l01_core.settings import DEV_ADMIN_PASSWORD

URL = "/api/v1/auth/login-notice"


def _anonymous(factory):
    """没有会话 cookie 的浏览器：登录页上的人就是这个身份。"""
    return _app_client(factory)


def test_when_every_admin_changed_the_password_the_notice_is_off(engine_and_sessionmaker):
    """判定为假时登录页不提示：也顺带证明这个路由不需要会话（不然这里会 401）。"""
    _, factory = engine_and_sessionmaker
    make_admin(factory, username="notice-ok-" + uuid4().hex[:6])

    response = _anonymous(factory).get(URL)

    assert response.status_code == 200
    assert response.json() == {"default_password": False}


def test_an_admin_still_on_the_shipped_default_is_flagged(engine_and_sessionmaker):
    """还有管理员在用出厂默认口令：免登录也读得到这个布尔。"""
    _, factory = engine_and_sessionmaker
    make_admin(
        factory,
        username="notice-default-" + uuid4().hex[:6],
        password=DEV_ADMIN_PASSWORD,
    )

    response = _anonymous(factory).get(URL)

    assert response.status_code == 200
    assert response.json() == {"default_password": True}


def test_the_flag_clears_as_soon_as_the_password_changes(engine_and_sessionmaker):
    """改完口令提示要立刻消失：登录页不该继续喊「还在用默认口令」。"""
    _, factory = engine_and_sessionmaker
    user_id = make_admin(
        factory,
        username="notice-change-" + uuid4().hex[:6],
        password=DEV_ADMIN_PASSWORD,
    )
    client = _app_client(factory)
    client.cookies.set(SESSION_COOKIE, new_session_token(factory, user_id))

    changed = client.post(
        "/api/v1/auth/change-password",
        json={"old_password": DEV_ADMIN_PASSWORD, "new_password": "brand-new-pw-1"},
    )
    assert changed.status_code == 200

    assert _anonymous(factory).get(URL).json() == {"default_password": False}


def test_a_disabled_admin_on_the_default_does_not_keep_the_notice_on(engine_and_sessionmaker):
    """停用的账号登录不进来：它的旧口令不该让每个访客都看到安全提醒。"""
    _, factory = engine_and_sessionmaker
    make_admin(
        factory,
        username="notice-off-" + uuid4().hex[:6],
        password=DEV_ADMIN_PASSWORD,
        status="disabled",
    )

    assert _anonymous(factory).get(URL).json() == {"default_password": False}
