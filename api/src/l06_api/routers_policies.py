"""Editable traffic policies and guardrails (ticket 11; MCP retired ticket 02).

Every write is dry-run validated through the same IR -> adapter pipeline the
apply path uses: generic IR rules + adapter capability checks + render. A
document that would fail apply is rejected with 422 and never stored. W10 ticket
56: saving also applies (save_and_apply), so the operator sees the resulting
revision in the normal rollout history without pressing 下发.

Ticket 02: MCP is no longer part of policy documents or the base gateway
config. The old /api/v1/mcp-servers read/replace/validate routes stay mounted
only to answer an explicit 410 ENDPOINT_RETIRED, without parsing or echoing the
request body, and the policy bundle rejects any MCP member as a whole batch.
"""

from __future__ import annotations

from typing import NoReturn

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.settings import get_settings
from l03_adapters.spi import DataPlaneAdapter
from l04_repo.orm import ApiKeyORM, PublicModelORM, UpstreamORM, UserORM
from l05_service.concurrency import require_section_version
from l05_service.policies import GUARDRAILS_NOTE, guardrails_spec
from l05_service.policy_store import (
    DEFAULT_GUARDRAIL_CONFIG,
    DEFAULT_POLICY_CONFIG,
    GUARDRAIL_KEY,
    POLICY_KEY,
    capability,
    load_guardrail_config,
    load_policy_config,
    normalize_policy_config,
    policy_capabilities,
    policy_effective,
    reset_config,
    save_guardrail_config,
    save_policy_config,
    section_updated_at_ms,
    section_version,
    validate_configuration,
)
from l05_service.policy_store import (
    save_policy_bundle as stage_policy_bundle,
)
from l05_service.rollout import save_and_apply
from l06_api.adapter_factory import make_adapter
from l06_api.deps import apply_queue_turn, get_adapter, require, session_of
from l06_api.responses.ops import (
    GuardrailsOut,
    PoliciesOut,
    PolicyBundleOut,
    ValidationResultOut,
)
from l06_api.schemas import (
    GuardrailConfigIn,
    GuardrailItemOut,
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
        "提示词注入只对走 /v1/chat/completions 的入站请求生效，不限模型或上游；"
        "每条由用户命名并只选择一个目标角色，可同时启用多条；"
        "先执行请求体改写，再按列表顺序追加到最终 messages 中首条目标角色消息的 content 尾部；"
        "目标角色不存在或首条没有 content 时跳过，不新建消息；启用会增加输入 token"
    ),
    "guardrails_webhook": "webhook 护栏仅 reject/audit，target 只能是 host（无路径），不支持 scope",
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
    title: str,
) -> None:
    adapter = make_adapter(get_settings())
    result = validate_configuration(
        policy_config=policy_config,
        guardrail_config=guardrail_config,
        adapter=adapter,
    )
    if not result.ok:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            title,
            details={"errors": list(result.errors), "warnings": list(result.warnings)},
        )


@router.get(
    "/api/v1/policies",
    response_model=PoliciesOut,
    dependencies=[Depends(require("policies:read"))],
)
def current_policies(session: Session = Depends(session_of)) -> dict:
    """Editable document plus the effective data-plane preview and capabilities."""
    config, updated = load_policy_config(session)
    return _policy_payload(session, config, updated)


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
    """One confirmed save over the selected traffic-policy/guardrail sections.

    All selected sections pass their own version preconditions and the combined
    candidate validation before one transaction stages them; one render/apply/
    confirmation then commits or rolls back all of them together. MCP is not a
    policy section anymore: PolicyBundleIn rejects any `mcp` member before this
    handler runs, so a mixed request never reaches version checks or storage.
    """
    selected = [
        name for name in ("policies", "guardrails") if getattr(payload, name) is not None
    ]
    if not selected:
        raise AppError(ErrorCode.VALIDATION_ERROR, "至少选择一个待保存的分区")

    stored_policy, _ = load_policy_config(session)
    stored_guardrails, _ = load_guardrail_config(session)
    candidate_policy = (
        payload.policies.config.model_dump() if payload.policies is not None else stored_policy
    )
    candidate_guardrails = (
        payload.guardrails.config.model_dump()
        if payload.guardrails is not None
        else stored_guardrails
    )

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

    # 2) Whole-candidate dry-run.
    _ensure_valid(
        session,
        policy_config=candidate_policy,
        guardrail_config=candidate_guardrails,
        title="整批配置未通过基座网关校验，本次保存没有写入任何分区",
    )

    # 3) One transaction: CAS every selected section, stage all JSON documents,
    #    then one render/apply/confirm/archive via save_and_apply. Its default
    #    on_failure="raise" never commits on a failed apply; it rolls back the
    #    same Session (all staged documents and claimed versions included).
    updated = stage_policy_bundle(
        session,
        policies=(candidate_policy, payload.policies.version)
        if payload.policies is not None
        else None,
        guardrails=(candidate_guardrails, payload.guardrails.version)
        if payload.guardrails is not None
        else None,
    )
    outcome = save_and_apply(session, adapter, principal.username, reason="policy-bundle-save")
    return {
        "policies": _policy_payload(session, candidate_policy, updated),
        "guardrails": _guardrail_payload(session, candidate_guardrails, updated),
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
    guardrail_config, _ = load_guardrail_config(session)
    _ensure_valid(
        session,
        policy_config=config,
        guardrail_config=guardrail_config,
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
    result = validate_configuration(
        policy_config=payload.config.model_dump(),
        guardrail_config=guardrail_config,
        adapter=make_adapter(get_settings()),
    )
    errors = list(result.errors)
    return {"ok": result.ok, "errors": errors, "warnings": list(result.warnings)}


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
    _ensure_valid(
        session,
        policy_config=policy_config,
        guardrail_config=config,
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
    result = validate_configuration(
        policy_config=policy_config,
        guardrail_config=payload.config.model_dump(),
        adapter=make_adapter(get_settings()),
    )
    return {"ok": result.ok, "errors": list(result.errors), "warnings": list(result.warnings)}


#: Ticket 02: the legacy raw MCP document is no longer a gateway policy.
#: These three routes stay mounted only to reject explicitly (410) without
#: parsing the body, so no cmd/env/host value can be echoed or persisted.
_MCP_RETIRED_MESSAGE = (
    "旧的裸 MCP 管理接口已退场：不再接受、校验或保存命令、参数、环境变量、远端地址或原始 MCP 文档；"
    "本请求未写入任何配置。受管 MCP 目录由后续能力单独提供。"
)


def _raise_mcp_retired() -> NoReturn:
    raise AppError(ErrorCode.ENDPOINT_RETIRED, _MCP_RETIRED_MESSAGE)


@router.get("/api/v1/mcp-servers", include_in_schema=False, response_model=None)
def list_mcp_servers() -> NoReturn:
    _raise_mcp_retired()


@router.put("/api/v1/mcp-servers", include_in_schema=False, response_model=None)
def replace_mcp_servers() -> NoReturn:
    _raise_mcp_retired()


@router.post("/api/v1/mcp-servers/validate", include_in_schema=False, response_model=None)
def validate_mcp_servers() -> NoReturn:
    _raise_mcp_retired()
