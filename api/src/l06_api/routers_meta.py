"""Meta routes the frontend already calls but the skeleton lacked (task-170).

Five endpoints, all additive and isolated here so other router owners are not
touched:

* GET/PUT /api/v1/settings      - typed settings row (label + updated_at)
* GET /api/v1/audit-logs        - paged, filterable audit trail
* GET /api/v1/system-status     - daily status check results + notices (W6 ticket 08);
  since W10 ticket 55 it also carries the gateway runtime and startup checks
* GET /api/v1/gateway/runtime    - gateway runtime: online/version/sync/config verdict

The GET /api/v1/overview alias of /api/v1/reports/overview was retired by W10
ticket 54: the console always called the report route itself.
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.settings import get_settings as load_settings
from l01_core.timeutil import ms_to_iso, now_ms
from l02_domain.ir import IR_VERSION
from l03_adapters.spi import DataPlaneAdapter
from l04_repo.orm import AuditLogORM
from l04_repo.paging import capped_count
from l04_repo.repository import JOB_FX_SYNC, ensure_settings_row, get_settings_row
from l05_service import (
    address_probe,
    audit,
    auth,
    fx_sync,
    gateway_addresses,
    jobs_status,
    prices,
    report_cache,
    runtime_status,
    settings_schema,
    status_notice,
    user_tree,
)
from l05_service.concurrency import claim_section_version, require_section_version
from l05_service.rollout import keep_report_cache_on_queue_exit, save_and_apply
from l06_api.deps import (
    DEFAULT_PAGE_SIZE,
    apply_queue_turn,
    current_principal,
    get_adapter,
    page_params,
    require,
    session_of,
)
from l06_api.list_models import AuditLogOut
from l06_api.list_support import (
    FilterCountGroupOut,
    FilterCountsOut,
    ListEnvelope,
    contains_ci,
    envelope,
    fetch_page,
    filter_counts_payload,
    keyword_clause,
    order_by_stable,
    parse_sort,
)
from l06_api.responses.meta import (
    ConnectionOut,
    FxSettingsOut,
    FxSettingsSavedOut,
    FxSyncOut,
    GatewayRuntimeOut,
    SettingsAddressesOut,
    SettingsOut,
    SettingsSavedOut,
    SystemStatusOut,
)
from l06_api.schemas import SettingsSchemaOut

router = APIRouter(tags=["meta"])
LOGGER = logging.getLogger("slipstream.settings")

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


class AddressTestIn(BaseModel):
    """One address to probe: the settings key plus the base URL to dial."""

    key: str
    base_url: str


class AddressTestOut(BaseModel):
    """Read-only probe verdict; it never changes settings or triggers an apply."""

    probe_url: str
    http_status: int | None
    content_type: str
    is_json: bool
    ok: bool
    message: str
    elapsed_ms: int


@router.get(
    "/api/v1/settings",
    response_model=SettingsOut,
    dependencies=[Depends(require("settings:read"))],
)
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


@router.get(
    "/api/v1/settings/addresses",
    response_model=SettingsAddressesOut,
    dependencies=[Depends(require("settings:read"))],
)
def get_settings_addresses(
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
) -> dict[str, Any]:
    """Read-only snapshot of the three address bases.

    W10 票 03：运营设置页据此显示每一项的当前生效值与来源。公开地址留空时
    effective 保持空串、来源为 browser——浏览器默认由前端计算，服务端不猜
    host。管理接口的绑定地址是部署事实，不在响应里出现。
    """
    row = ensure_settings_row(session)
    resolved = gateway_addresses.resolve_all_addresses(
        row, load_settings(), adapter.client_contract()
    )
    return {
        "items": [
            {
                "key": item.key,
                "label": settings_schema.SETTING_FIELDS[item.key].label,
                "value": item.setting,
                "effective": item.effective,
                "source": item.source,
            }
            for item in resolved
        ],
        "versions": {"ops": int(row.ops_version or 0)},
        "updated_at_ms": int(row.updated_at_ms or 0),
    }


@router.post(
    "/api/v1/settings/addresses/test",
    dependencies=[Depends(require("settings:read"))],
    response_model=AddressTestOut,
)
def post_settings_address_test(
    payload: AddressTestIn,
    adapter: DataPlaneAdapter = Depends(get_adapter),
) -> AddressTestOut:
    """Probe one connection address read-only: JSON means reachable.

    The address is validated with the same rule PUT uses and then handed to the
    adapter, which dials its own endpoint once with a three-second timeout, no
    retries and no redirect following. A JSON body proves the endpoint answered
    even for 4xx/5xx; HTML or a network error is reported as a failed probe.
    Nothing is written and nothing is applied.
    """
    result = address_probe.probe_address(adapter, payload.key, payload.base_url)
    return AddressTestOut(
        probe_url=result.probe_url,
        http_status=result.http_status,
        content_type=result.content_type,
        is_json=result.is_json,
        ok=result.ok,
        message=result.message,
        elapsed_ms=result.elapsed_ms,
    )


@router.put(
    "/api/v1/settings",
    response_model=SettingsSavedOut,
    dependencies=[Depends(require("settings:write")), Depends(apply_queue_turn)],
)
def put_settings(
    request: Request,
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
    raw_values = payload.get("values") if isinstance(payload, dict) else None
    if isinstance(raw_values, dict) and "report_currency" not in raw_values:
        # R07/A09 refinement: the queue-turn dependency clears caches by default
        # for applies/rollbacks. A save that does not even name report_currency
        # (retention, timezone, addresses, FX source config, ...) cannot change
        # converted report money, so keep cached reports for the next identical GET.
        keep_report_cache_on_queue_exit(session)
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
            '请求体格式不对：应为 {"values": {<设置项>: <值>, ...}}',
            details={"body": payload},
        )
    unknown = sorted(set(values) - set(settings_schema.SETTING_FIELDS))
    if unknown:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"未知的设置项：{', '.join(unknown)}",
            details={"unknown": unknown, "known": sorted(settings_schema.SETTING_FIELDS)},
        )
    accepted: dict[str, str] = {}
    for key, raw in values.items():
        accepted[key] = settings_schema.coerce_setting(key, raw)
    # W10 票 68：切报表币种前必须先有该币种的汇率；fx 规则按生效的取值方式校验。
    _validate_fx_values(row, accepted)
    _require_rate_for_currency(session, row, accepted)
    report_currency_changed = "report_currency" in accepted and accepted[
        "report_currency"
    ] != prices.report_currency_of(row)
    if not report_currency_changed:
        keep_report_cache_on_queue_exit(session)
    stamp = now_ms()
    claim_section_version(
        session,
        row,
        column="ops_version",
        version=payload.get("version") if isinstance(payload, dict) else None,
        entity="运营设置",
        entity_id="settings/ops",
        stamp=stamp,
    )
    for key, text in accepted.items():
        settings_schema.write_setting(row, key, text)
    # W10 票 56：影响基座网关的设置（请求正文是否记录）保存即生效；其余设置
    # 渲染结果不变，入口会直接跳过下发并照常提交。
    # W10 票 01/03：三项地址不进渲染，地址-only 保存不能为了不存在的配置
    # 版本去渲染并等待下发确认；直接提交只递增 ops 版本。
    if set(accepted) <= settings_schema.ADDRESS_SETTING_KEYS:
        session.commit()
    else:
        save_and_apply(session, adapter, principal.username, reason="settings-save")
    if report_currency_changed:
        # R07 double insurance alongside the currency-bearing report cache key.
        report_cache.clear_report_cache()
    if "job_interval_seconds" in accepted:
        runner = getattr(request.app.state, "job_runner", None)
        session_factory = getattr(request.app.state, "session_factory", None)
        if runner is not None and session_factory is not None:
            try:
                jobs_status.update_live_interval(
                    runner, session_factory, float(accepted["job_interval_seconds"])
                )
            except Exception:  # a live-runner hiccup must not undo the saved setting
                LOGGER.exception("job interval saved but could not update the live runner")
    payload_out = _settings_payload(session)
    payload_out["values"] = accepted
    return payload_out


#: The four fx settings this page owns (the rate table lives beside them).
FX_SETTING_KEYS = ("fx_mode", "fx_api_url", "fx_extract_mode", "fx_rules_json")

#: Switching the report currency is refused until the new currency has a rate.
FX_CURRENCY_MISMATCH = "这个币种还没有汇率，请先填写或同步汇率"


def _validate_fx_values(row, values: dict[str, str]) -> None:
    """Mode-aware rule check (length cap, nested quantifiers, compilability).

    The rule JSON is normalized in place so the stored text is canonical; a
    missing rules value re-validates whatever is already stored against the new
    mode, because switching 按字段路径 -> 按正则 must not smuggle a bad pattern.
    """
    mode = values.get("fx_extract_mode") or (row.fx_extract_mode or "field")
    raw = values.get("fx_rules_json")
    if raw is None:
        if "fx_extract_mode" not in values:
            return
        raw = row.fx_rules_json or "{}"
    values["fx_rules_json"] = fx_sync.validate_rules_text(raw, mode)


def _require_rate_for_currency(session: Session, row, values: dict[str, str]) -> None:
    """A report-currency switch needs the new currency on file (spec §58)."""
    target = values.get("report_currency")
    if not target or target == prices.report_currency_of(row):
        return
    if prices.has_rate(session, target):
        return
    raise AppError(
        ErrorCode.VALIDATION_ERROR,
        FX_CURRENCY_MISMATCH,
        details={
            "report_currency": target,
            "known": sorted(prices.usd_rates(row)),
            "hint": "在运营设置的汇率分区手动填写，或配置接口后同步",
        },
    )


def _coerce_rate_table(raw: Any) -> dict[str, int]:
    """One currency-per-line rate table from the fx form: positive integer micro."""
    if raw is None or raw == {}:
        return {}
    if not isinstance(raw, dict):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "rates 必须是 {币种: 汇率微单位} 的对象",
            details={"rates": raw},
        )
    rates: dict[str, int] = {}
    for code, value in raw.items():
        normalized = str(code or "").strip().upper()
        if not fx_sync.CURRENCY_CODE.match(normalized):
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"不支持的币种代码：{code}",
                details={"currency": code},
            )
        try:
            amount = int(str(value).strip())
        except (TypeError, ValueError):
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"{normalized} 的汇率必须是整数 micro 单位",
                details={"currency": normalized, "value": value},
            ) from None
        if amount <= 0:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"{normalized} 的汇率必须大于 0",
                details={"currency": normalized, "value": value},
            )
        if normalized == prices.BASE_CURRENCY:
            continue
        rates[normalized] = amount
    return rates


def _fx_payload(session: Session) -> dict[str, Any]:
    """The console 汇率分区: current table, the four settings, the last pass."""
    row = get_settings_row(session)
    payload = prices.fx_payload(row)
    payload["values"] = {key: settings_schema.read_setting(row, key) for key in FX_SETTING_KEYS}
    payload["versions"] = {"ops": int(row.ops_version or 0)}
    payload["updated_at_ms"] = int(row.updated_at_ms or 0)
    payload["last_sync"] = fx_sync.last_result(session) or None
    payload["job"] = jobs_status.job_payload(session, JOB_FX_SYNC)
    return payload


@router.get(
    "/api/v1/settings/fx",
    response_model=FxSettingsOut,
    dependencies=[Depends(require("settings:read"))],
)
def get_fx_settings(session: Session = Depends(session_of)) -> dict[str, Any]:
    """汇率分区（W10 票 68）：汇率表、来源设置与最近一次同步结果。

    取代旧的 GET /api/v1/fx：汇率不再是独立资源，而是设置行的一部分；运营
    设置页一次拿到表、四项来源设置、最近同步与任务运行记录。
    """
    return _fx_payload(session)


@router.put(
    "/api/v1/settings/fx",
    response_model=FxSettingsSavedOut,
    dependencies=[Depends(require("settings:write"))],
)
def put_fx_settings(
    payload: dict[str, Any],
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("settings:write")),
) -> dict[str, Any]:
    """Save the fx section in one request: source settings plus manual rates.

    Body: {"values": {"fx_mode": ...}, "rates": {"CNY": 138889}, "version": n}.
    A rate is the micro-USD value of one unit of the currency; an omitted
    currency keeps what it had. Rules are validated against the *effective*
    extraction mode (the incoming one, else the stored one).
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
    if values is None:
        values = {}
    if not isinstance(values, dict):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            '请求体格式不对：应为 {"values": {<设置项>: <值>}}',
            details={"body": payload},
        )
    unknown = sorted(set(values) - set(FX_SETTING_KEYS))
    if unknown:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"未知的设置项：{', '.join(unknown)}",
            details={"unknown": unknown, "known": list(FX_SETTING_KEYS)},
        )
    accepted = {key: settings_schema.coerce_setting(key, raw) for key, raw in values.items()}
    _validate_fx_values(row, accepted)
    rates = _coerce_rate_table(payload.get("rates") if isinstance(payload, dict) else None)
    if not accepted and not rates:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "没有要保存的内容：请至少修改一项设置或汇率",
            details={"body": payload},
        )
    stamp = now_ms()
    claim_section_version(
        session,
        row,
        column="ops_version",
        version=payload.get("version") if isinstance(payload, dict) else None,
        entity="运营设置",
        entity_id="settings/ops",
        stamp=stamp,
    )
    rates_before = prices.usd_rates(row)
    for key, text in accepted.items():
        settings_schema.write_setting(row, key, text)
    if rates:
        prices.set_fx_rates(session, rates, source="manual")
    rates_changed = bool(rates) and prices.usd_rates(row) != rates_before
    session.commit()
    if rates_changed:
        # R07: service cleared on the write; the HTTP boundary repeats it after
        # commit so a successful manual rate change never leaves cached money.
        report_cache.clear_report_cache()
    out = _fx_payload(session)
    out["values_saved"] = accepted
    out["rates_saved"] = sorted(rates)
    out["operator"] = principal.username
    return out


@router.post(
    "/api/v1/settings/fx/sync",
    response_model=FxSyncOut,
    dependencies=[Depends(require("settings:write"))],
)
def sync_fx_now(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("settings:write")),
) -> dict[str, Any]:
    """立即同步：run one fx pass now and return what it actually did.

    The pass is the same one the background job runs and is recorded in the same
    job row, so the page, the run history and the notification center agree. A
    failed request is reported (not raised): the operator pressed a button and
    needs the reason, while the run record keeps the failure visible.
    """
    started = now_ms()
    error = ""
    result: dict[str, Any] = {}
    try:
        result = fx_sync.sync_rates(session)
    except fx_sync.FxSyncError as exc:
        error = str(exc)
    if error:
        record = fx_sync.record_manual_run(
            session, ok=False, summary=f"失败：{error}", started_ms=started, error=error
        )
        fx_sync.store_last_result(
            session,
            {
                "mode": "api",
                "ok": False,
                "skipped": False,
                "updated": [],
                "missing": [],
                "failed": [],
                "error": error,
                "checked_at_ms": now_ms(),
            },
        )
        session.commit()
        out = _fx_payload(session)
        out.update({"ok": False, "error": error, "run": record, "operator": principal.username})
        return out
    record = fx_sync.record_manual_run(
        session, ok=True, summary=fx_sync.summary_text(result), started_ms=started
    )
    fx_sync.store_last_result(session, result)
    session.commit()
    out = _fx_payload(session)
    out.update({"ok": True, "result": result, "run": record, "operator": principal.username})
    return out


def _member_system_status() -> dict[str, Any]:
    """客户/分销商只拿稳定形状与后端版本，不含全局自检、任务或运行态（ADR-072）。"""
    return {
        "checked_at": "",
        "backend_version": status_notice.CONTROL_PLANE_VERSION,
        "checks": {},
        "notices": [],
        "runtime": runtime_status.neutral_runtime(),
        "startup": None,
        "jobs": [],
        "usage_pull": {
            "last_success_at_ms": 0,
            "last_success_at": "",
            "last_status": "",
            "last_run_at_ms": 0,
            "last_run_at": "",
            "interval_seconds": 0.0,
            "next_run_at_ms": 0,
            "next_run_at": "",
        },
    }


@router.get("/api/v1/system-status", response_model=SystemStatusOut)
def system_status(
    request: Request,
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(current_principal),
) -> dict[str, Any]:
    """每日状态检查结果与当前提醒（W6 ticket 08）；通知中心轮询此端点。

    全局会话门已挡未登录；不设权限键——状态提醒面向所有登录用户的通知中心，
    权限收紧会让成员端轮询 403 并在通知中心刷查询失败（票07 语义）。

    W10 票 55 只做加法：既有的 checked_at/backend_version/checks/notices 原样
    保留（W6 前端在用），另加 runtime（运行态与配置判定）与 startup（启动检查）。
    W10 票 58：再加 jobs（后台任务的运行历史与退避状态）与 usage_pull
    （日志回流的水位与间隔），供系统状态分区与通知中心共读。
    """
    if not user_tree.has_global_scope(principal):
        # ADR-072：全局自检/配置与网关故障/后台任务/回流状态只给内置全局视角。
        return _member_system_status()
    payload = status_notice.read_status(session)
    payload["runtime"] = runtime_status.read_runtime(request.app.state, session)
    payload["startup"] = runtime_status.startup_payload(
        getattr(request.app.state, "startup_report", None)
    )
    payload.update(jobs_status.status_payload(session, load_settings()))
    return payload


@router.get("/api/v1/gateway/runtime", response_model=GatewayRuntimeOut)
def gateway_runtime(
    request: Request,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal: auth.Principal = Depends(current_principal),
) -> dict[str, Any]:
    """基座网关运行态：在线否、版本、同步、最后报错与配置判定。

    与 /api/v1/system-status 同口径：登录即可读，不设权限键。
    W7 乙-1（票 74）：原来随免登录的 /api/v1/health 出去的适配器名、IR 版本与
    基座网关端口挪到这里（字段名不变），所以这些部署细节也要有会话才看得到。
    """
    if not user_tree.has_global_scope(principal):
        # ADR-072：适配器名、IR 版本、基座网关端口与探测错误都是部署级事实。
        payload = runtime_status.neutral_runtime()
        payload.update({"adapter": "", "ir_version": "", "data_plane_port": 0})
        return payload
    payload = runtime_status.read_runtime(request.app.state, session)
    payload.update(
        {
            "adapter": load_settings().data_plane_adapter,
            "ir_version": IR_VERSION,
            # 基座网关端口与键名都归适配器 contract 所有（ADR-029），系统层不拼。
            **adapter.client_contract().health_fields(),
        }
    )
    return payload


@router.get("/api/v1/connection", response_model=ConnectionOut)
def connection_info(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(current_principal),
    adapter: DataPlaneAdapter = Depends(get_adapter),
) -> dict[str, Any]:
    """统一连接地址：所有登录用户可读，运营设置里可改（ticket 16）。

    空字符串 = 未配置，前端回退到浏览器当前 host 与适配器默认端口；用户平台只
    存显式配置的公网地址，读取侧不需要 settings:read，避免客户看不到接入信息。
    端点清单与默认端口由适配器 client contract 提供（ADR-029 ticket 04），系统
    层不再硬编码基座网关路径。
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
    page_size: int = DEFAULT_PAGE_SIZE,
    offset: int = 0,
    q: str = "",
    sort: str = "",
    order: str = "",
    action: str = "",
    actor: str = "",
    category: str = "",
    from_ms: int = 0,
    to_ms: int = 0,
) -> ListEnvelope[AuditLogOut]:
    """Audit trail, newest first; every filter runs in the database.

    q searches action/entity_id; action and actor are case-insensitive
    substring filters; category selects one entry of
    l05_service.audit.CATEGORIES (unknown value is a 422); from_ms/to_ms bound
    created_at_ms. Sort key: created_at_ms (default created_at_ms.desc, id
    tie-break). Append-only table: the total stops at 10000 and total_capped is
    true beyond that.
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
    if category:
        if category not in audit.CATEGORIES:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"不支持的分类：{category}（可选值：{'、'.join(audit.CATEGORIES)}）",
            )
        statement = statement.where(AuditLogORM.entity_type.in_(audit.CATEGORIES[category]))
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
    # 显示名与原始值一起返回：界面读 name，筛选与排障读原值（票 160）。
    names = audit.display_names(
        session,
        [(row.entity_type or "", row.entity_id or "") for row in rows]
        + [("user", row.actor or "") for row in rows],
    )
    items = [
        {
            "id": row.id,
            "actor": row.actor or "",
            "action": row.action or "",
            "action_label": audit.action_label(row.entity_type or "", row.action or ""),
            "target_name": names.get((row.entity_type or "", row.entity_id or ""), "")
            or (row.entity_id or ""),
            "actor_name": names.get(("user", row.actor or ""), "") or (row.actor or ""),
            "category": audit.category_of(row.entity_type or ""),
            "target": row.entity_id or "",
            "detail": row.detail_json or "",
            "created_at": ms_to_iso(row.created_at_ms),
        }
        for row in rows
    ]
    return ListEnvelope(**envelope(items, count=count, has_more=has_more, limit=limit, offset=off))


@router.get(
    "/api/v1/audit-logs/filter-counts",
    response_model=FilterCountsOut,
    dependencies=[Depends(require("audits:read"))],
)
def audit_filter_counts(
    session: Session = Depends(session_of),
    q: str = "",
    action: str = "",
    actor: str = "",
) -> FilterCountsOut:
    """Category hit counts for the audit list (票 129, ADR-053 / spec 6.7).

    One GROUP BY over entity_type under the same keyword/action/actor filters the
    list uses, then rolled up into the categories of
    l05_service.audit.CATEGORIES. Every category is offered even when it is 0
    (measured zero, not hidden), and the "all" bucket is the same total the list
    would return with no category condition.
    """
    statement = (
        select(AuditLogORM.entity_type, func.count())
        .group_by(AuditLogORM.entity_type)
        .order_by(AuditLogORM.entity_type)
    )
    clause = keyword_clause([AuditLogORM.action, AuditLogORM.entity_id], q)
    if clause is not None:
        statement = statement.where(clause)
    if action:
        statement = statement.where(contains_ci(AuditLogORM.action, action))
    if actor:
        statement = statement.where(contains_ci(AuditLogORM.actor, actor))
    by_category = {category: 0 for category in audit.CATEGORIES}
    by_category["other"] = 0
    total = 0
    for entity_type, count in session.execute(statement):
        category = audit.category_of(entity_type or "")
        by_category[category] = by_category.get(category, 0) + int(count)
        total += int(count)
    return FilterCountsOut(
        groups=[
            FilterCountGroupOut(
                key="category",
                counts=filter_counts_payload(total, by_category),
            )
        ]
    )
