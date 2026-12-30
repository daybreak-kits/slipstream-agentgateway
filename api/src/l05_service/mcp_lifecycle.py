"""Managed MCP service lifecycle, runtime observations and safe cleanup (ticket 05).

Only mcp:manage administrators reach these operations. Enabling requires a currently
approved/available source, complete template parameters, complete required secret
bindings, and a fresh ready report for the target service's current config revision.
Secrets are resolved only for the target service and passed only into that service's
runtime instance spec; receipts, observations, audit rows and errors never carry them.

Disabling persists desired_state=disabled before runtime recycling. Until the runtime
confirms zero active instances the service stays disabled_pending_cleanup and cannot be
re-enabled. Deletion is allowed only after disable, revokes the audience allowlists and
all bindings in the first durable pending-delete transition, keeps that pending_delete
record on cleanup failure, and removes the directory row only after runtime confirmation.
Runtime tool metadata is untrusted plain text validated at
this boundary; tools/fingerprint are exposed only for a fresh ready target report.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets as py_secrets
from dataclasses import dataclass
from typing import Any, NoReturn

from sqlalchemy import delete as sa_delete
from sqlalchemy import select, update
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import set_committed_value

from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import now_ms
from l02_domain.mcp import (
    MCP_MAX_OBSERVED_TOOLS,
    MCP_MAX_REPORT_REASON_LENGTH,
    MCP_MAX_TOOL_DESCRIPTION_LENGTH,
    MCP_MAX_TOOL_NAME_LENGTH,
    MCP_MAX_TOOL_SCHEMA_LENGTH,
    MCP_OBSERVATION_FUTURE_SKEW_MS,
    MCP_OBSERVATION_TTL_MS,
    McpApprovedSource,
    McpInstanceReceipt,
    McpInstanceSpec,
    McpObservedTool,
    McpRecycleReceipt,
    McpRuntimePhase,
    McpServiceObservation,
    McpSourceAvailability,
    compute_definition_fingerprint,
)
from l03_adapters.spi import McpRuntimePort
from l04_repo.orm import McpSecretBindingORM, McpServiceORM, McpServiceVersionORM
from l05_service import mcp_audience, mcp_secrets, mcp_services
from l05_service.audit import require_actor, write_audit
from l05_service.concurrency import claim_version, require_version
from l05_service.mcp_revisions import runtime_config_revision_for

_SAFE_IDENTIFIER = re.compile(r"[A-Za-z0-9_.:-]{1,128}")
_FINGERPRINT = re.compile(r"sha256:[0-9a-f]{64}")
_TOOL_NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}")
#: A lifecycle intent (enable preparation) that has not finalized may be taken over by
#: explicit cleanup only after this lease expires; handled exceptions release it at once.
MCP_LIFECYCLE_LEASE_MS = 300_000
_FORBIDDEN_TEXT_CHARS = frozenset(
    list(range(0x00, 0x09))
    + [0x0B, 0x0C]
    + list(range(0x0E, 0x20))
    + [0x7F, 0x200B, 0x200C, 0x200D, 0x200E, 0x200F]
    + list(range(0x202A, 0x202F))
    + [0x2060, 0x2066, 0x2067, 0x2068, 0x2069]
)
_ENTITY = "MCP 服务草稿"
_SCRUB_PLACEHOLDER = "[已隐藏]"
_SCRUB_SENTINEL_CHARS = "※◆■●▲▼★☆§¶"


# ---------------------------------------------------------------- text / report boundary


def _scrub(text: str, secrets: tuple[str, ...]) -> str:
    """Single-pass defensive redaction over the original text of one observed field.

    Every accepted non-empty value participates and also constrains the replacement
    text: the preferred marker is used only when it contains no known value. Otherwise
    a character absent from every known value forms an inert marker; if even that
    cannot be found, or final verification finds any known value (including one formed
    across a replacement boundary), the whole field is cleared. Values shorter than
    four characters cause the whole field to be masked rather than leaving fragments.
    Longer values are deduplicated and matched longest-first in one pass.
    """
    values = sorted(
        {value for value in secrets if isinstance(value, str) and value},
        key=lambda value: (-len(value), value),
    )
    if not values:
        return text
    if any(len(value) < 4 and value in text for value in values):
        return _scrub_placeholder(tuple(values))
    long_values = [value for value in values if len(value) >= 4]
    if not long_values:
        return text
    pattern = re.compile("|".join(re.escape(value) for value in long_values))
    if pattern.search(text) is None:
        return text
    placeholder = _scrub_placeholder(tuple(values))
    if not placeholder:
        return ""
    scrubbed = pattern.sub(placeholder, text)
    if any(value in scrubbed for value in values):
        return placeholder
    return scrubbed


def _scrub_placeholder(values: tuple[str, ...]) -> str:
    """Choose output text that cannot contain or contribute to any known secret."""
    if not any(value in _SCRUB_PLACEHOLDER for value in values):
        return _SCRUB_PLACEHOLDER
    used_chars = {char for value in values for char in value}
    for char in _SCRUB_SENTINEL_CHARS:
        if char not in used_chars:
            return char * 3
    # Values are finite: any character absent from all of them is inert even when
    # concatenated with untouched surrounding text. Scan a broad symbol block rather
    # than trusting a fixed marker or a small hand-maintained fallback list.
    for codepoint in range(0x25A0, 0x2800):
        char = chr(codepoint)
        if char not in used_chars and not char.isspace():
            return char * 3
    return ""


def _flatten_runtime_text(raw: str) -> str:
    chars = [
        ch
        for ch in raw
        if ch in "\n\r\t"
        or (ord(ch) >= 0x20 and ord(ch) != 0x7F and ord(ch) not in _FORBIDDEN_TEXT_CHARS)
    ]
    return " ".join("".join(chars).split())


def _safe_reason(
    raw: Any,
    *,
    scrub: tuple[str, ...] = (),
    fallback: str = "",
    max_length: int = MCP_MAX_REPORT_REASON_LENGTH,
) -> str:
    """Runtime-provided summaries are untrusted text: strip controls, bound and scrub."""
    if not isinstance(raw, str):
        return fallback
    # Short secrets blank the whole raw field before any character filtering can
    # expose or join their fragments. Longer secrets are matched both verbatim and
    # after the same whitespace folding the displayed text receives.
    raw_values = tuple(value for value in scrub if isinstance(value, str) and value)
    candidates = set(raw_values)
    for value in raw_values:
        normalized = _flatten_runtime_text(value)
        if normalized:
            candidates.add(normalized)
    if any(len(value) < 4 and value in raw for value in raw_values):
        cleaned = _scrub_placeholder(tuple(candidates))
    else:
        flattened = _flatten_runtime_text(raw)
        cleaned = _scrub(flattened, tuple(candidates))
    if not cleaned:
        return fallback if not raw_values else ""
    return cleaned[:max_length]


def _valid_identifier(value: Any) -> str:
    if isinstance(value, str) and _SAFE_IDENTIFIER.fullmatch(value):
        return value
    return ""


def _valid_fingerprint(value: Any) -> str:
    if isinstance(value, str) and _FINGERPRINT.fullmatch(value):
        return value
    return ""


def _validate_tools(raw: Any) -> tuple[McpObservedTool, ...] | None:
    """Bound untrusted tool metadata; reject the whole report on any violation."""
    if not isinstance(raw, (tuple, list)):
        return None
    if len(raw) > MCP_MAX_OBSERVED_TOOLS:
        return None
    seen: set[str] = set()
    tools: list[McpObservedTool] = []
    for item in raw:
        if not isinstance(item, McpObservedTool):
            return None
        name = item.name
        description = item.description
        schema = item.input_schema
        if not isinstance(name, str) or len(name) > MCP_MAX_TOOL_NAME_LENGTH:
            return None
        if not _TOOL_NAME.fullmatch(name) or name in seen:
            return None
        if not isinstance(description, str) or len(description) > MCP_MAX_TOOL_DESCRIPTION_LENGTH:
            return None
        if any(ord(ch) in _FORBIDDEN_TEXT_CHARS for ch in description):
            return None
        if not isinstance(schema, str) or len(schema) > MCP_MAX_TOOL_SCHEMA_LENGTH:
            return None
        if any(ord(ch) in _FORBIDDEN_TEXT_CHARS for ch in schema):
            return None
        try:
            parsed = json.loads(schema)
        except (TypeError, ValueError):
            return None
        if not isinstance(parsed, dict):
            return None
        seen.add(name)
        tools.append(McpObservedTool(name=name, description=description, input_schema=schema))
    return tuple(tools)


@dataclass(slots=True)
class _ReportView:
    service_id: str
    instance_id: str
    config_revision: int | None
    phase: str
    tools: tuple[McpObservedTool, ...]
    fingerprint: str
    observed_at_ms: int
    fresh: bool
    reason: str
    report_ready: bool
    valid: bool


def _synthetic_view(
    service_id: str,
    *,
    phase: McpRuntimePhase,
    observed_at_ms: int,
    reason: str,
    fresh: bool = False,
) -> _ReportView:
    return _ReportView(
        service_id=service_id,
        instance_id="",
        config_revision=None,
        phase=phase.value,
        tools=(),
        fingerprint="",
        observed_at_ms=int(observed_at_ms),
        fresh=fresh,
        reason=reason,
        report_ready=False,
        valid=False,
    )


def _invalid_report(service_id: str, observed_at_ms: int, reason: str) -> _ReportView:
    return _ReportView(
        service_id=service_id,
        instance_id="",
        config_revision=None,
        phase=McpRuntimePhase.INVALID.value,
        tools=(),
        fingerprint="",
        observed_at_ms=int(observed_at_ms),
        fresh=False,
        reason=reason,
        report_ready=False,
        valid=False,
    )


def _sanitize_report(
    report: Any,
    *,
    service_id: str,
    expected_version: int,
    now_value: int,
    scrub: tuple[str, ...] = (),
) -> _ReportView:
    contract_reason = "运行时观察报告不符合契约，已拒绝该报告。"
    if not isinstance(report, McpServiceObservation) or report.service_id != service_id:
        return _invalid_report(service_id, now_value, contract_reason)
    raw_phase = report.phase.value if isinstance(report.phase, McpRuntimePhase) else report.phase
    if not isinstance(raw_phase, str):
        return _invalid_report(service_id, now_value, contract_reason)
    try:
        phase = McpRuntimePhase(raw_phase)
    except ValueError:
        return _invalid_report(service_id, now_value, contract_reason)
    if phase == McpRuntimePhase.INVALID:
        return _invalid_report(service_id, now_value, contract_reason)
    observed = report.observed_at_ms
    if isinstance(observed, bool) or not isinstance(observed, int):
        return _invalid_report(service_id, now_value, contract_reason)
    config_revision = report.config_revision
    if config_revision is not None and (
        isinstance(config_revision, bool)
        or not isinstance(config_revision, int)
        or config_revision < 0
    ):
        return _invalid_report(service_id, now_value, contract_reason)
    raw_instance = report.instance_id
    if not isinstance(raw_instance, str):
        return _invalid_report(service_id, now_value, contract_reason)
    instance_id = _valid_identifier(raw_instance) if raw_instance else ""
    if raw_instance and not instance_id:
        return _invalid_report(service_id, now_value, contract_reason)
    reason = _safe_reason(report.reason, scrub=scrub)
    age = now_value - int(observed)
    fresh = bool(
        int(observed) > 0 and -MCP_OBSERVATION_FUTURE_SKEW_MS <= age <= MCP_OBSERVATION_TTL_MS
    )
    if phase != McpRuntimePhase.READY:
        return _ReportView(
            service_id=service_id,
            instance_id=instance_id,
            config_revision=config_revision,
            phase=phase.value,
            tools=(),
            fingerprint="",
            observed_at_ms=int(observed),
            fresh=fresh,
            reason=reason,
            report_ready=False,
            valid=True,
        )
    tools = _validate_tools(report.tools)
    if tools is None:
        return _invalid_report(
            service_id,
            now_value,
            "运行时报告的工具元数据不符合契约，已拒绝该报告。",
        )
    fingerprint = report.definition_fingerprint
    if not _valid_fingerprint(fingerprint):
        return _invalid_report(
            service_id,
            now_value,
            "运行时报告的定义指纹格式不符合契约，已拒绝该报告。",
        )
    expected_fingerprint = compute_definition_fingerprint(tools)
    if not hmac.compare_digest(fingerprint, expected_fingerprint):
        return _invalid_report(
            service_id,
            now_value,
            "运行时报告的定义指纹与工具定义不一致，已拒绝该报告。",
        )
    report_ready = bool(
        report.ready is True
        and fresh
        and config_revision == int(expected_version)
        and instance_id != ""
    )
    return _ReportView(
        service_id=service_id,
        instance_id=instance_id,
        config_revision=config_revision,
        phase=phase.value,
        tools=tools,
        fingerprint=fingerprint,
        observed_at_ms=int(observed),
        fresh=fresh,
        reason=reason,
        report_ready=report_ready,
        valid=True,
    )


def _safe_observe(
    runtime: McpRuntimePort,
    service_id: str,
    *,
    expected_version: int,
    now_value: int,
    scrub: tuple[str, ...] = (),
) -> _ReportView:
    observe = getattr(runtime, "observe_service", None)
    if not callable(observe):
        return _synthetic_view(
            service_id,
            phase=McpRuntimePhase.UNAVAILABLE,
            observed_at_ms=now_value,
            reason="受控运行时适配器不支持实例观察，当前无法确认就绪或清理状态。",
        )
    try:
        report = observe(service_id)
    except Exception:
        return _synthetic_view(
            service_id,
            phase=McpRuntimePhase.UNAVAILABLE,
            observed_at_ms=now_value,
            reason="受控运行时暂不可用，无法读取目标服务实例观察报告。",
        )
    return _sanitize_report(
        report,
        service_id=service_id,
        expected_version=expected_version,
        now_value=now_value,
        scrub=scrub,
    )


def _tool_payload(tool: McpObservedTool, scrub: tuple[str, ...] = ()) -> dict[str, str]:
    return {
        "name": tool.name,
        "description": _scrub(tool.description, scrub),
        "input_schema": _scrub_tool_schema(tool.input_schema, scrub),
    }


def _iter_json_strings(node: Any) -> list[str]:
    if isinstance(node, str):
        return [node]
    if isinstance(node, list):
        strings: list[str] = []
        for item in node:
            strings.extend(_iter_json_strings(item))
        return strings
    if isinstance(node, dict):
        strings = []
        for key, value in node.items():
            strings.extend(_iter_json_strings(key))
            strings.extend(_iter_json_strings(value))
        return strings
    return []


def _json_contains_short_secret(node: Any, short_values: tuple[str, ...]) -> bool:
    if isinstance(node, str):
        return any(value in node for value in short_values)
    if isinstance(node, list):
        return any(_json_contains_short_secret(item, short_values) for item in node)
    if isinstance(node, dict):
        return any(
            _json_contains_short_secret(key, short_values)
            or _json_contains_short_secret(value, short_values)
            for key, value in node.items()
        )
    return False


def _scrub_schema_node(node: Any, values: tuple[str, ...]) -> Any:
    if isinstance(node, str):
        return _scrub(node, values)
    if isinstance(node, list):
        return [_scrub_schema_node(item, values) for item in node]
    if isinstance(node, dict):
        scrubbed: dict[str, Any] = {}
        for key, value in node.items():
            if not isinstance(key, str):
                raise TypeError("JSON object key is not text")
            scrubbed_key = _scrub(key, values)
            if scrubbed_key in scrubbed:
                raise ValueError("scrubbed schema keys collide")
            scrubbed[scrubbed_key] = _scrub_schema_node(value, values)
        return scrubbed
    return node


def _unique_json_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    """Build a JSON object only when every decoded member name is unique."""
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate decoded JSON object member")
        result[key] = value
    return result


def _scrub_tool_schema(schema: Any, secrets: tuple[str, ...]) -> str:
    """Redact validated schema text structurally; malformed or ambiguous input fails closed.

    JSON escapes are decoded before matching string keys/values. Duplicate member names
    at any depth (including differently escaped spellings of the same decoded name)
    are ambiguous and fail closed before any original wire can be returned. Scrubbed
    secrets produce a newly serialized tree; scalars are otherwise left untouched.
    """
    values = tuple(sorted({value for value in secrets if isinstance(value, str) and value}))
    if not values:
        return schema if isinstance(schema, str) else ""
    mask = _scrub_placeholder(values)
    if not isinstance(schema, str) or not schema:
        return mask
    short_values = tuple(value for value in values if len(value) < 4)
    if any(value in schema for value in short_values):
        return mask
    try:
        parsed = json.loads(schema, object_pairs_hook=_unique_json_object)
    except (TypeError, ValueError, RecursionError):
        return mask
    if not isinstance(parsed, dict):
        return mask
    try:
        if _json_contains_short_secret(parsed, short_values):
            return mask
        scrubbed = _scrub_schema_node(parsed, values)
        if scrubbed == parsed:
            # Only a uniquely keyed, fully scrubbed tree with no hit may keep benign
            # wire formatting. Never return original bytes containing a known value.
            if any(value in schema for value in values):
                return mask
            original_strings = _iter_json_strings(parsed)
            if any(value in text for text in original_strings for value in values):
                return mask
            return schema
        serialized = json.dumps(
            scrubbed, ensure_ascii=False, separators=(",", ":"), allow_nan=False
        )
        decoded = json.loads(serialized, object_pairs_hook=_unique_json_object)
        if any(value in serialized for value in values):
            return mask
        decoded_strings = _iter_json_strings(decoded)
        if any(value in text for text in decoded_strings for value in values):
            return mask
        return serialized
    except (TypeError, ValueError, RecursionError):
        return mask


def _evaluate(
    row: McpServiceORM,
    report: _ReportView,
    source_state: str,
    scrub: tuple[str, ...] = (),
) -> tuple[str, bool, dict[str, Any]]:
    cleanup_state = row.cleanup_state or "none"
    cleanup_none = cleanup_state == "none"
    desired_enabled = (row.desired_state or "disabled") == "enabled"
    source_ok = source_state == "available"
    verified_instance = _valid_identifier(getattr(row, "runtime_instance_ref", "") or "")
    instance_ok = bool(
        report.instance_id
        and verified_instance
        and hmac.compare_digest(report.instance_id, verified_instance)
    )
    verified_ready = bool(report.report_ready and instance_ok)
    if cleanup_state == "pending_delete":
        effective_state = "pending_delete"
    elif cleanup_state == "pending_recycle":
        effective_state = "disabled_pending_cleanup"
    elif not desired_enabled:
        effective_state = "disabled"
    elif report.phase in ("offline", "unavailable", "invalid"):
        effective_state = "enabled_unavailable"
    elif not source_ok:
        effective_state = "enabled_source_invalid"
    elif verified_ready:
        effective_state = "enabled_ready"
    elif report.phase == "ready":
        effective_state = "enabled_stale" if not report.fresh else "enabled_not_ready"
    elif report.phase in ("provisioning", "updating"):
        effective_state = "enabled_updating"
    elif report.phase == "failed":
        effective_state = "enabled_unavailable"
    else:
        effective_state = "enabled_not_ready"
    usable = bool(
        desired_enabled
        and cleanup_none
        and source_ok
        and verified_ready
        and effective_state == "enabled_ready"
    )
    reason = report.reason
    if (
        desired_enabled
        and cleanup_none
        and report.valid
        and report.phase == "ready"
        and not instance_ok
        and not reason
    ):
        reason = "运行时报告的实例与已验证实例不一致，已拒绝就绪判定。"
    if scrub and reason:
        # Platform-authored fallback text must not accidentally contain a bound value.
        reason = _safe_reason(reason, scrub=scrub)
    observation = {
        "phase": report.phase,
        "instance_id": report.instance_id,
        "config_revision": report.config_revision,
        "fresh": report.fresh,
        "ready": usable,
        "tools": [_tool_payload(tool, scrub) for tool in report.tools] if usable else [],
        "definition_fingerprint": report.fingerprint if usable else "",
        "observed_at_ms": report.observed_at_ms,
        "reason": reason,
    }
    return effective_state, usable, observation


@dataclass(frozen=True, slots=True)
class McpServiceReadiness:
    """Shared service-side readiness facts used by admin and consumer projections."""

    effective_state: str
    usable: bool
    source: McpApprovedSource | None
    source_state: str
    source_reason: str
    observation: dict[str, Any]
    report_phase: str
    report_fresh: bool
    report_valid: bool


def evaluate_service_access(
    row: McpServiceORM,
    runtime: McpRuntimePort,
    *,
    catalog=None,
    now_value: int | None = None,
    scrub_values: tuple[str, ...] = (),
) -> McpServiceReadiness:
    """Evaluate one service against the live catalog and a fresh runtime observation.

    This is the single service-side predicate shared by the admin draft projection
    and ticket 06 consumer authorization/catalog. It never reads secret bindings
    and never mutates state; the observation is always requested anew.
    """
    current_catalog = mcp_services._safe_read_catalog(runtime) if catalog is None else catalog
    source, source_state, source_reason = mcp_services._source_observation(
        current_catalog, row.source_id, row.source_version
    )
    now = now_ms() if now_value is None else int(now_value)
    report = _safe_observe(
        runtime,
        row.id,
        expected_version=runtime_config_revision_for(row),
        now_value=now,
        scrub=scrub_values,
    )
    effective_state, usable, observation = _evaluate(row, report, source_state, scrub_values)
    return McpServiceReadiness(
        effective_state=effective_state,
        usable=usable,
        source=source,
        source_state=source_state,
        source_reason=source_reason,
        observation=observation,
        report_phase=report.phase,
        report_fresh=report.fresh,
        report_valid=report.valid,
    )


def build_service_payload(
    session: Session,
    runtime: McpRuntimePort,
    row: McpServiceORM,
    catalog=None,
    *,
    secret_bindings: list[dict[str, Any]] | None = None,
    report: _ReportView | None = None,
    now_value: int | None = None,
    scrub_values: tuple[str, ...] = (),
) -> dict[str, Any]:
    """Full admin projection: base draft fields + real lifecycle/observation view."""
    current_catalog = mcp_services._safe_read_catalog(runtime) if catalog is None else catalog
    bindings = (
        mcp_secrets.binding_metadata(session, row.id, int(row.version or 1))
        if secret_bindings is None
        else secret_bindings
    )
    payload = mcp_services.draft_payload(row, current_catalog, bindings)
    now = now_ms() if now_value is None else int(now_value)
    view = report
    if view is None:
        view = _safe_observe(
            runtime,
            row.id,
            expected_version=runtime_config_revision_for(row),
            now_value=now,
            scrub=scrub_values,
        )
    effective_state, usable, observation = _evaluate(
        row, view, payload["source_state"], scrub_values
    )
    cleanup_state = row.cleanup_state or "none"
    payload.update(
        {
            "cleanup_state": cleanup_state,
            "cleanup_complete": cleanup_state == "none",
            "effective_state": effective_state,
            "usable": usable,
            "observation": observation,
            "runtime_config_revision": runtime_config_revision_for(row),
        }
    )
    payload.update(mcp_audience.audience_payload(session, row))
    return payload


# ---------------------------------------------------------------- runtime recycle boundary


def _attempt_recycle(
    runtime: McpRuntimePort,
    service_id: str,
    *,
    ownership_token: str,
    expected_instance_ref: str = "",
    allow_unknown_reclaimed: bool = False,
    now_value: int | None = None,
) -> tuple[bool, str]:
    if not _valid_identifier(ownership_token):
        return False, "missing_generation"
    recycle = getattr(runtime, "recycle_instance", None)
    if not callable(recycle):
        return False, "unsupported"
    try:
        receipt = recycle(
            service_id,
            ownership_token=ownership_token,
            expected_instance_id=expected_instance_ref or "",
        )
    except Exception:
        return False, "runtime_error"
    if (
        not isinstance(receipt, McpRecycleReceipt)
        or not isinstance(receipt.service_id, str)
        or receipt.service_id != service_id
    ):
        return False, "invalid_receipt"
    receipt_token = receipt.ownership_token
    if (
        not isinstance(receipt_token, str)
        or not _valid_identifier(receipt_token)
        or not hmac.compare_digest(receipt_token, ownership_token)
    ):
        return False, "invalid_receipt"
    if not isinstance(receipt.already_reclaimed, bool):
        return False, "invalid_receipt"
    if receipt.confirmed_no_active_instances is not True:
        return False, "unconfirmed"
    active = receipt.active_instances
    if isinstance(active, bool) or not isinstance(active, int) or active != 0:
        return False, "invalid_receipt"
    observed = receipt.observed_at_ms
    if isinstance(observed, bool) or not isinstance(observed, int) or observed <= 0:
        return False, "invalid_receipt"
    now = now_ms() if now_value is None else int(now_value)
    age = now - observed
    if age < -MCP_OBSERVATION_FUTURE_SKEW_MS or age > MCP_OBSERVATION_TTL_MS:
        return False, "stale_receipt"
    reclaimed = receipt.reclaimed_instance_id
    if not isinstance(reclaimed, str):
        return False, "invalid_receipt"
    expected = expected_instance_ref or ""
    if expected:
        if not _valid_identifier(expected):
            return False, "invalid_receipt"
        if not reclaimed or not _valid_identifier(reclaimed):
            return False, "invalid_receipt"
        if not hmac.compare_digest(reclaimed, expected):
            return False, "invalid_receipt"
    elif reclaimed and (not allow_unknown_reclaimed or not _valid_identifier(reclaimed)):
        return False, "invalid_receipt"
    return True, ""


def _recycle_reason_code(error: str) -> str:
    if error in ("runtime_error", "unsupported", "invalid_receipt", "stale_receipt"):
        return "runtime_cleanup_error"
    return "runtime_cleanup_unconfirmed"


def _lifecycle_lease_active(row: McpServiceORM, now_value: int | None = None) -> bool:
    token = row.lifecycle_token or ""
    if not token:
        return False
    now = now_ms() if now_value is None else int(now_value)
    started = int(row.lifecycle_started_at_ms or 0)
    return bool(started > 0 and now - started <= MCP_LIFECYCLE_LEASE_MS)


# ---------------------------------------------------------------- audit


def _write_lifecycle_audit(
    session: Session,
    *,
    actor: str,
    service_id: str,
    action: str,
    result: str,
    cleanup_complete: bool,
    reason_code: str = "",
    extra: dict[str, Any] | None = None,
) -> None:
    detail: dict[str, Any] = {
        "result": result,
        "cleanup_complete": bool(cleanup_complete),
    }
    if reason_code:
        detail["reason_code"] = reason_code
    if extra:
        for key, value in extra.items():
            if value is not None:
                detail[key] = value
    write_audit(
        session,
        actor=actor,
        action=action,
        entity_type="mcp_service",
        entity_id=service_id,
        detail_json=json.dumps(detail, ensure_ascii=False, sort_keys=True),
    )


def _audit_base(row: McpServiceORM) -> dict[str, Any]:
    return {
        "source_id": row.source_id,
        "source_version": row.source_version,
        "service_name": row.name,
    }


def _add_versioned_snapshot(
    session: Session,
    row: McpServiceORM,
    *,
    from_version: int,
    to_version: int,
    actor: str,
    stamp: int,
) -> None:
    mcp_services._add_snapshot(session, row, version=to_version, actor=actor, stamp=stamp)
    session.flush()
    mcp_secrets.carry_forward_bindings(
        session,
        service_id=row.id,
        from_service_version=int(from_version),
        to_service_version=int(to_version),
    )


def _revoke_active_bindings(
    session: Session, *, service_id: str, snapshot_version: int, actor: str, stamp: int
) -> list[str]:
    revoked = mcp_secrets.tombstone_snapshot_bindings(
        session,
        service_id=service_id,
        service_version=snapshot_version,
        actor=actor,
        stamp=stamp,
    )
    for slot_key, old_version, old_tag in revoked:
        mcp_services._write_secret_audit(
            session,
            actor=actor,
            service_id=service_id,
            action="revoke_secret",
            slot_key=slot_key,
            operation="revoke",
            binding_version=old_version,
            version_id=old_tag,
            stamp=stamp,
        )
    return [slot_key for slot_key, _old_version, _old_tag in revoked]


def _purge_service(session: Session, service_id: str) -> None:
    session.execute(
        sa_delete(McpSecretBindingORM).where(McpSecretBindingORM.service_id == service_id)
    )
    session.execute(
        sa_delete(McpServiceVersionORM).where(McpServiceVersionORM.service_id == service_id)
    )
    row = session.get(McpServiceORM, service_id)
    if row is not None:
        session.delete(row)


# ---------------------------------------------------------------- enable


def _safe_rollback(session: Session) -> None:
    try:
        session.rollback()
    except BaseException:
        pass


def _reload_service(session: Session, service_id: str) -> McpServiceORM | None:
    try:
        return session.get(McpServiceORM, service_id, populate_existing=True)
    except BaseException:
        _safe_rollback(session)
        try:
            return session.get(McpServiceORM, service_id)
        except BaseException:
            return None


def _best_effort_lifecycle_audit(session: Session, **kwargs: Any) -> bool:
    try:
        _write_lifecycle_audit(session, **kwargs)
        session.commit()
        return True
    except BaseException:
        _safe_rollback(session)
        return False


def _binding_state_digest(session: Session, *, service_id: str, snapshot_version: int) -> str:
    rows = mcp_secrets.load_slot_rows(
        session, service_id=service_id, service_version=int(snapshot_version)
    )
    material: list[list[Any]] = []
    for slot_key in sorted(rows):
        binding = rows[slot_key]
        cipher = str(binding.ciphertext or "")
        material.append(
            [
                slot_key,
                int(binding.version or 0),
                str(binding.version_id or ""),
                binding.revoked_at_ms,
                hashlib.sha256(cipher.encode("utf-8")).hexdigest(),
            ]
        )
    encoded = json.dumps(material, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _claim_enable_intent(
    session: Session,
    *,
    service_id: str,
    expected_version: int,
    expected_binding_revision: int,
    token: str,
    stamp: int,
) -> bool:
    statement = (
        update(McpServiceORM)
        .where(
            McpServiceORM.id == service_id,
            McpServiceORM.version == int(expected_version),
            McpServiceORM.binding_revision == int(expected_binding_revision),
            McpServiceORM.desired_state == "disabled",
            McpServiceORM.cleanup_state == "none",
            McpServiceORM.lifecycle_token == "",
            McpServiceORM.runtime_generation == "",
        )
        .values(
            cleanup_state="pending_recycle",
            lifecycle_token=token,
            lifecycle_started_at_ms=int(stamp),
            runtime_instance_ref="",
            runtime_generation=token,
        )
        .execution_options(synchronize_session=False)
    )
    with session.no_autoflush:
        result = session.execute(statement)
    return int(getattr(result, "rowcount", 0) or 0) == 1


def _claim_enable_success(
    session: Session,
    row: McpServiceORM,
    *,
    expected_version: int,
    expected_binding_revision: int,
    token: str,
    instance_ref: str,
    actor: str,
    stamp: int,
) -> bool:
    expected = int(expected_version)
    new_version = expected + 1
    statement = (
        update(McpServiceORM)
        .where(
            McpServiceORM.id == row.id,
            McpServiceORM.version == expected,
            McpServiceORM.binding_revision == int(expected_binding_revision),
            McpServiceORM.desired_state == "disabled",
            McpServiceORM.cleanup_state == "pending_recycle",
            McpServiceORM.lifecycle_token == token,
            McpServiceORM.runtime_generation == token,
        )
        .values(
            version=new_version,
            runtime_config_revision=new_version,
            desired_state="enabled",
            cleanup_state="none",
            runtime_instance_ref=instance_ref,
            runtime_generation=token,
            lifecycle_token="",
            lifecycle_started_at_ms=0,
            updated_at_ms=int(stamp),
            updated_by=actor,
        )
        .execution_options(synchronize_session=False)
    )
    with session.no_autoflush:
        result = session.execute(statement)
    if int(getattr(result, "rowcount", 0) or 0) != 1:
        return False
    set_committed_value(row, "version", new_version)
    set_committed_value(row, "runtime_config_revision", new_version)
    set_committed_value(row, "desired_state", "enabled")
    set_committed_value(row, "cleanup_state", "none")
    set_committed_value(row, "runtime_instance_ref", instance_ref)
    set_committed_value(row, "runtime_generation", token)
    set_committed_value(row, "lifecycle_token", "")
    set_committed_value(row, "lifecycle_started_at_ms", 0)
    set_committed_value(row, "updated_at_ms", int(stamp))
    set_committed_value(row, "updated_by", actor)
    return True


def _is_committed_enable_row(
    row: McpServiceORM | None,
    *,
    expected_version: int,
    expected_binding_revision: int,
    instance_ref: str,
    ownership_token: str,
) -> bool:
    return bool(
        row is not None
        and (row.desired_state or "disabled") == "enabled"
        and int(row.version or 0) == int(expected_version) + 1
        and int(row.binding_revision or 0) == int(expected_binding_revision)
        and (row.cleanup_state or "none") == "none"
        and (row.lifecycle_token or "") == ""
        and (row.runtime_generation or "") == ownership_token
        and bool(ownership_token)
        and instance_ref
        and (row.runtime_instance_ref or "") == instance_ref
    )


def _clear_confirmed_enable_intent(session: Session, *, service_id: str, token: str) -> int:
    """Atomically clear only this operation's still-owned enable intent.

    The runtime has already confirmed the generation retired. This ownership CAS must
    never touch a row that has been taken over, cleaned, or won by another generation.
    Version is intentionally preserved on success (failed preparation cleanup does not
    advance the draft version); ownership is proven by both random tokens plus state.
    """
    result = session.execute(
        update(McpServiceORM)
        .where(
            McpServiceORM.id == service_id,
            McpServiceORM.lifecycle_token == token,
            McpServiceORM.runtime_generation == token,
            McpServiceORM.desired_state == "disabled",
            McpServiceORM.cleanup_state == "pending_recycle",
        )
        .values(
            cleanup_state="none",
            lifecycle_token="",
            lifecycle_started_at_ms=0,
            runtime_instance_ref="",
            runtime_generation="",
        )
        .execution_options(synchronize_session=False)
    )
    return int(getattr(result, "rowcount", 0) or 0)


def _cas_record_unconfirmed_enable(
    session: Session,
    *,
    service_id: str,
    expected_version: int,
    token: str,
    failed_ref: str,
    actor: str,
    stamp: int,
) -> int:
    """Record a still-owned but runtime-unconfirmed prepare as retryable pending cleanup."""
    result = session.execute(
        update(McpServiceORM)
        .where(
            McpServiceORM.id == service_id,
            McpServiceORM.version == int(expected_version),
            McpServiceORM.desired_state == "disabled",
            McpServiceORM.cleanup_state == "pending_recycle",
            McpServiceORM.lifecycle_token == token,
            McpServiceORM.runtime_generation == token,
        )
        .values(
            version=int(expected_version) + 1,
            runtime_instance_ref=failed_ref,
            lifecycle_token="",
            lifecycle_started_at_ms=0,
            updated_by=actor,
            updated_at_ms=int(stamp),
        )
        .execution_options(synchronize_session=False)
    )
    return int(getattr(result, "rowcount", 0) or 0)


def _cas_complete_pending_recycle(
    session: Session,
    *,
    service_id: str,
    expected_version: int,
    ownership_token: str,
    expected_lifecycle_token: str,
    actor: str,
    stamp: int,
) -> int:
    """Atomically finalize a confirmed recycle with version + ownership CAS.

    Requires the exact observed generation, lifecycle token, pending cleanup state,
    disabled desire and version. A stale finalizer therefore updates zero rows and can
    never clear a new intent/winner or overwrite a changed generation.
    """
    result = session.execute(
        update(McpServiceORM)
        .where(
            McpServiceORM.id == service_id,
            McpServiceORM.version == int(expected_version),
            McpServiceORM.desired_state == "disabled",
            McpServiceORM.cleanup_state == "pending_recycle",
            McpServiceORM.lifecycle_token == expected_lifecycle_token,
            McpServiceORM.runtime_generation == ownership_token,
        )
        .values(
            version=int(expected_version) + 1,
            cleanup_state="none",
            runtime_instance_ref="",
            runtime_generation="",
            lifecycle_token="",
            lifecycle_started_at_ms=0,
            updated_by=actor,
            updated_at_ms=int(stamp),
        )
        .execution_options(synchronize_session=False)
    )
    return int(getattr(result, "rowcount", 0) or 0)


def _cas_assign_fence_generation(
    session: Session,
    *,
    service_id: str,
    expected_version: int,
    expected_cleanup_state: str,
    new_generation: str,
) -> int:
    """Fill a missing generation on one unchanged legacy pending row without dirty ORM."""
    result = session.execute(
        update(McpServiceORM)
        .where(
            McpServiceORM.id == service_id,
            McpServiceORM.version == int(expected_version),
            McpServiceORM.desired_state == "disabled",
            McpServiceORM.cleanup_state == expected_cleanup_state,
            McpServiceORM.lifecycle_token == "",
            McpServiceORM.runtime_generation == "",
        )
        .values(runtime_generation=new_generation)
        .execution_options(synchronize_session=False)
    )
    return int(getattr(result, "rowcount", 0) or 0)


def _cas_begin_pending_delete(
    session: Session,
    *,
    service_id: str,
    expected_version: int,
    expected_cleanup_state: str,
    expected_lifecycle_token: str,
    expected_runtime_generation: str,
    new_generation: str,
    actor: str,
    stamp: int,
) -> int:
    """Atomically transfer one observed disabled row into durable pending_delete."""
    result = session.execute(
        update(McpServiceORM)
        .where(
            McpServiceORM.id == service_id,
            McpServiceORM.version == int(expected_version),
            McpServiceORM.desired_state == "disabled",
            McpServiceORM.cleanup_state == expected_cleanup_state,
            McpServiceORM.lifecycle_token == expected_lifecycle_token,
            McpServiceORM.runtime_generation == expected_runtime_generation,
        )
        .values(
            version=int(expected_version) + 1,
            desired_state="disabled",
            cleanup_state="pending_delete",
            runtime_generation=new_generation,
            lifecycle_token="",
            lifecycle_started_at_ms=0,
            updated_by=actor,
            updated_at_ms=int(stamp),
        )
        .execution_options(synchronize_session=False)
    )
    return int(getattr(result, "rowcount", 0) or 0)


def _recover_enable_failure(
    session: Session,
    runtime: McpRuntimePort,
    *,
    actor: str,
    base: dict[str, Any],
    service_id: str,
    token: str,
    expected_version: int,
    expected_binding_revision: int,
    reason_code: str,
    failed_instance_ref: str,
    report: _ReportView | None,
    committed_instance_ref: str = "",
) -> dict[str, Any]:
    """Owned compensation after a prepare attempt did not commit enabled.

    Only the holder of lifecycle_token may recycle the service instance. A winner's
    committed row is recognized before any recycle call so a late commit exception or
    a lost CAS can never delete a winning instance. Runtime confirmation and state
    persistence are separate: persistence failures never claim cleanup complete and
    leave the durable intent (disabled + pending_recycle, never usable) for retry.
    """
    _safe_rollback(session)
    row = _reload_service(session, service_id)
    if row is None:
        return {
            "outcome": "missing",
            "cleanup_complete": False,
            "cleanup_state": "none",
            "latest_version": int(expected_version),
            "row": None,
        }
    if _is_committed_enable_row(
        row,
        expected_version=expected_version,
        expected_binding_revision=expected_binding_revision,
        instance_ref=committed_instance_ref,
        ownership_token=token,
    ):
        return {
            "outcome": "committed",
            "cleanup_complete": True,
            "cleanup_state": "none",
            "latest_version": int(row.version or 0),
            "row": row,
        }
    if (row.lifecycle_token or "") != token or (row.desired_state or "disabled") == "enabled":
        return {
            "outcome": "ownership_lost",
            "cleanup_complete": False,
            "cleanup_state": row.cleanup_state or "pending_recycle",
            "latest_version": int(row.version or 0),
            "row": row,
        }

    expected_ref = _valid_identifier(failed_instance_ref or "")
    confirmed, recycle_error = _attempt_recycle(
        runtime,
        service_id,
        ownership_token=token,
        expected_instance_ref=expected_ref,
        allow_unknown_reclaimed=True,
    )
    observation_phase = report.phase if report is not None else ""
    if confirmed:
        observed_version = int(row.version or expected_version)
        # Release the read snapshot before the ownership CAS. A concurrent winner may
        # commit while we were waiting on the runtime; the UPDATE must evaluate against
        # the latest committed row, never flush a stale ORM snapshot by primary key.
        _safe_rollback(session)
        try:
            cleared = _clear_confirmed_enable_intent(session, service_id=service_id, token=token)
        except BaseException as exc:
            _safe_rollback(session)
            if not isinstance(exc, Exception):
                raise
            fresh = _reload_service(session, service_id)
            return {
                "outcome": "failed",
                "cleanup_complete": False,
                "cleanup_state": (fresh.cleanup_state if fresh is not None else "pending_recycle")
                or "pending_recycle",
                "latest_version": int(fresh.version or expected_version)
                if fresh is not None
                else int(expected_version),
                "row": fresh,
                "recycle_error": "persist_failed",
                "reason_code": reason_code,
            }
        if cleared != 1:
            _safe_rollback(session)
            fresh = _reload_service(session, service_id)
            if fresh is None:
                return {
                    "outcome": "missing",
                    "cleanup_complete": True,
                    "cleanup_state": "none",
                    "latest_version": int(expected_version),
                    "row": None,
                }
            if _is_committed_enable_row(
                fresh,
                expected_version=expected_version,
                expected_binding_revision=expected_binding_revision,
                instance_ref=committed_instance_ref,
                ownership_token=token,
            ):
                return {
                    "outcome": "committed",
                    "cleanup_complete": True,
                    "cleanup_state": "none",
                    "latest_version": int(fresh.version or 0),
                    "row": fresh,
                }
            return {
                "outcome": "ownership_lost",
                "cleanup_complete": False,
                "cleanup_state": fresh.cleanup_state or "pending_recycle",
                "latest_version": int(fresh.version or 0),
                "row": fresh,
            }
        try:
            # Only the conditional UPDATE above changed this transaction. No ORM
            # ownership fields were mutated, so commit cannot emit a blind PK flush.
            session.commit()
            fresh = _reload_service(session, service_id)
            if fresh is None:
                return {
                    "outcome": "missing",
                    "cleanup_complete": True,
                    "cleanup_state": "none",
                    "latest_version": int(expected_version),
                    "row": None,
                }
            latest_version = int(fresh.version or observed_version)
        except BaseException as exc:
            _safe_rollback(session)
            if not isinstance(exc, Exception):
                raise
            fresh = _reload_service(session, service_id)
            if fresh is None:
                return {
                    "outcome": "failed",
                    "cleanup_complete": False,
                    "cleanup_state": "pending_recycle",
                    "latest_version": int(expected_version),
                    "row": None,
                    "recycle_error": "persist_failed",
                    "reason_code": reason_code,
                }
            if _is_committed_enable_row(
                fresh,
                expected_version=expected_version,
                expected_binding_revision=expected_binding_revision,
                instance_ref=committed_instance_ref,
                ownership_token=token,
            ):
                return {
                    "outcome": "committed",
                    "cleanup_complete": True,
                    "cleanup_state": "none",
                    "latest_version": int(fresh.version or 0),
                    "row": fresh,
                }
            ambiguous_success = bool(
                int(fresh.version or 0) == observed_version
                and (fresh.desired_state or "disabled") == "disabled"
                and (fresh.cleanup_state or "none") == "none"
                and (fresh.lifecycle_token or "") == ""
                and (fresh.runtime_generation or "") == ""
                and (fresh.runtime_instance_ref or "") == ""
            )
            if not ambiguous_success:
                return {
                    "outcome": "failed",
                    "cleanup_complete": False,
                    "cleanup_state": fresh.cleanup_state or "pending_recycle",
                    "latest_version": int(fresh.version or expected_version),
                    "row": fresh,
                    "recycle_error": "persist_failed",
                    "reason_code": reason_code,
                }
            latest_version = int(fresh.version or observed_version)
        _best_effort_lifecycle_audit(
            session,
            actor=actor,
            service_id=service_id,
            action="enable_service",
            result="failure",
            cleanup_complete=True,
            reason_code=reason_code,
            extra={
                **base,
                "version_before": int(expected_version),
                "version_after": int(latest_version),
                "observation_phase": observation_phase,
                "instance_id": expected_ref or None,
            },
        )
        return {
            "outcome": "failed",
            "cleanup_complete": True,
            "cleanup_state": "none",
            "latest_version": int(latest_version),
            "row": fresh,
            "recycle_error": "",
            "reason_code": reason_code,
        }

    stamp = now_ms()
    failed_ref = expected_ref[:128]
    try:
        fresh = _reload_service(session, service_id)
        if fresh is None:
            return {
                "outcome": "missing",
                "cleanup_complete": False,
                "cleanup_state": "none",
                "latest_version": int(expected_version),
                "row": None,
            }
        if _is_committed_enable_row(
            fresh,
            expected_version=expected_version,
            expected_binding_revision=expected_binding_revision,
            instance_ref=committed_instance_ref,
            ownership_token=token,
        ):
            return {
                "outcome": "committed",
                "cleanup_complete": True,
                "cleanup_state": "none",
                "latest_version": int(fresh.version or 0),
                "row": fresh,
            }
        if (fresh.lifecycle_token or "") != token or (
            fresh.desired_state or "disabled"
        ) == "enabled":
            return {
                "outcome": "ownership_lost",
                "cleanup_complete": False,
                "cleanup_state": fresh.cleanup_state or "pending_recycle",
                "latest_version": int(fresh.version or 0),
                "row": fresh,
            }
        previous_version = int(fresh.version or expected_version)
        new_version = previous_version + 1
        _safe_rollback(session)
        recorded = _cas_record_unconfirmed_enable(
            session,
            service_id=service_id,
            expected_version=previous_version,
            token=token,
            failed_ref=failed_ref,
            actor=actor,
            stamp=stamp,
        )
        if recorded != 1:
            _safe_rollback(session)
            fresh = _reload_service(session, service_id)
            if fresh is None:
                return {
                    "outcome": "missing",
                    "cleanup_complete": False,
                    "cleanup_state": "none",
                    "latest_version": int(expected_version),
                    "row": None,
                }
            if _is_committed_enable_row(
                fresh,
                expected_version=expected_version,
                expected_binding_revision=expected_binding_revision,
                instance_ref=committed_instance_ref,
                ownership_token=token,
            ):
                return {
                    "outcome": "committed",
                    "cleanup_complete": True,
                    "cleanup_state": "none",
                    "latest_version": int(fresh.version or 0),
                    "row": fresh,
                }
            return {
                "outcome": "ownership_lost",
                "cleanup_complete": False,
                "cleanup_state": fresh.cleanup_state or "pending_recycle",
                "latest_version": int(fresh.version or 0),
                "row": fresh,
            }
        fresh = _reload_service(session, service_id)
        if fresh is None:
            raise RuntimeError("service row disappeared during unconfirmed enable recovery")
        _add_versioned_snapshot(
            session,
            fresh,
            from_version=previous_version,
            to_version=new_version,
            actor=actor,
            stamp=stamp,
        )
        session.commit()
        latest_version = int(new_version)
        fresh = _reload_service(session, service_id) or fresh
    except BaseException:
        _safe_rollback(session)
        fresh = _reload_service(session, service_id)
        latest_version = (
            int(fresh.version or expected_version) if fresh is not None else int(expected_version)
        )
        cleanup_state = (
            (fresh.cleanup_state or "pending_recycle") if fresh is not None else "pending_recycle"
        )
        _best_effort_lifecycle_audit(
            session,
            actor=actor,
            service_id=service_id,
            action="enable_service",
            result="failure",
            cleanup_complete=False,
            reason_code=reason_code,
            extra={
                **(base if fresh is not None else {}),
                "version_before": int(expected_version),
                "version_after": int(latest_version),
                "observation_phase": observation_phase,
                "instance_id": failed_ref or None,
            },
        )
        return {
            "outcome": "failed",
            "cleanup_complete": False,
            "cleanup_state": cleanup_state,
            "latest_version": int(latest_version),
            "row": fresh,
            "recycle_error": recycle_error,
            "reason_code": reason_code,
        }

    _best_effort_lifecycle_audit(
        session,
        actor=actor,
        service_id=service_id,
        action="enable_service",
        result="failure",
        cleanup_complete=False,
        reason_code=reason_code,
        extra={
            **base,
            "version_before": int(expected_version),
            "version_after": int(latest_version),
            "observation_phase": observation_phase,
            "instance_id": failed_ref or None,
        },
    )
    return {
        "outcome": "failed",
        "cleanup_complete": False,
        "cleanup_state": "pending_recycle",
        "latest_version": int(latest_version),
        "row": fresh,
        "recycle_error": recycle_error,
        "reason_code": reason_code,
    }


def _enable_failure_message(reason_code: str, report: _ReportView | None) -> str:
    if reason_code == "runtime_not_ready" and report is not None and report.reason:
        return f"服务未就绪，不能启用：{report.reason}"
    messages = {
        "runtime_prepare_failed": "受控运行时未能准备目标服务实例，服务保持停用。",
        "source_revoked_during_prepare": (
            "准备期间来源版本已失效，服务保持停用；请重新选择已批准来源后再试。"
        ),
        "runtime_report_invalid": "运行时观察报告不符合契约，服务保持停用。",
        "binding_changed_during_prepare": (
            "准备期间秘密绑定已变更，服务保持停用；请重新加载后重试。"
        ),
        "post_prepare_failure": "启用过程中发生内部错误，服务保持停用；请刷新后重试。",
        "enable_conflict": "启用未成功，服务保持停用；请刷新后重试。",
        "enable_ownership_lost": "启用操作所有权已变更，服务保持停用；请刷新后重试。",
    }
    return messages.get(reason_code, "服务尚未就绪，不能启用。")


def enable_service(
    session: Session,
    runtime: McpRuntimePort,
    service_id: str,
    *,
    version: int,
    actor: str,
    master_key: str | None = None,
) -> dict[str, Any]:
    actor = require_actor(actor, operation="启用 MCP 服务")
    row = session.get(McpServiceORM, service_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在")
    require_version(row, version, entity=_ENTITY)
    base = _audit_base(row)

    def fail_enable(
        reason_code: str,
        message: str,
        *,
        cleanup_complete: bool,
        details_extra: dict[str, Any] | None = None,
        extra: dict[str, Any] | None = None,
    ) -> NoReturn:
        assert row is not None
        _write_lifecycle_audit(
            session,
            actor=actor,
            service_id=service_id,
            action="enable_service",
            result="failure",
            cleanup_complete=cleanup_complete,
            reason_code=reason_code,
            extra={
                **base,
                "version_before": int(row.version or 1),
                "version_after": int(row.version or 1),
                **(extra or {}),
            },
        )
        session.commit()
        details: dict[str, Any] = {
            "entity": "MCP 服务",
            "id": service_id,
            "reason": reason_code,
            "cleanup_complete": bool(cleanup_complete),
            "cleanup_state": row.cleanup_state or "none",
            "your_version": int(version),
            "latest_version": int(row.version or 1),
        }
        if details_extra:
            details.update(details_extra)
        raise AppError(ErrorCode.CONFLICT, message, details=details)

    cleanup_state = row.cleanup_state or "none"
    if cleanup_state == "pending_delete":
        fail_enable(
            "service_pending_delete",
            "服务正在等待删除清理，不能启用；请先完成删除清理。",
            cleanup_complete=False,
        )
    if (row.desired_state or "disabled") == "enabled":
        catalog = mcp_services._safe_read_catalog(runtime)
        current_report = _safe_observe(
            runtime,
            service_id,
            expected_version=runtime_config_revision_for(row),
            now_value=now_ms(),
        )
        payload = build_service_payload(session, runtime, row, catalog, report=current_report)
        if payload["usable"]:
            return payload
        fail_enable(
            "already_enabled_not_ready",
            "服务已启用但当前没有有效就绪报告；请先停用并确认清理后再重新启用。",
            cleanup_complete=cleanup_state == "none",
            details_extra={"observation": payload["observation"]},
            extra={"observation_phase": payload["observation"]["phase"]},
        )
    if cleanup_state != "none":
        if row.lifecycle_token and _lifecycle_lease_active(row):
            fail_enable(
                "enable_in_progress",
                "服务当前有进行中的启用操作，请稍后刷新后重试。",
                cleanup_complete=False,
            )
        fail_enable(
            "cleanup_pending",
            "服务已停用但运行时尚未确认清理实例，请先重试清理后再启用。",
            cleanup_complete=False,
        )
    catalog = mcp_services._safe_read_catalog(runtime)
    state = catalog.state
    if not state.capability_enabled:
        fail_enable(
            "runtime_unconfigured",
            "受控运行时未启用，不能启用服务；请配置受控运行时后重试。",
            cleanup_complete=True,
        )
    if not state.available:
        fail_enable(
            "runtime_unavailable",
            "受控运行时暂不可用，不能启用服务；请稍后重试。",
            cleanup_complete=True,
        )
    source = mcp_services._find_source(catalog, row.source_id, row.source_version)
    if source is None:
        fail_enable(
            "source_unapproved",
            "当前来源版本已不在批准目录中；请重新选择受批准来源版本并保存后再启用。",
            cleanup_complete=True,
        )
    if source.availability != McpSourceAvailability.AVAILABLE:
        reason_text = _safe_reason(source.unavailable_reason, fallback="运行时未说明原因")
        fail_enable(
            "source_unavailable",
            f"来源当前不可用：{reason_text}；请等待来源可用后再启用。",
            cleanup_complete=True,
        )
    normalized, param_errors = mcp_services._validate_params(
        source, mcp_services._params_from_row(row)
    )
    if param_errors:
        safe_errors = {
            key: _safe_reason(value, max_length=120) for key, value in param_errors.items()
        }
        fail_enable(
            "params_incomplete",
            "模板必填参数不完整或不符合当前来源要求；请编辑草稿修正标记的参数后再启用。",
            cleanup_complete=True,
            details_extra={"field_errors": safe_errors},
            extra={"missing_fields": sorted(safe_errors)},
        )

    declared_keys = {slot.key for slot in source.secret_slots}
    snapshot_version = int(row.version or 1)
    slot_rows = mcp_secrets.load_slot_rows(
        session, service_id=row.id, service_version=snapshot_version
    )
    active_declared = {
        key: binding
        for key, binding in slot_rows.items()
        if binding.revoked_at_ms is None
        and key in declared_keys
        and binding.source_id == source.source_id
        and binding.source_version == source.version
    }
    missing_slots = sorted(
        slot.key
        for slot in source.secret_slots
        if slot.required and slot.key not in active_declared
    )
    if missing_slots:
        safe_slots = [_safe_reason(key, max_length=128) for key in missing_slots]
        fail_enable(
            "secrets_missing",
            "缺少模板必需秘密绑定：" + "、".join(safe_slots) + "；请先设置绑定后再启用。",
            cleanup_complete=True,
            details_extra={"missing_slots": safe_slots},
            extra={"missing_slots": safe_slots},
        )

    # Capture the binding fence and exact per-slot ciphertext metadata before resolving.
    session.refresh(row)
    require_version(row, version, entity=_ENTITY)
    base = _audit_base(row)
    expected_binding_revision = int(row.binding_revision or 0)
    expected_binding_digest = _binding_state_digest(
        session, service_id=service_id, snapshot_version=snapshot_version
    )
    try:
        values = mcp_secrets.resolve_service_secrets(
            session,
            service_id=row.id,
            approved_source=source,
            master_key=master_key,
        )
    except AppError as exc:
        session.rollback()
        row = session.get(McpServiceORM, service_id)
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在") from None
        base = _audit_base(row)
        crypto_failed = exc.code == ErrorCode.CRYPTO_FAILED
        reason_code = "crypto_failed" if crypto_failed else "secret_resolution_failed"
        _write_lifecycle_audit(
            session,
            actor=actor,
            service_id=service_id,
            action="enable_service",
            result="failure",
            cleanup_complete=True,
            reason_code=reason_code,
            extra={
                **base,
                "version_before": int(row.version or 1),
                "version_after": int(row.version or 1),
            },
        )
        session.commit()
        if crypto_failed:
            raise AppError(
                ErrorCode.CRYPTO_FAILED,
                "MCP 服务秘密绑定无法解密：服务端加密密钥或绑定数据不匹配，不能启用；"
                "请重新设置秘密绑定后再试。",
            ) from None
        raise AppError(
            ErrorCode.CONFLICT,
            "无法解析目标服务的秘密绑定，不能启用；请重新加载后重试。",
            details={
                "entity": "MCP 服务",
                "id": service_id,
                "reason": reason_code,
                "cleanup_complete": True,
                "cleanup_state": row.cleanup_state or "none",
                "your_version": int(version),
                "latest_version": int(row.version or 1),
            },
        ) from None
    except Exception:
        session.rollback()
        row = session.get(McpServiceORM, service_id)
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在") from None
        base = _audit_base(row)
        _write_lifecycle_audit(
            session,
            actor=actor,
            service_id=service_id,
            action="enable_service",
            result="failure",
            cleanup_complete=True,
            reason_code="secret_resolution_failed",
            extra={
                **base,
                "version_before": int(row.version or 1),
                "version_after": int(row.version or 1),
            },
        )
        session.commit()
        raise AppError(
            ErrorCode.CONFLICT,
            "无法解析目标服务的秘密绑定，不能启用；请重新加载后重试。",
            details={
                "entity": "MCP 服务",
                "id": service_id,
                "reason": "secret_resolution_failed",
                "cleanup_complete": True,
                "cleanup_state": row.cleanup_state or "none",
                "your_version": int(version),
                "latest_version": int(row.version or 1),
            },
        ) from None

    scrub = tuple(value for value in values.values() if isinstance(value, str))
    missing_after = sorted(
        slot.key for slot in source.secret_slots if slot.required and slot.key not in values
    )
    if missing_after:
        safe_slots = [_safe_reason(key, max_length=128) for key in missing_after]
        fail_enable(
            "secrets_missing",
            "缺少模板必需秘密绑定：" + "、".join(safe_slots) + "；请先设置绑定后再启用。",
            cleanup_complete=True,
            details_extra={"missing_slots": safe_slots},
            extra={"missing_slots": safe_slots},
        )

    # Re-read the fence after resolution: a replace/revoke committed in that window
    # must be detected before any runtime side effect is created.
    session.refresh(row)
    require_version(row, version, entity=_ENTITY)
    current_digest = _binding_state_digest(
        session, service_id=service_id, snapshot_version=snapshot_version
    )
    if int(row.binding_revision or 0) != expected_binding_revision or not hmac.compare_digest(
        current_digest, expected_binding_digest
    ):
        fail_enable(
            "binding_changed_during_prepare",
            "准备期间秘密绑定已变更，服务保持停用；请重新加载后重试。",
            cleanup_complete=True,
        )
    if (row.desired_state or "disabled") == "enabled":
        fail_enable(
            "already_enabled_not_ready",
            "服务已启用但当前没有有效就绪报告；请先停用并确认清理后再重新启用。",
            cleanup_complete=(row.cleanup_state or "none") == "none",
        )
    if (row.cleanup_state or "none") != "none":
        fail_enable(
            "enable_in_progress" if row.lifecycle_token else "cleanup_pending",
            "服务当前有进行中的启用或待清理操作，请刷新后重试。",
            cleanup_complete=False,
        )

    ensure_callable = getattr(runtime, "ensure_instance", None)
    if not callable(ensure_callable):
        fail_enable(
            "runtime_unsupported",
            "受控运行时适配器不支持实例准备，不能启用服务。",
            cleanup_complete=True,
        )
    target_version = int(row.version or 1) + 1
    token = py_secrets.token_hex(32)
    spec = McpInstanceSpec(
        service_id=row.id,
        config_revision=target_version,
        source_id=source.source_id,
        source_version=source.version,
        params=dict(normalized),
        secret_values=dict(values),
        ownership_token=token,
    )
    intent_stamp = now_ms()
    intent_claimed = _claim_enable_intent(
        session,
        service_id=service_id,
        expected_version=int(version),
        expected_binding_revision=expected_binding_revision,
        token=token,
        stamp=intent_stamp,
    )
    if not intent_claimed:
        _safe_rollback(session)
        latest = _reload_service(session, service_id)
        if latest is None:
            raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在")
        row = latest
        base = _audit_base(row)
        require_version(row, int(version), entity=_ENTITY)
        latest_cleanup = row.cleanup_state or "none"
        if (row.desired_state or "disabled") == "enabled":
            reason_code = "already_enabled_not_ready"
            message = "服务当前没有有效就绪报告，请刷新后再试。"
            cleanup_ok = latest_cleanup == "none"
        elif latest_cleanup != "none":
            reason_code = "enable_in_progress" if row.lifecycle_token else "cleanup_pending"
            message = "服务当前有进行中的启用或待清理操作，请刷新后重试。"
            cleanup_ok = False
        elif int(row.binding_revision or 0) != expected_binding_revision:
            reason_code = "binding_changed_during_prepare"
            message = "准备期间秘密绑定已变更，服务保持停用；请重新加载后重试。"
            cleanup_ok = True
        else:
            reason_code = "enable_conflict"
            message = "启用未成功，服务保持停用；请刷新后重试。"
            cleanup_ok = True
        fail_enable(reason_code, message, cleanup_complete=cleanup_ok)
    try:
        session.commit()
    except BaseException:
        _safe_rollback(session)
        raise AppError(
            ErrorCode.CONFLICT, "启用未能取得操作所有权，服务保持停用；请刷新后重试。"
        ) from None
    row = _reload_service(session, service_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在")
    if (row.lifecycle_token or "") != token:
        raise AppError(ErrorCode.CONFLICT, "启用操作所有权已变更，服务保持停用；请刷新后重试。")
    base = _audit_base(row)
    now_value = now_ms()
    report: _ReportView | None = None
    receipt_instance = ""

    def fresh_payload_for_error(
        outcome: dict[str, Any], failure_report: _ReportView | None
    ) -> tuple[dict[str, Any] | None, dict[str, Any]]:
        fresh = outcome.get("row")
        cleanup_complete = bool(outcome.get("cleanup_complete"))
        cleanup_label = str(outcome.get("cleanup_state") or "pending_recycle")
        latest_version = int(outcome.get("latest_version", version))
        if fresh is None:
            return None, {
                "cleanup_complete": cleanup_complete,
                "cleanup_state": cleanup_label,
                "latest_version": latest_version,
                "effective_state": "disabled",
                "observation": {
                    "phase": failure_report.phase if failure_report is not None else "unavailable",
                    "instance_id": "",
                    "config_revision": None,
                    "fresh": False,
                    "ready": False,
                    "tools": [],
                    "definition_fingerprint": "",
                    "observed_at_ms": now_value,
                    "reason": "",
                },
            }
        cleanup_label = fresh.cleanup_state or cleanup_label
        latest_version = int(fresh.version or latest_version)
        current_catalog = mcp_services._safe_read_catalog(runtime)
        try:
            payload = build_service_payload(
                session,
                runtime,
                fresh,
                current_catalog,
                report=failure_report,
                now_value=now_value,
                scrub_values=scrub,
            )
        except BaseException:
            _safe_rollback(session)
            return None, {
                "cleanup_complete": cleanup_complete,
                "cleanup_state": fresh.cleanup_state or cleanup_label,
                "latest_version": int(fresh.version or latest_version),
                "effective_state": (
                    "pending_delete"
                    if (fresh.cleanup_state or "") == "pending_delete"
                    else "disabled_pending_cleanup"
                    if (fresh.cleanup_state or "") == "pending_recycle"
                    else "disabled"
                ),
                "observation": {
                    "phase": failure_report.phase if failure_report is not None else "unavailable",
                    "instance_id": "",
                    "config_revision": None,
                    "fresh": False,
                    "ready": False,
                    "tools": [],
                    "definition_fingerprint": "",
                    "observed_at_ms": now_value,
                    "reason": "",
                },
            }
        return payload, {
            "cleanup_complete": cleanup_complete,
            "cleanup_state": cleanup_label,
            "latest_version": latest_version,
            "effective_state": payload["effective_state"],
            "observation": payload["observation"],
        }

    def committed_payload(outcome: dict[str, Any]) -> dict[str, Any]:
        fresh = outcome["row"]
        current_catalog = mcp_services._safe_read_catalog(runtime)
        return build_service_payload(
            session,
            runtime,
            fresh,
            current_catalog,
            report=report,
            now_value=now_value,
            scrub_values=scrub,
        )

    def raise_prepare_failure(
        outcome: dict[str, Any], reason_code: str, failure_report: _ReportView | None
    ) -> NoReturn:
        if outcome.get("outcome") == "missing":
            raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在")
        _payload, info = fresh_payload_for_error(outcome, failure_report)
        raise AppError(
            ErrorCode.CONFLICT,
            _enable_failure_message(reason_code, failure_report),
            details={
                "entity": "MCP 服务",
                "id": service_id,
                "reason": reason_code,
                "cleanup_complete": info["cleanup_complete"],
                "cleanup_state": info["cleanup_state"],
                "your_version": int(version),
                "latest_version": info["latest_version"],
                "effective_state": info["effective_state"],
                "observation": info["observation"],
            },
        )

    # Re-verify the fence immediately before invoking external runtime code.
    current_digest = _binding_state_digest(
        session, service_id=service_id, snapshot_version=snapshot_version
    )
    if int(row.binding_revision or 0) != expected_binding_revision or not hmac.compare_digest(
        current_digest, expected_binding_digest
    ):
        outcome = _recover_enable_failure(
            session,
            runtime,
            actor=actor,
            base=base,
            service_id=service_id,
            token=token,
            expected_version=int(version),
            expected_binding_revision=expected_binding_revision,
            reason_code="binding_changed_during_prepare",
            failed_instance_ref="",
            report=None,
        )
        if outcome.get("outcome") == "committed":
            return committed_payload(outcome)
        raise_prepare_failure(outcome, "binding_changed_during_prepare", None)
    if (row.lifecycle_token or "") != token or (row.runtime_generation or "") != token:
        outcome = _recover_enable_failure(
            session,
            runtime,
            actor=actor,
            base=base,
            service_id=service_id,
            token=token,
            expected_version=int(version),
            expected_binding_revision=expected_binding_revision,
            reason_code="enable_ownership_lost",
            failed_instance_ref="",
            report=None,
        )
        if outcome.get("outcome") == "committed":
            return committed_payload(outcome)
        raise_prepare_failure(outcome, "enable_ownership_lost", None)

    receipt: McpInstanceReceipt | None = None
    ensure_raised = False
    fatal_exc: BaseException | None = None
    try:
        receipt = ensure_callable(spec)
    except BaseException as exc:
        receipt = None
        ensure_raised = True
        if not isinstance(exc, Exception):
            fatal_exc = exc
    accepted = bool(
        isinstance(receipt, McpInstanceReceipt)
        and receipt.accepted is True
        and receipt.service_id == row.id
        and receipt.ownership_token == token
        and not ensure_raised
    )
    if accepted and isinstance(receipt, McpInstanceReceipt):
        receipt_instance = receipt.instance_id
        if not receipt_instance:
            accepted = False
        else:
            accepted_instance = _valid_identifier(receipt_instance)
            if not accepted_instance:
                accepted = False
            else:
                receipt_instance = accepted_instance
    else:
        receipt_instance = ""

    try:
        now_value = now_ms()
        report = _safe_observe(
            runtime,
            service_id,
            expected_version=target_version,
            now_value=now_value,
            scrub=scrub,
        )
        instance_matches = not receipt_instance or report.instance_id == receipt_instance
        catalog_after = mcp_services._safe_read_catalog(runtime)
        source_after = mcp_services._find_source(catalog_after, row.source_id, row.source_version)
        source_still_ok = bool(
            catalog_after.state.capability_enabled
            and catalog_after.state.available
            and source_after is not None
            and source_after.availability == McpSourceAvailability.AVAILABLE
        )
        after_digest = _binding_state_digest(
            session, service_id=service_id, snapshot_version=snapshot_version
        )
        current = _reload_service(session, service_id)
        binding_changed = bool(
            current is None
            or int(current.binding_revision or 0) != expected_binding_revision
            or not hmac.compare_digest(after_digest, expected_binding_digest)
            or int(current.version or 0) != int(version)
        )
        ready_now = bool(
            not binding_changed
            and accepted
            and instance_matches
            and receipt_instance
            and report.valid
            and report.phase == McpRuntimePhase.READY.value
            and report.report_ready
            and report.instance_id == receipt_instance
            and source_still_ok
        )
        if not ready_now:
            if binding_changed:
                reason_code = "binding_changed_during_prepare"
            elif not accepted:
                reason_code = "runtime_prepare_failed"
            elif report.phase == McpRuntimePhase.INVALID.value:
                reason_code = "runtime_report_invalid"
            elif not instance_matches:
                reason_code = "runtime_prepare_failed"
            elif not source_still_ok:
                reason_code = "source_revoked_during_prepare"
            else:
                reason_code = "runtime_not_ready"
            failed_instance_ref = report.instance_id if report.valid else ""
            if receipt_instance:
                failed_instance_ref = receipt_instance
            outcome = _recover_enable_failure(
                session,
                runtime,
                actor=actor,
                base=base,
                service_id=service_id,
                token=token,
                expected_version=int(version),
                expected_binding_revision=expected_binding_revision,
                reason_code=reason_code,
                failed_instance_ref=failed_instance_ref,
                report=report,
                committed_instance_ref=report.instance_id if report.valid else "",
            )
            if fatal_exc is not None:
                raise fatal_exc
            if outcome.get("outcome") == "committed":
                return committed_payload(outcome)
            raise_prepare_failure(outcome, reason_code, report)
    except AppError:
        raise
    except BaseException as exc:
        _safe_rollback(session)
        if not isinstance(exc, Exception):
            fatal_exc = exc
        fallback_ref = (
            receipt_instance
            if receipt_instance
            else (report.instance_id if report is not None and report.valid else "")
        )
        outcome = _recover_enable_failure(
            session,
            runtime,
            actor=actor,
            base=base,
            service_id=service_id,
            token=token,
            expected_version=int(version),
            expected_binding_revision=expected_binding_revision,
            reason_code="post_prepare_failure",
            failed_instance_ref=fallback_ref,
            report=report,
            committed_instance_ref=report.instance_id
            if report is not None and report.valid
            else "",
        )
        if fatal_exc is not None:
            raise fatal_exc from None
        if outcome.get("outcome") == "committed":
            return committed_payload(outcome)
        raise_prepare_failure(outcome, "post_prepare_failure", report)

    stamp = now_ms()
    try:
        claimed = _claim_enable_success(
            session,
            row,
            expected_version=int(version),
            expected_binding_revision=expected_binding_revision,
            token=token,
            instance_ref=report.instance_id,
            actor=actor,
            stamp=stamp,
        )
    except BaseException as exc:
        _safe_rollback(session)
        if not isinstance(exc, Exception):
            fatal_exc = exc
        outcome = _recover_enable_failure(
            session,
            runtime,
            actor=actor,
            base=base,
            service_id=service_id,
            token=token,
            expected_version=int(version),
            expected_binding_revision=expected_binding_revision,
            reason_code="post_prepare_failure",
            failed_instance_ref=report.instance_id,
            report=report,
            committed_instance_ref=report.instance_id,
        )
        if fatal_exc is not None:
            raise fatal_exc from None
        if outcome.get("outcome") == "committed":
            return committed_payload(outcome)
        raise_prepare_failure(outcome, "post_prepare_failure", report)
    if not claimed:
        _safe_rollback(session)
        latest = _reload_service(session, service_id)
        if latest is None:
            raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在")
        if _is_committed_enable_row(
            latest,
            expected_version=int(version),
            expected_binding_revision=expected_binding_revision,
            instance_ref=report.instance_id,
            ownership_token=token,
        ):
            return committed_payload({"outcome": "committed", "row": latest})
        if int(latest.binding_revision or 0) != expected_binding_revision:
            reason_code = "binding_changed_during_prepare"
        elif (latest.lifecycle_token or "") != token or (
            latest.cleanup_state or ""
        ) != "pending_recycle":
            reason_code = "enable_ownership_lost"
        else:
            reason_code = "enable_conflict"
        outcome = _recover_enable_failure(
            session,
            runtime,
            actor=actor,
            base=base,
            service_id=service_id,
            token=token,
            expected_version=int(version),
            expected_binding_revision=expected_binding_revision,
            reason_code=reason_code,
            failed_instance_ref=report.instance_id,
            report=report,
            committed_instance_ref=report.instance_id,
        )
        if outcome.get("outcome") == "committed":
            return committed_payload(outcome)
        raise_prepare_failure(outcome, reason_code, report)

    new_version = target_version
    try:
        _add_versioned_snapshot(
            session,
            row,
            from_version=int(version),
            to_version=new_version,
            actor=actor,
            stamp=stamp,
        )
        _write_lifecycle_audit(
            session,
            actor=actor,
            service_id=service_id,
            action="enable_service",
            result="success",
            cleanup_complete=True,
            extra={
                **base,
                "version_before": int(version),
                "version_after": new_version,
                "instance_id": report.instance_id,
                "tool_count": len(report.tools),
                "definition_fingerprint": report.fingerprint,
            },
        )
        # Project before commit so response serialization failures still compensate.
        payload = build_service_payload(
            session,
            runtime,
            row,
            catalog_after,
            report=report,
            now_value=now_value,
            scrub_values=scrub,
        )
        session.commit()
        return payload
    except BaseException as exc:
        _safe_rollback(session)
        if not isinstance(exc, Exception):
            fatal_exc = exc
        outcome = _recover_enable_failure(
            session,
            runtime,
            actor=actor,
            base=base,
            service_id=service_id,
            token=token,
            expected_version=int(version),
            expected_binding_revision=expected_binding_revision,
            reason_code="post_prepare_failure",
            failed_instance_ref=report.instance_id,
            report=report,
            committed_instance_ref=report.instance_id,
        )
        if fatal_exc is not None:
            raise fatal_exc from None
        if outcome.get("outcome") == "committed":
            return committed_payload(outcome)
        raise_prepare_failure(outcome, "post_prepare_failure", report)


# ---------------------------------------------------------------- disable / cleanup


def disable_service(
    session: Session,
    runtime: McpRuntimePort,
    service_id: str,
    *,
    version: int,
    actor: str,
) -> dict[str, Any]:
    actor = require_actor(actor, operation="停用 MCP 服务")
    row = session.get(McpServiceORM, service_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在")
    require_version(row, version, entity=_ENTITY)
    if (row.desired_state or "disabled") != "enabled":
        catalog = mcp_services._safe_read_catalog(runtime)
        return build_service_payload(session, runtime, row, catalog)
    base = _audit_base(row)
    target_ref = row.runtime_instance_ref or ""
    generation = row.runtime_generation or row.lifecycle_token or py_secrets.token_hex(32)
    stamp = now_ms()
    new_version = claim_version(session, row, version, entity=_ENTITY, stamp=stamp)
    row.desired_state = "disabled"
    row.cleanup_state = "pending_recycle"
    row.runtime_generation = generation
    row.lifecycle_token = ""
    row.lifecycle_started_at_ms = 0
    row.updated_by = actor
    _add_versioned_snapshot(
        session,
        row,
        from_version=int(version),
        to_version=new_version,
        actor=actor,
        stamp=stamp,
    )
    # Durable immediate disable: consumption sees disabled/pending before runtime work.
    session.commit()
    confirmed, recycle_error = _attempt_recycle(
        runtime,
        service_id,
        ownership_token=generation,
        expected_instance_ref=target_ref,
    )
    if confirmed:
        stamp2 = now_ms()
        _safe_rollback(session)
        try:
            changed = _cas_complete_pending_recycle(
                session,
                service_id=service_id,
                expected_version=new_version,
                ownership_token=generation,
                expected_lifecycle_token="",
                actor=actor,
                stamp=stamp2,
            )
        except BaseException as exc:
            _safe_rollback(session)
            if not isinstance(exc, Exception):
                raise
            current = _reload_service(session, service_id)
            if current is None:
                raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在") from None
            catalog = mcp_services._safe_read_catalog(runtime)
            return build_service_payload(session, runtime, current, catalog)
        if changed != 1:
            _safe_rollback(session)
            current = _reload_service(session, service_id)
            if current is None:
                raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在") from None
            catalog = mcp_services._safe_read_catalog(runtime)
            payload = build_service_payload(session, runtime, current, catalog)
            if (
                (current.desired_state or "disabled") == "disabled"
                and (current.cleanup_state or "none") == "none"
                and (current.lifecycle_token or "") == ""
                and (current.runtime_generation or "") == ""
                and (current.runtime_instance_ref or "") == ""
            ):
                return payload
            cleanup_state = current.cleanup_state or "none"
            latest_version = int(current.version or new_version)
            raise AppError(
                ErrorCode.CONFLICT,
                "停用清理状态或所有权已变更，未覆盖其他操作；请重新加载后重试。",
                details={
                    "entity": "MCP 服务",
                    "id": service_id,
                    "reason": "state_changed",
                    "cleanup_complete": False,
                    "cleanup_state": cleanup_state,
                    "your_version": int(version),
                    "latest_version": latest_version,
                    "service": payload,
                },
            )
        final_version = new_version + 1
        try:
            current = _reload_service(session, service_id)
            if current is None:
                raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在")
            _add_versioned_snapshot(
                session,
                current,
                from_version=new_version,
                to_version=final_version,
                actor=actor,
                stamp=stamp2,
            )
            _write_lifecycle_audit(
                session,
                actor=actor,
                service_id=service_id,
                action="disable_service",
                result="success",
                cleanup_complete=True,
                extra={
                    **base,
                    "version_before": int(version),
                    "version_after": final_version,
                    "instance_id": target_ref or None,
                },
            )
            session.commit()
            catalog = mcp_services._safe_read_catalog(runtime)
            return build_service_payload(session, runtime, current, catalog)
        except BaseException as exc:
            _safe_rollback(session)
            if not isinstance(exc, Exception):
                raise
            current = _reload_service(session, service_id)
            if current is None:
                raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在") from None
            # Runtime already confirmed recycle. If the final commit actually landed,
            # reload shows the clean disabled row; otherwise the durable pending_recycle
            # remains retryable because the runtime repeats the same generation receipt.
            catalog = mcp_services._safe_read_catalog(runtime)
            return build_service_payload(session, runtime, current, catalog)
    _write_lifecycle_audit(
        session,
        actor=actor,
        service_id=service_id,
        action="disable_service",
        result="pending_cleanup",
        cleanup_complete=False,
        reason_code=_recycle_reason_code(recycle_error),
        extra={
            **base,
            "version_before": int(version),
            "version_after": new_version,
            "instance_id": target_ref or None,
        },
    )
    session.commit()
    catalog = mcp_services._safe_read_catalog(runtime)
    return build_service_payload(session, runtime, row, catalog)


def cleanup_service(
    session: Session,
    runtime: McpRuntimePort,
    service_id: str,
    *,
    version: int,
    actor: str,
) -> dict[str, Any]:
    actor = require_actor(actor, operation="清理 MCP 服务实例")
    row = session.get(McpServiceORM, service_id)
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在")
    require_version(row, version, entity=_ENTITY)
    base = _audit_base(row)
    cleanup_state = row.cleanup_state or "none"
    observed_row_version = int(row.version or 1)
    observed_cleanup_state = row.cleanup_state or "none"

    def refuse(reason_code: str, message: str, *, cleanup_complete: bool) -> None:
        _write_lifecycle_audit(
            session,
            actor=actor,
            service_id=service_id,
            action="cleanup_service",
            result="failure",
            cleanup_complete=cleanup_complete,
            reason_code=reason_code,
            extra={
                **base,
                "version_before": observed_row_version,
                "version_after": observed_row_version,
            },
        )
        session.commit()
        raise AppError(
            ErrorCode.CONFLICT,
            message,
            details={
                "entity": "MCP 服务",
                "id": service_id,
                "reason": reason_code,
                "cleanup_complete": bool(cleanup_complete),
                "cleanup_state": observed_cleanup_state,
                "your_version": int(version),
                "latest_version": observed_row_version,
            },
        )

    if (row.desired_state or "disabled") == "enabled":
        refuse(
            "service_enabled", "服务尚未停用，不能执行清理；请先停用服务。", cleanup_complete=False
        )
    if cleanup_state == "pending_delete":
        refuse(
            "service_pending_delete",
            "服务正在等待删除清理，请重试删除操作以确认清理。",
            cleanup_complete=False,
        )
    if cleanup_state == "none":
        catalog = mcp_services._safe_read_catalog(runtime)
        return build_service_payload(session, runtime, row, catalog)
    if _lifecycle_lease_active(row):
        refuse(
            "operation_in_progress",
            "该服务当前有进行中的生命周期操作，请稍后重试清理。",
            cleanup_complete=False,
        )
    target_ref = row.runtime_instance_ref or ""
    observed_version = int(version)
    observed_lifecycle_token = row.lifecycle_token or ""
    generation = row.runtime_generation or row.lifecycle_token
    generation_owned_by_runtime = bool(generation) and not generation.startswith("fence-")
    if not generation:
        generation = "fence-" + py_secrets.token_hex(29)
        _safe_rollback(session)
        try:
            assigned = _cas_assign_fence_generation(
                session,
                service_id=service_id,
                expected_version=observed_version,
                expected_cleanup_state="pending_recycle",
                new_generation=generation,
            )
            if assigned == 1:
                session.commit()
        except BaseException as exc:
            _safe_rollback(session)
            if not isinstance(exc, Exception):
                raise
            assigned = 0
        row = _reload_service(session, service_id)
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在")
        if (row.runtime_generation or "") != generation:
            catalog = mcp_services._safe_read_catalog(runtime)
            payload = build_service_payload(session, runtime, row, catalog)
            if (
                (row.desired_state or "disabled") == "disabled"
                and (row.cleanup_state or "none") == "none"
                and (row.lifecycle_token or "") == ""
                and (row.runtime_generation or "") == ""
                and (row.runtime_instance_ref or "") == ""
            ):
                return payload
            cleanup_state_now = row.cleanup_state or "none"
            latest_version_now = int(row.version or observed_version)
            raise AppError(
                ErrorCode.CONFLICT,
                "清理栅栏未能取得所有权，未覆盖其他操作；请重新加载后重试。",
                details={
                    "entity": "MCP 服务",
                    "id": service_id,
                    "reason": "cleanup_incomplete",
                    "cleanup_complete": False,
                    "cleanup_state": cleanup_state_now,
                    "your_version": int(version),
                    "latest_version": latest_version_now,
                    "service": payload,
                },
            )
        observed_lifecycle_token = row.lifecycle_token or ""
    confirmed, recycle_error = _attempt_recycle(
        runtime,
        service_id,
        ownership_token=generation,
        expected_instance_ref=target_ref,
        allow_unknown_reclaimed=generation_owned_by_runtime,
    )
    if confirmed:
        stamp = now_ms()
        # End any read snapshot before the ownership/version CAS so SQLite WAL
        # evaluates against the latest committed row instead of a stale snapshot.
        _safe_rollback(session)
        try:
            changed = _cas_complete_pending_recycle(
                session,
                service_id=service_id,
                expected_version=observed_version,
                ownership_token=generation,
                expected_lifecycle_token=observed_lifecycle_token,
                actor=actor,
                stamp=stamp,
            )
        except BaseException as exc:
            _safe_rollback(session)
            if not isinstance(exc, Exception):
                raise
            changed = 0
        if changed != 1:
            _safe_rollback(session)
            current = _reload_service(session, service_id)
            if current is None:
                raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在")
            catalog = mcp_services._safe_read_catalog(runtime)
            payload = build_service_payload(session, runtime, current, catalog)
            if (
                (current.desired_state or "disabled") == "disabled"
                and (current.cleanup_state or "none") == "none"
                and (current.lifecycle_token or "") == ""
                and (current.runtime_generation or "") == ""
                and (current.runtime_instance_ref or "") == ""
            ):
                return payload
            cleanup_state_now = current.cleanup_state or "none"
            latest_version_now = int(current.version or observed_version)
            _best_effort_lifecycle_audit(
                session,
                actor=actor,
                service_id=service_id,
                action="cleanup_service",
                result="failure",
                cleanup_complete=False,
                reason_code="cleanup_incomplete",
                extra={
                    **base,
                    "version_before": observed_version,
                    "version_after": latest_version_now,
                    "instance_id": target_ref or None,
                },
            )
            raise AppError(
                ErrorCode.CONFLICT,
                "清理状态或所有权已变更，未覆盖其他操作；请重新加载后重试。",
                details={
                    "entity": "MCP 服务",
                    "id": service_id,
                    "reason": "cleanup_incomplete",
                    "cleanup_complete": False,
                    "cleanup_state": cleanup_state_now,
                    "your_version": int(version),
                    "latest_version": latest_version_now,
                    "service": payload,
                },
            )
        new_version = observed_version + 1
        try:
            current = _reload_service(session, service_id)
            if current is None:
                raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在")
            _add_versioned_snapshot(
                session,
                current,
                from_version=observed_version,
                to_version=new_version,
                actor=actor,
                stamp=stamp,
            )
            _write_lifecycle_audit(
                session,
                actor=actor,
                service_id=service_id,
                action="cleanup_service",
                result="success",
                cleanup_complete=True,
                extra={
                    **base,
                    "version_before": observed_version,
                    "version_after": new_version,
                    "instance_id": target_ref or None,
                },
            )
            session.commit()
            catalog = mcp_services._safe_read_catalog(runtime)
            return build_service_payload(session, runtime, current, catalog)
        except BaseException as exc:
            _safe_rollback(session)
            if not isinstance(exc, Exception):
                raise
            current = _reload_service(session, service_id)
            if current is None:
                raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在") from None
            catalog = mcp_services._safe_read_catalog(runtime)
            payload = build_service_payload(session, runtime, current, catalog)
            if (current.cleanup_state or "none") == "none":
                # The final commit landed before the exception (or another actor
                # completed cleanup). Return the real clean projection, not a
                # contradictory cleanup_incomplete 409 with cleanup_state=none.
                return payload
            cleanup_state_now = current.cleanup_state or "pending_recycle"
            latest_version_now = int(current.version or observed_version)
            raise AppError(
                ErrorCode.CONFLICT,
                "运行时已确认回收，但本地清理收尾未完成；服务保持“已停用，待清理”，请重试清理。",
                details={
                    "entity": "MCP 服务",
                    "id": service_id,
                    "reason": "cleanup_incomplete",
                    "cleanup_complete": False,
                    "cleanup_state": cleanup_state_now,
                    "your_version": int(version),
                    "latest_version": latest_version_now,
                    "service": payload,
                },
            ) from None
    reason_code = _recycle_reason_code(recycle_error)
    _write_lifecycle_audit(
        session,
        actor=actor,
        service_id=service_id,
        action="cleanup_service",
        result="failure",
        cleanup_complete=False,
        reason_code=reason_code,
        extra={
            **base,
            "version_before": int(row.version or 1),
            "version_after": int(row.version or 1),
            "instance_id": target_ref or None,
        },
    )
    session.commit()
    catalog = mcp_services._safe_read_catalog(runtime)
    payload = build_service_payload(session, runtime, row, catalog)
    raise AppError(
        ErrorCode.CONFLICT,
        "运行时尚未确认目标服务实例已清理，服务保持“已停用，待清理”；请稍后重试。",
        details={
            "entity": "MCP 服务",
            "id": service_id,
            "reason": "cleanup_incomplete",
            "cleanup_complete": False,
            "cleanup_state": "pending_recycle",
            "your_version": int(version),
            "latest_version": int(row.version or 1),
            "service": payload,
        },
    )


# ---------------------------------------------------------------- delete


def _tombstoned_slots(session: Session, service_id: str) -> list[str]:
    rows = session.scalars(
        select(McpSecretBindingORM).where(McpSecretBindingORM.service_id == service_id)
    ).all()
    return sorted({row.slot_key for row in rows if row.revoked_at_ms is not None})


def delete_service(
    session: Session,
    runtime: McpRuntimePort,
    service_id: str,
    *,
    version: int,
    actor: str,
) -> dict[str, Any]:
    actor = require_actor(actor, operation="删除 MCP 服务")
    row = session.get(McpServiceORM, service_id)
    if row is None:
        # Idempotent repeat delete: resource already absent, no duplicate audit.
        return {
            "id": service_id,
            "deleted": True,
            "cleanup_complete": True,
            "already_deleted": True,
            "service": None,
        }
    require_version(row, version, entity=_ENTITY)
    base = _audit_base(row)
    cleanup_state = row.cleanup_state or "none"
    observed_version = int(version)
    observed_lifecycle_token = row.lifecycle_token or ""
    observed_runtime_generation = row.runtime_generation or ""
    target_ref = row.runtime_instance_ref or ""
    generation = row.runtime_generation or row.lifecycle_token
    generation_owned_by_runtime = bool(generation) and not generation.startswith("fence-")
    if not generation:
        generation = "fence-" + py_secrets.token_hex(29)
    if (row.desired_state or "disabled") == "enabled":
        _write_lifecycle_audit(
            session,
            actor=actor,
            service_id=service_id,
            action="delete_service",
            result="failure",
            cleanup_complete=False,
            reason_code="must_disable_first",
            extra={
                **base,
                "version_before": int(row.version or 1),
                "version_after": int(row.version or 1),
            },
        )
        session.commit()
        raise AppError(
            ErrorCode.CONFLICT,
            "服务仍为启用状态，不能删除；请先停用并确认清理后再删除。",
            details={
                "entity": "MCP 服务",
                "id": service_id,
                "reason": "must_disable_first",
                "cleanup_complete": False,
                "cleanup_state": cleanup_state,
                "your_version": int(version),
                "latest_version": int(row.version or 1),
            },
        )
    if _lifecycle_lease_active(row):
        _write_lifecycle_audit(
            session,
            actor=actor,
            service_id=service_id,
            action="delete_service",
            result="failure",
            cleanup_complete=False,
            reason_code="operation_in_progress",
            extra={
                **base,
                "version_before": int(row.version or 1),
                "version_after": int(row.version or 1),
            },
        )
        session.commit()
        raise AppError(
            ErrorCode.CONFLICT,
            "该服务当前有进行中的生命周期操作，请稍后重试删除。",
            details={
                "entity": "MCP 服务",
                "id": service_id,
                "reason": "operation_in_progress",
                "cleanup_complete": False,
                "cleanup_state": cleanup_state,
                "your_version": int(version),
                "latest_version": int(row.version or 1),
            },
        )
    if cleanup_state != "pending_delete":
        stamp = now_ms()
        new_version = observed_version + 1
        _safe_rollback(session)
        try:
            transitioned = _cas_begin_pending_delete(
                session,
                service_id=service_id,
                expected_version=observed_version,
                expected_cleanup_state=cleanup_state,
                expected_lifecycle_token=observed_lifecycle_token,
                expected_runtime_generation=observed_runtime_generation,
                new_generation=generation,
                actor=actor,
                stamp=stamp,
            )
        except BaseException as exc:
            _safe_rollback(session)
            if not isinstance(exc, Exception):
                raise
            transitioned = 0
        if transitioned != 1:
            _safe_rollback(session)
            latest = _reload_service(session, service_id)
            if latest is None:
                return {
                    "id": service_id,
                    "deleted": True,
                    "cleanup_complete": True,
                    "already_deleted": True,
                    "service": None,
                }
            cleanup_state_now = latest.cleanup_state or "none"
            latest_version_now = int(latest.version or observed_version)
            _best_effort_lifecycle_audit(
                session,
                actor=actor,
                service_id=service_id,
                action="delete_service",
                result="failure",
                cleanup_complete=False,
                reason_code="delete_state_changed",
                extra={
                    **base,
                    "version_before": observed_version,
                    "version_after": latest_version_now,
                },
            )
            raise AppError(
                ErrorCode.CONFLICT,
                "删除请求的状态或所有权已变更，未覆盖其他操作；请重新加载后重试。",
                details={
                    "entity": "MCP 服务",
                    "id": service_id,
                    "reason": "delete_state_changed",
                    "cleanup_complete": False,
                    "cleanup_state": cleanup_state_now,
                    "your_version": int(version),
                    "latest_version": latest_version_now,
                },
            )
        try:
            current = _reload_service(session, service_id)
            if current is None:
                raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在")
            _add_versioned_snapshot(
                session,
                current,
                from_version=observed_version,
                to_version=new_version,
                actor=actor,
                stamp=stamp,
            )
            # Delete intent revokes the audience lists in this same durable
            # transaction, alongside secret tombstones; purge waits for runtime
            # confirmation but neither allowlist remains asserted meanwhile.
            mcp_audience.clear_audience_lists(session, service_id)
            _revoke_active_bindings(
                session,
                service_id=service_id,
                snapshot_version=new_version,
                actor=actor,
                stamp=stamp,
            )
            # Durable pending-delete with revoked credentials before runtime cleanup.
            session.commit()
        except BaseException as exc:
            _safe_rollback(session)
            if not isinstance(exc, Exception):
                raise
            current = _reload_service(session, service_id)
            committed_transition = bool(
                current is not None
                and (current.cleanup_state or "none") == "pending_delete"
                and int(current.version or 0) == new_version
                and (current.runtime_generation or "") == generation
                and (current.lifecycle_token or "") == ""
            )
            if not committed_transition:
                if current is None:
                    return {
                        "id": service_id,
                        "deleted": True,
                        "cleanup_complete": True,
                        "already_deleted": True,
                        "service": None,
                    }
                cleanup_state_now = current.cleanup_state or "none"
                latest_version_now = int(current.version or observed_version)
                raise AppError(
                    ErrorCode.CONFLICT,
                    "删除请求未能完成待删除状态迁移；请重新加载后重试。",
                    details={
                        "entity": "MCP 服务",
                        "id": service_id,
                        "reason": "delete_state_changed",
                        "cleanup_complete": False,
                        "cleanup_state": cleanup_state_now,
                        "your_version": int(version),
                        "latest_version": latest_version_now,
                    },
                ) from None
        confirmed, recycle_error = _attempt_recycle(
            runtime,
            service_id,
            ownership_token=generation,
            expected_instance_ref=target_ref,
            allow_unknown_reclaimed=generation_owned_by_runtime,
        )
        revoked_slots = _tombstoned_slots(session, service_id)
        if confirmed:
            try:
                _write_lifecycle_audit(
                    session,
                    actor=actor,
                    service_id=service_id,
                    action="delete_service",
                    result="success",
                    cleanup_complete=True,
                    extra={
                        **base,
                        "version_before": int(version),
                        "version_after": new_version,
                        "revoked_slots": revoked_slots,
                        "instance_id": target_ref or None,
                    },
                )
                _purge_service(session, service_id)
                session.commit()
                return {
                    "id": service_id,
                    "deleted": True,
                    "cleanup_complete": True,
                    "already_deleted": False,
                    "service": None,
                }
            except BaseException as exc:
                _safe_rollback(session)
                if not isinstance(exc, Exception):
                    raise
                current = _reload_service(session, service_id)
                if current is None:
                    return {
                        "id": service_id,
                        "deleted": True,
                        "cleanup_complete": True,
                        "already_deleted": False,
                        "service": None,
                    }
                catalog = mcp_services._safe_read_catalog(runtime)
                payload = build_service_payload(session, runtime, current, catalog)
                return {
                    "id": service_id,
                    "deleted": False,
                    "cleanup_complete": False,
                    "already_deleted": False,
                    "service": payload,
                }
        _write_lifecycle_audit(
            session,
            actor=actor,
            service_id=service_id,
            action="delete_service",
            result="pending_cleanup",
            cleanup_complete=False,
            reason_code=_recycle_reason_code(recycle_error),
            extra={
                **base,
                "version_before": int(version),
                "version_after": new_version,
                "revoked_slots": revoked_slots,
                "instance_id": target_ref or None,
            },
        )
        session.commit()
        current = session.get(McpServiceORM, service_id)
        assert current is not None
        catalog = mcp_services._safe_read_catalog(runtime)
        payload = build_service_payload(session, runtime, current, catalog)
        return {
            "id": service_id,
            "deleted": False,
            "cleanup_complete": False,
            "already_deleted": False,
            "service": payload,
        }
    # Retry pending delete. Legacy pending rows from before audience revocation
    # are converged before any further cleanup attempt.
    if mcp_audience.current_audience_lists(session, service_id) != ([], []):
        mcp_audience.clear_audience_lists(session, service_id)
        session.commit()
    if not row.runtime_generation:
        _safe_rollback(session)
        try:
            assigned = _cas_assign_fence_generation(
                session,
                service_id=service_id,
                expected_version=observed_version,
                expected_cleanup_state="pending_delete",
                new_generation=generation,
            )
            if assigned == 1:
                session.commit()
        except BaseException as exc:
            _safe_rollback(session)
            if not isinstance(exc, Exception):
                raise
            assigned = 0
        row = _reload_service(session, service_id)
        if row is None:
            return {
                "id": service_id,
                "deleted": True,
                "cleanup_complete": True,
                "already_deleted": True,
                "service": None,
            }
        if (row.runtime_generation or "") != generation:
            cleanup_state_now = row.cleanup_state or "none"
            latest_version_now = int(row.version or observed_version)
            raise AppError(
                ErrorCode.CONFLICT,
                "删除清理栅栏未能取得所有权，未覆盖其他操作；请重新加载后重试。",
                details={
                    "entity": "MCP 服务",
                    "id": service_id,
                    "reason": "delete_state_changed",
                    "cleanup_complete": False,
                    "cleanup_state": cleanup_state_now,
                    "your_version": int(version),
                    "latest_version": latest_version_now,
                },
            )
    confirmed, recycle_error = _attempt_recycle(
        runtime,
        service_id,
        ownership_token=generation,
        expected_instance_ref=target_ref,
        allow_unknown_reclaimed=not generation.startswith("fence-"),
    )
    revoked_slots = _tombstoned_slots(session, service_id)
    if confirmed:
        try:
            _write_lifecycle_audit(
                session,
                actor=actor,
                service_id=service_id,
                action="delete_service",
                result="success",
                cleanup_complete=True,
                extra={
                    **base,
                    "version_before": int(row.version or 1),
                    "version_after": int(row.version or 1),
                    "revoked_slots": revoked_slots,
                    "instance_id": target_ref or None,
                },
            )
            _purge_service(session, service_id)
            session.commit()
            return {
                "id": service_id,
                "deleted": True,
                "cleanup_complete": True,
                "already_deleted": False,
                "service": None,
            }
        except BaseException as exc:
            _safe_rollback(session)
            if not isinstance(exc, Exception):
                raise
            current = _reload_service(session, service_id)
            if current is None:
                return {
                    "id": service_id,
                    "deleted": True,
                    "cleanup_complete": True,
                    "already_deleted": False,
                    "service": None,
                }
            catalog = mcp_services._safe_read_catalog(runtime)
            payload = build_service_payload(session, runtime, current, catalog)
            return {
                "id": service_id,
                "deleted": False,
                "cleanup_complete": False,
                "already_deleted": False,
                "service": payload,
            }
    _write_lifecycle_audit(
        session,
        actor=actor,
        service_id=service_id,
        action="delete_service",
        result="pending_cleanup",
        cleanup_complete=False,
        reason_code=_recycle_reason_code(recycle_error),
        extra={
            **base,
            "version_before": int(row.version or 1),
            "version_after": int(row.version or 1),
            "revoked_slots": revoked_slots,
            "instance_id": target_ref or None,
        },
    )
    session.commit()
    current = session.get(McpServiceORM, service_id)
    assert current is not None
    catalog = mcp_services._safe_read_catalog(runtime)
    payload = build_service_payload(session, runtime, current, catalog)
    return {
        "id": service_id,
        "deleted": False,
        "cleanup_complete": False,
        "already_deleted": False,
        "service": payload,
    }
