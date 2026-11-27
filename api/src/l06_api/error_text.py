"""Request-validation errors as human lines: 「字段：原因」 (W10 ticket 51, spec 100).

The API answers every failed request with one envelope
`{code, message, details, request_id}`; for a 422 the field errors live in
`details.errors` as plain strings so the console can print them verbatim
without knowing pydantic's error dicts. Common reasons are translated; an
unknown reason keeps pydantic's own wording instead of being dropped.

The list is capped: a 200-field bulk body must not turn one mistake into a
wall of text, so at most :data:`MAX_ERROR_LINES` lines are returned and one
trailing line reports how many were hidden.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from typing import Any

#: Maximum number of field lines returned in one 422.
MAX_ERROR_LINES = 50

#: pydantic prefixes `loc` with the request part; the field name is the rest.
_LOC_PREFIXES = ("body", "query", "path", "header", "cookie")

#: pydantic error type -> Chinese reason. Values are templates for the ones
#: that carry a bound; everything else is a fixed phrase.
_REASON_TEMPLATES: dict[str, str] = {
    "missing": "缺少必填项",
    "extra_forbidden": "不接受的字段",
    "string_too_short": "长度不足",
    "string_too_long": "长度过长",
    "too_short": "条数太少",
    "too_long": "条数太多",
    "greater_than": "必须大于 {gt}",
    "greater_than_equal": "必须大于等于 {ge}",
    "less_than": "必须小于 {lt}",
    "less_than_equal": "必须小于等于 {le}",
    "enum": "不在可选项里",
    "literal_error": "不在可选项里",
    "int_parsing": "不是整数",
    "int_from_float": "不是整数",
    "int_type": "类型不对，需要整数",
    "float_parsing": "不是数字",
    "float_type": "类型不对，需要数字",
    "decimal_parsing": "不是数字",
    "decimal_type": "类型不对，需要数字",
    "decimal_max_places": "小数位数太多",
    "decimal_whole_digits": "整数位数太多",
    "bool_parsing": "不是布尔值",
    "bool_type": "类型不对，需要布尔值",
    "string_type": "类型不对，需要字符串",
    "str_type": "类型不对，需要字符串",
    "list_type": "类型不对，需要数组",
    "dict_type": "类型不对，需要对象",
    "model_type": "类型不对，需要对象",
    "tuple_type": "类型不对，需要数组",
    "set_type": "类型不对，需要数组",
    "json_invalid": "不是合法的 JSON",
    "json_type": "类型不对，需要 JSON",
    "string_pattern_mismatch": "格式不对",
    "datetime_parsing": "时间格式不对",
    "datetime_from_date_parsing": "时间格式不对",
    "date_parsing": "日期格式不对",
    "date_from_datetime_parsing": "日期格式不对",
    "date_type": "类型不对，需要日期",
    "time_parsing": "时间格式不对",
    "url_parsing": "不是合法的网址",
    "url_scheme": "网址协议不对",
    "url_type": "类型不对，需要网址",
    "uuid_parsing": "不是合法的编号",
    "uuid_type": "类型不对，需要编号",
    "bytes_type": "类型不对，需要字节串",
    "none_required": "只能是空值",
    "value_error": "",
}


def _field_name(location: Sequence[Any]) -> str:
    """Drop the request-part prefix and join the remaining path with dots."""
    parts = [str(part) for part in location]
    if parts and parts[0] in _LOC_PREFIXES:
        parts = parts[1:]
    return ".".join(parts) or "body"


def _has_chinese(text: str) -> bool:
    return any("\u3400" <= ch <= "\u9fff" for ch in text)


def _reason(error: Mapping[str, Any]) -> str:
    kind = str(error.get("type") or "")
    context = error.get("ctx") or {}
    message = str(error.get("msg") or "")
    if kind == "value_error":
        # Custom validators write the operator-facing reason in Chinese; an
        # English validator message must not leak through the 422 envelope.
        reason = message.removeprefix("Value error, ").strip()
        return reason if _has_chinese(reason) else "取值不合法"
    template = _REASON_TEMPLATES.get(kind)
    if template is None:
        return message if _has_chinese(message) else "取值不合法"
    if "{" in template:
        try:
            return template.format(**context)
        except (KeyError, IndexError, ValueError):
            return template
    return template or "取值不合法"


def validation_error_lines(errors: Iterable[Mapping[str, Any]]) -> list[str]:
    """Turn pydantic errors into `["字段：原因", ...]`, capped with a count line."""
    rows = list(errors)
    lines = [f"{_field_name(error.get('loc') or ())}：{_reason(error)}" for error in rows]
    if len(lines) <= MAX_ERROR_LINES:
        return lines
    hidden = len(lines) - MAX_ERROR_LINES
    return [*lines[:MAX_ERROR_LINES], f"另有 {hidden} 条"]


def cap_error_lines(errors: Iterable[str], *, label: str = "条") -> list[str]:
    """Cap an already-textual error list the same way (pricing import rows)."""
    rows = list(errors)
    if len(rows) <= MAX_ERROR_LINES:
        return rows
    hidden = len(rows) - MAX_ERROR_LINES
    return [*rows[:MAX_ERROR_LINES], f"另有 {hidden} {label}"]
