"""Editable policies, guardrails and MCP servers (ticket 11).

Every write is dry-run validated through the same IR -> adapter pipeline the
apply path uses: generic IR rules + adapter capability checks + render. A
document that would fail apply is rejected with 422 and never stored. W10 ticket
56: saving also applies (save_and_apply), so the operator sees the resulting
revision in the normal rollout history without pressing 下发.
"""

from __future__ import annotations

import json

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.settings import get_settings
from l02_domain.transforms_codec import (
    GLOBAL_BODY_LOCATION,
    injection_body_conflict_error,
    injection_conflict_message,
    request_body_rewrite_in,
)
from l03_adapters.spi import DataPlaneAdapter
from l04_repo.orm import ApiKeyORM, PublicModelORM, UpstreamORM, UserORM
from l05_service.concurrency import require_section_version
from l05_service.policies import GUARDRAILS_NOTE, guardrails_spec, mcp_spec
from l05_service.policy_store import (
    DEFAULT_GUARDRAIL_CONFIG,
    DEFAULT_MCP_CONFIG,
    DEFAULT_POLICY_CONFIG,
    GUARDRAIL_KEY,
    MCP_KEY,
    POLICY_KEY,
    capability,
    load_guardrail_config,
    load_mcp_config,
    load_policy_config,
    mcp_capabilities,
    mcp_spec_from_config,
    normalize_policy_config,
    policy_capabilities,
    policy_effective,
    reset_config,
    save_guardrail_config,
    save_mcp_config,
    save_policy_config,
    section_updated_at_ms,
    section_version,
    validate_configuration,
)
from l05_service.policy_store import (
    save_policy_bundle as stage_policy_bundle,
)
from l05_service.rbac import require_permission
from l05_service.rollout import save_and_apply
from l06_api.adapter_factory import make_adapter
from l06_api.deps import apply_queue_turn, get_adapter, require, session_of
from l06_api.responses.ops import (
    GuardrailsOut,
    McpServersOut,
    PoliciesOut,
    PolicyBundleOut,
    ValidationResultOut,
)
from l06_api.schemas import (
    GuardrailConfigIn,
    GuardrailItemOut,
    McpConfig,
    PolicyBundleIn,
    PolicyConfigIn,
    PolicyCountsOut,
)

router = APIRouter(tags=["policies"])

NOTES = {
    "cors": (
        "用户平台 CORS 由 SLIPSTREAM_CORS_ORIGINS 决定；"
        "此处的 enabled 控制基座网关 llm.policies.cors"
    ),
    "api_key": "enabled=false 表示基座网关匿名放行（不渲染 llm.policies.apiKey），密钥仍保留在台账",
    "rate_limit": "请求级限流为全局规则；预付费余额由用户平台账本执行，不渲染逐用户桶（E12）",
    "timeout": "时长写法（如 60s、500ms，单位 ms/s/m）；留空表示不渲染该字段",
    "retry": (
        "请求内重试渲染为顶层 policies[]（target route internal/llm:request），"
        "attempts 为首次之后的尝试次数（>=2 才能跨层 failover）；"
        "codes 含 4xx 时必须同时配置 health（unhealthy_expression + consecutive_failures）"
    ),
    "health": (
        "逐模型健康标记与驱逐（llm.models[].health）；"
        "表达式单独配置不会驱逐主层（E16/E17），必须带 consecutive_failures >= 1"
    ),
    "tracing": (
        "M5-a 链路追踪：启用后每次上游尝试都会导出到用户平台接收器（默认关闭）；"
        "random_sampling 必须为开才产生尝试记录（默认 false，E19）"
    ),
    "transformations": "默认响应头删除按 ADR-010 追加在用户规则之后；保护头仅用户平台记录",
    "prompt_injection": (
        "提示词注入只对走 chat 端点的入站请求生效；"
        "挡位用下拉（off / lite / full / ultra），各档可编辑自定义覆盖，"
        "预设文本由用户平台单份随版本发布、本页不做联网拉取或版本更新；"
        "与同一上游的请求体改写互斥（请先移除其一）；存储字段为挡位枚举，默认 off"
    ),
    "guardrails_webhook": "webhook 护栏仅 reject/audit，target 只能是 host（无路径），不支持 scope",
    "mcp_http": "基座网关拒收 http 变体；只支持 sse/stdio，http 会在保存时被 422 拒绝",
}


def _counts(session: Session) -> PolicyCountsOut:
    """Row counts the policies page shows; one query per table, no joins."""
    return PolicyCountsOut(
        upstreams=session.scalar(select(func.count()).select_from(UpstreamORM)) or 0,
        public_models=session.scalar(select(func.count()).select_from(PublicModelORM)) or 0,
        api_keys_active=session.scalar(
            select(func.count()).select_from(ApiKeyORM).where(ApiKeyORM.status == "active")
        )
        or 0,
        users=session.scalar(select(func.count()).select_from(UserORM)) or 0,
    )


def _policy_payload(session: Session, config: dict, updated_at_ms: int) -> dict:
    adapter = make_adapter(get_settings())
    # Storage omits empty/default values; response still exposes the effective default shape.
    presented = normalize_policy_config(config)
    return {
        "config": presented,
        "defaults": DEFAULT_POLICY_CONFIG,
        "effective": policy_effective(presented),
        "counts": _counts(session),
        "capabilities": policy_capabilities(adapter),
        "notes": NOTES,
        "updated_at_ms": updated_at_ms,
        # The policy section's own token (甲-3: 设置行四段各用各的版本号).
        "version": section_version(session, POLICY_KEY),
    }


def _ensure_valid(
    session: Session,
    *,
    policy_config: dict,
    guardrail_config: dict,
    mcp_config: dict,
    title: str,
) -> None:
    adapter = make_adapter(get_settings())
    result = validate_configuration(
        policy_config=policy_config,
        guardrail_config=guardrail_config,
        mcp_config=mcp_config,
        adapter=adapter,
    )
    if not result.ok:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            title,
            details={"errors": list(result.errors), "warnings": list(result.warnings)},
        )


def _prompt_injection_conflicts(session: Session, config: dict) -> list[str]:
    """票 214 互斥（策略保存入口）：注入开启时列出请求体改写的冲突位置。

    先看本级（这份策略文档的全局改写规则）有没有请求体改写，再扫已存上游：
    注入按入站端点对全部上游生效，任何一个上游配了请求体改写都冲突。粒度是
    单个上游，错误逐一点名（不按整份策略一刀切）；判定与文案都在改写编解码层
    （「请先移除其一」），这里只做扫描接线。
    """
    injection = config.get("prompt_injection")
    gear = str(injection.get("gear") or "off") if isinstance(injection, dict) else "off"
    if gear == "off":
        return []
    conflicts: list[str] = []
    global_rules = (config.get("transformations") or {}).get("global_rules")
    if isinstance(global_rules, dict) and request_body_rewrite_in(global_rules):
        conflicts.append(GLOBAL_BODY_LOCATION)
    for row in session.scalars(select(UpstreamORM).order_by(UpstreamORM.name)).all():
        if not row.transforms_json:
            continue
        try:
            stored = json.loads(row.transforms_json)
        except ValueError:
            continue
        if request_body_rewrite_in(stored):
            conflicts.append(f"上游 {row.name}（改写规则）")
    return conflicts


@router.get(
    "/api/v1/policies",
    response_model=PoliciesOut,
    dependencies=[Depends(require("policies:read"))],
)
def current_policies(session: Session = Depends(session_of)) -> dict:
    """Editable document plus the effective data-plane preview and capabilities."""
    config, updated = load_policy_config(session)
    return _policy_payload(session, config, updated)


#: Write permission per submitted bundle section. Today RBAC deliberately has one
#: governance write key for all three documents (`policies:write`); keeping the
#: map makes the check explicit per actually submitted section.
_BUNDLE_WRITE_PERMISSIONS = {
    "policies": "policies:write",
    "guardrails": "policies:write",
    "mcp": "policies:write",
}


@router.put(
    "/api/v1/policy-bundle",
    response_model=PolicyBundleOut,
    dependencies=[Depends(require("policies:write")), Depends(apply_queue_turn)],
)
def update_policy_bundle(
    payload: PolicyBundleIn,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("policies:write")),
) -> dict:
    """One confirmed save over any selected policy sections (G1, plan A).

    All selected sections pass their own version preconditions and the combined
    candidate validation before one transaction stages them; one render/apply/
    confirmation then commits or rolls back all of them together. The response
    reports how that single rollout ended (confirmed vs unavailability vs the
    failure's state_inconsistent flag) instead of letting the UI guess.
    """
    selected = [
        name for name in ("policies", "guardrails", "mcp") if getattr(payload, name) is not None
    ]
    if not selected:
        raise AppError(ErrorCode.VALIDATION_ERROR, "至少选择一个待保存的分区")
    for name in selected:
        require_permission(principal.permissions, _BUNDLE_WRITE_PERMISSIONS[name])

    stored_policy, _ = load_policy_config(session)
    stored_guardrails, _ = load_guardrail_config(session)
    stored_mcp, _ = load_mcp_config(session)
    candidate_policy = (
        payload.policies.config.model_dump() if payload.policies is not None else stored_policy
    )
    candidate_guardrails = (
        payload.guardrails.config.model_dump()
        if payload.guardrails is not None
        else stored_guardrails
    )
    candidate_mcp = payload.mcp.config.model_dump() if payload.mcp is not None else stored_mcp

    # 1) Optimistic preconditions: every selected section's own version, before
    #    any candidate is written or any version column is claimed.
    if payload.policies is not None:
        require_section_version(
            entity="策略配置",
            version=payload.policies.version,
            latest_version=section_version(session, POLICY_KEY),
            updated_at_ms=section_updated_at_ms(session, POLICY_KEY),
            entity_id="settings/policy",
        )
    if payload.guardrails is not None:
        require_section_version(
            entity="护栏配置",
            version=payload.guardrails.version,
            latest_version=section_version(session, GUARDRAIL_KEY),
            updated_at_ms=section_updated_at_ms(session, GUARDRAIL_KEY),
            entity_id="settings/guardrail",
        )
    if payload.mcp is not None:
        require_section_version(
            entity="MCP 配置",
            version=payload.mcp.version,
            latest_version=section_version(session, MCP_KEY),
            updated_at_ms=section_updated_at_ms(session, MCP_KEY),
            entity_id="settings/mcp",
        )

    # 2) Whole-candidate dry-run, including the cross-document injection conflict.
    if payload.mcp is not None:
        names = [server.get("name") for server in candidate_mcp["servers"]]
        if len(names) != len(set(names)):
            raise AppError(ErrorCode.CONFLICT, "MCP 服务器名称重复")
    conflicts = _prompt_injection_conflicts(session, candidate_policy)
    if conflicts:
        raise injection_body_conflict_error(conflicts)
    _ensure_valid(
        session,
        policy_config=candidate_policy,
        guardrail_config=candidate_guardrails,
        mcp_config=candidate_mcp,
        title="整批配置未通过基座网关校验，本次保存没有写入任何分区",
    )

    # 3) One transaction: CAS every selected section, stage all JSON documents,
    #    then one render/apply/confirm/archive via save_and_apply. Its default
    #    on_failure="raise" never commits on a failed apply; it rolls back the
    #    same Session (all three staged documents and claimed versions included).
    updated = stage_policy_bundle(
        session,
        policies=(candidate_policy, payload.policies.version)
        if payload.policies is not None
        else None,
        guardrails=(candidate_guardrails, payload.guardrails.version)
        if payload.guardrails is not None
        else None,
        mcp=(candidate_mcp, payload.mcp.version) if payload.mcp is not None else None,
    )
    outcome = save_and_apply(
        session, adapter, principal.username, reason="policy-bundle-save"
    )
    return {
        "policies": _policy_payload(session, candidate_policy, updated),
        "guardrails": _guardrail_payload(session, candidate_guardrails, updated),
        "mcp": _mcp_payload(session, candidate_mcp, updated),
        "applied": {
            "revision_id": outcome.revision.id if outcome.revision is not None else None,
            "changed": outcome.changed,
            "confirmed": outcome.confirmed,
            "unavailable": outcome.unavailable,
            "detail": outcome.detail,
        },
    }


@router.put(
    "/api/v1/policies",
    response_model=PoliciesOut,
    dependencies=[Depends(require("policies:write")), Depends(apply_queue_turn)],
)
def update_policies(
    payload: PolicyConfigIn,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("policies:write")),
    version: int | None = None,
) -> dict:
    require_section_version(
        entity="策略配置",
        version=version,
        latest_version=section_version(session, POLICY_KEY),
        updated_at_ms=section_updated_at_ms(session, POLICY_KEY),
        entity_id="settings/policy",
    )
    config = payload.config.model_dump()
    # 票 214：互斥两个方向都拦——先有请求体改写、后在策略里打开注入（或改挡位）
    # 也要拒；文案与上游保存入口相同（「请先移除其一」）。
    conflicts = _prompt_injection_conflicts(session, config)
    if conflicts:
        raise injection_body_conflict_error(conflicts)
    guardrail_config, _ = load_guardrail_config(session)
    mcp_config, _ = load_mcp_config(session)
    _ensure_valid(
        session,
        policy_config=config,
        guardrail_config=guardrail_config,
        mcp_config=mcp_config,
        title="策略配置未通过基座网关校验，未保存",
    )
    updated = save_policy_config(session, config, version=version)
    save_and_apply(session, adapter, principal.username, reason="policy-save")
    return _policy_payload(session, config, updated)


@router.delete(
    "/api/v1/policies",
    response_model=PoliciesOut,
    dependencies=[Depends(require("policies:write")), Depends(apply_queue_turn)],
)
def reset_policies(
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("policies:write")),
    version: int | None = None,
) -> dict:
    require_section_version(
        entity="策略配置",
        version=version,
        latest_version=section_version(session, POLICY_KEY),
        updated_at_ms=section_updated_at_ms(session, POLICY_KEY),
        entity_id="settings/policy",
    )
    updated = reset_config(session, POLICY_KEY, version=version)
    save_and_apply(session, adapter, principal.username, reason="policy-reset")
    return _policy_payload(session, DEFAULT_POLICY_CONFIG, updated)


@router.post(
    "/api/v1/policies/validate",
    response_model=ValidationResultOut,
    dependencies=[Depends(require("policies:read"))],
)
def validate_policies(payload: PolicyConfigIn, session: Session = Depends(session_of)) -> dict:
    guardrail_config, _ = load_guardrail_config(session)
    mcp_config, _ = load_mcp_config(session)
    result = validate_configuration(
        policy_config=payload.config.model_dump(),
        guardrail_config=guardrail_config,
        mcp_config=mcp_config,
        adapter=make_adapter(get_settings()),
    )
    errors = list(result.errors)
    # 票 214：校验端点与保存入口同一互斥判定，冲突位置进 errors 而不是 422。
    conflicts = _prompt_injection_conflicts(session, payload.config.model_dump())
    if conflicts:
        errors.append(injection_conflict_message(conflicts))
    return {"ok": result.ok and not conflicts, "errors": errors, "warnings": list(result.warnings)}


def _guardrail_payload(session: Session, config: dict, updated_at_ms: int) -> dict:
    adapter = make_adapter(get_settings())
    block = guardrails_spec(adapter)
    return {
        "config": config,
        "defaults": DEFAULT_GUARDRAIL_CONFIG,
        "adapter": block.adapter,
        "items": [
            GuardrailItemOut(
                key=item.key,
                supported=item.supported,
                since_version=item.since_version,
                note=item.note,
                verified=item.verified,
            )
            for item in block.items
        ],
        "capabilities": {
            "regex": capability(adapter, "policies.guardrails.regex"),
            "webhook": capability(adapter, "policies.guardrails.webhook"),
        },
        "note": GUARDRAILS_NOTE,
        "updated_at_ms": updated_at_ms,
        "version": section_version(session, GUARDRAIL_KEY),
    }


@router.get(
    "/api/v1/guardrails",
    response_model=GuardrailsOut,
    dependencies=[Depends(require("policies:read"))],
)
def guardrails(session: Session = Depends(session_of)) -> dict:
    config, updated = load_guardrail_config(session)
    return _guardrail_payload(session, config, updated)


@router.put(
    "/api/v1/guardrails",
    response_model=GuardrailsOut,
    dependencies=[Depends(require("policies:write")), Depends(apply_queue_turn)],
)
def update_guardrails(
    payload: GuardrailConfigIn,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("policies:write")),
    version: int | None = None,
) -> dict:
    require_section_version(
        entity="护栏配置",
        version=version,
        latest_version=section_version(session, GUARDRAIL_KEY),
        updated_at_ms=section_updated_at_ms(session, GUARDRAIL_KEY),
        entity_id="settings/guardrail",
    )
    config = payload.config.model_dump()
    policy_config, _ = load_policy_config(session)
    mcp_config, _ = load_mcp_config(session)
    _ensure_valid(
        session,
        policy_config=policy_config,
        guardrail_config=config,
        mcp_config=mcp_config,
        title="护栏配置未通过基座网关校验，未保存",
    )
    updated = save_guardrail_config(session, config, version=version)
    save_and_apply(session, adapter, principal.username, reason="guardrail-save")
    return _guardrail_payload(session, config, updated)


@router.delete(
    "/api/v1/guardrails",
    response_model=GuardrailsOut,
    dependencies=[Depends(require("policies:write")), Depends(apply_queue_turn)],
)
def reset_guardrails(
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("policies:write")),
    version: int | None = None,
) -> dict:
    require_section_version(
        entity="护栏配置",
        version=version,
        latest_version=section_version(session, GUARDRAIL_KEY),
        updated_at_ms=section_updated_at_ms(session, GUARDRAIL_KEY),
        entity_id="settings/guardrail",
    )
    updated = reset_config(session, GUARDRAIL_KEY, version=version)
    save_and_apply(session, adapter, principal.username, reason="guardrail-reset")
    return _guardrail_payload(session, DEFAULT_GUARDRAIL_CONFIG, updated)


@router.post(
    "/api/v1/guardrails/validate",
    response_model=ValidationResultOut,
    dependencies=[Depends(require("policies:read"))],
)
def validate_guardrails(payload: GuardrailConfigIn, session: Session = Depends(session_of)) -> dict:
    policy_config, _ = load_policy_config(session)
    mcp_config, _ = load_mcp_config(session)
    result = validate_configuration(
        policy_config=policy_config,
        guardrail_config=payload.config.model_dump(),
        mcp_config=mcp_config,
        adapter=make_adapter(get_settings()),
    )
    return {"ok": result.ok, "errors": list(result.errors), "warnings": list(result.warnings)}


def _mcp_payload(session: Session, config: dict, updated_at_ms: int) -> dict:
    adapter = make_adapter(get_settings())
    block = mcp_spec_from_config(config, adapter)
    return {
        "servers": config.get("servers") or [],
        "port": config.get("port"),
        "defaults": DEFAULT_MCP_CONFIG,
        "supported": block.supported,
        "transports": mcp_capabilities(adapter),
        "note": block.note or mcp_spec(adapter).note,
        "updated_at_ms": updated_at_ms,
        "version": section_version(session, MCP_KEY),
    }


@router.get(
    "/api/v1/mcp-servers",
    response_model=McpServersOut,
    dependencies=[Depends(require("policies:read"))],
)
def list_mcp_servers(session: Session = Depends(session_of)) -> dict:
    config, updated = load_mcp_config(session)
    return _mcp_payload(session, config, updated)


def _require_mcp_version(session: Session, version: int | None) -> None:
    require_section_version(
        entity="MCP 配置",
        version=version,
        latest_version=section_version(session, MCP_KEY),
        updated_at_ms=section_updated_at_ms(session, MCP_KEY),
        entity_id="settings/mcp",
    )


@router.put(
    "/api/v1/mcp-servers",
    response_model=McpServersOut,
    dependencies=[Depends(require("policies:write")), Depends(apply_queue_turn)],
)
def replace_mcp_servers(
    payload: McpConfig,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("policies:write")),
    version: int | None = None,
) -> dict:
    """Whole-document replace used by the raw JSON editor."""
    _require_mcp_version(session, version)
    config = payload.model_dump()
    names = [server.get("name") for server in config["servers"]]
    if len(names) != len(set(names)):
        raise AppError(ErrorCode.CONFLICT, "MCP 服务器名称重复")
    policy_config, _ = load_policy_config(session)
    guardrail_config, _ = load_guardrail_config(session)
    _ensure_valid(
        session,
        policy_config=policy_config,
        guardrail_config=guardrail_config,
        mcp_config=config,
        title="MCP 配置未通过基座网关校验，未保存",
    )
    updated = save_mcp_config(session, config, version=version)
    save_and_apply(session, adapter, principal.username, reason="mcp-save")
    return _mcp_payload(session, config, updated)


@router.post(
    "/api/v1/mcp-servers/validate",
    response_model=ValidationResultOut,
    dependencies=[Depends(require("policies:read"))],
)
def validate_mcp_servers(payload: McpConfig, session: Session = Depends(session_of)) -> dict:
    policy_config, _ = load_policy_config(session)
    guardrail_config, _ = load_guardrail_config(session)
    result = validate_configuration(
        policy_config=policy_config,
        guardrail_config=guardrail_config,
        mcp_config=payload.model_dump(),
        adapter=make_adapter(get_settings()),
    )
    return {"ok": result.ok, "errors": list(result.errors), "warnings": list(result.warnings)}
