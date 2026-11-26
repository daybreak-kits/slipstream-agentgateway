"""Meta routes the frontend already calls but the skeleton lacked (task-170).

Five endpoints, all additive and isolated here so other router owners are not
touched:

* GET/PUT /api/v1/settings      - typed settings row (label + updated_at)
* GET /api/v1/audit-logs        - paged, filterable audit trail
* GET /api/v1/config/revisions/latest - newest revision (404 when none)
* GET /api/v1/system-status     - daily status check results + notices (W6 ticket 08);
  since W10 ticket 55 it also carries the gateway runtime and startup checks
* GET /api/v1/gateway/runtime    - gateway runtime: online/version/sync/config verdict

The GET /api/v1/overview alias of /api/v1/reports/overview was retired by W10
ticket 54: the console always called the report route itself.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.settings import get_settings as load_settings
from l01_core.timeutil import ms_to_iso, now_ms
from l03_adapters.spi import DataPlaneAdapter
from l04_repo.orm import AuditLogORM, ConfigRevisionORM
from l04_repo.paging import capped_count
from l04_repo.repository import ensure_settings_row, get_settings_row
from l05_service import auth, jobs_status, runtime_status, settings_schema, status_notice
from l05_service.concurrency import require_section_version
from l05_service.rollout import save_and_apply
from l06_api.deps import (
    apply_queue_turn,
    current_principal,
    get_adapter,
    page_params,
    require,
    session_of,
)
from l06_api.list_models import AuditLogOut
from l06_api.list_support import (
    ListEnvelope,
    contains_ci,
    envelope,
    fetch_page,
    keyword_clause,
    order_by_stable,
    parse_sort,
)
from l06_api.routers_config import _body as revision_body
from l06_api.schemas import ConfigRevisionOut, SettingsSchemaOut

router = APIRouter(tags=["meta"])

AUDIT_SORTS = {"created_at_ms": AuditLogORM.created_at_ms}


def _read_value(row, key: str) -> tuple[str, int]:
    """Typed settings column rendered as display text, plus updated_at_ms (0 = unset)."""
    return settings_schema.read_setting(row, key), row.updated_at_ms


def _settings_payload(session: Session) -> dict[str, Any]:
    row = get_settings_row(session)
    items = []
    for key, field in settings_schema.SETTING_FIELDS.items():
        value, updated_ms = _read_value(row, key)
        items.append(
            {
                "key": key,
                "value": value,
                "label": field.label,
                "updated_at": ms_to_iso(updated_ms) if updated_ms else "",
            }
        )
    # 甲-3: the settings row carries one version per section; each page checks
    # only its own segment so editing 策略 never 409s the 运营设置 page.
    return {
        "items": items,
        "versions": {
            "ops": int(row.ops_version or 0),
            "policy": int(row.policy_version or 0),
            "guardrail": int(row.guardrail_version or 0),
            "mcp": int(row.mcp_version or 0),
        },
        "updated_at_ms": int(row.updated_at_ms or 0),
    }


@router.get("/api/v1/settings", dependencies=[Depends(require("settings:read"))])
def get_settings(session: Session = Depends(session_of)) -> dict[str, Any]:
    """All editable settings, in a stable order; missing rows fall back to defaults."""
    return _settings_payload(session)


@router.get(
    "/api/v1/settings/schema",
    dependencies=[Depends(require("settings:read"))],
    response_model=SettingsSchemaOut,
)
def get_settings_schema() -> SettingsSchemaOut:
    """Machine-readable field table: the UI renders labels/kinds/ranges from it."""
    return SettingsSchemaOut.model_validate({"groups": settings_schema.wire_groups()})


@router.put(
    "/api/v1/settings",
    dependencies=[Depends(require("settings:write")), Depends(apply_queue_turn)],
)
def put_settings(
    payload: dict[str, Any],
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("settings:write")),
) -> dict[str, Any]:
    """Update only the provided keys; unknown keys are rejected with 422.

    Body: {"values": {"base_currency": "USD"}}. The response repeats the GET
    shape and additionally echoes the accepted values for older clients.
    An optional top-level "version" is the ops segment's precondition (甲-3).
    """
    row = ensure_settings_row(session)
    if isinstance(payload, dict):
        require_section_version(
            entity="运营设置",
            version=payload.get("version"),
            latest_version=int(row.ops_version or 0),
            updated_at_ms=int(row.updated_at_ms or 0),
            entity_id="settings/ops",
        )
    values = payload.get("values") if isinstance(payload, dict) else None
    if not isinstance(values, dict) or not values:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            'body must be {"values": {<key>: <value>, ...}}',
            details={"body": payload},
        )
    unknown = sorted(set(values) - set(settings_schema.SETTING_FIELDS))
    if unknown:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"unknown setting keys: {', '.join(unknown)}",
            details={"unknown": unknown, "known": sorted(settings_schema.SETTING_FIELDS)},
        )
    accepted: dict[str, str] = {}
    for key, raw in values.items():
        accepted[key] = settings_schema.coerce_setting(key, raw)
    stamp = now_ms()
    for key, text in accepted.items():
        settings_schema.write_setting(row, key, text)
    row.ops_version += 1
    row.updated_at_ms = stamp
    # W10 票 56：影响基座网关的设置（请求正文是否记录）保存即生效；其余设置
    # 渲染结果不变，入口会直接跳过下发并照常提交。
    save_and_apply(session, adapter, principal.username, reason="settings-save")
    payload_out = _settings_payload(session)
    payload_out["values"] = accepted
    return payload_out


@router.get("/api/v1/system-status")
def system_status(request: Request, session: Session = Depends(session_of)) -> dict[str, Any]:
    """每日状态检查结果与当前提醒（W6 ticket 08）；通知中心轮询此端点。

    全局会话门已挡未登录；不设权限键——状态提醒面向所有登录用户的通知中心，
    权限收紧会让成员端轮询 403 并在通知中心刷查询失败（票07 语义）。

    W10 票 55 只做加法：既有的 checked_at/backend_version/checks/notices 原样
    保留（W6 前端在用），另加 runtime（运行态与配置判定）与 startup（启动检查）。
    W10 票 58：再加 jobs（六个后台任务的运行历史与退避状态）与 usage_pull
    （日志回流的水位与间隔），供系统状态分区与通知中心共读。
    """
    payload = status_notice.read_status(session)
    payload["runtime"] = runtime_status.read_runtime(request.app.state, session)
    payload["startup"] = runtime_status.startup_payload(
        getattr(request.app.state, "startup_report", None)
    )
    payload.update(jobs_status.status_payload(session, load_settings()))
    return payload


@router.get("/api/v1/gateway/runtime")
def gateway_runtime(request: Request, session: Session = Depends(session_of)) -> dict[str, Any]:
    """基座网关运行态（W10 票 55）：在线否、版本、同步、最后报错与配置判定。

    与 /api/v1/system-status 同口径：登录即可读，不设权限键。票 60 才在右上角
    与系统状态分区接线；在那之前接口清单闸按白名单放行这一条。
    """
    return runtime_status.read_runtime(request.app.state, session)


@router.get("/api/v1/connection")
def connection_info(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(current_principal),
    adapter: DataPlaneAdapter = Depends(get_adapter),
) -> dict[str, Any]:
    """统一连接地址：所有登录用户可读，运营设置里可改（ticket 16）。

    空字符串 = 未配置，前端回退到浏览器当前 host 与适配器默认端口；控制面只
    存显式配置的公网地址，读取侧不需要 settings:read，避免客户看不到接入信息。
    端点清单与默认端口由适配器 client contract 提供（ADR-029 ticket 04），系统
    层不再硬编码数据面路径。
    """
    row = get_settings_row(session)
    configured = row.gateway_base_url
    # Connection facts are contract facts: the endpoint list is only what the
    # adapter declares it actually serves, in its declaration order.
    contract = adapter.client_contract()
    return {
        "base_url": configured,
        "configured": bool(configured),
        "default_port": contract.default_port,
        "endpoints": list(contract.endpoint_paths()),
        "updated_at": ms_to_iso(row.updated_at_ms) if row.updated_at_ms else "",
        "editable": "settings:write" in principal.permissions,
    }


@router.get(
    "/api/v1/audit-logs",
    response_model=ListEnvelope[AuditLogOut],
    dependencies=[Depends(require("audits:read"))],
)
def list_audit_logs(
    session: Session = Depends(session_of),
    page_size: int = 50,
    offset: int = 0,
    q: str = "",
    sort: str = "",
    order: str = "",
    action: str = "",
    actor: str = "",
    from_ms: int = 0,
    to_ms: int = 0,
) -> ListEnvelope[AuditLogOut]:
    """Audit trail, newest first; every filter runs in the database.

    q searches action/entity_id; action and actor are case-insensitive
    substring filters; from_ms/to_ms bound created_at_ms. Sort key:
    created_at_ms (default created_at_ms.desc, id tie-break). Append-only table:
    the total stops at 10000 and total_capped is true beyond that.
    """
    limit, off = page_params(page_size, offset)
    key, descending = parse_sort(
        sort,
        allowed=AUDIT_SORTS,
        default="created_at_ms",
        order=order,
        default_descending=True,
    )
    statement = select(AuditLogORM)
    clause = keyword_clause([AuditLogORM.action, AuditLogORM.entity_id], q)
    if clause is not None:
        statement = statement.where(clause)
    if action:
        statement = statement.where(contains_ci(AuditLogORM.action, action))
    if actor:
        statement = statement.where(contains_ci(AuditLogORM.actor, actor))
    if from_ms > 0:
        statement = statement.where(AuditLogORM.created_at_ms >= from_ms)
    if to_ms > 0:
        statement = statement.where(AuditLogORM.created_at_ms <= to_ms)
    count = capped_count(session, statement)
    statement = order_by_stable(
        statement,
        column=AUDIT_SORTS[key],
        descending=descending,
        tiebreak=AuditLogORM.id,
    )
    rows, has_more = fetch_page(session, statement, limit=limit, offset=off)
    items = [
        {
            "id": row.id,
            "actor": row.actor or "",
            "action": row.action or "",
            "target": row.entity_id or "",
            "detail": row.detail_json or "",
            "created_at": ms_to_iso(row.created_at_ms),
        }
        for row in rows
    ]
    return ListEnvelope(**envelope(items, count=count, has_more=has_more, limit=limit, offset=off))


@router.get(
    "/api/v1/config/revisions/latest",
    response_model=ConfigRevisionOut,
    dependencies=[Depends(require("config:read"))],
)
def latest_revision(session: Session = Depends(session_of)) -> ConfigRevisionOut:
    """Alias used by the dashboard: newest archived revision, 404 when empty."""
    row = session.scalars(
        select(ConfigRevisionORM).order_by(ConfigRevisionORM.created_at_ms.desc()).limit(1)
    ).first()
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "no config revision yet")
    return revision_body(row)
