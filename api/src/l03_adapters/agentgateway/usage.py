"""Read-only incremental usage reader over the agentgateway request_logs SQLite.

The binary owns that database; we only open it read-only and assert the expected
schema first (ADR-001 upgrade gate: schema breakage must fail loudly). E6 fixed
the real shape: table request_logs with 26 columns; the incremental cursor is
the composite (started_at, id) - both lexicographic/numeric safe - never a bare
id. Cache columns (cache_read_input_tokens / cache_creation_input_tokens) are
read raw; billing folds them into input per the conservative lead rule.
USD cost stays untouched: with no modelCatalog AG reports cost=None (E10), so
the control plane prices everything itself.

The cursor is a position in an append-only log, so it only reads forward. A
gateway restart that rebuilds its store (ids restart, timestamps can land behind
the saved position) used to make every new row unreadable (research R05-006);
_effective_position re-anchors the cursor when the log no longer supports it.
"""

from __future__ import annotations

import base64
import binascii
import json
import logging
import os
import sqlite3
from datetime import UTC, datetime, timedelta, tzinfo
from typing import Any

from l01_core.errors import AppError, ErrorCode
from l02_domain.models import UsageAttemptFact, UsageEvent
from l02_domain.redaction import redacted_body_prefix
from l03_adapters.agentgateway.correlation import attempt_key
from l03_adapters.agentgateway.providers import PROTOCOL_PROVIDER_NAMES
from l03_adapters.spi import UsageCursor, UsagePage

logger = logging.getLogger(__name__)

#: Full request_logs contract from P0 experiment E6 (agentgateway 1.7.0). Any
#: removal breaks ingestion and must fail the upgrade gate; additions are fine.
EXPECTED_REQUEST_LOG_COLUMNS: frozenset[str] = frozenset(
    {
        "id",
        "started_at",
        "completed_at",
        "duration_ms",
        "trace_id",
        "span_id",
        "http_status",
        "error",
        "gen_ai_operation_name",
        "gen_ai_provider_name",
        "gen_ai_request_model",
        "gen_ai_response_model",
        "input_tokens",
        "output_tokens",
        "total_tokens",
        "cost",
        "agentgateway_user",
        "agentgateway_group",
        "user_agent_name",
        "has_payload",
        "attributes_json",
        "cache_read_input_tokens",
        "cache_creation_input_tokens",
        "reasoning_tokens",
        "time_to_first_token_ms",
        "time_per_output_token_ms",
    }
)

_CURSOR_SEP = "|"


def open_readonly(db_path: str) -> sqlite3.Connection:
    """Open the AG SQLite file strictly read-only (URI mode).

    A missing file means the data plane never ran (no store to read from) --
    that is a dependency state, not a schema change, so it maps to the stable
    DATA_PLANE_UNAVAILABLE code (W6 ticket 07: 503, never a plain 500). A real
    schema drift is still SCHEMA_MISMATCH via assert_schema.
    """
    if not os.path.exists(db_path):
        # W10 ticket 34: the admin response stays neutral; the absolute path is
        # diagnostic material for the server log only.
        logger.warning("基座网关请求日志库不存在（基座网关未启动或未产生日志）：%s", db_path)
        raise AppError(
            ErrorCode.DATA_PLANE_UNAVAILABLE,
            "基座网关请求日志不可用（基座网关未启动或未产生日志库）",
        )
    uri = "file:" + db_path.replace("\\", "/") + "?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def assert_schema(conn: sqlite3.Connection) -> None:
    """Fail with SCHEMA_MISMATCH (and the missing column list) when AG changes shape."""
    rows = conn.execute("PRAGMA table_info(request_logs)").fetchall()
    if not rows:
        raise AppError(
            ErrorCode.SCHEMA_MISMATCH,
            "基座网关请求日志缺少 request_logs 表（schema 变更，拒绝拉取）",
            details={"expected": sorted(EXPECTED_REQUEST_LOG_COLUMNS)},
        )
    present = {str(row["name"]) for row in rows}
    missing = sorted(EXPECTED_REQUEST_LOG_COLUMNS - present)
    if missing:
        raise AppError(
            ErrorCode.SCHEMA_MISMATCH,
            "基座网关请求日志 schema 断言失败（升级门禁）",
            details={"missing": missing, "present": sorted(present)},
        )


def encode_cursor(started_at: str, event_id: str) -> str:
    """Composite cursor `started_at|id` (E6): never rely on ids alone."""
    return f"{started_at}{_CURSOR_SEP}{event_id}"


def decode_cursor(value: str) -> tuple[str, str] | None:
    """Parse a composite cursor; None when absent or malformed."""
    if not value or _CURSOR_SEP not in value:
        return None
    started_at, _, event_id = value.rpartition(_CURSOR_SEP)
    if not started_at or not event_id:
        return None
    return started_at, event_id


def _started_at_ms(raw: Any) -> int:
    """Parse request_logs.started_at (epoch seconds/ms or ISO-8601) into epoch ms."""
    text = str(raw or "")
    if not text:
        return 0
    if text.isdigit():
        number = int(text)
        return number if number > 10**12 else number * 1000
    try:
        normalized = text.replace("Z", "+00:00")
        return int(float(datetime_from_iso(normalized)) * 1000)
    except ValueError:
        return 0


def datetime_from_iso(text: str) -> float:
    """ISO-8601 parse to epoch seconds; naive timestamps are treated as UTC."""
    parsed = datetime.fromisoformat(text)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone_utc())
    return parsed.timestamp()


def timezone_utc() -> tzinfo:
    return UTC


def _latest_row(conn: sqlite3.Connection) -> sqlite3.Row | None:
    """The last row the gateway inserted (arrival order, not started_at order).

    rowid is insertion order; a WITHOUT ROWID variant (never seen on AG 1.7)
    falls back to the declared order.
    """
    try:
        return conn.execute(
            "SELECT started_at, id FROM request_logs ORDER BY rowid DESC LIMIT 1"
        ).fetchone()
    except sqlite3.OperationalError:
        return conn.execute(
            "SELECT started_at, id FROM request_logs ORDER BY started_at DESC, id DESC LIMIT 1"
        ).fetchone()


def _before(started_at: str, event_id: str, position: tuple[str, str]) -> bool:
    """True when (started_at, id) sorts before the cursor position."""
    cursor_started, cursor_id = position
    if started_at != cursor_started:
        return started_at < cursor_started
    return event_id < cursor_id


def _effective_position(
    conn: sqlite3.Connection, position: tuple[str, str]
) -> tuple[str, str] | None:
    """Re-anchor a cursor that the log no longer supports (W10 ticket 47 丙-4).

    The composite cursor only knows how to read forward. Two states break that
    assumption (research R05-006, static inference): the gateway restarts with a
    rebuilt store, so its ids restart and the saved position is no longer in the
    log; or its clock jumps back, so rows arrive behind the cursor. Both used to
    leave the new rows unreadable forever.

    - The row the cursor points at is gone -> the store was rebuilt (or a
      retention pass pruned it). Replay from the beginning; ingest is idempotent
      by event_id, so a replay never duplicates money.
    - The anchor is intact but the newest inserted row sorts before the cursor
      -> a clock jump / late write. Reopen at that row instead of replaying a
      whole healthy log.
    """
    started_at, event_id = position
    anchor = conn.execute(
        "SELECT started_at FROM request_logs WHERE id = ?", (event_id,)
    ).fetchone()
    if anchor is None or str(anchor["started_at"] or "") != started_at:
        logger.warning("用量游标不在基座网关请求日志里（网关重启清库或留存清理），从头重放")
        return None
    latest = _latest_row(conn)
    if latest is not None:
        latest_started = str(latest["started_at"] or "")
        if _before(latest_started, str(latest["id"]), position):
            logger.warning("基座网关请求日志出现早于游标的行（时钟回退或迟写），回退到该行重读")
            return (latest_started, "")
    return position


def fetch_events(
    conn: sqlite3.Connection, cursor: UsageCursor | None, limit: int = 500
) -> UsagePage:
    """Return request_logs rows strictly after the composite cursor, ascending."""
    assert_schema(conn)
    position = decode_cursor(cursor.value) if cursor is not None else None
    if position is not None:
        position = _effective_position(conn, position)
    params: list[Any] = []
    where = ""
    if position is not None:
        started_at, event_id = position
        where = "WHERE (started_at > ?) OR (started_at = ? AND id > ?)"
        params.extend([started_at, started_at, event_id])
    params.append(limit)
    rows = conn.execute(
        f"SELECT * FROM request_logs {where} ORDER BY started_at ASC, id ASC LIMIT ?",
        params,
    ).fetchall()
    events = tuple(_row_to_event(row) for row in rows if _is_usage_record(dict(row)))
    next_cursor: UsageCursor | None
    if rows:
        # Filtered rows still advance the wire cursor. Otherwise a page made up
        # only of model-discovery calls would be replayed on every pull.
        last_raw = rows[-1]
        next_cursor = UsageCursor(
            value=encode_cursor(str(last_raw["started_at"] or ""), str(last_raw["id"]))
        )
    else:
        next_cursor = cursor
    return UsagePage(events=events, next_cursor=next_cursor)


#: AG's client-auth rejection prefix in request_logs.error. Upstream 401s
#: carry the calling key, so they are ordinary usage failures and are not
#: mistaken for a client-auth audit fact.
_AUTH_FAILURE_PREFIX = "api key authentication failure"

#: The calling key id. Pinned 1.8 dropped the `agentgateway_user` column (it is
#: always NULL now) and writes the api key id into the access-log attribute
#: `agw.api_key.name`; 1.7 rows only have the column. Read the column first so
#: old rows keep their identity, then fall back to the attribute.
_KEY_ID_ATTR = "agw.api_key.name"


def _api_key_id(raw: dict, attrs: dict) -> str | None:
    value = str(raw.get("agentgateway_user") or "").strip()
    if not value:
        value = str(attrs.get(_KEY_ID_ATTR) or "").strip()
    return value or None


def _is_auth_failure(raw: dict, api_key_id: str | None) -> bool:
    return (
        int(raw.get("http_status") or 0) == 401
        and not api_key_id
        and str(raw.get("error") or "").startswith(_AUTH_FAILURE_PREFIX)
    )


def _is_usage_record(raw: dict[str, Any]) -> bool:
    """Whether one AG wire row belongs to the usage stream.

    The gateway LLM access log also records key-authenticated model-catalog
    calls (GET /v1/models or /models). They return 200 with no model or token
    facts and enter neither routing nor billing. They do, however, become real
    model_discovery operations and used to be ingested as successful empty
    inference rows. Keep them out of usage; rejected unauthenticated calls stay
    available to the separate authentication-failure audit stream instead.
    """
    attrs = _attributes_of(raw)
    api_key_id = _api_key_id(raw, attrs)
    if _is_auth_failure(raw, api_key_id):
        return True
    operation = str(raw.get("gen_ai_operation_name") or "").strip().lower()
    if operation == "model_discovery":
        return False
    # Older AG wire rows predate gen_ai_operation_name for catalog requests;
    # their method/path is still an unambiguous non-generative read.
    method = str(attrs.get("http.method") or "").strip().upper()
    path = str(attrs.get("http.path") or "").strip().rstrip("/")
    return not (method == "GET" and (path == "/models" or path.endswith("/models")))


def _row_to_event(row: sqlite3.Row) -> UsageEvent:
    keys = row.keys()
    raw = dict(row)
    attrs = _attributes_of(raw)
    error_body = _error_body_prefix(attrs)
    if ERROR_BODY_ATTR in attrs and isinstance(raw.get("attributes_json"), str):
        # The diagnostic attachment keeps readable bytes only: redacted plain
        # text in place of the base64 prefix, and no key at all on rows that
        # captured nothing (successful responses render an empty string).
        if error_body:
            attrs[ERROR_BODY_ATTR] = error_body
        else:
            attrs.pop(ERROR_BODY_ATTR)
        raw["attributes_json"] = json.dumps(attrs, ensure_ascii=False)
    requested_model = _requested_model(raw)
    request_model = _request_model(row)
    response_model = _response_model(row)
    api_key_id = _api_key_id(raw, attrs)
    return UsageEvent(
        event_id=str(row["id"]),
        started_at_ms=_started_at_ms(row["started_at"]),
        completed_at_ms=_started_at_ms(row["completed_at"]) if "completed_at" in keys else 0,
        duration_ms=int(row["duration_ms"] or 0),
        time_to_first_token_ms=int(row["time_to_first_token_ms"] or 0)
        if "time_to_first_token_ms" in keys
        else 0,
        http_status=int(row["http_status"] or 0),
        requested_model=requested_model,
        # W10 ticket 40: the client's public model name, never the model sent
        # upstream. Rows written before the W2 adapter change only record the
        # request model; they degrade to that snapshot instead of inventing one.
        public_model=requested_model or request_model,
        # The pricing/attribution dimension: what AG asked the upstream for.
        request_upstream_model=request_model or response_model,
        # The upstream's own answer name (a fact). Upstream failures have none,
        # so they keep the requested name here.
        upstream_model=response_model or request_model,
        provider=_provider_fact(row["gen_ai_provider_name"]),
        api_key_id=api_key_id,
        input_tokens=int(row["input_tokens"] or 0),
        output_tokens=int(row["output_tokens"] or 0),
        total_tokens=int(row["total_tokens"] or 0),
        cache_read_tokens=int(row["cache_read_input_tokens"] or 0)
        if "cache_read_input_tokens" in keys
        else 0,
        cache_write_tokens=int(row["cache_creation_input_tokens"] or 0)
        if "cache_creation_input_tokens" in keys
        else 0,
        error=_error_text(raw),
        is_auth_failure=_is_auth_failure(raw, api_key_id),
        source_addr=str(attrs.get("src.addr") or ""),
        http_path=str(attrs.get("http.path") or ""),
        http_method=str(attrs.get("http.method") or ""),
        user_agent_name=str(raw.get("user_agent_name") or attrs.get("user_agent.name") or ""),
        has_payload=bool(raw.get("has_payload")),
        upstream_error_body=error_body,
        raw_json=json.dumps(raw, ensure_ascii=False, default=str),
        # Wire flags decide the streaming verdict; without any explicit signal the
        # verdict stays None and the system falls back to its own TTFT rule.
        is_stream=_stream_verdict(raw),
        # Wire column trace_id is the correlation key the attempts chain joins on.
        correlation_key=attempt_key(
            str(row["trace_id"] or "") if "trace_id" in keys else "",
            str(row["span_id"] or "") if "span_id" in keys else "",
        ),
        # AG 1.8 only: the access-log expression arrays name every outbound
        # try. 1.7 rows and rows without the access log degrade to no facts.
        attempt_facts=_attempt_facts(attrs),
    )


#: Ticket 175: the rendered access-log expression captures the downstream body
#: prefix here when the response is a 4xx/5xx (the gateway passes upstream error
#: responses through unchanged, so the prefix *is* the upstream error body).
ERROR_BODY_ATTR = "upstream_error_body"


def _decode_wire_bytes(value: str) -> str:
    """The wire value is base64; anything else is kept verbatim.

    Measured against the pinned AG 1.8 binary (ticket 175 receipt): the
    access-log attribute carries a base64 string (the renderer encodes it with
    `base64.encode`), so this decode is the one path for it.
    """
    try:
        decoded = base64.b64decode(value, validate=True).decode("utf-8", "replace")
    except (binascii.Error, ValueError):
        return value
    # A base64-looking plain-text body would decode into replacement characters;
    # keep the wire text then instead of showing mojibake to an operator.
    if "\ufffd" in decoded and "\ufffd" not in value:
        return value
    return decoded


def _error_body_prefix(attrs: dict) -> str:
    """The error body as text, redacted and cut to 8 KB (ticket 175).

    Returns "" when the attribute is absent or empty (successful responses
    render an empty string on purpose), so the caller can treat presence and
    emptiness the same way.
    """
    value = attrs.get(ERROR_BODY_ATTR)
    if not isinstance(value, str) or not value.strip():
        return ""
    return redacted_body_prefix(_decode_wire_bytes(value))


#: Mixed-form AG request logs carry the client-requested public model here; the
#: full-form direct rows only record the final upstream model (E17-M2 evidence).
_REQUESTED_MODEL_ATTR = "agw.ai.original_model"

_STREAM_ATTR_KEYS = ("gen_ai.request.stream", "gen_ai.request.is_stream", "stream")


def _attributes_of(raw: dict) -> dict:
    """Parsed attributes_json (one JSON-text column inside the wire row).

    Old/full-form rows may omit the column and malformed text is tolerated here:
    both degrade to an empty mapping so no usage read can fail on surplus history.
    """
    attrs = raw.get("attributes_json")
    if isinstance(attrs, str) and attrs.strip():
        try:
            attrs = json.loads(attrs)
        except ValueError:
            return {}
    return attrs if isinstance(attrs, dict) else {}


def _as_bool(value: object) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    return str(value).strip().lower() in {"true", "1", "yes", "on", "stream"}


def _requested_model(raw: dict) -> str:
    """Client-requested public model, or "" when the row cannot answer.

    Missing/malformed/old rows stay blank and are never backfilled from the
    recorded models: requested_model is a wire fact, not a ledger default.
    """
    value = _attributes_of(raw).get(_REQUESTED_MODEL_ATTR)
    return value if isinstance(value, str) else ""


def _provider_fact(value: object) -> str:
    """The wire provider name, unless it is AG's protocol implementation name.

    request_logs.gen_ai_provider_name records the provider config name (openai /
    anthropic / gemini), never the rendered access point
    ("<upstream_id>#<seq>"). The event's provider fact is an access point; a
    protocol name must not masquerade as one, so it is blanked here. Ingestion
    fills the access point from the attempt chain joined by correlation key, and
    the raw payload keeps the original wire value for diagnostics.
    """
    name = str(value or "")
    return "" if name in PROTOCOL_PROVIDER_NAMES else name


def _request_model(row: sqlite3.Row) -> str:
    """Model AG requested from the upstream ({provider} rewrites happen on the wire)."""
    return str(row["gen_ai_request_model"] or "")


def _response_model(row: sqlite3.Row) -> str:
    """Model the upstream answered with; empty when the upstream never answered."""
    return str(row["gen_ai_response_model"] or "")


def _stream_verdict(raw: dict) -> bool | None:
    """Streaming verdict from explicit wire flags only; None when undecidable.

    The first present key wins (even when it says False); no explicit signal
    anywhere means None so the system's TTFT fallback stays in charge.
    """
    for key in ("is_stream", "stream"):
        if key in raw:
            return _as_bool(raw[key])
    attrs = _attributes_of(raw)
    for key in _STREAM_ATTR_KEYS:
        if key in attrs:
            return _as_bool(attrs[key])
    return None


def _array_value(attrs: dict, *keys: str) -> list:
    """One access-log array; JSON text, a real list, or absent all degrade to [].

    AG writes attributes_json as JSON text, so the expression arrays arrive as
    nested JSON lists. Tolerating a JSON string too keeps old/fixture rows and
    a future encoder from breaking the read path.
    """
    for key in keys:
        value = attrs.get(key)
        if isinstance(value, str) and value.strip():
            try:
                value = json.loads(value)
            except ValueError:
                continue
        if isinstance(value, list):
            return value
    return []


def _array_text(values: list, index: int) -> str:
    """The value at one index as trimmed text, without inventing placeholders."""
    if index >= len(values):
        return ""
    value = values[index]
    if value is None or isinstance(value, (dict, list)):
        return ""
    text = str(value).strip()
    return "" if text.lower() in {"", "none", "null", "nil"} else text


def _array_status(values: list, index: int) -> int | None:
    """An HTTP status from the access-log array; non-numeric/0 stays None."""
    if index >= len(values):
        return None
    value = values[index]
    if isinstance(value, bool) or value is None:
        return None
    try:
        status = int(str(value).strip())
    except (TypeError, ValueError):
        return None
    return status if 100 <= status <= 599 else None


def _attempt_facts(attrs: dict) -> tuple[UsageAttemptFact, ...]:
    """Map the four access-log arrays into per-attempt facts.

    The arrays are indexed by outbound call in execution order. Missing or
    shorter arrays simply leave that field empty; the fact is never padded with
    the final model or a guessed status.
    """
    models = _array_value(attrs, "attempt_models")
    statuses = _array_value(attrs, "attempt_status", "attempt_statuses")
    targets = _array_value(attrs, "attempt_targets")
    errors = _array_value(attrs, "attempt_errors")
    facts: list[UsageAttemptFact] = []
    for index in range(max(len(models), len(statuses), len(targets), len(errors))):
        fact = UsageAttemptFact(
            model=_array_text(models, index),
            status_code=_array_status(statuses, index),
            target=_array_text(targets, index),
            error=_array_text(errors, index),
        )
        if fact.model or fact.status_code is not None or fact.target or fact.error:
            facts.append(fact)
    return tuple(facts)


def _error_text(raw: dict) -> str:
    """Error text exactly as the wire row records it; falsy values stay empty."""
    value = raw.get("error")
    return str(value) if value else ""


def fetch_request_payload(conn: sqlite3.Connection, event_id: str) -> dict | None:
    """ADR-021: the stored prompt/completion bodies of one request log row.

    Reads AG's `request_log_payloads` (log_id -> request_logs.id); returns None
    when the table does not exist (payload logging never enabled) or the event
    has no payload row. The caller owns connection lifetime and read-only mode.
    """
    table = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='request_log_payloads'"
    ).fetchone()
    if table is None:
        return None
    row = conn.execute(
        "SELECT log_id, request_prompt_json, response_completion_json "
        "FROM request_log_payloads WHERE log_id = ?",
        (event_id,),
    ).fetchone()
    if row is None:
        return None
    return {
        "event_id": str(row["log_id"]),
        "request_prompt_json": row["request_prompt_json"] or "",
        "response_completion_json": row["response_completion_json"] or "",
    }


def cleanup_expired_logs(
    db_path: str, retention_days: int, *, now: datetime | None = None
) -> dict[str, int]:
    """ADR-021 retention: delete expired rows from the data-plane request log.

    Only agentgateway's own request_logs / request_log_payloads tables are
    touched. The control-plane ledger (ledger_entries, gateway_usage_events,
    charge facts) lives in a different SQLite database and is deliberately
    never opened here: money records are not retention data.

    Returns per-table deleted-row counts. A missing DB or missing tables yield
    zeros, so a fresh install or a metadata-only deployment is a no-op.
    """
    counts = {"request_logs": 0, "request_log_payloads": 0}
    if not db_path or not os.path.exists(db_path):
        return counts
    days = max(1, int(retention_days))
    cutoff_date = ((now or datetime.now(UTC)) - timedelta(days=days)).date().isoformat()
    conn = sqlite3.connect(db_path)
    try:
        tables = {
            row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
        }
        if "request_logs" not in tables:
            return counts
        # Child rows first: request_log_payloads.log_id -> request_logs.id.
        if "request_log_payloads" in tables:
            cursor = conn.execute(
                "DELETE FROM request_log_payloads WHERE log_id IN ("
                "SELECT id FROM request_logs WHERE substr(started_at, 1, 10) < ?)",
                (cutoff_date,),
            )
            counts["request_log_payloads"] = max(cursor.rowcount, 0)
        cursor = conn.execute(
            "DELETE FROM request_logs WHERE substr(started_at, 1, 10) < ?",
            (cutoff_date,),
        )
        counts["request_logs"] = max(cursor.rowcount, 0)
        conn.commit()
    finally:
        conn.close()
    return counts
