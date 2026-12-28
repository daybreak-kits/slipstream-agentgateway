#!/usr/bin/env python3
"""Endpoint inventory gate: every published operation is either used or excused.

W10 ticket 54 (甲-6 的第二道闸). Two inventories must agree:

* the backend, read from the published OpenAPI document (app.openapi()["paths"]);
* the frontend, parsed out of the request layer
  "web/src/lib/control-plane/http-adapter.ts" — the one place the console issues
  HTTP requests.

The request layer is read as source, not executed: every object literal carrying
both "method:" and "path:" (and every direct "fetch(url, {...})") contributes one
operation. Path expressions are evaluated statically — string literals, "+"
concatenation, template literals, local "const" helpers and ternaries (both
branches count) — so "/api/v1/upstreams/{id}" and "/api/v1/config/rollback/{id}"
compare equal to their FastAPI counterparts. Query strings are dropped: only the
path identifies an operation.

Rules:

1. a backend operation nobody calls must be in "api/tests/endpoint_whitelist.json"
   with a non-empty "reason" (for a test, an acceptance script or operations);
2. a frontend call with no backend route is a failure;
3. a whitelist entry the UI now calls is a warning (the excuse is redundant);
4. a whitelist entry without a reason is a failure;
5. a whitelist entry the backend no longer serves is a failure (stale excuse).

The gate proves it can fail: after the real inventory passes it removes one
whitelist entry in memory and requires that operation to be flagged, then injects
a caller for a path no route serves and requires that path to be flagged. A green
run therefore means "the inventory was checked AND both failure directions are
detectable".

Run from the repository root:

    python api/tests/endpoint_inventory.py

Exit codes: 0 pass, 1 gate failure (including the negative controls), 2 setup.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any, NamedTuple

# Windows 管道默认按区域编码（cp936）输出，CI 与跨平台读日志都会乱码；统一 UTF-8。
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")

REPO_ROOT = Path(__file__).resolve().parents[2]
API_SRC = REPO_ROOT / "api" / "src"
ADAPTER_PATH = REPO_ROOT / "web" / "src" / "lib" / "control-plane" / "http-adapter.ts"
WHITELIST_PATH = REPO_ROOT / "api" / "tests" / "endpoint_whitelist.json"

HTTP_METHODS = frozenset({"GET", "POST", "PUT", "PATCH", "DELETE"})
METHOD_ORDER = {"GET": 0, "POST": 1, "PUT": 2, "PATCH": 3, "DELETE": 4}

_PATH_PARAM = re.compile(r"\{[^}]*\}")
_CALL = re.compile(r"^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\((.*)\)$", re.S)
_IDENT = re.compile(r"^[A-Za-z_$][\w$]*$")
_ARROW = re.compile(
    r"^(?:\((?P<params>[^()]*)\)|(?P<single>[A-Za-z_$][\w$]*))\s*=>\s*(?P<body>.*)$", re.S
)
_DECLARATION = r"\b(?:const|let|var)\s+"
_METHOD_LITERAL = re.compile(r"^\"[A-Za-z]+\"$|^'[A-Za-z]+'$")

#: Calls that build a query string (or a label), never a path segment.
_QUERY_HELPERS = frozenset({"listQueryString", "windowQuery", "String", "Boolean", "Number"})
#: Calls that only escape a path parameter: the escaped value is the parameter.
_ENCODERS = frozenset({"encodeURIComponent", "encodeURI"})
#: Values the console reads from the runtime environment; never part of a path.
_RUNTIME_PREFIXES = ("import.meta", "process.env", "window.", "document.")

_MAX_DEPTH = 24


class Finding(NamedTuple):
    """One gate failure or warning, tied to exactly one operation key."""

    kind: str
    key: str
    message: str


# --------------------------------------------------------------------------- paths


def normalise_path(path: str) -> str:
    """One comparable form: no query, every path parameter collapsed to {}."""
    clean = path.split("?", 1)[0].strip()
    clean = _PATH_PARAM.sub("{}", clean)
    if len(clean) > 1 and clean.endswith("/"):
        clean = clean.rstrip("/")
    return clean


def operation_key(method: str, path: str) -> str:
    return method.upper() + " " + normalise_path(path)


def _label(method: str, path: str) -> str:
    return method.upper() + " " + path


# ----------------------------------------------------------------------- backend


def _prepare_environment() -> str:
    """Point settings at throwaway paths before the app is imported or built."""
    run_dir = tempfile.mkdtemp(prefix="slipstream-endpoint-inventory-")
    os.environ["SLIPSTREAM_SECRET_KEY"] = "endpoint-inventory-secret"
    os.environ["SLIPSTREAM_AG_BINARY"] = ""
    os.environ["SLIPSTREAM_AG_CONFIG_DIR"] = run_dir
    os.environ["SLIPSTREAM_STATE_DIR"] = run_dir
    return run_dir


def read_backend_operations() -> dict[str, str]:
    """Every published operation as key -> path exactly as OpenAPI spells it."""
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    if str(API_SRC) not in sys.path:
        sys.path.insert(0, str(API_SRC))
    from l04_repo.base import init_db
    from l06_api.app import create_app

    fd, db_path = tempfile.mkstemp(prefix="slipstream-endpoint-inventory-", suffix=".sqlite")
    os.close(fd)
    engine = create_engine("sqlite:///" + db_path, future=True)
    try:
        init_db(engine)
        factory = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False, future=True)
        app = create_app(session_factory=factory, init_tables=False)
        spec = app.openapi()
    finally:
        engine.dispose()
        try:
            os.unlink(db_path)
        except OSError:
            pass
    found: dict[str, str] = {}
    for path, item in spec.get("paths", {}).items():
        if not path.startswith("/api/"):
            continue
        for method in item:
            upper = method.upper()
            if upper in HTTP_METHODS:
                found[operation_key(upper, path)] = path
    return found


# ---------------------------------------------------------------------- frontend


def blank_comments(text: str) -> str:
    """Comments become spaces; offsets and string literals stay untouched."""
    out = list(text)
    length = len(text)
    cursor = 0
    while cursor < length:
        char = text[cursor]
        if char in "\"'`":
            cursor = _skip_string(text, cursor)
            continue
        if char == "/" and cursor + 1 < length and text[cursor + 1] == "/":
            while cursor < length and text[cursor] != "\n":
                out[cursor] = " "
                cursor += 1
            continue
        if char == "/" and cursor + 1 < length and text[cursor + 1] == "*":
            close = text.find("*/", cursor + 2)
            close = length if close < 0 else close + 2
            for index in range(cursor, close):
                if out[index] != "\n":
                    out[index] = " "
            cursor = close
            continue
        cursor += 1
    return "".join(out)


def _skip_string(text: str, index: int) -> int:
    """Index just past the string literal (or template) that starts at index."""
    quote = text[index]
    length = len(text)
    cursor = index + 1
    while cursor < length:
        char = text[cursor]
        if char == "\\":
            cursor += 2
            continue
        if char == quote:
            return cursor + 1
        if quote == "`" and char == "$" and cursor + 1 < length and text[cursor + 1] == "{":
            cursor = _skip_braces(text, cursor + 1)
            continue
        cursor += 1
    return length


def _skip_braces(text: str, index: int) -> int:
    """Index just past the brace block opening at index (text[index] == "{" )."""
    depth = 0
    length = len(text)
    cursor = index
    while cursor < length:
        char = text[cursor]
        if char in "\"'`":
            cursor = _skip_string(text, cursor)
            continue
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return cursor + 1
        cursor += 1
    return length


def _object_literals(code: str) -> list[tuple[int, int]]:
    """(first index inside, last index inside) of every brace block, in order."""
    stack: list[int] = []
    pairs: list[tuple[int, int]] = []
    cursor = 0
    length = len(code)
    while cursor < length:
        char = code[cursor]
        if char in "\"'`":
            cursor = _skip_string(code, cursor)
            continue
        if char == "{":
            stack.append(cursor)
        elif char == "}" and stack:
            pairs.append((stack.pop() + 1, cursor))
        cursor += 1
    return pairs


def _split_top_level(text: str, separator: str) -> list[str]:
    """Split on a separator that sits outside strings, brackets and braces."""
    parts: list[str] = []
    depth = 0
    start = 0
    cursor = 0
    length = len(text)
    while cursor < length:
        char = text[cursor]
        if char in "\"'`":
            cursor = _skip_string(text, cursor)
            continue
        if char in "([{":
            depth += 1
        elif char in ")]}":
            depth -= 1
        elif depth == 0 and text.startswith(separator, cursor):
            parts.append(text[start:cursor])
            cursor += len(separator)
            start = cursor
            continue
        cursor += 1
    parts.append(text[start:])
    return parts


def _top_level_index(inner: str, token: str) -> int | None:
    """Where a property token such as "path:" starts, outside nested blocks."""
    depth = 0
    cursor = 0
    length = len(inner)
    while cursor < length:
        char = inner[cursor]
        if char in "\"'`":
            cursor = _skip_string(inner, cursor)
            continue
        if char in "([{":
            depth += 1
        elif char in ")]}":
            depth -= 1
        elif depth == 0 and inner.startswith(token, cursor):
            previous = inner[cursor - 1] if cursor else ""
            if not (previous.isalnum() or previous in "_$"):
                return cursor
        cursor += 1
    return None


def _slice_value(inner: str, start: int) -> str:
    """Text from start up to the next top-level comma (the property value)."""
    depth = 0
    cursor = start
    length = len(inner)
    while cursor < length:
        char = inner[cursor]
        if char in "\"'`":
            cursor = _skip_string(inner, cursor)
            continue
        if char in "([{":
            depth += 1
        elif char in ")]}":
            depth -= 1
        elif char == "," and depth == 0:
            return inner[start:cursor]
        cursor += 1
    return inner[start:]


def _declaration_value(code: str, start: int) -> str:
    """Initializer text of a declaration, up to its top-level semicolon."""
    depth = 0
    cursor = start
    length = len(code)
    while cursor < length:
        char = code[cursor]
        if char in "\"'`":
            cursor = _skip_string(code, cursor)
            continue
        if char in "([{":
            depth += 1
        elif char in ")]}":
            depth -= 1
        elif char == ";" and depth == 0:
            return code[start:cursor].strip()
        cursor += 1
    return code[start:].strip()


class _Scope:
    """Static view of the request-layer source: which binding is visible where."""

    def __init__(self, code: str) -> None:
        self.code = code
        self._cache: dict[tuple[str, int], tuple[str, int] | None] = {}

    def binding(self, name: str, before: int) -> tuple[str, int] | None:
        """(initializer, declaration offset) of the nearest NAME binding before an offset."""
        key = (name, before)
        if key in self._cache:
            return self._cache[key]
        pattern = re.compile(_DECLARATION + re.escape(name) + r"\s*(?::[^=;\n]*)?=")
        match = None
        for candidate in pattern.finditer(self.code, 0, before):
            match = candidate
        found = None
        if match is not None:
            found = (_declaration_value(self.code, match.end()), match.start())
        self._cache[key] = found
        return found


def _unescape(raw: str) -> str:
    out: list[str] = []
    cursor = 0
    while cursor < len(raw):
        char = raw[cursor]
        if char == "\\" and cursor + 1 < len(raw):
            out.append(raw[cursor + 1])
            cursor += 2
            continue
        out.append(char)
        cursor += 1
    return "".join(out)


def _string_literal(text: str) -> str:
    end = _skip_string(text, 0)
    return _unescape(text[1 : end - 1])


def _unique(values: list[str]) -> list[str]:
    seen: dict[str, None] = {}
    for value in values:
        seen.setdefault(value, None)
    return list(seen)


def _strip_parens(text: str) -> str | None:
    """(inner) when the first bracket spans the whole expression."""
    if not text.startswith("("):
        return None
    depth = 0
    cursor = 0
    length = len(text)
    while cursor < length:
        char = text[cursor]
        if char in "\"'`":
            cursor = _skip_string(text, cursor)
            continue
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth == 0:
                return text[1:cursor] if cursor == length - 1 else None
        cursor += 1
    return None


def _ternary_index(text: str) -> int | None:
    """First top-level "?" that starts a conditional (not "?." or "??")."""
    depth = 0
    cursor = 0
    length = len(text)
    while cursor < length:
        char = text[cursor]
        if char in "\"'`":
            cursor = _skip_string(text, cursor)
            continue
        if char in "([{":
            depth += 1
        elif char in ")]}":
            depth -= 1
        elif depth == 0 and char == "?":
            following = text[cursor + 1] if cursor + 1 < length else ""
            if following not in (".", "?"):
                return cursor
        cursor += 1
    return None


def _matching_colon(text: str, index: int) -> int | None:
    """The ":" that pairs with the top-level "?" at index."""
    depth = 0
    nested = 0
    cursor = index + 1
    length = len(text)
    while cursor < length:
        char = text[cursor]
        if char in "\"'`":
            cursor = _skip_string(text, cursor)
            continue
        if char in "([{":
            depth += 1
        elif char in ")]}":
            depth -= 1
        elif depth == 0 and char == "?":
            following = text[cursor + 1] if cursor + 1 < length else ""
            if following not in (".", "?"):
                nested += 1
        elif depth == 0 and char == ":":
            if nested == 0:
                return cursor
            nested -= 1
        cursor += 1
    return None


def _arrow_params(arrow: re.Match[str]) -> list[str]:
    raw = arrow.group("params")
    if raw is None:
        single = arrow.group("single")
        return [single] if single else []
    names: list[str] = []
    for chunk in _split_top_level(raw, ","):
        name = chunk.split(":", 1)[0].strip()
        if name:
            names.append(name)
    return names


def _evaluate(
    text: str,
    scope: _Scope,
    at: int,
    local: dict[str, list[str]] | None = None,
    depth: int = 0,
) -> list[str]:
    """Every string the expression can produce at that source offset."""
    if depth > _MAX_DEPTH:
        return [""]
    current = text.strip().rstrip(";").strip()
    if not current:
        return [""]
    inner = _strip_parens(current)
    if inner is not None:
        return _evaluate(inner, scope, at, local, depth + 1)
    question = _ternary_index(current)
    if question is not None:
        colon = _matching_colon(current, question)
        if colon is not None:
            # 条件本身不是值：只合并两支（kind === "x" ? a : b 两支都是可能的路径）。
            branches = _evaluate(current[question + 1 : colon], scope, at, local, depth + 1)
            branches += _evaluate(current[colon + 1 :], scope, at, local, depth + 1)
            return _unique(branches)
    parts = _split_top_level(current, "+")
    if len(parts) > 1:
        values = [""]
        for part in parts:
            pieces = _evaluate(part, scope, at, local, depth + 1)
            values = [head + tail for head in values for tail in pieces]
        return _unique(values)
    return _atom(current, scope, at, local, depth)


def _atom(
    text: str,
    scope: _Scope,
    at: int,
    local: dict[str, list[str]] | None,
    depth: int,
) -> list[str]:
    if text.startswith(_RUNTIME_PREFIXES):
        return [""]
    if text[0] in "\"'":
        return [_string_literal(text)]
    if text[0] == "`":
        return _template(text, scope, at, local, depth)
    call = _CALL.match(text)
    if call is not None:
        return _call(call.group(1), call.group(2), scope, at, local, depth)
    if _IDENT.match(text):
        if local is not None and text in local:
            return list(local[text])
        found = scope.binding(text, at)
        if found is not None:
            body, where = found
            if _ARROW.match(body) is not None:
                return [""]
            return _evaluate(body, scope, where, local, depth + 1)
        return ["{" + text + "}"]
    return [""]


def _template(
    text: str,
    scope: _Scope,
    at: int,
    local: dict[str, list[str]] | None,
    depth: int,
) -> list[str]:
    values = [""]
    chunk = 1
    cursor = 1
    while cursor < len(text) - 1:
        char = text[cursor]
        if char == "\\":
            cursor += 2
            continue
        if char == "$" and text[cursor + 1 : cursor + 2] == "{":
            literal = _unescape(text[chunk:cursor])
            close = _skip_braces(text, cursor + 1)
            pieces = _evaluate(text[cursor + 2 : close - 1], scope, at, local, depth + 1)
            values = [head + literal + tail for head in values for tail in pieces]
            cursor = close
            chunk = close
            continue
        cursor += 1
    tail = _unescape(text[chunk : len(text) - 1])
    return _unique([value + tail for value in values])


def _call(
    name: str,
    arguments: str,
    scope: _Scope,
    at: int,
    local: dict[str, list[str]] | None,
    depth: int,
) -> list[str]:
    if name in _ENCODERS:
        return _evaluate(arguments, scope, at, local, depth + 1)
    if name in _QUERY_HELPERS or "." in name:
        return [""]
    found = scope.binding(name, at)
    if found is None:
        return [""]
    body, where = found
    arrow = _ARROW.match(body)
    if arrow is None:
        return [""]
    params = _arrow_params(arrow)
    values = _split_top_level(arguments, ",")
    bindings: dict[str, list[str]] = {}
    for index, param in enumerate(params):
        argument = values[index] if index < len(values) else ""
        bindings[param] = _evaluate(argument, scope, at, local, depth + 1)
    inner = dict(local or {})
    inner.update(bindings)
    return _evaluate(arrow.group("body"), scope, where, inner, depth + 1)


def read_frontend_operations(source: str) -> tuple[dict[str, str], list[str]]:
    """(key -> path as written, parse problems) for everything the console calls."""
    code = blank_comments(source)
    scope = _Scope(code)
    calls: list[tuple[str, str, int]] = []
    for inner_start, inner_end in _object_literals(code):
        inner = code[inner_start:inner_end]
        method_at = _top_level_index(inner, "method:")
        if method_at is None:
            continue
        path_at = _top_level_index(inner, "path:")
        if path_at is None:
            continue
        raw_method = _slice_value(inner, method_at + len("method:")).strip()
        if _METHOD_LITERAL.match(raw_method) is None:
            # 接口声明里的 "GET" | "POST" | ... 联合类型不是一次调用。
            continue
        calls.append(
            (
                _string_literal(raw_method).upper(),
                _slice_value(inner, path_at + len("path:")).strip(),
                inner_start + path_at,
            )
        )
    calls.extend(_fetch_calls(code))

    operations: dict[str, str] = {}
    problems: list[str] = []
    for method, expression, at in calls:
        accepted = 0
        for value in _evaluate(expression, scope, at):
            path = normalise_path(value)
            if not path.startswith("/api/"):
                continue
            operations.setdefault(operation_key(method, path), path)
            accepted += 1
        if accepted == 0:
            problems.append(
                "解析不出请求路径（写了请求但读不懂路径表达式）：" + method + " " + expression
            )
    return operations, problems


def _fetch_calls(code: str) -> list[tuple[str, str, int]]:
    """Direct fetch/auth-fetch(url, {...}) calls outside the pipeline.

    The auth transport wrapper is still a literal request issued by this adapter
    (login/logout/bootstrap), so the inventory must count it exactly like a raw
    fetch rather than pretending those UI-called operations are absent.
    """
    found: list[tuple[str, str, int]] = []
    for match in re.finditer(r"(?<![\w$.])(?:auth)?[fF]etch\s*\(", code):
        open_at = match.end() - 1
        close_at = _matching_bracket(code, open_at)
        arguments = code[match.end() : close_at]
        pieces = _split_top_level(arguments, ",")
        if not any(quote in pieces[0] for quote in ('"', chr(39), chr(96))):
            # 传输层自己的 fetch(url, ...)：路径由调用方的 path 决定，这里不是操作。
            continue
        method = "GET"
        for extra in pieces[1:]:
            declared = re.search(r"\bmethod\s*:\s*[\"\']([A-Za-z]+)[\"\']", extra)
            if declared is not None:
                method = declared.group(1).upper()
        found.append((method, pieces[0].strip(), match.start()))
    return found


def _matching_bracket(text: str, index: int) -> int:
    """Index of the bracket that closes the one at index."""
    pairs = {"(": ")", "[": "]", "{": "}"}
    opening = text[index]
    closing = pairs[opening]
    depth = 0
    cursor = index
    length = len(text)
    while cursor < length:
        char = text[cursor]
        if char in "\"'`":
            cursor = _skip_string(text, cursor)
            continue
        if char == opening:
            depth += 1
        elif char == closing:
            depth -= 1
            if depth == 0:
                return cursor
        cursor += 1
    return length


# --------------------------------------------------------------------- whitelist


def read_whitelist(path: Path | None = None) -> dict[str, dict[str, Any]]:
    """key -> entry for every operation the console is allowed not to call."""
    source = path or WHITELIST_PATH
    payload = json.loads(source.read_text(encoding="utf-8"))
    if isinstance(payload, dict):
        entries = payload.get("entries", [])
    else:
        entries = payload
    if not isinstance(entries, list):
        raise ValueError("白名单必须是数组，或带 entries 数组的对象：" + str(source))
    result: dict[str, dict[str, Any]] = {}
    for entry in entries:
        if not isinstance(entry, dict):
            raise ValueError("白名单条目必须是对象：" + json.dumps(entry, ensure_ascii=False))
        method = str(entry.get("method", "")).strip().upper()
        path = str(entry.get("path", "")).strip()
        result[operation_key(method, path)] = dict(entry, method=method, path=path)
    return result


def _sort_key(key: str) -> tuple[str, int]:
    method, _, path = key.partition(" ")
    return (path, METHOD_ORDER.get(method, 9))


def _label(key: str, path: str) -> str:
    return key.partition(" ")[0] + " " + path


# ------------------------------------------------------------------------ gate


def compare(
    backend: dict[str, str],
    frontend: dict[str, str],
    whitelist: dict[str, dict[str, Any]],
) -> tuple[list[Finding], list[Finding]]:
    """(failures, warnings) for one pair of inventories plus its excuses."""
    failures: list[Finding] = []
    warnings: list[Finding] = []
    for key in sorted(backend, key=_sort_key):
        if key in frontend:
            continue
        entry = whitelist.get(key)
        if entry is None:
            failures.append(
                Finding(
                    "unused",
                    key,
                    "接口清单里有、界面没调用，也不在白名单里：" + _label(key, backend[key]),
                )
            )
            continue
        if not str(entry.get("reason", "")).strip():
            failures.append(
                Finding("reason", key, "白名单条目缺少 reason：" + _label(key, backend[key]))
            )
    for key in sorted(frontend, key=_sort_key):
        if key in backend:
            continue
        failures.append(
            Finding("ghost", key, "界面调用了后端没有的操作：" + _label(key, frontend[key]))
        )
    for key in sorted(whitelist, key=_sort_key):
        entry = whitelist[key]
        if key not in backend:
            failures.append(
                Finding(
                    "stale",
                    key,
                    "白名单里的操作后端已不存在：" + _label(key, str(entry.get("path", ""))),
                )
            )
        elif key in frontend:
            warnings.append(
                Finding(
                    "redundant",
                    key,
                    "白名单冗余：界面已经调用它了，可以删掉这条："
                    + _label(key, str(entry.get("path", ""))),
                )
            )
    return failures, warnings


GHOST_METHOD = "GET"
GHOST_PATH = "/api/v1/__endpoint_inventory_probe__"


def negative_controls(
    backend: dict[str, str],
    frontend: dict[str, str],
    whitelist: dict[str, dict[str, Any]],
) -> list[Finding]:
    """Prove both directions can fail: a dropped excuse and a call to nowhere."""
    failures: list[Finding] = []
    excused = [
        key for key in sorted(whitelist, key=_sort_key) if key in backend and key not in frontend
    ]
    if not excused:
        failures.append(Finding("control", "", "自证失败：白名单里没有可用于负向自证的条目"))
    else:
        probe = excused[0]
        reduced = {key: value for key, value in whitelist.items() if key != probe}
        caught, _ = compare(backend, frontend, reduced)
        if not any(item.kind == "unused" and item.key == probe for item in caught):
            failures.append(
                Finding(
                    "control",
                    probe,
                    "自证失败：把 " + probe + " 从白名单删掉后，闸仍然通过了",
                )
            )
    ghost_key = operation_key(GHOST_METHOD, GHOST_PATH)
    injected = dict(frontend)
    injected[ghost_key] = GHOST_PATH
    caught, _ = compare(backend, injected, whitelist)
    if not any(item.kind == "ghost" and item.key == ghost_key for item in caught):
        failures.append(
            Finding(
                "control",
                ghost_key,
                "自证失败：界面调用了不存在的路径，闸没有失败（" + ghost_key + "）",
            )
        )
    return failures


def _report(label: str, findings: list[Finding]) -> None:
    print("[" + label + "] " + str(len(findings)) + " 项：")
    for finding in findings:
        print("  - " + finding.message)


def main() -> int:
    if not ADAPTER_PATH.is_file():
        print("[endpoint-inventory] 找不到前端请求层：" + str(ADAPTER_PATH))
        return 2
    if not WHITELIST_PATH.is_file():
        print("[endpoint-inventory] 找不到白名单：" + str(WHITELIST_PATH))
        return 2
    run_dir = _prepare_environment()
    try:
        backend = read_backend_operations()
        if not backend:
            print("[endpoint-inventory] 接口清单里没有任何 /api/ 操作，闸没有可检查的对象")
            return 2
        frontend, problems = read_frontend_operations(ADAPTER_PATH.read_text(encoding="utf-8"))
        whitelist = read_whitelist()
    except Exception as error:  # noqa: BLE001 - a setup failure must not look like a pass
        print("[endpoint-inventory] 准备失败：" + type(error).__name__ + "：" + str(error))
        shutil.rmtree(run_dir, ignore_errors=True)
        return 2
    try:
        failures, warnings = compare(backend, frontend, whitelist)
        for problem in problems:
            failures.append(Finding("parse", "", problem))
        if warnings:
            _report("endpoint-inventory 警告", warnings)
        if failures:
            _report("endpoint-inventory", failures)
            return 1
        print(
            "[endpoint-inventory] 后端 "
            + str(len(backend))
            + " 个操作，界面调用 "
            + str(len(frontend))
            + " 个，白名单 "
            + str(len(whitelist))
            + " 条；每条白名单都写明了原因"
        )
        control_failures = negative_controls(backend, frontend, whitelist)
        if control_failures:
            _report("endpoint-inventory", control_failures)
            return 1
        print("[endpoint-inventory] 自证：删掉一条白名单、注入一个后端没有的调用，闸都按预期失败")
        return 0
    finally:
        shutil.rmtree(run_dir, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
