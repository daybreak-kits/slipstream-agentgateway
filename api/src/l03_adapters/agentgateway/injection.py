"""Prompt reminders injected after request-body rewrites (ADR-106).

Every enabled reminder targets exactly one message role. Grouped by role, the
reminders append to the content of the FIRST message of that role in the final
messages array (after all request-body rewrites have run):

- Only `/v1/chat/completions` injects; every other path returns the rewrite
  result unchanged (or `null` when there is no rewrite, which keeps agentgateway
  1.8 native Gemini routes from reading an unbuffered `request.body`).
- Ordering (probed on the pinned 1.8.0 binary): global
  `llm.policies.transformations` run BEFORE the model-level
  `requestTransformation.body`. The renderer therefore leaves the global block
  untouched and composes injection AFTER the model-level body expression E:
  `E.with(r, ...)` inspects the rewritten result `r` and passes it through
  unchanged when it is not valid JSON, not a map, or has no list `messages`.
- String content: remove managed reminder blocks (paired same-id markers),
  strip ALL trailing Unicode whitespace, then append two newlines and the
  rendered blocks (one per enabled item in configuration order, joined by a
  single newline). Other bytes are preserved.
- Multimodal array content: original parts stay untouched; only pure managed
  text parts are dropped and one fresh `{"type":"text","text": blocks}` part is
  appended. Null/missing/other content is skipped without creating messages.

The CEL helpers below are assembled from l02_domain.prompt_injection's single
source for the marker/block wire format; rendered text always goes through
`reminder_block`. Expressions stay single-line (json.dumps escapes newlines).
"""

from __future__ import annotations

import json
import re

from l02_domain.ir import PromptInjectionItemSpec, PromptInjectionSpec
from l02_domain.prompt_injection import (
    PROMPT_INJECTION_ID_PATTERN,
    PROMPT_INJECTION_MARKER_PREFIX,
    PROMPT_INJECTION_ROLES,
    reminder_block,
    reminder_close_marker,
    reminder_open_marker,
    reminder_text_problem,
)

__all__ = [
    "INJECTION_CHAT_PATH",
    "enabled_prompt_injection_items",
    "injection_body_expression",
]

#: Injection only attaches to the inbound chat-completions endpoint.
INJECTION_CHAT_PATH = "/v1/chat/completions"

#: Single characters OUTSIDE the base64 alphabet (A-Za-z0-9+/=). Messages are
#: carried through the marking pass as base64-encoded JSON, so the first
#: occurrence of a role tag in the joined string is exactly that role's first
#: message; "~" is reserved for our placeholder prefix.
ROLE_TAG = {"system": "!", "developer": "@", "user": "#", "assistant": "^"}
UNKNOWN_TAG = "%"
PLACEHOLDER_PREFIX = "~"
_ROLE_SLOT = {"system": "S", "developer": "D", "user": "U", "assistant": "A"}

# Derive the wire syntax from the l02 helpers instead of duplicating it here.
_OPEN_SAMPLE = reminder_open_marker("0000")
_CLOSE_SAMPLE = reminder_close_marker("0000")
_BLOCK_SAMPLE_LINES = reminder_block("0000", "x").split("\n")
OPEN_PREFIX, OPEN_SUFFIX = _BLOCK_SAMPLE_LINES[0].split("0000", 1)
CLOSE_PREFIX, CLOSE_SUFFIX = _BLOCK_SAMPLE_LINES[-1].split("0000", 1)
LINE_BREAK = "\n"
HEADER_LEN = 4 + len(OPEN_SUFFIX) + len(LINE_BREAK)
ID_REGEX = PROMPT_INJECTION_ID_PATTERN

#: Internal split sentinel for the managed-block cleaner. Real split segments
#: after an open prefix start with a hex id, so they can never start with "~".
_SENTINEL = "~SLIPSTREAM_REMINDER_PART~"

#: Trailing Unicode whitespace (Unicode White_Space + the C0 separators that
#: Python's str.rstrip also strips); used only on the right end of a string.
_TRAILING_WS = (
    r"[\s\x{000b}\x{001c}-\x{001f}\x{0085}\x{00a0}\x{1680}"
    r"\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}]+\z"
)
NL_LITERAL = json.dumps("\n")

_ID_FULL = re.compile(PROMPT_INJECTION_ID_PATTERN)


def _cel_string(value: str) -> str:
    # agentgateway expands $VAR / ${VAR} in the whole config document before
    # parsing CEL; "$$" is its literal-dollar escape. Escape every "$" inside
    # CEL string literals (prompt text, regexes) so the gateway sees the value
    # unchanged instead of failing config load or interpolating the environment.
    return json.dumps(value, ensure_ascii=False).replace("$", "$$")


def enabled_prompt_injection_items(
    spec: PromptInjectionSpec | None,
) -> tuple[PromptInjectionItemSpec, ...]:
    """Enabled items in configuration order; invalid persisted data is rejected."""
    if spec is None:
        return ()
    active: list[PromptInjectionItemSpec] = []
    for item in spec.items:
        if not item.enabled:
            continue
        if item.role not in PROMPT_INJECTION_ROLES:
            raise ValueError(
                f"提示词注入条目 {item.id or item.name!r} 的角色不受支持：{item.role!r}"
            )
        if not _ID_FULL.fullmatch(item.id):
            raise ValueError(f"提示词注入条目 ID 必须是 4 位小写十六进制：{item.id!r}")
        problem = reminder_text_problem(item.text)
        if problem:
            raise ValueError(problem)
        active.append(item)
    return tuple(active)


def _remove_managed_blocks(s_expr: str) -> str:
    """CEL string: drop every well-formed managed block (paired same id).

    Split on the open prefix from l02; each real segment starts with the 4-hex
    id. A segment is removed only when its matching close marker carries the SAME
    id (RE2 has no backreferences, so pairing is checked with string slicing),
    is preceded by a newline, and its body contains no reserved marker prefix.
    Malformed/unpaired marker-like text is restored verbatim.
    """
    sentinel = _cel_string(_SENTINEL)
    open_prefix = _cel_string(OPEN_PREFIX)
    open_suffix_nl = _cel_string(OPEN_SUFFIX + LINE_BREAK)
    close_prefix = _cel_string(CLOSE_PREFIX)
    close_suffix = _cel_string(CLOSE_SUFFIX)
    id_regex = _cel_string(ID_REGEX)
    marker_prefix = _cel_string(PROMPT_INJECTION_MARKER_PREFIX)
    newline = _cel_string(LINE_BREAK)
    remove_tail = (
        f"({close_prefix} + rid + {close_suffix}).with(closing, "
        f"seg.indexOf(closing).with(at, "
        f"at >= {HEADER_LEN + 1} && seg.charAt(at - 1) == {newline} "
        f"&& !seg.substring({HEADER_LEN}, at - 1).contains({marker_prefix}) ? "
        f"seg.substring(at + closing.size(), seg.size()) : {open_prefix} + seg))"
    )
    tail = (
        f"seg.substring(0, 4).with(rid, "
        f"rid.matches({id_regex}) && seg.startsWith(rid + {open_suffix_nl}) ? "
        f"{remove_tail} : {open_prefix} + seg)"
    )
    seg_body = (
        f"seg.startsWith({sentinel}) ? seg.substring({len(_SENTINEL)}, seg.size()) : "
        f"(seg.size() < 4 ? {open_prefix} + seg : {tail})"
    )
    mapped = (
        f"({sentinel} + sval).split({open_prefix}).map(seg, {seg_body}).join(\"\")"
    )
    return f"({s_expr}).with(sval, {mapped})"


def _pure_managed_part(part_var: str) -> str:
    """CEL bool: a map that is ONLY `{"type":"text","text": <managed blocks>}`."""
    text_var = "tx"
    remove = _remove_managed_blocks(text_var)
    open_prefix = _cel_string(OPEN_PREFIX)
    return (
        f"(type({part_var}) == type({{}}) && size({part_var}) == 2 ? "
        f"(type(coalesce({part_var}[\"type\"], null)) == type(\"\") "
        f"&& {part_var}[\"type\"] == \"text\" "
        f"&& type(coalesce({part_var}[\"text\"], null)) == type(\"\") ? "
        f"{part_var}[\"text\"].with({text_var}, {text_var}.contains({open_prefix}) "
        f"&& {remove}.trim() == \"\") : false) : false)"
    )


def _content_transform(msg_var: str, blocks: str) -> str:
    """CEL: rewrite one targeted message's content in place, keeping other fields."""
    blocks_literal = _cel_string(blocks)
    text_part = (
        "{" + _cel_string("type") + ': "text", ' + _cel_string("text") + ": " + blocks_literal + "}"
    )
    remove = _remove_managed_blocks("raw")
    trailing = _cel_string(_TRAILING_WS)
    sep = _cel_string("\n\n")
    return (
        f"coalesce({msg_var}[\"content\"], null).with(c, "
        f"type(c) == type(\"\") ? "
        f"{msg_var}.merge({{\"content\": c.with(raw, {remove}.with(rest, "
        f"rest.regexReplaceAll({trailing}, \"\") + {sep} + {blocks_literal}))}}) "
        f": type(c) == type([]) ? "
        f"{msg_var}.merge({{\"content\": c.filter(part, !({_pure_managed_part('part')})) "
        f"+ [{text_part}]}}) "
        f": {msg_var})"
    )


def _role_tag_expr(msg_var: str) -> str:
    role = f"{msg_var}[\"role\"]"
    expr = _cel_string(UNKNOWN_TAG)
    for name in reversed(PROMPT_INJECTION_ROLES):
        expr = f'{role} == {_cel_string(name)} ? {_cel_string(ROLE_TAG[name])} : {expr}'
    # Access to msg["role"] only happens once the map/string guards hold.
    return (
        f"type({msg_var}) == type({{}}) && type(coalesce({role}, null)) == type(\"\") "
        f"? ({expr}) : {_cel_string(UNKNOWN_TAG)}"
    )


def _mark_first_of_role(tokens_expr: str, role: str) -> str:
    tag = ROLE_TAG[role]
    slot = _ROLE_SLOT[role]
    tk = f"tk{slot}"
    at = f"at{slot}"
    return (
        f"({tokens_expr}).with({tk}, {tk}.indexOf({_cel_string(tag)}).with({at}, "
        f"{at} == -1 ? {tk} : {tk}.substring(0, {at}) + {_cel_string(PLACEHOLDER_PREFIX + tag)} "
        f"+ {tk}.substring({at} + 1, {tk}.size())))"
    )


def injection_body_expression(
    items: tuple[PromptInjectionItemSpec, ...] | list[PromptInjectionItemSpec],
    *,
    rewritten_body: str | None = None,
) -> str:
    """Assemble the model-level requestTransformation.body expression.

    `rewritten_body` is the model's existing request-body rewrite expression
    (structured rules compiled into a chain, or raw CEL passthrough). When it is
    present, injection runs on its result on chat requests and the expression is
    returned unchanged on every other endpoint. When absent, non-chat requests
    return `null` (agentgateway 1.8: no body replacement).
    """
    active = [item for item in items if item.enabled]
    if not active:
        raise ValueError("没有启用的提示词注入条目，不应生成注入表达式")
    grouped: dict[str, list[PromptInjectionItemSpec]] = {
        role: [] for role in PROMPT_INJECTION_ROLES
    }
    for item in active:
        if item.role not in PROMPT_INJECTION_ROLES:
            raise ValueError(f"提示词注入条目角色不受支持：{item.role!r}")
        if not _ID_FULL.fullmatch(item.id):
            raise ValueError(f"提示词注入条目 ID 必须是 4 位小写十六进制：{item.id!r}")
        problem = reminder_text_problem(item.text)
        if problem:
            raise ValueError(problem)
        grouped[item.role].append(item)

    role_blocks: list[tuple[str, str]] = []
    for role in PROMPT_INJECTION_ROLES:
        if grouped[role]:
            blocks = "\n".join(reminder_block(item.id, item.text) for item in grouped[role])
            role_blocks.append((role, blocks))

    base = f"({rewritten_body})" if rewritten_body else "request.body"
    passthrough = rewritten_body if rewritten_body else "null"

    tokens = (
        f"msgs.map(m, ({_role_tag_expr('m')}) + base64.encode(toJson(m)))"
        f".join({NL_LITERAL})"
    )
    marked = tokens
    for role, _blocks in role_blocks:
        marked = _mark_first_of_role(marked, role)

    branches = ""
    for role, blocks in role_blocks:
        tag = ROLE_TAG[role]
        branches += (
            f"t.startsWith({_cel_string(PLACEHOLDER_PREFIX + tag)}) ? "
            f"json(string(base64.decode(t.substring(2, t.size())))).with(msg, "
            f"{_content_transform('msg', blocks)}) : "
        )
    decode_normal = "json(string(base64.decode(t.substring(1, t.size()))))"
    rebuild = (
        f"({marked}).with(mk, mk.contains({_cel_string(PLACEHOLDER_PREFIX)}) "
        f"? toJson(b.merge({{\"messages\": mk.split({NL_LITERAL}).map(t, "
        f"{branches}{decode_normal})}})) : r)"
    )
    chat = (
        f"{base}.with(r, coalesce(json(r), null).with(p, "
        f"type(p) == type({{}}) ? "
        f"(type(coalesce(p[\"messages\"], null)) == type([]) ? "
        f"p.with(b, b[\"messages\"].with(msgs, msgs.size() == 0 ? r : {rebuild})) "
        f": r) : r))"
    )
    return f'request.path == "{INJECTION_CHAT_PATH}" ? {chat} : {passthrough}'
