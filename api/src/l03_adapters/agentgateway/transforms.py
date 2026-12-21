"""Compile structured rewrite rules into agentgateway transformations (v2, ADR-009).

docs/contracts/transforms-compiler.md v2: header and body share one verb set
(create/update/delete/copy/prepend/append/regex_replace/to_upper/to_lower).
Header compilation: create->add, update->set, delete->remove; string verbs
operate on request.headers["K"] and write back with set. Body compilation
chains toJson(json(...).with(b, ...)) left-to-right. Conditional rows keep row
order in transformations.conditional[]; unconditional fallback stays last.

E9 confirmed the CEL string surface (regexReplaceAll/upperAscii/lowerAscii all
exist), so regex_replace now emits a real regex call instead of literal
replace(). Per-provider mount point of transformations is still pending
verification.
"""

from __future__ import annotations

import json

from l02_domain.ir import BodyRule, HeaderRule, RewriteCondition, TransformsSpec
from l02_domain.transforms_codec import BODY_INDEX_UNSUPPORTED

STREAM_NOTE = "response_body rows apply to non-streaming requests only (contract 4.4)"

#: Param expressions run inside the gateway per request; previews cannot replay them.
PARAM_RUNTIME_NOTE = (
    "参数表达式（llm.models[].transformation）由网关按请求求值，预览与样例回放不模拟；"
    "表达式求值出错时该字段会被网关静默丢弃；"
    '读可选 header 先判存在（"x-name" in request.headers）'
)
#: One wording for the request/response vs conditional conflict (web card + adapter).
GLOBAL_ENTRY_PATH = "网关策略 › 流量策略 › 全局改写规则"
GLOBAL_MIX_MESSAGE = (
    "AG 1.8 的 llm.policies.transformations 是 untagged enum，条件行与无条件行只能二选一："
    "请把无条件行改到模型级改写动作（上游渠道 › 改写规则），这里只保留条件行"
)
#: 票 211 (ADR-067): the raw passthrough text rides the SAME body mount key the
#: structured rows compile into, one per phase - which is exactly why a segment
#: cannot hold both at once (the codec rejects the either/or violation; this
#: ValueError is the render-layer backstop for directly-built IRs).
RAW_SEGMENT_CONFLICT_MESSAGE = (
    "该段只能二选一：结构化规则行与原始改写直通文本不能同段并存"
    "（每个相位只有一个请求体挂载键，两者并存无法渲染）"
)
#: Preview/sample-replay semantics for the raw passthrough (票 211): the text is
#: NOT evaluated by the preview or the sample replay (they only walk structured
#: rows), but it does appear verbatim in the rendered product shown by preview.
RAW_PASSTHROUGH_PREVIEW_NOTE = (
    "原始改写直通段在预览与样例回放中不求值（这两处只走结构化路径），"
    "但这段文本会原样出现在下发产物里；语法把关只有网关预检，"
    "预检通过不等于运行时不报错"
)


def _cel_string(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


def _cel_value(raw: str) -> str:
    """Storage values are strings; emit numbers/bools bare, everything else quoted."""
    lowered = raw.lower()
    if lowered in ("true", "false"):
        return lowered
    if lowered == "null":
        return "null"
    try:
        float(raw)
        return raw
    except ValueError:
        return _cel_string(raw)


def _ref_parts(path: str) -> list[str]:
    return [part for part in path.split(".") if part]


def _is_index(part: str) -> bool:
    return part.isdigit()


def _cel_ref(part: str) -> str:
    """Pure-digit segments are list indexes (messages.0.role -> ["messages"][0])."""
    return "[" + (part if _is_index(part) else _cel_string(part)) + "]"


def _body_ref(path: str, root: str = "b") -> str:
    return root + "".join(_cel_ref(part) for part in _ref_parts(path))


def _guard_body_path(path: str) -> None:
    """Refuse to compile list-index writes: AG's CEL has no index assignment.

    Live probe (ticket 124, AG 1.8.0): merging into a list fails at runtime with
    "Cannot use value as list index: String(...)" / "Unexpected type: got 'list',
    want 'map'", and --validate-only accepts both. Only a content-matched
    list.map(m, ...) rewrite compiles, and it cannot target one position, so an
    index write has no faithful equivalent; fail loudly instead of 503 later.
    """
    if any(_is_index(part) for part in _ref_parts(path)):
        raise ValueError(BODY_INDEX_UNSUPPORTED.format(path=path))


def _merge_expr(path: str, value_cel: str) -> str:
    """Nested merge for a.b.c -> b.merge({"a": b["a"].merge({"b": v})}).

    A path with a list index never reaches this function: _guard_body_path
    rejects it because CEL has no index assignment. CEL's map.merge takes a MAP
    argument (cel-functions.md), not a key/value pair, so the argument must be a
    map literal.
    """
    parts = _ref_parts(path)
    if not parts:
        return value_cel
    expr = value_cel
    for index in range(len(parts) - 1, 0, -1):
        holder = _body_ref(".".join(parts[:index]))
        expr = holder + ".merge({" + _cel_string(parts[index]) + ": " + expr + "})"
    return "b.merge({" + _cel_string(parts[0]) + ": " + expr + "})"


def _filter_expr(path: str) -> str:
    """Nested key filter for a.b -> b.merge({"a": b["a"].filterKeys(k, k != "b")})."""
    parts = _ref_parts(path)
    if not parts:
        return "b"
    if len(parts) == 1:
        return "b.filterKeys(k, k != " + _cel_string(parts[0]) + ")"
    expr = _body_ref(".".join(parts[:-1])) + ".filterKeys(k, k != " + _cel_string(parts[-1]) + ")"
    for index in range(len(parts) - 2, 0, -1):
        holder = _body_ref(".".join(parts[:index]))
        expr = holder + ".merge({" + _cel_string(parts[index]) + ": " + expr + "})"
    return "b.merge({" + _cel_string(parts[0]) + ": " + expr + "})"


def _apply_body_rule(expr: str, rule: BodyRule) -> str:
    """One body row consumes the previous expression and returns the new one."""
    for candidate in (rule.path, rule.source_path, rule.target_path):
        if candidate:
            _guard_body_path(candidate)
    head = "toJson(json(" + expr + ").with(b, "
    if rule.op == "create":
        # write only when the field is missing: cel(...) ternary on the existing value
        ref = _body_ref(rule.path)
        guard = ref + " == null ? " + _cel_value(rule.value) + " : " + ref
        return head + _merge_expr(rule.path, guard) + "))"
    if rule.op == "update":
        ref = _body_ref(rule.path)
        guard = ref + " != null ? " + _cel_value(rule.value) + " : " + ref
        return head + _merge_expr(rule.path, guard) + "))"
    if rule.op == "overwrite":
        return head + _merge_expr(rule.path, _cel_value(rule.value)) + "))"
    if rule.op == "delete":
        return head + _filter_expr(rule.path) + "))"
    if rule.op == "copy":
        return head + _merge_expr(rule.target_path, _body_ref(rule.source_path)) + "))"
    if rule.op == "prepend":
        inner = _cel_string(rule.value) + " + " + _body_ref(rule.path)
        return head + _merge_expr(rule.path, inner) + "))"
    if rule.op == "append":
        inner = _body_ref(rule.path) + " + " + _cel_string(rule.value)
        return head + _merge_expr(rule.path, inner) + "))"
    if rule.op == "regex_replace":
        # CEL string extension: regexReplaceAll(string, regex, replacement).
        inner = (
            "regexReplaceAll("
            + _body_ref(rule.path)
            + ", "
            + _cel_string(rule.regex)
            + ", "
            + _cel_string(rule.replacement)
            + ")"
        )
        return head + _merge_expr(rule.path, inner) + "))"
    if rule.op == "to_upper":
        return head + _merge_expr(rule.path, _body_ref(rule.path) + ".upperAscii()") + "))"
    if rule.op == "to_lower":
        return head + _merge_expr(rule.path, _body_ref(rule.path) + ".lowerAscii()") + "))"
    raise ValueError("unhandled body op: " + rule.op)


def _body_expression(rules: tuple[BodyRule, ...], phase: str) -> str:
    """Compose body rows left-to-right; each row consumes the previous expression."""
    root = "request" if phase == "request" else "response"
    expr = root + ".body"
    for rule in rules:
        expr = _apply_body_rule(expr, rule)
    return expr


def _header_rule_ops(rule: HeaderRule, root: str) -> dict:
    """One header row -> AG add/set/remove maps (v2 §3) or a set-back string op."""
    set_map: dict = {}
    add_map: dict = {}
    remove_list: list[str] = []
    ref = root + ".headers[" + _cel_string(rule.name) + "]"
    if rule.op == "create":
        add_map[rule.name] = _cel_string(rule.value)
    elif rule.op == "update":
        set_map[rule.name] = _cel_string(rule.value)
    elif rule.op == "overwrite":
        # AG add creates a missing header; set replaces an existing one. Emitting
        # both for the same key gives the requested upsert semantics.
        add_map[rule.name] = _cel_string(rule.value)
        set_map[rule.name] = _cel_string(rule.value)
    elif rule.op == "delete":
        remove_list.append(rule.name)
    elif rule.op == "copy":
        target = rule.target_name or rule.name
        add_map[target] = root + ".headers[" + _cel_string(rule.source_name) + "]"
    elif rule.op == "prepend":
        set_map[rule.name] = _cel_string(rule.value) + " + " + ref
    elif rule.op == "append":
        set_map[rule.name] = ref + " + " + _cel_string(rule.value)
    elif rule.op == "regex_replace":
        # Real regex replacement in CEL; a literal .replace() would only match
        # the exact pattern text, not the pattern as a regex.
        set_map[rule.name] = (
            "regexReplaceAll("
            + ref
            + ", "
            + _cel_string(rule.regex)
            + ", "
            + _cel_string(rule.replacement)
            + ")"
        )
    elif rule.op == "to_upper":
        set_map[rule.name] = ref + ".upperAscii()"
    elif rule.op == "to_lower":
        set_map[rule.name] = ref + ".lowerAscii()"
    else:
        raise ValueError("unhandled header op: " + rule.op)
    return {"set": set_map, "add": add_map, "remove": remove_list}


def _merge_header_ops(ops_list: list[dict]) -> dict:
    """Fold per-row op dicts into one add/set/remove triple preserving row order."""
    merged: dict = {}
    set_map: dict = {}
    add_map: dict = {}
    remove_list: list[str] = []
    for ops in ops_list:
        for key, value in ops["set"].items():
            set_map[key] = value
        for key, value in ops["add"].items():
            add_map[key] = value
        remove_list.extend(ops["remove"])
    if set_map:
        merged["set"] = set_map
    if add_map:
        merged["add"] = add_map
    if remove_list:
        merged["remove"] = remove_list
    return merged


def _condition_predicate(condition: RewriteCondition, segment: str) -> str:
    if segment.endswith("headers"):
        root = "request.headers" if segment.startswith("request") else "response.headers"
        left = root + "[" + _cel_string(condition.field) + "]"
    else:
        root = "request" if segment.startswith("request") else "response"
        if condition.field.startswith(root + "."):
            # Absolute CEL variable (e.g. response.code for the E9 error-body
            # guard), not a path into the JSON body.
            left = condition.field
        else:
            left = "json(" + root + ".body)"
            for part in _ref_parts(condition.field):
                left += _cel_ref(part)
    if condition.mode == "full":
        return left + " == " + _cel_string(condition.value)
    if condition.mode == "regex":
        return left + ".matches(" + _cel_string(condition.value) + ")"
    operator = {"gt": ">", "gte": ">=", "lt": "<", "lte": "<="}[condition.mode]
    return "int(" + left + ") " + operator + " int(" + _cel_value(condition.value) + ")"


def _segment_rules(spec: TransformsSpec, segment: str) -> tuple:
    return {
        "request_headers": spec.request_headers,
        "response_headers": spec.response_headers,
        "request_body": spec.request_body,
        "response_body": spec.response_body,
    }[segment]


def compile_transforms(spec: TransformsSpec) -> dict:
    """Structured rules -> transformations dict; deterministic row-order emission.

    票 211 (ADR-067): the raw passthrough expression for a body segment passes
    through VERBATIM onto the phase's single body mount key
    (requestTransformation.body / policies.transformations.request.body). A
    segment holding both structured rows and raw text is a render-layer error
    even though the codec already rejects it at save time.
    """
    out: dict = {}
    for phase in ("request", "response"):
        bucket: dict = {}
        header_rules = _segment_rules(spec, phase + "_headers")
        body_rules = _segment_rules(spec, phase + "_body")
        raw_body = getattr(spec, phase + "_body_raw")
        if raw_body and body_rules:
            raise ValueError(RAW_SEGMENT_CONFLICT_MESSAGE)
        unconditional_headers = tuple(r for r in header_rules if not r.conditions)
        unconditional_body = tuple(r for r in body_rules if not r.conditions)
        if unconditional_headers:
            bucket.update(
                _merge_header_ops([_header_rule_ops(rule, phase) for rule in unconditional_headers])
            )
        if raw_body:
            bucket["body"] = raw_body
        elif unconditional_body:
            bucket["body"] = _body_expression(unconditional_body, phase)
        if bucket:
            out[phase] = bucket
    conditional: list[dict] = []
    for segment in ("request_headers", "request_body", "response_headers", "response_body"):
        for rule in _segment_rules(spec, segment):
            if not rule.conditions:
                continue
            predicate = " && ".join(_condition_predicate(c, segment) for c in rule.conditions)
            phase = "request" if segment.startswith("request") else "response"
            if segment.endswith("headers"):
                entry_ops: dict = _merge_header_ops([_header_rule_ops(rule, phase)])
            else:
                entry_ops = {"body": _body_expression((rule,), phase)}
            # AG 1.8 gates a conditional entry on `condition`; an unknown key
            # (the previous `predicate`) is dropped and the entry runs on every
            # request. Probed on the pinned binary: condition=false skips,
            # condition=true applies, predicate=false still applies.
            conditional.append({"condition": predicate, phase: entry_ops})
    if conditional:
        out["conditional"] = conditional
    # Per-model CEL map (llm.models[].transformation). The adapter keeps the
    # expressions verbatim: agentgateway evaluates them per request, so nothing
    # here can or should pre-evaluate them.
    if spec.request_params:
        out["params"] = {row.field: row.expression for row in spec.request_params}
    return out


def compile_warnings(spec: TransformsSpec) -> list[str]:
    """Human-readable notes for preview surfaces (E9-pending semantics)."""
    warnings: list[str] = []
    for segment in ("request_body", "response_body"):
        for rule in _segment_rules(spec, segment):
            if segment == "response_body":
                warnings.append(STREAM_NOTE + " [" + segment + " " + rule.path + "]")
    # 票 217：响应体直通同样只对非流式请求生效；直通文本没有路径，单独给一条提示。
    if spec.response_body_raw:
        warnings.append(STREAM_NOTE + " [response_body_raw]")
    if spec.request_body_raw or spec.response_body_raw:
        warnings.append(RAW_PASSTHROUGH_PREVIEW_NOTE)
    if spec.request_params:
        warnings.append(PARAM_RUNTIME_NOTE)
    return warnings
