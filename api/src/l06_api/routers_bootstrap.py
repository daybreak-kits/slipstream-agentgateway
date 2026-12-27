"""启动接口（W10 票 66 丙-3）：打开界面时壳层只发这一个请求。

> R03-003：壳层原来要发四个请求（当前用户与权限、个人偏好、最新配置版本、
> 系统状态），每个都各读一遍同一批事实，登录确认完到页面数据发出之间留下约
> 300 毫秒空窗。这里把它们聚合成一次读取。

聚合，不重复：

* 用户与权限：`auth.to_public` + 会话到期时间（与 GET /api/v1/auth/me 同形）；
* 主题：`routers_auth._read_preferences`（与用户设置页同一份读取）；
* 网关运行态与配置判定：`runtime_status.read_runtime`（与右上角、系统状态同源）；
* 最新配置版本：config_revisions 里最新一行，只有持 config:read 的人拿到编号；
* 后端版本：`status_notice.CONTROL_PLANE_VERSION`（系统状态页报的同一个常量）；
* 报表币种：`prices.report_currency_of`（W10 票 68：全站金额符号只有这一个来源）。

只读：不写库、不触发下发、不改变任何判定。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import ms_to_iso
from l04_repo.orm import ConfigRevisionORM, UserORM
from l04_repo.repository import get_settings_row
from l05_service import auth, prices, runtime_status, user_tree
from l05_service.status_notice import CONTROL_PLANE_VERSION
from l06_api.deps import UNAUTHENTICATED_MESSAGE, current_principal, session_of
from l06_api.routers_auth import _read_preferences
from l06_api.routers_config import _body as _revision_body
from l06_api.schemas import (
    BootstrapBackendOut,
    BootstrapConfigOut,
    BootstrapGatewayOut,
    BootstrapOut,
    BootstrapPreferencesOut,
    BootstrapUserOut,
    ConfigRevisionOut,
)

router = APIRouter(tags=["bootstrap"])

#: 最新配置版本靠它读。没有这个权限的人拿到 null（配置版本不是客户的面）——
#: 不因此 403，否则客户打开界面就整页报错。
REVISION_PERMISSION = "config:read"


@router.get("/api/v1/bootstrap", response_model=BootstrapOut)
def bootstrap(
    request: Request,
    principal: auth.Principal = Depends(current_principal),
    session: Session = Depends(session_of),
) -> BootstrapOut:
    """首屏事实一次给全（登录即可读）。"""
    user = session.get(UserORM, principal.admin_id)
    if user is None or user.status != "active":
        raise AppError(ErrorCode.UNAUTHORIZED, UNAUTHENTICATED_MESSAGE)

    identity = auth.to_public(user, principal.permissions)
    identity["expires_at"] = ms_to_iso(principal.expires_at_ms)
    identity["auth_disabled"] = False

    preferences = _read_preferences(session, principal.admin_id)
    gateway = (
        runtime_status.read_runtime(request.app.state, session)
        if user_tree.has_global_scope(principal)
        else runtime_status.neutral_runtime()
    )
    report_currency = prices.report_currency_of(get_settings_row(session))

    latest: ConfigRevisionOut | None = None
    if REVISION_PERMISSION in principal.permissions:
        row = session.execute(
            select(ConfigRevisionORM)
            .order_by(ConfigRevisionORM.created_at_ms.desc(), ConfigRevisionORM.id.desc())
            .limit(1)
        ).scalar_one_or_none()
        latest = _revision_body(row) if row is not None else None

    return BootstrapOut(
        user=BootstrapUserOut.model_validate(identity),
        preferences=BootstrapPreferencesOut(
            theme=preferences.get("theme")  # type: ignore[arg-type]
        ),
        gateway=BootstrapGatewayOut.model_validate(gateway),
        config=BootstrapConfigOut(latest_revision=latest),
        backend=BootstrapBackendOut(version=CONTROL_PLANE_VERSION),
        report_currency=report_currency,
    )
