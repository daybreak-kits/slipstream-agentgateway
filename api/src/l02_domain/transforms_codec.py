"""Structured rewrite-rule storage codec (transforms-compiler.md v2 §5, ADR-009).

Parses/validates the JSON storage form into IR types. AG nouns stay out: this
module speaks the contract vocabulary (segments, ops, conditions); CEL emission
happens in l03_adapters. Invariants enforced here: protected headers rejected
loudly, unconditional fallback rows must come last per segment, the verb
vocabulary is the unified ADR-009 set for all four segments, and (票 211,
ADR-067) the segment-level either/or: a body segment is either structured rows
or the raw passthrough expression, never both. The response-body raw key is
rejected at save time with two wordings - the permanent one for the upstream
drawer, a temporary one for the global block until 票 217 opens it.
"""

from __future__ import annotations

import json
import re
from collections.abc import Sequence
from dataclasses import asdict

from l01_core.errors import AppError, ErrorCode
from l02_domain.ir import (
    CONDITION_MODES,
    PROTECTED_HEADERS,
    UNIFIED_OPS,
    BodyRule,
    HeaderRule,
    ParamExpression,
    RewriteCondition,
    TransformsSpec,
)

#: Shared with the compiler: an index write has no faithful AG CEL form.
BODY_INDEX_UNSUPPORTED = (
    "body 规则的路径不支持数组下标（{path}）：网关侧 CEL 只能按内容匹配改写列表元素，"
    "不能按下标写入；请把下标放进条件字段做判断（如 messages.0.role），"
    "动作落在顶层字段或对象字段"
)

SEGMENTS = ("request_headers", "request_body", "response_headers", "response_body")
#: Non-segment storage key: per-model CEL overrides (llm.models[].transformation).
PARAM_KEY = "request_params"
#: Non-segment storage keys for the segment-level raw passthrough (票 211,
#: ADR-067): the whole-body transformation expression written directly in the
#: gateway's language. Top-level independent keys, same convention as the param
#: expressions: omitted when empty so legacy documents stay byte-identical.
REQUEST_BODY_RAW_KEY = "request_body_raw"
RESPONSE_BODY_RAW_KEY = "response_body_raw"
RAW_KEYS = (REQUEST_BODY_RAW_KEY, RESPONSE_BODY_RAW_KEY)
#: Where the rules are being parsed: the upstream drawer (model-level) or the
#: global rewrite rules block (llm.policies.transformations). The response-body
#: raw key is rejected at both levels in 票 211 with two different wordings; the
#: permanent one stays, the temporary one is deleted when 票 217 opens the global
#: response-body passthrough.
LEVEL_UPSTREAM = "upstream"
LEVEL_GLOBAL = "global"
#: agentgateway treats transformation keys as literal top-level payload fields;
#: dotted or bracketed names silently create a new key instead of nesting.
_PARAM_FIELD_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
#: 票 214（ADR-068）：请求体改写与模型级注入共用模型级唯一的请求体挂载键
#: （requestTransformation.body），保存期互斥。与票 211 的「该段只能二选一」是
#: 同一校验层的两条不同规则：作用域不同（那条管同一段的结构化行 vs 直通文本，
#: 这条管请求体改写 vs 模型级注入）、文案不同（「该段只能二选一」 vs
#: 「请先移除其一」），共用 parse_transforms 这一个校验入口，不合并成一条。
INJECTION_BODY_CONFLICT_MESSAGE = (
    "请求体改写与提示词注入共用同一个请求体挂载键，只能保留其一："
    "请先移除其一（冲突位置：{location}）"
)
#: 互斥判定里「本级」的位置名（上游入口传具体上游名，全局入口用这条）。
UPSTREAM_BODY_LOCATION = "上游详情 › 改写规则"
GLOBAL_BODY_LOCATION = "网关策略 › 流量策略 › 全局改写规则"


def _is_protected(name: str) -> bool:
    return name.strip().lower() in PROTECTED_HEADERS


def _is_index(part: str) -> bool:
    return part.isdigit()


def _row_error(segment: str, number: int, exc: AppError) -> AppError:
    """Every row error names its segment and 1-based row so the UI can point at it."""
    return AppError(exc.code, f"{segment} 第 {number} 行：{exc.message}", details=exc.details)


def _parse_conditions(raw: list[dict]) -> tuple[RewriteCondition, ...]:
    conditions = []
    for item in raw:
        mode = str(item.get("mode", ""))
        if mode not in CONDITION_MODES:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"条件判断方式不支持：{mode}（可选 {list(CONDITION_MODES)}）",
                details={"mode": mode, "known": list(CONDITION_MODES)},
            )
        field = str(item.get("field", ""))
        if not field:
            raise AppError(
                ErrorCode.VALIDATION_ERROR, "condition 字段不能为空：条件路由需要写明条件表达式"
            )
        conditions.append(
            RewriteCondition(field=field, mode=mode, value=str(item.get("value", "")))
        )
    return tuple(conditions)


def _check_fallback_last(rules: tuple, segment: str) -> None:
    """Once an unconditional row appears, later conditional rows are an error (v2 §4.2)."""
    seen_fallback = False
    for number, rule in enumerate(rules, start=1):
        if rule.conditions:
            if seen_fallback:
                raise AppError(
                    ErrorCode.VALIDATION_ERROR,
                    f"{segment} 第 {number} 行的条件规则排在无条件兜底行之后；兜底规则必须放在最后",
                    details={"segment": segment},
                )
        else:
            seen_fallback = True


def _validate_op(op: str, segment: str) -> None:
    if op not in UNIFIED_OPS:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{segment} 不支持操作 {op}（可选 {list(UNIFIED_OPS)}）",
            details={"op": op, "known": list(UNIFIED_OPS)},
        )


def parse_header_rules(segment: str, raw: list[dict]) -> tuple[HeaderRule, ...]:
    """Header rows use the same verbs as body rows (ADR-009); names are protected-checked."""
    rules: list[HeaderRule] = []
    for number, item in enumerate(raw, start=1):
        try:
            op = str(item.get("op") or "")
            _validate_op(op, segment)
            name = str(item.get("name") or "")
            if not name:
                raise AppError(ErrorCode.VALIDATION_ERROR, f"{segment} 的规则缺少响应头名称")
            targets = [name, str(item.get("target_name") or "")]
            if _is_protected(name) or any(_is_protected(t) for t in targets if t):
                raise AppError(
                    ErrorCode.VALIDATION_ERROR,
                    f"不能改写受保护的响应头 {name}",
                    details={"header": name, "protected": list(PROTECTED_HEADERS)},
                )
            if op == "copy" and not str(item.get("source_name") or ""):
                raise AppError(
                    ErrorCode.VALIDATION_ERROR,
                    "copy 操作缺少 source_name：复制响应头时需要写明源字段名",
                )
            rules.append(
                HeaderRule(
                    op=op,
                    name=name,
                    value=str(item.get("value") or ""),
                    source_name=str(item.get("source_name") or ""),
                    target_name=str(item.get("target_name") or ""),
                    regex=str(item.get("regex") or ""),
                    replacement=str(item.get("replacement") or ""),
                    conditions=_parse_conditions(item.get("conditions") or []),
                )
            )
        except AppError as exc:
            raise _row_error(segment, number, exc) from None
    result = tuple(rules)
    _check_fallback_last(result, segment)
    return result


def parse_body_rules(segment: str, raw: list[dict]) -> tuple[BodyRule, ...]:
    rules: list[BodyRule] = []
    for number, item in enumerate(raw, start=1):
        try:
            op = str(item.get("op") or "")
            _validate_op(op, segment)
            rule = BodyRule(
                op=op,
                path=str(item.get("path") or ""),
                value=str(item.get("value") or ""),
                source_path=str(item.get("source_path") or ""),
                target_path=str(item.get("target_path") or ""),
                regex=str(item.get("regex") or ""),
                replacement=str(item.get("replacement") or ""),
                conditions=_parse_conditions(item.get("conditions") or []),
            )
            needs_path = op not in ("to_upper", "to_lower")
            if needs_path and not rule.path and not (op == "copy" and rule.target_path):
                raise AppError(
                    ErrorCode.VALIDATION_ERROR,
                    f"body 操作 {op} 缺少 path：要修改的响应字段路径不能为空",
                )
            for written in (rule.path, rule.source_path, rule.target_path):
                if any(_is_index(part) for part in written.split(".")):
                    raise AppError(
                        ErrorCode.VALIDATION_ERROR,
                        BODY_INDEX_UNSUPPORTED.format(path=written),
                        details={"path": written, "segment": segment},
                    )
            # W2 (user decision): body rules may rewrite ANY path, including
            # model/stream. Rewriting body.model changes routing and toggling stream
            # can break SSE framing, but that risk belongs to the administrator, so
            # the codec no longer rejects it - only the path-shape checks above run.
            rules.append(rule)
        except AppError as exc:
            raise _row_error(segment, number, exc) from None
    result = tuple(rules)
    _check_fallback_last(result, segment)
    return result


def _parse_param_expressions(raw: object) -> tuple[ParamExpression, ...]:
    """Per-model CEL rows: identifier-shaped top-level field + non-empty expression."""
    if raw is None:
        return ()
    if not isinstance(raw, list):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{PARAM_KEY} 必须是数组：每行写 {{field, expression}}",
        )
    rows: list[ParamExpression] = []
    seen: set[str] = set()
    for number, item in enumerate(raw, start=1):
        label = f"参数表达式 第 {number} 行："
        if not isinstance(item, dict):
            raise AppError(ErrorCode.VALIDATION_ERROR, label + "必须是对象 {field, expression}")
        unknown = [key for key in item if key not in ("field", "expression")]
        if unknown:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                label + f"未知字段 {unknown}（只接受 field 与 expression）",
            )
        field = str(item.get("field") or "").strip()
        expression = str(item.get("expression") or "").strip()
        if not field:
            raise AppError(ErrorCode.VALIDATION_ERROR, label + "缺少字段名 field")
        if not _PARAM_FIELD_RE.match(field):
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                label + f"字段名 {field!r} 不是顶层字段：网关把键当字面量，"
                "点号与方括号不会形成嵌套；请填 temperature、max_tokens、model 这类顶层字段",
            )
        if field in seen:
            raise AppError(
                ErrorCode.VALIDATION_ERROR, label + f"字段 {field} 重复：同一字段只能有一条表达式"
            )
        if not expression:
            raise AppError(ErrorCode.VALIDATION_ERROR, label + "缺少 CEL 表达式 expression")
        seen.add(field)
        rows.append(ParamExpression(field=field, expression=expression))
    return tuple(rows)


def _parse_raw_expression(key: str, payload: dict) -> str:
    """One raw passthrough key: a whole-segment expression string, blank = unset.

    The platform does no expression parsing (there is no CEL parser here on
    purpose): syntax is gated by the gateway precheck, semantics by the runtime.
    """
    raw = payload.get(key)
    if raw is None:
        return ""
    if not isinstance(raw, str):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"{key} 必须是字符串：整段变换表达式原文（不是结构化行数组）",
            details={"key": key},
        )
    return raw.strip()


def _reject_response_body_raw(level: str) -> None:
    """票 211：响应体直通两层都拒，两句文案分开（ADR-067 口径修订）。"""
    if level == LEVEL_GLOBAL:
        # 票 211 的临时拒绝：票 217 接上全局级时把这一段整段删掉。
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "响应体直通暂不接受保存，界面开关未接入",
            details={"key": RESPONSE_BODY_RAW_KEY},
        )
    raise AppError(
        ErrorCode.VALIDATION_ERROR,
        "响应体改写只在网关策略 › 流量策略 › 全局改写规则里生效",
        details={"key": RESPONSE_BODY_RAW_KEY},
    )


def request_body_rewrite_in(payload: object) -> bool:
    """本级有没有请求体改写（结构化行或直通文本）——票 214 互斥的第一步判定。

    输入是存储形状（transforms_json 解出的 dict）；接受任意输入，非 dict 与
    空白直通都算「没有」，让扫描调用方不用先做形状防御。
    """
    if not isinstance(payload, dict):
        return False
    raw = payload.get(REQUEST_BODY_RAW_KEY)
    if isinstance(raw, str) and raw.strip():
        return True
    return bool(payload.get("request_body"))


def injection_conflict_message(locations: Sequence[str]) -> str:
    """两个保存入口共用的互斥文案：逐一点名冲突位置，只含这一条规则文案。"""
    return INJECTION_BODY_CONFLICT_MESSAGE.format(location="；".join(locations))


def injection_body_conflict_error(locations: Sequence[str]) -> AppError:
    """票 214 互斥的保存期拒绝（上游入口 raise；策略入口用 message 组装校验结果）。

    details.errors 与其它校验错误同形，前端保存反馈与段卡会逐行展示。
    """
    message = injection_conflict_message(locations)
    return AppError(
        ErrorCode.VALIDATION_ERROR,
        message,
        details={"errors": [message], "locations": list(locations), "segment": "request_body"},
    )


def parse_transforms(
    payload: dict,
    *,
    level: str = LEVEL_UPSTREAM,
    injection_on: bool = False,
    location: str = "",
) -> TransformsSpec:
    """Validate the v2 storage form; raises AppError with readable reasons.

    ``level`` selects the saving surface: the upstream drawer (model-level,
    default) or the global rewrite rules block. The segment-level either/or
    (structured rows vs raw passthrough text) is enforced here for both.
    票 214：``injection_on`` 开启时，本级带请求体改写（行或直通）即拒绝——
    先看本级有没有请求体改写、再看模型级有没有开注入；``location`` 让错误
    指明冲突位置（上游入口传上游名，全局入口不传用默认位置名）。
    """
    unknown = [key for key in payload if key not in SEGMENTS + (PARAM_KEY,) + RAW_KEYS]
    if unknown:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"未知的规则段 {unknown}（可选 {list(SEGMENTS)}）",
            details={"unknown": unknown, "known": list(SEGMENTS)},
        )
    request_body_raw = _parse_raw_expression(REQUEST_BODY_RAW_KEY, payload)
    response_body_raw = _parse_raw_expression(RESPONSE_BODY_RAW_KEY, payload)
    if response_body_raw:
        _reject_response_body_raw(level)
    request_body = parse_body_rules("request_body", payload.get("request_body", []))
    response_body = parse_body_rules("response_body", payload.get("response_body", []))
    if injection_on and (request_body or request_body_raw):
        default_location = GLOBAL_BODY_LOCATION if level == LEVEL_GLOBAL else UPSTREAM_BODY_LOCATION
        raise injection_body_conflict_error([location or default_location])
    if request_body_raw and request_body:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "request_body 该段只能二选一：结构化规则行与原始改写直通文本同时非空；"
            "请清空其一（直通文本是整段请求体表达式，不能与结构化行叠加）",
            details={"segment": "request_body"},
        )
    if response_body_raw and response_body:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "response_body 该段只能二选一：结构化规则行与原始改写直通文本同时非空；"
            "请清空其一（直通文本是整段响应体表达式，不能与结构化行叠加）",
            details={"segment": "response_body"},
        )
    spec = TransformsSpec(
        request_headers=parse_header_rules("request_headers", payload.get("request_headers", [])),
        response_headers=parse_header_rules(
            "response_headers", payload.get("response_headers", [])
        ),
        request_body=request_body,
        response_body=response_body,
        request_params=_parse_param_expressions(payload.get(PARAM_KEY)),
        request_body_raw=request_body_raw,
        response_body_raw=response_body_raw,
    )
    empty = not any(
        (
            spec.request_headers,
            spec.request_body,
            spec.response_headers,
            spec.response_body,
            spec.request_params,
            spec.request_body_raw,
            spec.response_body_raw,
        )
    )
    return TransformsSpec() if empty else spec


def transforms_from_json(raw: str | None) -> TransformsSpec | None:
    """Storage column -> spec; empty/None means no transforms configured."""
    if not raw or raw.strip() in ("", "{}"):
        return None
    try:
        return parse_transforms(json.loads(raw))
    except json.JSONDecodeError:
        raise AppError(
            ErrorCode.SCHEMA_MISMATCH, "transforms_json 不是合法 JSON：请检查转写配置的引号与括号"
        ) from None


def header_rule_to_dict(rule: HeaderRule) -> dict:
    out: dict = {
        "op": rule.op,
        "name": rule.name,
        "conditions": [asdict(c) for c in rule.conditions],
    }
    for field in ("value", "source_name", "target_name", "regex", "replacement"):
        if getattr(rule, field):
            out[field] = getattr(rule, field)
    return out


def body_rule_to_dict(rule: BodyRule) -> dict:
    out: dict = {"op": rule.op, "conditions": [asdict(c) for c in rule.conditions]}
    for field in ("path", "value", "source_path", "target_path", "regex", "replacement"):
        if getattr(rule, field):
            out[field] = getattr(rule, field)
    return out


def transforms_to_json(spec: TransformsSpec | None) -> str:
    """Spec -> §5 storage JSON (stable key order for byte-identical round-trips)."""
    if spec is None:
        return ""
    payload: dict = {
        "request_headers": [header_rule_to_dict(r) for r in spec.request_headers],
        "request_body": [body_rule_to_dict(r) for r in spec.request_body],
        "response_headers": [header_rule_to_dict(r) for r in spec.response_headers],
        "response_body": [body_rule_to_dict(r) for r in spec.response_body],
    }
    # Omitted when empty so documents written before this key existed stay
    # byte-identical after a read-modify-write cycle.
    if spec.request_params:
        payload[PARAM_KEY] = [
            {"field": row.field, "expression": row.expression} for row in spec.request_params
        ]
    # Same convention for the raw passthrough keys: omitted when empty.
    if spec.request_body_raw:
        payload[REQUEST_BODY_RAW_KEY] = spec.request_body_raw
    if spec.response_body_raw:
        payload[RESPONSE_BODY_RAW_KEY] = spec.response_body_raw
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
