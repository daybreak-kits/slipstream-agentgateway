"""Upstream operations beyond CRUD (ticket 09): multi-key, probes, discovery, batch.

ADR-026 多密钥平权: every key in ``upstreams.keys_json`` is an equal credential and the
renderer expands each row into its own AG provider/key file - there is no
primary key, no rotation and no mirror column (the
legacy column is retired; ``_ensure_rows`` materializes it into a real row for
databases that predate this table). Probe rows are append-only so the list can
show the last outcome. ``fetch_models`` (one style) and ``detect_api_style``
(ADR-023 #6 auto-probing) are the network calls, kept module level so tests can
replace them without touching HTTP.
"""

from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.crypto import SecretBox
from l01_core.errors import AppError, ErrorCode
from l01_core.ids import new_id
from l01_core.timeutil import now_ms
from l02_domain.models import ApiStyle, ModelType
from l04_repo.orm import (
    UpstreamModelORM,
    UpstreamORM,
)
from l04_repo.repository import UPSTREAM_MODEL_REPO, UPSTREAM_REPO
from l05_service import audit, models_dev
from l05_service.concurrency import batch_delete_refused, bump

MAX_UPSTREAM_KEYS = 20
PROBE_TIMEOUT_SECONDS = 8.0
#: One wording for the "last key is protected" refusal (ADR-026 ⑥).
LAST_KEY_ERROR = "至少保留一把密钥；如需停止调用请直接停用上游"

#: W10 ticket 33 乙-4: an upstream address only has to be an absolute http(s)
#: URL with a hostname. Intranet hosts, private IPs and localhost stay allowed
#: on purpose (self-hosted deployments point at them constantly).
_UPSTREAM_BASE_URL_ERROR = (
    "上游地址必须是带主机名的绝对 http 或 https 地址（例如 https://api.example.com/v1）；"
    "内网地址与 localhost 可以填写"
)


def validate_base_url(base_url: str) -> str:
    """Validate one upstream base_url, returning it stripped.

    Only the protocol and the presence of a hostname are checked: no DNS
    resolution, no private-address rejection (乙-4 explicitly keeps intranet
    addresses legal).
    """
    stripped = (base_url or "").strip()
    try:
        parsed = urlsplit(stripped)
        hostname = parsed.hostname
    except ValueError:
        raise AppError(ErrorCode.VALIDATION_ERROR, _UPSTREAM_BASE_URL_ERROR) from None
    if parsed.scheme.lower() not in ("http", "https") or not hostname:
        raise AppError(ErrorCode.VALIDATION_ERROR, _UPSTREAM_BASE_URL_ERROR)
    return stripped


# ADR-023 #6: auto-probing order; openai_responses is the disambiguation probe
# that only runs after the openai family /models check succeeded.
DETECT_ORDER: tuple[ApiStyle, ...] = (
    ApiStyle.OPENAI_CHAT,
    ApiStyle.OPENAI_RESPONSES,
    ApiStyle.ANTHROPIC_MESSAGES,
    ApiStyle.GEMINI,
)
# OpenAI floors max_output_tokens at 16; smaller probe requests are rejected.
RESPONSES_PROBE_MAX_TOKENS = 16
_ANTHROPIC_VERSION = "2023-06-01"

# Ticket 05 model probe: one minimal chat per stored model, serial, no persistence.


def get_upstream_or_404(session: Session, upstream_id: str) -> UpstreamORM:
    upstream = UPSTREAM_REPO.get(session, upstream_id)
    if upstream is None:
        raise AppError(ErrorCode.NOT_FOUND, f"上游渠道不存在：{upstream_id}")
    return upstream


@dataclass(slots=True)
class UpstreamKey:
    """One credential stored in the upstream row keys_json list (ADR-026 peers)."""

    id: str
    label: str = ""
    key_enc: str = ""
    key_suffix: str = ""
    created_at_ms: int = 0
    last_test_json: str = ""
    last_test_at_ms: int = 0

    @classmethod
    def from_json(cls, data: dict[str, Any]) -> UpstreamKey:
        return cls(
            id=str(data.get("id") or ""),
            label=str(data.get("label") or ""),
            key_enc=str(data.get("key_enc") or ""),
            key_suffix=str(data.get("key_suffix") or ""),
            created_at_ms=int(data.get("created_at_ms") or 0),
            last_test_json=str(data.get("last_test_json") or ""),
            last_test_at_ms=int(data.get("last_test_at_ms") or 0),
        )

    def as_json(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "label": self.label,
            "key_enc": self.key_enc,
            "key_suffix": self.key_suffix,
            "created_at_ms": self.created_at_ms,
            "last_test_json": self.last_test_json,
            "last_test_at_ms": self.last_test_at_ms,
        }


def _parse_keys(upstream: UpstreamORM) -> list[UpstreamKey]:
    try:
        stored = json.loads(upstream.keys_json or "[]")
    except (TypeError, ValueError):
        return []
    if not isinstance(stored, list):
        return []
    return [UpstreamKey.from_json(item) for item in stored if isinstance(item, dict)]


def _save_keys(
    session: Session,
    upstream: UpstreamORM,
    rows: list[UpstreamKey],
    *,
    advance_version: bool = True,
) -> None:
    upstream.keys_json = json.dumps([row.as_json() for row in rows], ensure_ascii=False)
    if advance_version:
        # 先以数据库原子自增占用版本，再让普通 flush 只写 keys_json。
        bump(upstream)
    else:
        upstream.updated_at_ms = now_ms()
    session.flush()


def _suffix(plaintext: str) -> str:
    return plaintext[-4:] if len(plaintext) > 4 else plaintext


def _mask(suffix: str) -> str:
    return "…" + suffix if suffix else "…"


def _require_actor(actor: str) -> None:
    """Upstream writes/probes always carry an attributable actor (D14 / R23).

    The keyword is required at the signature level; this runtime guard also
    rejects empty/whitespace values before any row, test result or audit write.
    Background/seed callers pass an explicit system actor, never an implicit "".
    """
    audit.require_actor(actor, operation="上游操作")


def key_view(row: UpstreamKey) -> dict[str, Any]:
    """Masked key row plus the last per-key test outcome (ADR-026 ③)."""
    return {
        "id": row.id,
        "label": row.label,
        "masked": _mask(row.key_suffix),
        "key_suffix": row.key_suffix,
        "created_at_ms": row.created_at_ms,
        "last_test": (json.loads(row.last_test_json) if row.last_test_json else None),
        "last_test_at_ms": row.last_test_at_ms,
    }


def _decrypt(secret_box: SecretBox, ciphertext: str) -> str:
    if not ciphertext:
        return ""
    try:
        return secret_box.decrypt(ciphertext)
    except Exception:  # noqa: BLE001 - a corrupt key must not 500 the console
        return ""


def key_rows(upstream: UpstreamORM) -> list[UpstreamKey]:
    """The credential objects of one upstream row (render/list share one order)."""
    return _parse_keys(upstream)


def list_keys(session: Session, upstream: UpstreamORM) -> list[dict[str, Any]]:
    """Masked rows from upstreams.keys_json; stored order is the render order."""
    return [key_view(row) for row in _parse_keys(upstream)]


def key_count(session: Session, upstream: UpstreamORM) -> int:
    """Number of credentials on this upstream row."""
    return len(_parse_keys(upstream))


def _ensure_rows(
    session: Session, upstream: UpstreamORM, secret_box: SecretBox
) -> list[UpstreamKey]:
    """Kept as the one entry point write paths share; no legacy mirror to adopt."""
    return _parse_keys(upstream)


def create_initial_key(
    session: Session, upstream: UpstreamORM, *, api_key: str, secret_box: SecretBox
) -> UpstreamKey:
    """Create the first credential for a freshly created upstream."""
    row = UpstreamKey(
        id=new_id("upk"),
        label="密钥 1",
        key_enc=secret_box.encrypt(api_key),
        key_suffix=_suffix(api_key),
        created_at_ms=now_ms(),
    )
    _save_keys(session, upstream, [*_parse_keys(upstream), row], advance_version=False)
    return row


def _resolve(rows: list[UpstreamKey], key_id: str) -> UpstreamKey:
    for row in rows:
        if row.id == key_id:
            return row
    raise AppError(ErrorCode.NOT_FOUND, f"上游密钥不存在：{key_id}")


def add_key(
    session: Session,
    upstream: UpstreamORM,
    *,
    label: str,
    api_key: str,
    secret_box: SecretBox,
    actor: str,
) -> UpstreamKey:
    """Add one equal credential (ADR-026: no primary semantics)."""
    _require_actor(actor)
    rows = _ensure_rows(session, upstream, secret_box)
    if len(rows) >= MAX_UPSTREAM_KEYS:
        raise AppError(
            ErrorCode.CONFLICT,
            f"每个上游最多 {MAX_UPSTREAM_KEYS} 把密钥",
            details={"limit": MAX_UPSTREAM_KEYS},
        )
    for row in rows:
        if _decrypt(secret_box, row.key_enc) == api_key:
            raise AppError(ErrorCode.CONFLICT, "该密钥已存在，未重复添加")
    row = UpstreamKey(
        id=new_id("upk"),
        label=label,
        key_enc=secret_box.encrypt(api_key),
        key_suffix=_suffix(api_key),
        created_at_ms=now_ms(),
    )
    _save_keys(session, upstream, [*rows, row])
    audit.write_audit(
        session,
        actor=actor,
        action="add_key",
        entity_type="upstream",
        entity_id=upstream.id,
        detail_json=json.dumps({"key_id": row.id}),
    )
    return row


def update_key(
    session: Session,
    upstream: UpstreamORM,
    key_id: str,
    *,
    label: str | None = None,
    secret_box: SecretBox,
    actor: str,
) -> UpstreamKey:
    """Rename one credential; label is the only editable field (ADR-026 ②)."""
    _require_actor(actor)
    rows = _ensure_rows(session, upstream, secret_box)
    row = _resolve(rows, key_id)
    if label is not None:
        row.label = label
    _save_keys(session, upstream, rows)
    audit.write_audit(
        session,
        actor=actor,
        action="update_key",
        entity_type="upstream",
        entity_id=upstream.id,
        detail_json=json.dumps({"key_id": row.id}),
    )
    return row


def replace_key(
    session: Session,
    upstream: UpstreamORM,
    key_id: str,
    *,
    label: str,
    api_key: str,
    secret_box: SecretBox,
    actor: str,
) -> UpstreamKey:
    """Replace one credential in place, atomically, without a no-key window.

    Add-new-then-delete-old is the safe rotation order: the row keeps its
    position/identity in the list, the config is applied once, and the
    last-key protection is irrelevant because the count never drops.
    """
    _require_actor(actor)
    rows = _ensure_rows(session, upstream, secret_box)
    old = _resolve(rows, key_id)
    if _decrypt(secret_box, old.key_enc) == api_key:
        raise AppError(ErrorCode.CONFLICT, "新密钥与当前密钥相同，未替换")
    for row in rows:
        if row.id != key_id and _decrypt(secret_box, row.key_enc) == api_key:
            raise AppError(ErrorCode.CONFLICT, "该密钥已存在，未重复添加")
    replacement = UpstreamKey(
        id=new_id("upk"),
        label=label or old.label,
        key_enc=secret_box.encrypt(api_key),
        key_suffix=_suffix(api_key),
        created_at_ms=now_ms(),
    )
    _save_keys(
        session,
        upstream,
        [replacement if row.id == key_id else row for row in rows],
    )
    audit.write_audit(
        session,
        actor=actor,
        action="replace_key",
        entity_type="upstream",
        entity_id=upstream.id,
        detail_json=json.dumps({"key_id": old.id, "new_key_id": replacement.id}),
    )
    return replacement


def delete_key(
    session: Session,
    upstream: UpstreamORM,
    key_id: str,
    *,
    secret_box: SecretBox,
    actor: str,
) -> None:
    """Delete one credential; the last remaining key is protected (ADR-026 ⑥)."""
    _require_actor(actor)
    rows = _ensure_rows(session, upstream, secret_box)
    _resolve(rows, key_id)
    if len(rows) <= 1:
        raise AppError(ErrorCode.CONFLICT, LAST_KEY_ERROR)
    _save_keys(session, upstream, [row for row in rows if row.id != key_id])
    audit.write_audit(
        session,
        actor=actor,
        action="delete_key",
        entity_type="upstream",
        entity_id=upstream.id,
        detail_json=json.dumps({"key_id": key_id}),
    )


def unique_ids(ids: list[str]) -> list[str]:
    """Request order, duplicates dropped (batch verbs treat ids as a set)."""
    seen: set[str] = set()
    ordered: list[str] = []
    for item in ids:
        if item in seen:
            continue
        seen.add(item)
        ordered.append(item)
    return ordered


def batch_delete_keys(
    session: Session,
    upstream: UpstreamORM,
    *,
    ids: list[str],
    secret_box: SecretBox,
    actor: str,
) -> dict[str, Any]:
    """Delete a set of credentials all-or-nothing; the last key stays a 409.

    The whole set is checked before anything is written: a stale id or a batch
    that would delete the last key rejects every row with one 409 and nothing is
    deleted (ADR-026 ⑥, ADR-027 修订注记). The success shape is unchanged.
    """
    _require_actor(actor)
    rows = _ensure_rows(session, upstream, secret_box)
    by_id = {row.id: row for row in rows}
    requested = unique_ids(ids)
    missing = [key_id for key_id in requested if key_id not in by_id]
    would_keep_nothing = not missing and len(requested) == len(rows)
    if missing or would_keep_nothing:
        items: list[dict[str, Any]] = []
        for key_id in requested:
            if key_id not in by_id:
                items.append({"key_id": key_id, "ok": False, "error": "密钥不存在"})
            elif would_keep_nothing:
                items.append({"key_id": key_id, "ok": False, "error": LAST_KEY_ERROR})
        reasons: list[str] = []
        if missing:
            reasons.append(f"{len(missing)} 把已不存在")
        if would_keep_nothing:
            reasons.append(f"这批会把密钥删光，{LAST_KEY_ERROR}")
        raise AppError(
            ErrorCode.CONFLICT,
            "批量删除密钥没有执行，一把都没有删：" + "；".join(reasons),
            details={"items": items},
        )
    _save_keys(session, upstream, [row for row in rows if row.id not in set(requested)])
    audit.write_audit(
        session,
        actor=actor,
        action="batch_delete_keys",
        entity_type="upstream",
        entity_id=upstream.id,
        detail_json=json.dumps({"deleted": requested}),
    )
    items = [{"key_id": key_id, "ok": True} for key_id in requested]
    return {"items": items, "deleted": len(requested)}


def _test_targets(rows: list[UpstreamKey], key_ids: list[str] | None) -> list[UpstreamKey]:
    """Rows one key test should probe (W8 ticket 04).

    None = every row (the detail page's test-all button). An explicit list keeps
    request order, drops repeats and rejects an unknown id with VALIDATION_ERROR
    BEFORE any request, so a bad batch never probes or persists a partial set;
    the row/batch entry points share this resolver instead of filtering twice.
    """
    if key_ids is None:
        return rows
    by_id = {row.id: row for row in rows}
    targets: list[UpstreamKey] = []
    seen: set[str] = set()
    for key_id in key_ids:
        if key_id in seen:
            continue
        row = by_id.get(key_id)
        if row is None:
            raise AppError(ErrorCode.VALIDATION_ERROR, f"密钥不存在：{key_id}")
        seen.add(key_id)
        targets.append(row)
    return targets


def test_keys(
    session: Session,
    upstream: UpstreamORM,
    *,
    secret_box: SecretBox,
    api_style_override: str | None = None,
    key_ids: list[str] | None = None,
    actor: str,
) -> dict[str, Any]:
    """Probe this upstream's keys against its base_url (ADR-026 ③).

    W8 ticket 04: key_ids scopes the probe to the requested rows - the key
    table's row test sends one id, its multi-select batch sends the set, and
    None keeps the detail page's test-all behaviour. Every scope reuses this one
    loop. One minimal authenticated GET per target row; the outcome lands on the
    row (last_test_json/last_test_at_ms) and in the response. Network failures
    are outcomes, not raises.
    """
    _require_actor(actor)
    requested = api_style_override or upstream.api_style
    try:
        ApiStyle(requested)
    except ValueError:
        raise AppError(
            ErrorCode.VALIDATION_ERROR, f"不支持的 api_style：{requested}（可选值见接口文档）"
        ) from None
    rows = _ensure_rows(session, upstream, secret_box)
    targets = _test_targets(rows, key_ids)
    items: list[dict[str, Any]] = []
    for row in targets:
        api_key = _decrypt(secret_box, row.key_enc)
        status_code: int = 0
        _models: list[str] = []
        latency_ms: int = 0
        error = ""
        try:
            status_code, _models, latency_ms = fetch_models(
                base_url=upstream.base_url,
                api_style=requested,
                api_key=api_key,
            )
            if not 200 <= status_code < 300:
                error = f"上游返回 HTTP {status_code}"
        except httpx.TimeoutException:
            latency_ms = int(PROBE_TIMEOUT_SECONDS * 1000)
            error = f"请求超时（{int(PROBE_TIMEOUT_SECONDS)} 秒）"
        except httpx.HTTPError as exc:
            error = f"连接失败：{exc}"
        items.append(
            {
                "key_id": row.id,
                "ok": 200 <= status_code < 300,
                "status_code": status_code,
                "latency_ms": latency_ms,
                "error": error,
            }
        )
        row.last_test_json = json.dumps(items[-1], ensure_ascii=False)
        row.last_test_at_ms = now_ms()
    _save_keys(session, upstream, rows, advance_version=False)
    session.flush()
    audit.write_audit(
        session,
        actor=actor,
        action="test_keys",
        entity_type="upstream",
        entity_id=upstream.id,
        detail_json=json.dumps({"ok": sum(1 for item in items if item["ok"]), "total": len(items)}),
    )
    return {"upstream_id": upstream.id, "api_style": requested, "items": items}


def _probe_url(base_url: str) -> str:
    trimmed = base_url.strip()
    if trimmed.endswith("#"):
        return trimmed[:-1]
    return trimmed.rstrip("/") + "/models"


def _auth_headers(api_style: str, api_key: str) -> dict[str, str]:
    if not api_key:
        return {}
    if api_style == ApiStyle.ANTHROPIC_MESSAGES:
        return {"x-api-key": api_key, "anthropic-version": "2023-06-01"}
    if api_style == ApiStyle.GEMINI:
        return {"x-goog-api-key": api_key}
    return {"Authorization": f"Bearer {api_key}"}


def _model_ids(payload: object) -> list[str]:
    found: list[str] = []
    if isinstance(payload, dict):
        data = payload.get("data")
        models = payload.get("models")
        entries = data if isinstance(data, list) else models if isinstance(models, list) else []
        for item in entries:
            name: object = item.get("id") or item.get("name") if isinstance(item, dict) else item
            if isinstance(name, str) and name.strip():
                found.append(name.strip().removeprefix("models/"))
    elif isinstance(payload, list):
        for item in payload:
            if isinstance(item, str) and item.strip():
                found.append(item.strip())
    return sorted(set(found))


def fetch_models(
    *,
    base_url: str,
    api_style: str,
    api_key: str,
    timeout_s: float = PROBE_TIMEOUT_SECONDS,
) -> tuple[int, list[str], int]:
    """GET <base>/models; returns (http_status, model ids, latency_ms)."""
    started = time.perf_counter()
    with httpx.Client(timeout=timeout_s, follow_redirects=True) as client:
        response = client.get(_probe_url(base_url), headers=_auth_headers(api_style, api_key))
    latency_ms = int((time.perf_counter() - started) * 1000)
    try:
        payload: object = response.json()
    except ValueError:
        payload = None
    return response.status_code, _model_ids(payload), latency_ms


# --- ADR-023 #6 protocol auto-detection -------------------------------------


def _probe_request(
    method: str,
    url: str,
    *,
    headers: dict[str, str],
    json_body: dict | None = None,
    timeout_s: float = PROBE_TIMEOUT_SECONDS,
) -> tuple[int, object | None, int]:
    """One detection HTTP call; returns (http_status, decoded JSON or None, latency_ms)."""
    started = time.perf_counter()
    with httpx.Client(timeout=timeout_s, follow_redirects=True) as client:
        response = client.request(method, url, headers=headers, json=json_body)
    latency_ms = int((time.perf_counter() - started) * 1000)
    try:
        return response.status_code, response.json(), latency_ms
    except ValueError:
        return response.status_code, None, latency_ms


def _pinned_url(base_url: str) -> str | None:
    """A '#' suffix pins the models endpoint exactly (same convention as _probe_url)."""
    trimmed = base_url.strip()
    return trimmed[:-1] if trimmed.endswith("#") else None


def _models_urls(base_url: str, *, version: str = "v1") -> list[str]:
    """Candidate model-list URLs for one auth family.

    A base that already carries a version segment (…/v1, …/v1beta) gets /models
    appended; otherwise the protocol's canonical version path is tried first and
    the plain /models legacy layout second.
    """
    pinned = _pinned_url(base_url)
    if pinned is not None:
        return [pinned]
    trimmed = base_url.strip().rstrip("/")
    if re.fullmatch(r"v\d+[^/]*", trimmed.rsplit("/", 1)[-1]):
        return [trimmed + "/models"]
    return [f"{trimmed}/{version}/models", trimmed + "/models"]


def _endpoint_url(base_url: str, path: str) -> str:
    """Join a sub-path (responses) keeping an existing /vN segment if present."""
    trimmed = base_url.strip().rstrip("/")
    if re.fullmatch(r"v\d+[^/]*", trimmed.rsplit("/", 1)[-1]):
        return trimmed + "/" + path
    return trimmed + f"/v1/{path}"


def _miss_detail(status: int, payload: object, expected: str) -> str:
    if 200 <= status < 300:
        return f"HTTP {status} 但响应缺少 {expected} 数组"
    return f"HTTP {status}"


def _detection_failure_message(steps: list[dict[str, Any]]) -> str:
    parts: list[str] = []
    for protocol in DETECT_ORDER:
        attempts = [step for step in steps if step["protocol"] == protocol]
        if attempts:
            last = attempts[-1]
            detail = last["detail"] or f"HTTP {last['http_status']}"
            parts.append(f"{protocol}: {detail}")
        else:
            parts.append(f"{protocol}: 未尝试")
    return "四种协议均未命中，无法自动识别接口风格：" + "；".join(parts)


def _detection_message(result: dict[str, Any]) -> str:
    """Probe-row payload for an auto run: source + resolved style + every step.

    last_probe_json has no separate steps column (and must not grow one), so the structured
    detection record lives in the free-text message field as JSON.
    """
    return json.dumps(
        {"source": "auto", "resolved": result["protocol"], "steps": result["steps"]},
        ensure_ascii=False,
    )


def detect_api_style(
    *, base_url: str, api_key: str, timeout_s: float = PROBE_TIMEOUT_SECONDS
) -> dict[str, Any]:
    """Probe an upstream in ADR-023 #6 order; first match wins, nothing raises.

    openai_chat: GET /v1/models with Bearer, 2xx plus a data array means the
    openai family; openai_responses is then disambiguated with one minimal POST
    /v1/responses (accepted -> responses, anything else -> chat). anthropic
    retries /models with x-api-key + anthropic-version; gemini tries /v1beta/
    models with x-goog-api-key (header keeps the key out of URLs). Every attempt
    is recorded with order, protocol, HTTP status and latency.
    """
    steps: list[dict[str, Any]] = []
    started = time.perf_counter()

    def record(
        protocol: str,
        method: str,
        url: str,
        *,
        ok: bool,
        detail: str = "",
        http_status: int = 0,
        latency_ms: int = 0,
    ) -> None:
        steps.append(
            {
                "order": len(steps) + 1,
                "protocol": str(protocol),
                "method": method,
                "url": url,
                "http_status": http_status,
                "latency_ms": latency_ms,
                "ok": ok,
                "detail": detail,
            }
        )

    def attempt(
        protocol: str,
        method: str,
        url: str,
        headers: dict[str, str],
        json_body: dict | None = None,
        expect: str | None = None,
    ) -> tuple[bool, object | None]:
        """Run one attempt and record it; network errors are outcomes, not raises.

        expect names the JSON key that must hold a list for a shape hit
        (data/models); None accepts any 2xx (used for the responses probe).
        """
        try:
            status, payload, latency_ms = _probe_request(
                method, url, headers=headers, json_body=json_body, timeout_s=timeout_s
            )
        except httpx.HTTPError as exc:
            record(protocol, method, url, ok=False, detail=f"连接失败：{exc}")
            return False, None
        shaped = expect is None or (
            isinstance(payload, dict) and isinstance(payload.get(expect), list)
        )
        ok = 200 <= status < 300 and shaped
        if ok:
            detail = ""
        elif 200 <= status < 300:
            detail = _miss_detail(status, payload, expect or "")
        else:
            detail = f"HTTP {status}"
        record(
            protocol,
            method,
            url,
            ok=ok,
            detail=detail,
            http_status=status,
            latency_ms=latency_ms,
        )
        return ok, payload

    bearer = {"Authorization": f"Bearer {api_key}"} if api_key else {}

    # 1) openai family via /models with Bearer auth.
    for url in _models_urls(base_url):
        ok, payload = attempt(ApiStyle.OPENAI_CHAT, "GET", url, bearer, expect="data")
        if not ok:
            continue
        models_seen = _model_ids(payload)
        # 2) chat vs responses: one minimal /responses call decides.
        if _pinned_url(base_url) is not None:
            record(
                ApiStyle.OPENAI_RESPONSES,
                "POST",
                url,
                ok=False,
                detail="base_url 以 # 锁定了模型端点，无法探测 /responses，按 openai_chat 处理",
            )
            protocol = ApiStyle.OPENAI_CHAT
        else:
            responses_url = _endpoint_url(base_url, "responses")
            probe_body = {
                "model": models_seen[0] if models_seen else "gpt-4o-mini",
                "input": "ping",
                "max_output_tokens": RESPONSES_PROBE_MAX_TOKENS,
            }
            accepted, _ = attempt(
                ApiStyle.OPENAI_RESPONSES, "POST", responses_url, bearer, probe_body
            )
            if not accepted:
                steps[-1]["detail"] = (steps[-1]["detail"] or "失败") + "；按 openai_chat 处理"
            protocol = ApiStyle.OPENAI_RESPONSES if accepted else ApiStyle.OPENAI_CHAT
        return {
            "protocol": str(protocol),
            "steps": steps,
            "models": models_seen,
            "message": f"自动探测命中 {protocol}",
            "latency_ms": int((time.perf_counter() - started) * 1000),
        }

    # 3) anthropic messages via /models with x-api-key + anthropic-version.
    anthropic_headers = {"anthropic-version": _ANTHROPIC_VERSION}
    if api_key:
        anthropic_headers["x-api-key"] = api_key
    for url in _models_urls(base_url):
        ok, payload = attempt(
            ApiStyle.ANTHROPIC_MESSAGES, "GET", url, anthropic_headers, expect="data"
        )
        if ok:
            return {
                "protocol": str(ApiStyle.ANTHROPIC_MESSAGES),
                "steps": steps,
                "models": _model_ids(payload),
                "message": f"自动探测命中 {ApiStyle.ANTHROPIC_MESSAGES}",
                "latency_ms": int((time.perf_counter() - started) * 1000),
            }

    # 4) gemini via /v1beta/models with x-goog-api-key.
    gemini_headers = {"x-goog-api-key": api_key} if api_key else {}
    for url in _models_urls(base_url, version="v1beta"):
        ok, payload = attempt(ApiStyle.GEMINI, "GET", url, gemini_headers, expect="models")
        if ok:
            return {
                "protocol": str(ApiStyle.GEMINI),
                "steps": steps,
                "models": _model_ids(payload),
                "message": f"自动探测命中 {ApiStyle.GEMINI}",
                "latency_ms": int((time.perf_counter() - started) * 1000),
            }

    return {
        "protocol": None,
        "steps": steps,
        "models": [],
        "message": _detection_failure_message(steps),
        "latency_ms": int((time.perf_counter() - started) * 1000),
    }


@dataclass(slots=True)
class ProbeRecord:
    """The single last probe result stored in upstreams.last_probe_json."""

    id: str
    kind: str
    status: str
    http_status: int
    latency_ms: int
    message: str
    model_count: int
    models: list[str]
    tested_at_ms: int
    steps: list[dict[str, Any]] = field(default_factory=list)

    def as_json(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "status": self.status,
            "http_status": self.http_status,
            "latency_ms": self.latency_ms,
            "message": self.message,
            "model_count": self.model_count,
            "models": self.models,
            "tested_at_ms": self.tested_at_ms,
            "steps": self.steps,
        }

    @classmethod
    def from_json(cls, data: dict[str, Any]) -> ProbeRecord:
        models = data.get("models")
        steps = data.get("steps")
        return cls(
            id=str(data.get("id") or ""),
            kind=str(data.get("kind") or "connection"),
            status=str(data.get("status") or "unknown"),
            http_status=int(data.get("http_status") or 0),
            latency_ms=int(data.get("latency_ms") or 0),
            message=str(data.get("message") or ""),
            model_count=int(data.get("model_count") or 0),
            models=[str(item) for item in models] if isinstance(models, list) else [],
            tested_at_ms=int(data.get("tested_at_ms") or 0),
            steps=[step for step in steps if isinstance(step, dict)]
            if isinstance(steps, list)
            else [],
        )


def _store_probe(session: Session, upstream: UpstreamORM, record: ProbeRecord) -> None:
    # Machine write (spec 106): a probe/balance/fx result must never move the
    # version an editor holds, or every background probe would 409 a page.
    upstream.last_probe_json = json.dumps(record.as_json(), ensure_ascii=False)
    upstream.updated_at_ms = now_ms()
    session.flush()


def _detection_row(*, upstream_id: str, kind: str, result: dict[str, Any]) -> ProbeRecord:
    """Probe record for one detection run; steps JSON rides in message (no new column)."""
    ok_steps = [step for step in result["steps"] if step["ok"]]
    return ProbeRecord(
        id=new_id("upr"),
        kind=kind,
        status="ok" if result["protocol"] else "error",
        http_status=ok_steps[-1]["http_status"] if ok_steps else 0,
        latency_ms=result["latency_ms"],
        message=_detection_message(result),
        model_count=len(result["models"]),
        models=list(result["models"]),
        tested_at_ms=now_ms(),
        steps=list(result["steps"]),
    )


def resolve_auto_style(
    session: Session,
    *,
    upstream_id: str,
    base_url: str,
    api_key: str,
    probe_sink: list[ProbeRecord] | None = None,
) -> str:
    """Resolve api_style="auto" to a concrete style before anything is stored.

    Runs the detection sequence, records it as a probe row (kind="detect") and
    raises 422 with one failure line per protocol when nothing matched.
    """
    result = detect_api_style(base_url=base_url, api_key=api_key)
    record = _detection_row(upstream_id=upstream_id, kind="detect", result=result)
    upstream = session.get(UpstreamORM, upstream_id)
    if upstream is not None:
        _store_probe(session, upstream, record)
    elif probe_sink is not None:
        # The row does not exist yet (create flow): hand the record back so the
        # caller can persist it right after the INSERT, instead of losing it.
        probe_sink.append(record)
    session.flush()
    if result["protocol"] is None:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            result["message"],
            details={"protocol_source": "auto", "probe_steps": result["steps"]},
        )
    return result["protocol"]


def probe_source(session: Session, upstream_id: str, api_style: str) -> str:
    """How the current style was determined: the latest detection's verdict.

    "auto" only when the most recent probe row carries an auto-detection record
    that resolved to exactly the stored style; anything else reads as manual.
    """
    row = latest_probe(session, upstream_id)
    if row is None:
        return "manual"
    try:
        meta = json.loads(row.message)
    except ValueError:
        return "manual"
    if isinstance(meta, dict) and meta.get("source") == "auto":
        return "auto" if meta.get("resolved") == api_style else "manual"
    return "manual"


def probe_view(row: ProbeRecord) -> dict[str, Any]:
    return {
        "id": row.id,
        "kind": row.kind,
        "status": row.status,
        "http_status": row.http_status,
        "latency_ms": row.latency_ms,
        "message": row.message,
        "model_count": row.model_count,
        "models": list(row.models),
        "tested_at_ms": row.tested_at_ms,
    }


def latest_probe(session: Session, upstream_id: str) -> ProbeRecord | None:
    upstream = session.get(UpstreamORM, upstream_id)
    if upstream is None or not upstream.last_probe_json:
        return None
    try:
        stored = json.loads(upstream.last_probe_json)
    except (TypeError, ValueError):
        return None
    return ProbeRecord.from_json(stored) if isinstance(stored, dict) else None


def probe_key_plaintext(
    session: Session,
    upstream: UpstreamORM,
    *,
    secret_box: SecretBox,
    key_id: str | None = None,
) -> str:
    """The credential used for one probe (ADR-026 ③: any one credential works).

    Named "probe_*" on purpose: ADR-026 retired the "primary key" concept, and
    keys are equal peers. This helper only picks the credential for a
    connectivity/discovery probe - the named key row, else the first row.
    """
    rows = _ensure_rows(session, upstream, secret_box)
    if not rows:
        return ""
    selected = _resolve(rows, key_id) if key_id else rows[0]
    return _decrypt(secret_box, selected.key_enc)


def probe(
    session: Session,
    upstream: UpstreamORM,
    *,
    kind: str,
    key_id: str | None,
    secret_box: SecretBox,
    actor: str,
    api_style_override: str | None = None,
) -> dict[str, Any]:
    """Run one probe (kind test|discover) and append its record.

    api_style_override (request body) may be a concrete style for this call only,
    or "auto" to run the ADR-023 detection; nothing here ever persists "auto".
    The response adds protocol / protocol_source / probe_steps on top of the
    historical probe_view keys.
    """
    _require_actor(actor)
    api_key = probe_key_plaintext(session, upstream, secret_box=secret_box, key_id=key_id)
    requested = api_style_override or upstream.api_style
    try:
        ApiStyle(requested)
    except ValueError:
        raise AppError(
            ErrorCode.VALIDATION_ERROR, f"不支持的 api_style：{requested}（可选值见接口文档）"
        ) from None
    if requested == ApiStyle.AUTO:
        result = detect_api_style(base_url=upstream.base_url, api_key=api_key)
        record = _detection_row(upstream_id=upstream.id, kind=kind, result=result)
        protocol, steps, source = result["protocol"], result["steps"], "auto"
        detection_message = result["message"]
    else:
        started = time.perf_counter()
        try:
            http_status, models, latency_ms = fetch_models(
                base_url=upstream.base_url,
                api_style=requested,
                api_key=api_key,
            )
            if 200 <= http_status < 300:
                status, message = "ok", ""
            else:
                status = "error"
                message = f"上游返回 HTTP {http_status}"
                if http_status == 401 and not api_key:
                    message += "（本次请求没有携带密钥）"
        except httpx.TimeoutException:
            http_status, models = 0, []
            latency_ms = int((time.perf_counter() - started) * 1000)
            status, message = "timeout", f"请求超时（{int(PROBE_TIMEOUT_SECONDS)} 秒）"
        except httpx.HTTPError as exc:
            http_status, models = 0, []
            latency_ms = int((time.perf_counter() - started) * 1000)
            status, message = "error", f"连接失败：{exc}"
        record = ProbeRecord(
            id=new_id("upr"),
            kind=kind,
            status=status,
            http_status=http_status,
            latency_ms=latency_ms,
            message=message,
            model_count=len(models),
            models=list(models),
            tested_at_ms=now_ms(),
        )
        protocol, source = requested, "manual"
        steps = [
            {
                "order": 1,
                "protocol": requested,
                "method": "GET",
                "url": _probe_url(upstream.base_url),
                "http_status": http_status,
                "latency_ms": latency_ms,
                "ok": status == "ok",
                "detail": message,
            }
        ]
    _store_probe(session, upstream, record)
    audit.write_audit(
        session,
        actor=actor,
        action="probe_" + kind,
        entity_type="upstream",
        entity_id=upstream.id,
        detail_json=json.dumps({"status": record.status, "model_count": record.model_count}),
    )
    view = probe_view(record)
    view["protocol"] = protocol
    view["protocol_source"] = source
    view["probe_steps"] = steps
    if requested == ApiStyle.AUTO:
        # the row keeps the structured JSON (probe_source reads it back); the
        # response shows the human summary line instead of the blob
        view["message"] = detection_message
    return view


def import_models(
    session: Session,
    upstream: UpstreamORM,
    *,
    names: list[str],
    model_type: str,
    actor: str,
) -> dict[str, list[Any]]:
    _require_actor(actor)
    try:
        ModelType(model_type)
    except ValueError:
        raise AppError(
            ErrorCode.VALIDATION_ERROR, f"不支持的 model_type：{model_type}（可选值见接口文档）"
        ) from None
    existing = {
        row.name
        for row in session.scalars(
            select(UpstreamModelORM).where(UpstreamModelORM.upstream_id == upstream.id)
        ).all()
    }
    created: list[str] = []
    created_rows: list[UpstreamModelORM] = []
    skipped: list[str] = []
    errors: list[dict[str, str]] = []
    for raw in names:
        name = (raw or "").strip()
        if not name:
            continue
        if len(name) > 255:
            errors.append({"name": name, "message": "模型名超过 255 字符"})
            continue
        if name in existing:
            skipped.append(name)
            continue
        model = UpstreamModelORM(
            id=new_id("umdl"),
            upstream_id=upstream.id,
            name=name,
            model_type=model_type,
            created_at_ms=now_ms(),
        )
        UPSTREAM_MODEL_REPO.add(session, model)
        session.flush()
        from l05_service import auto_public

        auto_public.ensure_auto_public_model(session, model, actor=actor)
        existing.add(name)
        created.append(name)
        created_rows.append(model)
    # W11 feedback: newly imported models are matched against the stored
    # models.dev snapshot immediately (disk only; blank keys only).
    adopted = (
        models_dev.adopt_rows_from_cache(session, created_rows)
        if created_rows
        else {"filled_models": 0, "filled_keys": 0}
    )
    audit.write_audit(
        session,
        actor=actor,
        action="import_models",
        entity_type="upstream",
        entity_id=upstream.id,
        detail_json=json.dumps(
            {
                "created": len(created),
                "skipped": len(skipped),
                "adopted_models": adopted["filled_models"],
                "adopted_keys": adopted["filled_keys"],
            }
        ),
    )
    return {"created": created, "skipped": skipped, "errors": errors}


def upstream_delete_blocker(session: Session, upstream: UpstreamORM) -> AppError | None:
    """The 409 when a hand-authored public model still routes to one of the models.

    Auto direct-call rows are owned by the upstream models (W9) and are pruned by
    the delete, so they must never block it; only hand-authored references do.
    Read-only: the batch delete runs this for every id before deleting anything.
    """
    from l05_service import auto_public

    models = list(
        session.scalars(
            select(UpstreamModelORM).where(UpstreamModelORM.upstream_id == upstream.id)
        ).all()
    )
    if not models:
        return None
    references = auto_public.hand_authored_references(session, [model.id for model in models])
    if not references:
        return None
    referenced = {ref.upstream_model_id for ref in references}
    names = sorted(model.name for model in models if model.id in referenced)
    return AppError(
        ErrorCode.CONFLICT,
        "上游模型仍被公开模型引用，不能删除",
        details={"models": names, "target_count": len(references)},
    )


def delete_upstream(session: Session, upstream_id: str, *, actor: str) -> None:
    """Delete an upstream unless a public model target references one of its models."""
    _require_actor(actor)
    upstream = get_upstream_or_404(session, upstream_id)
    models = list(
        session.scalars(
            select(UpstreamModelORM).where(UpstreamModelORM.upstream_id == upstream.id)
        ).all()
    )
    # W9: auto direct-call rows are removed with their upstream model; only
    # hand-authored references still block deletion.
    from l05_service import auto_public

    # A14: manual/detached-custom references block before any managed auto row
    # is removed, so a rejected delete mutates nothing even inside one session.
    blocker = upstream_delete_blocker(session, upstream)
    if blocker is not None:
        raise blocker
    for model in models:
        auto_public.remove_for_upstream_model(session, model.id)
    # W6 ticket 70 / ADR-033: each model's usage history is cleaned by the
    # background job; this request only removes configuration rows.
    from l05_service import usage_cleanup

    for model in models:
        usage_cleanup.queue_event_cleanup(
            session,
            column="upstream_model_id",
            value=model.id,
            label="上游模型 " + model.name,
        )
        UPSTREAM_MODEL_REPO.delete(session, model)
    UPSTREAM_REPO.delete(session, upstream)
    session.flush()
    audit.write_audit(
        session, actor=actor, action="delete", entity_type="upstream", entity_id=upstream_id
    )


def _delete_failure(exc: AppError, upstream: UpstreamORM) -> dict[str, Any]:
    """One failed row of an all-or-nothing batch delete.

    Repeats the single-delete 409 plus the models it names, so the batch message
    can say which row blocked the batch without another query.
    """
    names = [str(name) for name in exc.details.get("models") or []]
    message = f"{exc.message}（{'、'.join(names)}）" if names else exc.message
    return {
        "id": upstream.id,
        "name": upstream.name,
        "code": exc.code.value,
        "message": message,
        "details": dict(exc.details),
    }


def batch_upstreams(session: Session, *, ids: list[str], action: str, actor: str) -> dict[str, Any]:
    """Enable/disable per id (per-item report); delete is all-or-nothing.

    Enable/disable keep reporting row by row. A delete first checks every id -
    stale ids and hand-authored references reject the whole batch with one 409
    and nothing is deleted (ADR-027 修订注记).
    """
    _require_actor(actor)
    changed: list[str] = []
    missing: list[str] = []
    failed: list[dict[str, Any]] = []
    if action == "delete":
        for upstream_id in unique_ids(ids):
            upstream = UPSTREAM_REPO.get(session, upstream_id)
            if upstream is None:
                missing.append(upstream_id)
                continue
            blocker = upstream_delete_blocker(session, upstream)
            if blocker is not None:
                failed.append(_delete_failure(blocker, upstream))
        if failed or missing:
            raise batch_delete_refused("上游渠道", failed, missing)
    seen: set[str] = set()
    for upstream_id in ids:
        if upstream_id in seen:
            continue
        seen.add(upstream_id)
        upstream = UPSTREAM_REPO.get(session, upstream_id)
        if upstream is None:
            missing.append(upstream_id)
            continue
        if action == "delete":
            delete_upstream(session, upstream_id, actor=actor)
        else:
            upstream.enabled = action == "enable"
            # 批量启停是人工编辑：版本必须在 flush 前原子推进。
            bump(upstream)
            audit.write_audit(
                session,
                actor=actor,
                action=action,
                entity_type="upstream",
                entity_id=upstream.id,
            )
        changed.append(upstream_id)
    session.flush()
    return {"changed": changed, "missing": missing, "failed": failed, "action": action}
