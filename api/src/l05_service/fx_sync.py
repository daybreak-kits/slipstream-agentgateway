"""Currency rates: one manual table plus one API source (W10 ticket 68).

The settings row keeps the current rate per currency (``prices.fx_entries``);
this module writes that table. Two sources share one rule set:

* **manual** -- the operator types one line per currency ("1 单位折合多少美元"),
  saved through ``PUT /api/v1/settings/fx``;
* **api** -- a background job fetches one JSON document and reads one value per
  currency, either by dotted field path (``rates.CNY``) or by regular
  expression (first capture group). A currency the response does not carry
  keeps its previous rate, and the pass is recorded as "取不到"; the console
  raises the "汇率取不到" notification from that record.

The extraction rules are untrusted operator input, so the subject is bounded:
a rule longer than ``FX_RULE_MAX_LENGTH`` is refused at save time and treated
as "取不到" at run time, a nested-quantifier regex is refused at save time
(the classic catastrophic-backtracking shape), and every match runs on a
worker thread joined with ``FX_MATCH_TIMEOUT_S`` -- a match that overruns is
"取不到" instead of stalling the job. Nothing here touches a settings version:
spec §106 lists rate sync as a machine write.
"""

from __future__ import annotations

import json
import logging
import re
import threading
from collections.abc import Callable, Mapping
from typing import Any

import httpx
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import now_ms
from l04_repo.repository import JOB_FX_SYNC, get_job, get_settings_row
from l05_service import prices

LOGGER = logging.getLogger("slipstream.fx")

#: How a rule reads one value out of the response document.
EXTRACT_MODES = ("field", "regex")

#: Refused at save time, treated as "取不到" at run time (spec §57 / ADR-033).
FX_RULE_MAX_LENGTH = 200

#: One match may not hold the job longer than this; the thread is abandoned.
FX_MATCH_TIMEOUT_S = 0.05

#: One HTTP request, no retries; the caller decides what a failure means.
FX_FETCH_TIMEOUT_S = 10.0
FX_MAX_BODY_BYTES = 1_000_000

#: How many passes one jobs row keeps (same ring as the runner).
MAX_RECENT_RUNS = 50

#: Rule keys are currency codes; upper-cased on write so lookups stay simple.
CURRENCY_CODE = re.compile(r"^[A-Z]{2,8}$")

#: Catastrophic-backtracking shapes: a quantified group whose body is already
#: quantified, or two quantifiers stacked on one atom. Refused at save time.
NESTED_QUANTIFIER = re.compile(
    r"\(\s*(?:\?[:=!]|<[=!])?[^()]{0,400}[*+][^()]{0,400}\)\s*[*+{]"
    r"|(?<![\[\\])[*+?]\s*[*+?]"
    r"|[*+{]\s*\{"
)

#: Keys of the last-result record the notification center reads.
LAST_RESULT_KEY = "last_result"


class FxSyncError(RuntimeError):
    """The configured endpoint could not be read (transport, HTTP, size, JSON)."""


def parse_rules_json(text: str) -> dict[str, str]:
    """Decoded ``{currency: rule}`` map; malformed text reads as an empty map."""
    try:
        value = json.loads(text or "{}")
    except (TypeError, ValueError):
        return {}
    if not isinstance(value, dict):
        return {}
    rules: dict[str, str] = {}
    for code, rule in value.items():
        normalized = str(code or "").strip().upper()
        if not normalized or not CURRENCY_CODE.match(normalized):
            continue
        if not isinstance(rule, str):
            continue
        rules[normalized] = rule.strip()
    return rules


def validate_rule_value(code: str, rule: Any, mode: str) -> str:
    """One rule as stored: length cap, and a compilable pattern in regex mode."""
    normalized = str(code or "").strip().upper()
    if not CURRENCY_CODE.match(normalized):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "汇率取值规则的键必须是币种代码",
            details={"currency": code},
        )
    if not isinstance(rule, str):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"币种 {normalized} 的取值规则必须是字符串",
            details={"currency": normalized},
        )
    text = rule.strip()
    if not text:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"币种 {normalized} 的取值规则不能为空",
            details={"currency": normalized},
        )
    if len(text) > FX_RULE_MAX_LENGTH:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"币种 {normalized} 的取值规则最长 {FX_RULE_MAX_LENGTH} 个字符",
            details={"currency": normalized, "length": len(text)},
        )
    if mode == "regex":
        if NESTED_QUANTIFIER.search(text):
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"币种 {normalized} 的正则含嵌套量词，容易失控",
                details={"currency": normalized},
            )
        try:
            re.compile(text)
        except re.error as exc:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"币种 {normalized} 的正则无法编译：{exc}",
                details={"currency": normalized},
            ) from None
    return text


def validate_rules_text(text: Any, mode: str) -> str:
    """Validated rule JSON (normalized) for one extraction mode; 422 otherwise."""
    if not isinstance(text, str):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "汇率取值规则必须是 JSON 对象文本",
            details={"value": text},
        )
    try:
        parsed = json.loads(text or "{}")
    except (TypeError, ValueError):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "汇率取值规则必须是 JSON 对象文本",
            details={"value": text},
        ) from None
    if not isinstance(parsed, dict):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "汇率取值规则必须是 JSON 对象（币种 -> 规则）",
            details={"value": text},
        )
    extracted_mode = (mode or "field").strip().lower()
    if extracted_mode not in EXTRACT_MODES:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"取值方式必须是 {EXTRACT_MODES} 之一",
            details={"value": mode},
        )
    rules = {
        str(code or "").strip().upper(): validate_rule_value(code, rule, extracted_mode)
        for code, rule in parsed.items()
    }
    return json.dumps(dict(sorted(rules.items())), ensure_ascii=False)


def read_fx_settings(session: Session) -> dict[str, Any]:
    """The four fx settings as the job needs them (normalized, never raising)."""
    row = get_settings_row(session)
    mode = (row.fx_mode or "manual").strip().lower()
    extract_mode = (row.fx_extract_mode or "field").strip().lower()
    return {
        "mode": mode if mode in ("manual", "api") else "manual",
        "extract_mode": extract_mode if extract_mode in EXTRACT_MODES else "field",
        "api_url": (row.fx_api_url or "").strip(),
        "rules": parse_rules_json(row.fx_rules_json or ""),
    }


def _field_lookup(payload: Any, path: str) -> Any:
    """Walk a dotted path ("rates.CNY", "data.0.rate") without ever raising."""
    current = payload
    for part in [item for item in path.split(".") if item]:
        if isinstance(current, Mapping):
            if part not in current:
                return None
            current = current[part]
            continue
        if isinstance(current, list):
            try:
                current = current[int(part)]
            except (ValueError, IndexError):
                return None
            continue
        return None
    return current


def _regex_search(pattern: re.Pattern[str], text: str) -> str | None:
    match = pattern.search(text)
    if match is None:
        return None
    if match.groups():
        return match.group(1)
    return match.group(0)


def _match_with_timeout(
    pattern: re.Pattern[str],
    text: str,
    timeout: float,
    matcher: Callable[[re.Pattern[str], str], str | None] = _regex_search,
) -> str | None:
    """Run one match on a worker thread; None means "取不到" (no match/timeout).

    A pattern that overruns is abandoned rather than joined: the caller must
    never wait longer than ``timeout`` for an operator-supplied regex.
    """
    outcome: dict[str, Any] = {}

    def run() -> None:
        try:
            outcome["value"] = matcher(pattern, text)
        except Exception:  # external boundary: a broken pattern is a miss
            outcome["value"] = None

    worker = threading.Thread(target=run, name="fx-regex", daemon=True)
    worker.start()
    worker.join(timeout)
    if worker.is_alive():
        LOGGER.warning("汇率正则匹配超时（按取不到处理）: %s", pattern.pattern[:80])
        return None
    return outcome.get("value")


def extract_value(
    payload: Any,
    rule: str,
    mode: str,
    *,
    timeout: float = FX_MATCH_TIMEOUT_S,
    matcher: Callable[[re.Pattern[str], str], str | None] = _regex_search,
) -> str | None:
    """One currency value out of the response document, or None ("取不到")."""
    text = (rule or "").strip()
    if not text or len(text) > FX_RULE_MAX_LENGTH:
        return None
    if mode == "regex":
        try:
            pattern = re.compile(text)
        except re.error:
            return None
        document = json.dumps(payload, ensure_ascii=False)
        return _match_with_timeout(pattern, document, timeout, matcher)
    found = _field_lookup(payload, text)
    if isinstance(found, bool) or found is None:
        return None
    if isinstance(found, (int, float, str)):
        return str(found)
    return None


def to_rate_micro(value: str | None) -> int | None:
    """A decimal USD quote as integer micro; non-positive or absurd values are refused."""
    if value is None:
        return None
    try:
        number = float(str(value).strip())
    except (TypeError, ValueError):
        return None
    if number <= 0 or number != number:  # NaN-safe
        return None
    rate = round(number * prices.MICRO)
    if rate <= 0 or rate > prices.MICRO * 1_000_000:
        return None
    return rate


def fetch_payload(
    url: str,
    *,
    timeout: float = FX_FETCH_TIMEOUT_S,
    transport: httpx.BaseTransport | None = None,
) -> Any:
    """GET one JSON document: single request, hard timeout, size cap, no retries."""
    try:
        with httpx.Client(timeout=timeout, follow_redirects=True, transport=transport) as client:
            with client.stream("GET", url) as response:
                response.raise_for_status()
                declared = response.headers.get("content-length")
                if declared and int(declared) > FX_MAX_BODY_BYTES:
                    raise FxSyncError("汇率接口响应超过体积上限")
                chunks: list[bytes] = []
                received = 0
                for chunk in response.iter_bytes():
                    received += len(chunk)
                    if received > FX_MAX_BODY_BYTES:
                        raise FxSyncError("汇率接口响应超过体积上限")
                    chunks.append(chunk)
        return json.loads(b"".join(chunks) or b"null")
    except FxSyncError:
        raise
    except (httpx.HTTPError, OSError, ValueError) as exc:
        LOGGER.warning("汇率接口请求失败（单次请求，不重试）: %s", exc)
        raise FxSyncError(f"汇率接口请求失败：{exc}") from exc


def sync_rates(
    session: Session,
    *,
    fetcher: Callable[[str], Any] | None = None,
    matcher: Callable[[re.Pattern[str], str], str | None] = _regex_search,
) -> dict[str, Any]:
    """One pass over the configured source; never touches a settings version.

    Manual mode and a missing url/rules are self-gated passes (``skipped``).
    A currency the document does not carry keeps its stored rate and shows up
    in ``missing``; a failed request raises ``FxSyncError`` so the runner
    records a failed pass.
    """
    settings = read_fx_settings(session)
    result: dict[str, Any] = {
        "mode": settings["mode"],
        "ok": True,
        "skipped": False,
        "updated": [],
        "missing": [],
        "failed": [],
        "detail": "",
        "checked_at_ms": now_ms(),
    }
    if settings["mode"] != "api":
        result.update({"skipped": True, "detail": "汇率来源是手动填写"})
        return result
    url = str(settings["api_url"] or "")
    rules: dict[str, str] = dict(settings["rules"])
    if not url or not rules:
        result.update({"skipped": True, "detail": "未配置汇率接口或取值规则"})
        return result
    fetch = fetcher or fetch_payload
    payload = fetch(url)
    updates: dict[str, int] = {}
    for currency, rule in sorted(rules.items()):
        value = extract_value(payload, rule, str(settings["extract_mode"]), matcher=matcher)
        rate = to_rate_micro(value)
        if rate is None:
            result["missing"].append(currency)
            continue
        updates[currency] = rate
    if updates:
        prices.set_fx_rates(session, updates, source="api")
    result["updated"] = sorted(updates)
    result["detail"] = summary_text(result)
    return result


def summary_text(result: Mapping[str, Any]) -> str:
    """One Chinese line for the run history and the "立即同步" result panel."""
    if result.get("skipped"):
        return str(result.get("detail") or "跳过：本轮无需执行")
    updated = [str(code) for code in result.get("updated") or []]
    missing = [str(code) for code in result.get("missing") or []]
    parts = [f"更新 {len(updated)} 个币种" + (f"（{'、'.join(updated)}）" if updated else "")]
    if missing:
        parts.append(f"取不到 {'、'.join(missing)}（沿用上一次的汇率）")
    return "；".join(parts)


def last_result(session: Session) -> dict[str, Any]:
    """The previous pass as stored on the jobs row ({} when it never ran)."""
    row = get_job(session, JOB_FX_SYNC)
    if not row.state_json:
        return {}
    try:
        state = json.loads(row.state_json)
    except (TypeError, ValueError):
        return {}
    if not isinstance(state, dict):
        return {}
    stored = state.get(LAST_RESULT_KEY)
    return stored if isinstance(stored, dict) else {}


def store_last_result(session: Session, result: Mapping[str, Any]) -> None:
    """Persist the pass facts the notification center and the page read."""
    row = get_job(session, JOB_FX_SYNC)
    try:
        state = json.loads(row.state_json) if row.state_json else {}
    except (TypeError, ValueError):
        state = {}
    if not isinstance(state, dict):
        state = {}
    state[LAST_RESULT_KEY] = dict(result)
    row.state_json = json.dumps(state, ensure_ascii=False)
    row.updated_at_ms = now_ms()
    session.flush()


def _decode_recent(raw: str | None) -> list[dict[str, Any]]:
    try:
        value = json.loads(raw or "[]")
    except (TypeError, ValueError):
        return []
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, dict)]


def record_manual_run(
    session: Session,
    *,
    ok: bool,
    summary: str,
    started_ms: int,
    error: str = "",
) -> dict[str, Any]:
    """Append one "立即同步" pass to the job's run ring (same shape as the runner).

    The due time is left alone: a manual run must not shift the schedule, but the
    ring and the status are the same facts the system-status page shows.
    """
    finished_ms = max(int(started_ms), now_ms())
    record: dict[str, Any] = {
        "started_at_ms": int(started_ms),
        "finished_at_ms": finished_ms,
        "duration_ms": finished_ms - int(started_ms),
        "ok": bool(ok),
        "skipped": False,
        "summary": " ".join(str(summary or "").split())[:300],
        "manual": True,
    }
    if error:
        record["error"] = " ".join(str(error).split())[:500]
    row = get_job(session, JOB_FX_SYNC)
    recent = _decode_recent(row.recent_runs_json)[-(MAX_RECENT_RUNS - 1) :]
    recent.append(record)
    row.recent_runs_json = json.dumps(recent, ensure_ascii=False)
    row.last_run_at_ms = finished_ms
    row.last_status = "ok" if ok else "error"
    row.consecutive_failures = 0 if ok else int(row.consecutive_failures or 0) + 1
    row.updated_at_ms = finished_ms
    session.flush()
    return record
