"""Editable policy/guardrail/MCP configuration: storage, IR mapping, validation.

The admin pages edit three JSON documents in the settings row. This module is the
single translator from those documents to the typed IR blocks, so the API's
"effective" preview and the render path cannot diverge. Unsupported fields are
rejected by the IR/adapter validation (422 at the API boundary), never dropped.

Storage is three JSON columns on settings; no key/value table is needed.
"""

from __future__ import annotations

import copy
import json
import re
from dataclasses import replace

from sqlalchemy.orm import Session

from l01_core.cors import cors_origins
from l01_core.errors import AppError, ErrorCode
from l02_domain.ir import (
    MCP_TRANSPORTS,
    ApiKeyPolicySpec,
    CorsPolicySpec,
    GatewayIR,
    GuardrailsSpec,
    GuardSpec,
    HealthPolicySpec,
    LimitsSpec,
    McpPolicySpec,
    McpSpec,
    McpTargetSpec,
    PoliciesSpec,
    PromptGuardSpec,
    PromptInjectionItemSpec,
    PromptInjectionSpec,
    RegexRuleSpec,
    RetryPolicySpec,
    TimeoutPolicySpec,
    TransformsPolicySpec,
    TransformsSpec,
)
from l02_domain.prompt_injection import (
    PROMPT_INJECTION_ID_PATTERN,
    PROMPT_INJECTION_ROLES,
    normalize_reminder_text,
    reminder_items,
    reminder_payload,
    reminder_text_problem,
)
from l02_domain.transforms_codec import parse_transforms
from l02_domain.validation import ValidationResult, validate_gateway_ir
from l03_adapters.spi import DataPlaneAdapter
from l04_repo.repository import ensure_settings_row
from l05_service.concurrency import claim_section_version
from l05_service.policies import guardrails_spec, mcp_spec, policies_spec

POLICY_KEY = "policy_config"
GUARDRAIL_KEY = "guardrail_config"
MCP_KEY = "mcp_config"

#: Document key -> (settings JSON column, its section version column).
_STORE = {
    POLICY_KEY: ("policy_json", "policy_version"),
    GUARDRAIL_KEY: ("guardrail_json", "guardrail_version"),
    MCP_KEY: ("mcp_json", "mcp_version"),
}

#: Section key -> (conflict entity label, details.id) for the atomic claim.
_SECTION_CONFLICT = {
    POLICY_KEY: ("策略配置", "settings/policy"),
    GUARDRAIL_KEY: ("护栏配置", "settings/guardrail"),
    MCP_KEY: ("MCP 配置", "settings/mcp"),
}

DEFAULT_POLICY_CONFIG: dict = {
    "cors": {
        "enabled": False,
        "allow_origins": list(cors_origins()),
        "allow_credentials": False,
        "expose_headers": ["x-request-id"],
        "allow_methods": [],
        "allow_headers": [],
        "max_age": None,
    },
    "api_key": {"enabled": True, "mode": "strict"},
    "local_rate_limit": {"requests_per_minute": None, "tokens_per_minute": None},
    "timeout": {
        "request_timeout": "",
        "backend_request_timeout": "",
        "response_idle_timeout": "",
    },
    "transformations": {
        "default_response_header_deletes": ["server", "x-powered-by"],
        "protected_request_headers": list(TransformsPolicySpec().protected_request_headers),
        "global_rules": None,
    },
    "retry": None,
    "health": None,
    # ADR-106: user-managed reminders; an empty list is the default/no-op shape.
    "prompt_injection": {"items": []},
}

DEFAULT_GUARDRAIL_CONFIG: dict = {
    "streaming": "Disabled",
    "request": [],
    "response": [],
}

DEFAULT_MCP_CONFIG: dict = {"servers": [], "port": None}


def _default(base: dict) -> dict:
    return copy.deepcopy(base)


def _merge(base: dict, stored: dict) -> dict:
    """Shallow-per-section merge so an older stored document gains new keys."""
    out = _default(base)
    for key, value in stored.items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key].update(value)
        else:
            out[key] = value
    return out


def _load(session: Session, key: str, default: dict) -> tuple[dict, int]:
    row = ensure_settings_row(session)
    column, _version = _STORE[key]
    try:
        stored = json.loads(getattr(row, column) or "{}")
    except (TypeError, ValueError):
        return _default(default), row.updated_at_ms
    if not isinstance(stored, dict):
        return _default(default), row.updated_at_ms
    return _merge(default, stored), row.updated_at_ms


def _normalize_prompt_injection(config: dict) -> dict:
    """Drop legacy gear/overrides storage and expose only the ADR-106 items list."""
    out = copy.deepcopy(config)
    raw = out.get("prompt_injection")
    if isinstance(raw, dict) and isinstance(raw.get("items"), list):
        out["prompt_injection"] = {"items": raw["items"]}
    else:
        out["prompt_injection"] = {"items": []}
    return out


def normalize_policy_config(config: dict) -> dict:
    """Fill defaults for API responses without writing those defaults back to storage.

    Storage omits empty/default values (raw passthrough keys, empty reminders);
    legacy fixed-gear blocks are ignored and exposed as an empty reminders list.
    """
    return _normalize_prompt_injection(_merge(DEFAULT_POLICY_CONFIG, config))


def load_policy_config(session: Session) -> tuple[dict, int]:
    config, updated = _load(session, POLICY_KEY, DEFAULT_POLICY_CONFIG)
    return _normalize_prompt_injection(config), updated


def load_guardrail_config(session: Session) -> tuple[dict, int]:
    return _load(session, GUARDRAIL_KEY, DEFAULT_GUARDRAIL_CONFIG)


def load_mcp_config(session: Session) -> tuple[dict, int]:
    return _load(session, MCP_KEY, DEFAULT_MCP_CONFIG)


def section_version(session: Session, key: str) -> int:
    """The section's own optimistic-concurrency token (甲-3)."""
    row = ensure_settings_row(session)
    _column, version = _STORE[key]
    return int(getattr(row, version) or 0)


def section_updated_at_ms(session: Session, key: str) -> int:
    return int(ensure_settings_row(session).updated_at_ms or 0)


def _save(session: Session, key: str, config: dict, *, version: int | None = None) -> int:
    row = ensure_settings_row(session)
    column, version_column = _STORE[key]
    entity, entity_id = _SECTION_CONFLICT[key]
    claim_section_version(
        session,
        row,
        column=version_column,
        version=version,
        entity=entity,
        entity_id=entity_id,
    )
    setattr(row, column, json.dumps(config, ensure_ascii=False, sort_keys=True))
    session.flush()
    return int(row.updated_at_ms or 0)


def save_policy_config(session: Session, config: dict, *, version: int | None = None) -> int:
    return _save(session, POLICY_KEY, config, version=version)


def save_guardrail_config(session: Session, config: dict, *, version: int | None = None) -> int:
    return _save(session, GUARDRAIL_KEY, config, version=version)


def save_mcp_config(session: Session, config: dict, *, version: int | None = None) -> int:
    return _save(session, MCP_KEY, config, version=version)


def save_policy_bundle(
    session: Session,
    *,
    policies: tuple[dict, int] | None = None,
    guardrails: tuple[dict, int] | None = None,
    mcp: tuple[dict, int] | None = None,
) -> int:
    """Stage one all-or-nothing batch over the selected policy sections.

    Each selected section is claimed with its own version column's database CAS
    before any document is assigned. The three JSON columns and version columns
    live on one settings row, so the single final flush is one transaction; any
    claim/flush failure rolls the whole batch back (including an earlier
    section's already-claimed version). The caller still owns the surrounding
    transaction: ``save_and_apply`` renders and commits (or rolls back) it.
    """
    row = ensure_settings_row(session)
    updates: list[tuple[str, dict, int]] = []
    if policies is not None:
        updates.append((POLICY_KEY, policies[0], int(policies[1])))
    if guardrails is not None:
        updates.append((GUARDRAIL_KEY, guardrails[0], int(guardrails[1])))
    if mcp is not None:
        updates.append((MCP_KEY, mcp[0], int(mcp[1])))
    if not updates:
        raise ValueError("save_policy_bundle needs at least one section")
    try:
        for key, _config, version in updates:
            _column, version_column = _STORE[key]
            entity, entity_id = _SECTION_CONFLICT[key]
            claim_section_version(
                session,
                row,
                column=version_column,
                version=version,
                entity=entity,
                entity_id=entity_id,
            )
        for key, config, _version in updates:
            column, _version_column = _STORE[key]
            setattr(row, column, json.dumps(config, ensure_ascii=False, sort_keys=True))
        session.flush()
    except BaseException:
        session.rollback()
        raise
    return int(row.updated_at_ms or 0)


def reset_config(session: Session, key: str, *, version: int | None = None) -> int:
    row = ensure_settings_row(session)
    column, version_column = _STORE[key]
    entity, entity_id = _SECTION_CONFLICT[key]
    claim_section_version(
        session,
        row,
        column=version_column,
        version=version,
        entity=entity,
        entity_id=entity_id,
    )
    setattr(row, column, "{}")
    session.flush()
    return int(row.updated_at_ms or 0)


def _cors_spec(config: dict) -> CorsPolicySpec:
    return CorsPolicySpec(
        allow_origins=tuple(config.get("allow_origins") or ()),
        allow_credentials=bool(config.get("allow_credentials")),
        expose_headers=tuple(config.get("expose_headers") or ()),
        allow_methods=tuple(config.get("allow_methods") or ()),
        allow_headers=tuple(config.get("allow_headers") or ()),
        max_age=config.get("max_age"),
    )


def policies_spec_from_config(config: dict) -> PoliciesSpec:
    """Translate the editable policy document into the IR policy block."""
    cors = config.get("cors") or {}
    api_key = config.get("api_key") or {}
    timeout = config.get("timeout") or {}
    transforms = config.get("transformations") or {}
    global_transforms = _global_transform_spec(transforms.get("global_rules"))
    timeout_values = (
        timeout.get("request_timeout") or "",
        timeout.get("backend_request_timeout") or "",
        timeout.get("response_idle_timeout") or "",
    )
    base = policies_spec()
    return replace(
        base,
        api_key=ApiKeyPolicySpec(
            enabled=bool(api_key.get("enabled", True)),
            mode=str(api_key.get("mode") or "strict"),
        ),
        transforms_defaults=replace(
            base.transforms_defaults,
            default_response_header_deletes=tuple(
                transforms.get("default_response_header_deletes")
                or base.transforms_defaults.default_response_header_deletes
            ),
            protected_request_headers=tuple(
                transforms.get("protected_request_headers")
                or base.transforms_defaults.protected_request_headers
            ),
        ),
        global_transformations=global_transforms,
        data_plane_cors=_cors_spec(cors) if cors.get("enabled") else None,
        timeout=TimeoutPolicySpec(*timeout_values) if any(timeout_values) else None,
        retry=_retry_spec(config.get("retry")),
        health=_health_spec(config.get("health")),
        prompt_injection=_prompt_injection_spec(config.get("prompt_injection")),
    )


def _prompt_injection_spec(raw: object) -> PromptInjectionSpec | None:
    """Parse persisted reminders into renderer IR; only enabled items reach the data plane."""
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise AppError(ErrorCode.VALIDATION_ERROR, 'prompt_injection 必须是对象：{"items": [...]}')
    raw_items = raw.get("items", [])
    if not isinstance(raw_items, list):
        raise AppError(ErrorCode.VALIDATION_ERROR, "prompt_injection.items 必须是数组")
    active: list[PromptInjectionItemSpec] = []
    seen: set[str] = set()
    for entry in raw_items:
        if not isinstance(entry, dict):
            raise AppError(ErrorCode.VALIDATION_ERROR, "prompt_injection.items 的每一项必须是对象")
        rid = str(entry.get("id") or "")
        if not re.fullmatch(PROMPT_INJECTION_ID_PATTERN, rid):
            raise AppError(
                ErrorCode.VALIDATION_ERROR, f"提示词注入 ID 必须是 4 位小写十六进制：{rid!r}"
            )
        if rid in seen:
            raise AppError(ErrorCode.VALIDATION_ERROR, f"提示词注入 ID 重复：{rid}")
        seen.add(rid)
        role = str(entry.get("role") or "")
        if role not in PROMPT_INJECTION_ROLES:
            raise AppError(ErrorCode.VALIDATION_ERROR, f"提示词注入目标角色不支持：{role}")
        text = normalize_reminder_text(str(entry.get("text") or ""))
        if not text:
            raise AppError(ErrorCode.VALIDATION_ERROR, f"提示词注入 {rid} 的正文不能为空")
        problem = reminder_text_problem(text)
        if problem is not None:
            raise AppError(ErrorCode.VALIDATION_ERROR, problem)
        enabled = bool(entry.get("enabled", False))
        if enabled:
            active.append(
                PromptInjectionItemSpec(
                    id=rid,
                    name=str(entry.get("name") or "").strip(),
                    role=role,
                    text=text,
                    enabled=True,
                )
            )
    return PromptInjectionSpec(items=tuple(active)) if active else None


def prompt_injection_effective(config: dict) -> dict:
    """Current reminder rows in configured order, including disabled ones for editing."""
    raw = config.get("prompt_injection")
    return {"items": [reminder_payload(item) for item in reminder_items(raw)]}


def _global_transform_spec(raw: object) -> TransformsSpec | None:
    """Global rewrite rows -> IR spec (ticket 124); None when nothing is configured.

    Parsing goes through the storage codec so the policies PUT rejects bad rows
    with the same segment/row wording as the upstream drawer (level="global"
    accepts the global-only response-body raw passthrough, 票 217; the upstream
    drawer save keeps rejecting it). The "configured" check must count the raw
    passthrough keys too (票 211, 2026-12-20 核实): a rules block with only a
    raw body expression would otherwise collapse to None and the text would be
    silently dropped.
    """
    if not isinstance(raw, dict) or not raw:
        return None
    spec = parse_transforms(raw, level="global")
    configured = (
        spec.request_headers,
        spec.request_body,
        spec.response_headers,
        spec.response_body,
        spec.request_params,
        spec.request_body_raw,
        spec.response_body_raw,
    )
    return spec if any(configured) else None


def _retry_spec(raw: object) -> RetryPolicySpec | None:
    if not raw:
        return None
    if not isinstance(raw, dict):
        return RetryPolicySpec()
    return RetryPolicySpec(
        attempts=int(raw.get("attempts", 2)),
        backoff=str(raw.get("backoff") or ""),
        # Tokens stay text end-to-end; legacy int codes become their decimal token.
        codes=tuple(
            str(code).strip() for code in raw.get("codes") or (502, 503, 504) if str(code).strip()
        ),
        precondition=str(raw.get("precondition") or ""),
        condition=str(raw.get("condition") or ""),
    )


def _health_spec(raw: object) -> HealthPolicySpec | None:
    """ADR-024: llm.models[].health -> unhealthyExpression + eviction block."""
    if not raw:
        return None
    if not isinstance(raw, dict):
        return None
    expression = str(raw.get("unhealthy_expression") or "").strip()
    if not expression:
        return None
    return HealthPolicySpec(
        unhealthy_expression=expression,
        consecutive_failures=int(raw.get("consecutive_failures", 1)),
        duration=str(raw.get("duration") or ""),
        restore_health=float(raw.get("restore_health") or 0),
    )


def limits_from_config(config: dict) -> LimitsSpec | None:
    limits = config.get("local_rate_limit") or {}
    requests = limits.get("requests_per_minute")
    tokens = limits.get("tokens_per_minute")
    if requests is None and tokens is None:
        return None
    return LimitsSpec(requests_per_minute=requests, tokens_per_minute=tokens)


def _guard_spec(raw: dict) -> GuardSpec:
    rules = tuple(
        RegexRuleSpec(
            pattern=str(rule.get("pattern") or ""),
            builtin=str(rule.get("builtin") or ""),
        )
        for rule in raw.get("rules") or ()
    )
    return GuardSpec(
        action=str(raw.get("action") or "mask"),
        rules=rules,
        scope=tuple(raw.get("scope") or ()),
        rejection_status=int(raw.get("rejection_status") or 0),
        rejection_body=str(raw.get("rejection_body") or ""),
        kind=str(raw.get("kind") or "regex"),
        webhook_target=str(raw.get("webhook_target") or ""),
        failure_mode=str(raw.get("failure_mode") or "failClosed"),
    )


def prompt_guard_from_config(config: dict) -> PromptGuardSpec:
    return PromptGuardSpec(
        streaming=str(config.get("streaming") or "Disabled"),
        request=tuple(_guard_spec(item) for item in config.get("request") or ()),
        response=tuple(_guard_spec(item) for item in config.get("response") or ()),
    )


def mcp_spec_from_config(config: dict, adapter: DataPlaneAdapter | None) -> McpSpec:
    base = mcp_spec(adapter)
    targets = tuple(
        McpTargetSpec(
            name=str(server.get("name") or ""),
            transport=str(server.get("transport") or "sse"),
            url=str(server.get("url") or ""),
            host=str(server.get("host") or ""),
            port=int(server.get("port") or 0),
            path=str(server.get("path") or ""),
            cmd=str(server.get("cmd") or ""),
            args=tuple(str(arg) for arg in server.get("args") or ()),
            env=tuple((str(key), str(value)) for key, value in (server.get("env") or {}).items()),
        )
        for server in config.get("servers") or ()
    )
    policies = None
    cors = (config.get("policies") or {}).get("cors")
    if cors is not None:
        policies = McpPolicySpec(cors=_cors_spec(cors))
    return replace(
        base,
        servers=tuple(target.name for target in targets),
        targets=targets,
        policies=policies,
        port=config.get("port"),
    )


def _ir_for_validation(
    policy_config: dict,
    guardrail_config: dict,
    mcp_config: dict,
    adapter: DataPlaneAdapter | None,
) -> GatewayIR:
    policies = replace(
        policies_spec_from_config(policy_config),
        guardrails=prompt_guard_from_config(guardrail_config),
    )
    return GatewayIR(
        revision="validate",
        upstreams=(),
        models=(),
        public_models=(),
        api_keys=(),
        limits=limits_from_config(policy_config),
        policies=policies,
        mcp=mcp_spec_from_config(mcp_config, adapter),
    )


def validate_configuration(
    *,
    policy_config: dict,
    guardrail_config: dict,
    mcp_config: dict,
    adapter: DataPlaneAdapter | None,
) -> ValidationResult:
    """Full dry-run: generic IR rules + adapter validate + render.

    A save must never store a document the next apply would reject. The render
    step catches surfaces only the renderer refuses (e.g. http MCP targets).
    """
    ir = _ir_for_validation(policy_config, guardrail_config, mcp_config, adapter)
    base = validate_gateway_ir(ir)
    errors = list(base.errors)
    warnings = list(base.warnings)
    if adapter is None:
        errors.append("没有可用的基座网关适配器，拒绝保存未经校验的配置")
    else:
        result = adapter.validate(ir)
        errors.extend(result.errors)
        warnings.extend(result.warnings)
        try:
            adapter.render(ir)
        except ValueError as exc:
            errors.append(str(exc))
    unique = list(dict.fromkeys(errors))
    unique_warnings = list(dict.fromkeys(warnings))
    return ValidationResult(ok=not unique, errors=tuple(unique), warnings=tuple(unique_warnings))


def capability(adapter: DataPlaneAdapter | None, key: str) -> dict:
    if adapter is None:
        return {"supported": False, "verified": False, "since_version": "", "note": "无适配器"}
    capabilities = {cap.key: cap for cap in adapter.describe().capabilities}
    cap = capabilities.get(key)
    if cap is None:
        return {"supported": False, "verified": False, "since_version": "", "note": "未声明"}
    return {
        "supported": cap.supported,
        "verified": cap.verified,
        "since_version": cap.since_version,
        "note": cap.note,
    }


def policy_capabilities(adapter: DataPlaneAdapter | None) -> dict:
    return {
        "cors": capability(adapter, "policies.cors"),
        "api_key": capability(adapter, "policies.apiKey.strict"),
        "local_rate_limit": capability(adapter, "policies.localRateLimit.global"),
        "timeout": capability(adapter, "policies.timeout"),
        "transformations": capability(adapter, "policies.transformations.conditional"),
        "retry": capability(adapter, "policies.retry"),
        "health": capability(adapter, "policies.health"),
        "request_attempts": capability(adapter, "observe.request_attempts"),
        "guardrails_regex": capability(adapter, "policies.guardrails.regex"),
        "guardrails_webhook": capability(adapter, "policies.guardrails.webhook"),
    }


def mcp_capabilities(adapter: DataPlaneAdapter | None) -> dict:
    return {
        transport: capability(adapter, f"mcp.transport.{transport}") for transport in MCP_TRANSPORTS
    }


def policy_effective(config: dict) -> dict:
    """Human-readable preview of what the data plane will receive."""
    spec = policies_spec_from_config(config)
    limits = limits_from_config(config)
    rate = spec.local_rate_limit
    return {
        "cors": {
            "enabled": spec.data_plane_cors is not None,
            "allow_origins": list(spec.data_plane_cors.allow_origins)
            if spec.data_plane_cors
            else [],
            "allow_credentials": bool(
                spec.data_plane_cors and spec.data_plane_cors.allow_credentials
            ),
        },
        "key_auth": {
            "enabled": spec.api_key.enabled,
            "mode": spec.api_key.mode,
            "scheme": spec.api_key.scheme,
            "storage": "只存密钥的哈希（不可逆），明文不落库",
            "failure": spec.api_key.failure,
        },
        "local_rate_limit": {
            "key": rate.key,
            "type": rate.type,
            "requests_per_minute": limits.requests_per_minute if limits else None,
            "tokens_per_minute": limits.tokens_per_minute if limits else None,
            "semantics": rate.semantics,
        },
        "transforms_defaults": {
            "response_header_deletes": list(
                spec.transforms_defaults.default_response_header_deletes
            ),
            "protected_request_headers": sorted(spec.transforms_defaults.protected_request_headers),
            "body_editable_paths": spec.transforms_defaults.body_editable_paths,
        },
        "routing": {
            "modes": list(spec.routing_modes),
            "note": "priority 数值小者优先；weighted 按权重比例；conditional 用 CEL 兜底",
        },
        "timeout": (
            {
                "request_timeout": spec.timeout.request_timeout,
                "backend_request_timeout": spec.timeout.backend_request_timeout,
                "response_idle_timeout": spec.timeout.response_idle_timeout,
            }
            if spec.timeout
            else None
        ),
        "guardrails": {
            "streaming": spec.guardrails.streaming if spec.guardrails else "Disabled",
            "request": len(spec.guardrails.request) if spec.guardrails else 0,
            "response": len(spec.guardrails.response) if spec.guardrails else 0,
        },
        "retry": (
            {
                "attempts": spec.retry.attempts,
                "codes": list(spec.retry.codes),
                "backoff": spec.retry.backoff,
            }
            if spec.retry
            else None
        ),
        "health": (
            {
                "unhealthy_expression": spec.health.unhealthy_expression,
                "consecutive_failures": spec.health.consecutive_failures,
                "duration": spec.health.duration,
                "restore_health": spec.health.restore_health,
            }
            if spec.health
            else None
        ),
        "prompt_injection": prompt_injection_effective(config),
    }


def stored_policy_blocks(
    session: Session, adapter: DataPlaneAdapter | None
) -> tuple[PoliciesSpec, GuardrailsSpec, McpSpec, LimitsSpec | None]:
    """Read all three documents and return the IR blocks plus global limits."""
    policy_config, _ = load_policy_config(session)
    guardrail_config, _ = load_guardrail_config(session)
    mcp_config, _ = load_mcp_config(session)
    policies = replace(
        policies_spec_from_config(policy_config),
        guardrails=prompt_guard_from_config(guardrail_config),
    )
    return (
        policies,
        guardrails_spec(adapter),
        mcp_spec_from_config(mcp_config, adapter),
        limits_from_config(policy_config),
    )


__all__ = [
    "DEFAULT_GUARDRAIL_CONFIG",
    "DEFAULT_MCP_CONFIG",
    "DEFAULT_POLICY_CONFIG",
    "GUARDRAIL_KEY",
    "MCP_KEY",
    "POLICY_KEY",
    "capability",
    "limits_from_config",
    "load_guardrail_config",
    "load_mcp_config",
    "load_policy_config",
    "mcp_capabilities",
    "mcp_spec_from_config",
    "policy_capabilities",
    "policy_effective",
    "policies_spec_from_config",
    "prompt_guard_from_config",
    "prompt_injection_effective",
    "reset_config",
    "save_guardrail_config",
    "save_mcp_config",
    "save_policy_bundle",
    "save_policy_config",
    "stored_policy_blocks",
    "validate_configuration",
]
