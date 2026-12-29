"""models.dev snapshot fetch / match / adopt (W4-H, W9 adoption fixes).

One service, three concerns:

1. **fetch** ``https://models.dev/api.json`` — exactly ONE httpx GET with a
   hard 60-second timeout and a response-size cap; ZERO automatic retries.
   Any failure raises ``ModelsDevError`` and callers keep the previous
   snapshot (warning logged). A retry is a human decision (click again), never
   a silent loop: models.dev is a slow external boundary and the console/job
   already degrade to the stored snapshot.
2. **refresh + match** — a successful fetch replaces the ``models-dev.json``
   wholesale (it IS a snapshot, not history). Upstream models are matched by
   NAME after one shared normalization: trim, strip leading ``~``, casefold,
   and take the v-id basename after the last ``/`` (so
   ``deepseek/deepseek-flash`` and ``~DeepSeek/DeepSeek-Flash`` both normalize
   to ``deepseek-flash``). Priority: (a) ALL rows whose normalized name equals
   the upstream name; (b) otherwise ALL rows in the forward prefix family
   whose next character after the normalized query is a delimiter
   (``- _ . : @`` or space); (c) otherwise the rows of the LONGEST shorter
   normalized name that is a delimiter-bounded prefix of the query (e.g.
   ``muse-ember-1.1:free`` selects only ``muse-ember-1.1``, never the older
   ``muse-ember``). Matching never guesses substrings without a delimiter
   boundary, and an exact group never expands to flash/other suffix variants.
   Several providers mirror the same model (aggregators): the matched group
   MERGES for parameters — numeric limits take the maximum, modalities and
   reasoning levels the union, capability flags OR — so a bare mirror can
   never shrink the authoritative row's capabilities.
3. **adopt** — fill ONLY blank keys of an upstream model: ``0`` / ``False`` /
   default single-modality list / empty reasoning declaration / NULL cost
   count as blank (0 = 未声明, old console semantics); a value the user typed
   is never overwritten. models.dev quotes USD per 1M tokens and the cost book
   now also stores USD (the system default currency), so cost adoption writes
   the price through UNCHANGED — no FX conversion (the
   legacy ``skipped-no-fx`` status stays defined for the API/web contract but
   is no longer emitted). Four cost buckets are adopted: input/output and the
   cache_read/cache_write prices the strict billing path requires whenever a
   request reports cached tokens. Auto adoption writes only strictly positive
   models.dev quotes: an explicit 0 or absent key stays NULL/unpriced (users
   who want a free bucket type 0 manually, and that manual 0 is preserved).
   Pricing follows the user's confirmed market-median rule:
   * Explicit manual BINDING stays exact: only the bound (provider, model)
     row is used as one whole quote for automatic adoption too (zero quotes
     are not written), missing or zero-only buckets stay NULL, and a vanished
     binding keeps reporting ``binding-missing``.
   * UNBOUND automatic adoption prices each bucket INDEPENDENTLY as the
     Decimal median of every strictly positive quote from every matched
     provider row. Only non-bool, finite, > 0 numbers participate; a
     models.dev explicit 0 is ignored (users who want 0 type it manually).
     Odd counts take the middle value, even counts the Decimal arithmetic
     mean of the two middle values; the result goes through
     ``validate_cost`` (ROUND_HALF_UP) into micro storage. A bucket with no
     positive quote (missing or only-zero) stays NULL/``skipped-manual`` and
     does not affect other buckets. Provider hints, existing manual prices
     and max/anchoring rules NEVER choose or filter the price sample: a
     manual 0 in one bucket never removes any matched row's positive quotes
     from other buckets. Only NULL buckets are filled; existing non-null
     prices (including manual 0) are preserved as ``skipped-manual``. The
     legacy ``skipped-ambiguous`` constant remains for API/web compatibility
     but is not emitted by unbound pricing.
   ``reasoning_options`` of type ``effort`` feed ``reasoning_levels`` /
   ``default_reasoning_level``; ``toggle`` / ``budget_tokens`` do not name
   discrete levels and deliberately fill nothing (documented safe mapping).
   Per-key results use filled / skipped-manual (plus legacy skipped-ambiguous
   for compatibility) so the console can toast exactly what happened. W11:
   when the names simply do not line up
   (vendors rename ids), an operator can BIND the row to an explicit snapshot
   entry; every later adopt pass uses that binding and reports
   "binding-missing" when the entry disappears — never a silent fallback to
   name matching.

The daily job (l07_jobs.models_dev_sync) runs the same adopt pass; the legacy
compatibility/automation endpoints under /api/v1/upstream-models share this
module. The edit drawer only previews with preview_adopt against the STORED
snapshot (pure read, transient clone) and persists via PATCH — never through
the legacy adopt endpoints. Tests inject a fake ``fetch`` callable — no
network anywhere.
"""

from __future__ import annotations

import json
import logging
import math
import os
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.settings import Settings, get_settings
from l01_core.timeutil import now_ms
from l04_repo.orm import (
    ModelTargetORM,
    PublicModelORM,
    UpstreamModelORM,
    UpstreamORM,
)
from l05_service import audit
from l05_service.model_params import (
    BOOL_FIELDS,
    INPUT_TYPES,
    MAX_TOKEN_LIMIT,
    OUTPUT_TYPES,
    REASONING_LEVELS,
    canonical_parameters,
    decode_parameters,
)
from l05_service.pricing import micro_text, validate_cost

LOGGER = logging.getLogger("slipstream.modelsdev")

#: Guards against a hostile/broken mirror: api.json is ~7 MB today; 64 MB is
#: generous headroom while still bounding memory.
MAX_RESPONSE_BYTES = 64 * 1024 * 1024
#: The fetch contract is ONE request with a hard 60-second timeout. There is no
#: retry constant on purpose: retrying belongs to the human clicking again, not
#: to a background request loop (the daily job already degrades to the stored
#: snapshot and only retries on the next calendar pass).
FETCH_TIMEOUT_SECONDS = 60.0
#: File name inside SLIPSTREAM_STATE_DIR; the snapshot is a cache, not history.
SNAPSHOT_FILENAME = "models-dev.json"


@dataclass(slots=True)
class SnapshotRow:
    """One models.dev provider/model row (the file shape mirrors the old table)."""

    provider: str
    model: str
    params_json: str
    pricing_json: str
    fetched_at_ms: int


def snapshot_path(settings: Settings | None = None) -> Path:
    resolved = settings or get_settings()
    return Path(resolved.state_dir) / SNAPSHOT_FILENAME


def load_snapshot(settings: Settings | None = None) -> list[SnapshotRow]:
    """Rows of the stored snapshot file; [] when missing or corrupt."""
    path = snapshot_path(settings)
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    raw_rows = payload.get("rows") if isinstance(payload, dict) else None
    rows: list[SnapshotRow] = []
    for item in raw_rows if isinstance(raw_rows, list) else ():
        if not isinstance(item, dict):
            continue
        try:
            rows.append(
                SnapshotRow(
                    provider=str(item["provider"]),
                    model=str(item["model"]),
                    params_json=str(item.get("params_json") or "{}"),
                    pricing_json=str(item.get("pricing_json") or "{}"),
                    fetched_at_ms=int(payload.get("fetched_at_ms") or 0),
                )
            )
        except KeyError:
            continue
    return rows


def _snapshot_rows() -> list[SnapshotRow]:
    """Stored snapshot rows in the historical (provider, model) order."""
    rows = load_snapshot()
    rows.sort(key=lambda row: (row.provider, row.model))
    return rows


def save_snapshot(
    rows: list[SnapshotRow], fetched_at_ms: int, settings: Settings | None = None
) -> None:
    """Whole-file replacement: write a temp file, then atomically rename."""
    path = snapshot_path(settings)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "fetched_at_ms": int(fetched_at_ms),
        "rows": [
            {
                "provider": row.provider,
                "model": row.model,
                "params_json": row.params_json,
                "pricing_json": row.pricing_json,
            }
            for row in rows
        ],
    }
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    os.replace(temporary, path)


#: adopt result statuses (returned per key, verbatim in the API contract).
FILLED = "filled"
SKIPPED_MANUAL = "skipped-manual"
#: Legacy compatibility only: old rule left a blank cost bucket NULL when
#: existing prices matched zero or several provider rows. Unbound pricing now
#: computes a per-bucket market median and no longer emits this status; kept
#: defined because the API contract / web console still know the value.
SKIPPED_AMBIGUOUS = "skipped-ambiguous"
#: Legacy: models.dev USD prices are now stored as USD directly (no fx
#: conversion), so adopt no longer emits this status. Kept defined because the
#: API contract / web console still know the value and a future currency knob
#: may bring it back.
NO_MATCH = "no-match"
NOTHING_TO_FILL = "nothing-to-fill"
#: W11 manual binding: the row is bound to a models.dev entry that the current
#: snapshot no longer publishes. Reported instead of falling back to the name
#: rule, because silently adopting a different model's capabilities is worse
#: than telling the operator to re-bind.
BINDING_MISSING = "binding-missing"

#: models.dev modality strings -> this repo's vocabulary; unknowns are dropped.
_INPUT_MODALITY_MAP = {"pdf": "file", "document": "file"}
_OUTPUT_MODALITY_MAP: dict[str, str] = {}

_PARAM_RESULT_PREFIX = "parameters."


class ModelsDevError(AppError):
    """Fetch/parse failure of the models.dev snapshot (external boundary)."""

    def __init__(self, message: str, *, details: dict[str, Any] | None = None) -> None:
        super().__init__(ErrorCode.INTERNAL_ERROR, message, details=details, status_code=502)


# --------------------------------------------------------------------- fetch


def fetch_snapshot(
    url: str | None = None,
    *,
    timeout: float = FETCH_TIMEOUT_SECONDS,
    transport: httpx.BaseTransport | None = None,
) -> dict[str, Any]:
    """GET the api.json payload ONCE with a hard timeout / size cap (sync httpx).

    Exactly one HTTP request is issued: there are NO automatic retries. Any
    failure raises ``ModelsDevError`` immediately and the caller decides the
    degradation (keep the stored snapshot, show the error to the admin); a
    retry means the user clicks again. ``transport`` is an httpx injection
    point for offline tests (real callers never pass it).
    """
    resolved_url = url or get_settings().models_dev_url
    try:
        with httpx.Client(timeout=timeout, follow_redirects=True, transport=transport) as client:
            with client.stream("GET", resolved_url) as response:
                response.raise_for_status()
                declared = response.headers.get("content-length")
                if declared and int(declared) > MAX_RESPONSE_BYTES:
                    raise ModelsDevError(
                        "models.dev 响应超过体积上限",
                        details={"content_length": int(declared)},
                    )
                chunks: list[bytes] = []
                received = 0
                for chunk in response.iter_bytes():
                    received += len(chunk)
                    if received > MAX_RESPONSE_BYTES:
                        raise ModelsDevError(
                            "models.dev 响应超过体积上限",
                            details={"received_bytes": received},
                        )
                    chunks.append(chunk)
        return _parse_snapshot(b"".join(chunks))
    except (httpx.HTTPError, OSError, ValueError) as exc:
        # ModelsDevError (oversize / non-JSON) is an AppError and is NOT
        # translated: this arm only covers the transport / HTTP / header layer.
        LOGGER.warning("models.dev 拉取失败（单次请求，不重试）: %s", exc)
        raise ModelsDevError(
            "models.dev 拉取失败",
            details={"url": resolved_url, "error": str(exc)},
        ) from exc


def _parse_snapshot(raw: bytes) -> dict[str, Any]:
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ModelsDevError("models.dev 响应不是合法 JSON", details={"error": str(exc)}) from exc
    if not isinstance(payload, dict):
        raise ModelsDevError("models.dev 响应形状异常（顶层应为对象）")
    return payload


# ------------------------------------------------------------------- refresh


def refresh_snapshot(
    session: Session, raw: dict[str, Any], *, fetched_at_ms: int | None = None
) -> dict[str, int]:
    """Replace the snapshot table with the fetched payload (caller commits).

    Returns {providers, models, fetched_at_ms}. Providers without a dict
    ``models`` block are skipped; rows are stored as received (minus cost,
    which lives in pricing_json) so a later adopt can recompute without
    refetching.
    """
    fetched_at = fetched_at_ms if fetched_at_ms is not None else now_ms()
    rows: list[SnapshotRow] = []
    for provider_id, provider in sorted(raw.items()):
        if not isinstance(provider, dict):
            continue
        models = provider.get("models")
        if not isinstance(models, dict):
            continue
        for model_id, model in sorted(models.items()):
            if not isinstance(model, dict):
                continue
            body = {key: value for key, value in model.items() if key != "cost"}
            rows.append(
                SnapshotRow(
                    provider=str(provider_id),
                    model=str(model_id),
                    params_json=json.dumps(body, ensure_ascii=False, sort_keys=True),
                    pricing_json=json.dumps(
                        model.get("cost") or {}, ensure_ascii=False, sort_keys=True
                    ),
                    fetched_at_ms=fetched_at,
                )
            )
    # Snapshot semantics: a successful fetch makes the file exactly reflect it.
    save_snapshot(rows, fetched_at)
    return {
        "providers": len({row.provider for row in rows}),
        "models": len(rows),
        "fetched_at_ms": fetched_at,
    }


def snapshot_status(session: Session) -> dict[str, Any]:
    """Summary of the stored snapshot for the console「上次同步」line.

    Reads only the snapshot table (no fetch): models/providers counts and the
    newest fetched_at_ms (0 when the table is empty because nothing ever synced).
    """
    rows = load_snapshot()
    return {
        "models": len(rows),
        "providers": len({row.provider for row in rows}),
        "fetched_at_ms": rows[0].fetched_at_ms if rows else 0,
    }


def _row_richness(row: SnapshotRow) -> int:
    """How much the snapshot row knows about THIS model (fields stored as received).

    Vendor rows carry capability flags + modalities + limits + costs; aggregator
    mirrors of the same exact id are usually bare stubs. Merging richest-first
    keeps the authoritative value winning the fill instead of whoever sorts
    first alphabetically.
    """
    return len(_params_of(row)) + len(_cost_of(row))


def _sorted_group(rows: list[SnapshotRow]) -> list[SnapshotRow]:
    """Deterministic merge order: richest row first, provider id as tiebreak."""
    return sorted(rows, key=lambda row: (-_row_richness(row), row.provider, row.model))


#: Normalized provider strings shorter than this only match EXACTLY; containment
#: is reserved for real vendor names so e.g. "ai" cannot swallow every provider.
_MIN_PROVIDER_HINT = 3


#: Boundary characters that make a longer/shorter normalized name a suffix/prefix
#: variant of the same model family; other characters belong to the model id.
_MODEL_NAME_DELIMITERS = frozenset("-_ .:@")


def _normalize_model_name(name: str) -> str:
    """Shared comparison key: trim, strip leading ~, casefold, v-id basename."""
    text = name.strip().lstrip("~").strip().casefold()
    return text.rsplit("/", 1)[-1].strip()


def _vendor_prefix(name: str) -> str:
    """Vendor part of "minimaxai/minimax-m3.1-flash"; empty without a slash."""
    head, sep, _tail = name.rpartition("/")
    return head.strip() if sep else ""


def _normalize_provider(value: str) -> str:
    """Provider comparison key: lowercase alphanumerics only."""
    return "".join(ch for ch in value.lower() if ch.isalnum())


def _provider_hints(session: Session, row: UpstreamModelORM) -> tuple[str, ...]:
    """Provider clues kept ONLY for the parameter merge order.

    Sources: the upstream name/alias and the model's vendor prefix. Normalized
    containment is allowed because mirrors abbreviate vendor names; short
    strings must match exactly. These hints never pick or filter price samples.
    """
    candidates: list[str] = []
    upstream = session.get(UpstreamORM, row.upstream_id)
    if upstream is not None:
        candidates.extend(part for part in (upstream.name, upstream.alias) if part)
    candidates.append(_vendor_prefix(row.name))
    hints: list[str] = []
    for candidate in candidates:
        normalized = _normalize_provider(candidate)
        if normalized and normalized not in hints:
            hints.append(normalized)
    return tuple(hints)


def _provider_matches(provider: str, hints: tuple[str, ...]) -> bool:
    """Provider-clue match used only to order the parameter merge group."""
    normalized = _normalize_provider(provider)
    if not normalized:
        return False
    for hint in hints:
        if normalized == hint:
            return True
        if len(normalized) >= _MIN_PROVIDER_HINT and len(hint) >= _MIN_PROVIDER_HINT:
            if normalized in hint or hint in normalized:
                return True
    return False


def _order_group(
    rows: list[SnapshotRow],
    provider_hints: tuple[str, ...] = (),
) -> list[SnapshotRow]:
    """Parameter merge order only: clue-matching row, richest, provider id.

    Prices and result provider/model metadata never use this hint-preferred
    order: unbound pricing uses every row in the matched group.
    """
    if not provider_hints:
        return _sorted_group(rows)
    return sorted(
        rows,
        key=lambda row: (
            0 if _provider_matches(row.provider, provider_hints) else 1,
            -_row_richness(row),
            row.provider,
            row.model,
        ),
    )


def _match_from_rows(rows: list[SnapshotRow], name: str) -> tuple[bool, list[SnapshotRow]]:
    """Name matching: normalized exact group, then boundary-aware prefix family.

    Priority:
    1. ALL rows whose normalized name equals the normalized upstream name
       (trim, leading ~ removed, casefold, basename after last '/').
    2. Otherwise ALL forward-family rows whose normalized name starts with the
       query followed by one of the delimiter boundaries.
    3. Otherwise the rows of the LONGEST shorter normalized name that is a
       delimiter-bounded prefix of the query (never a broader older ancestor).

    Substring guesses without a delimiter boundary never match, and an exact
    group never expands to suffix variants. The group is returned whole in
    deterministic richest-first order so adopt can price from every provider.
    """
    needle = _normalize_model_name(name)
    if not needle:
        return False, []
    normalized = [(row, _normalize_model_name(row.model)) for row in rows]
    exact = [row for row, norm in normalized if norm == needle]
    if exact:
        return True, _sorted_group(exact)
    forward = [
        row
        for row, norm in normalized
        if len(norm) > len(needle)
        and norm.startswith(needle)
        and norm[len(needle)] in _MODEL_NAME_DELIMITERS
    ]
    if forward:
        return True, _sorted_group(forward)
    shorter = {
        norm
        for _row, norm in normalized
        if len(norm) < len(needle)
        and needle.startswith(norm)
        and needle[len(norm)] in _MODEL_NAME_DELIMITERS
    }
    if shorter:
        base = max(shorter, key=len)
        reverse = [row for row, norm in normalized if norm == base]
        return True, _sorted_group(reverse)
    return False, []


def match_snapshots(session: Session, name: str) -> tuple[bool, list[SnapshotRow]]:
    """Single-name entry point (loads the table once per call)."""
    rows = _snapshot_rows()
    return _match_from_rows(rows, name)


def snapshot_has_entry(provider: str, model: str) -> bool:
    """Whether the STORED snapshot (never the network) publishes this exact pair."""
    return any(row.provider == provider and row.model == model for row in _snapshot_rows())


# --------------------------------------------------------- manual binding search


def _usd_text(raw: object) -> str:
    """models.dev USD price -> fixed-point text; float never reaches the wire."""
    price = _usd_number(raw)
    if price is None:
        return ""
    text = f"{price:.9f}".rstrip("0").rstrip(".")
    return text or "0"


def _candidate_rank(row: SnapshotRow, needle: str) -> tuple[int, int, int, str, str]:
    """Search order: exact id, prefix, substring, provider/name; shorter id wins.

    Query "glm" must surface glm-4.6 before glm-5.3-flash: a longer id is a
    looser match. Within the same id (aggregator mirrors) the richer row wins,
    matching the duplicate-group merge order.
    """
    model = row.model.lower()
    if model == needle:
        rank = 0
    elif model.startswith(needle):
        rank = 1
    elif needle in model:
        rank = 2
    else:
        rank = 3
    return (rank, len(model), -_row_richness(row), row.model, row.provider)


def _candidate_body(row: SnapshotRow) -> dict[str, Any]:
    """One search hit, display-sized: never the raw params/pricing blobs."""
    params = _params_of(row)
    max_input, max_output = _merge_limits([row])
    cost = _cost_of(row)
    return {
        "provider": row.provider,
        "model": row.model,
        "name": str(params.get("name") or ""),
        "max_input_tokens": max_input,
        "max_output_tokens": max_output,
        "input_types": _merge_modalities([row], "input", INPUT_TYPES, _INPUT_MODALITY_MAP),
        "output_types": _merge_modalities([row], "output", OUTPUT_TYPES, _OUTPUT_MODALITY_MAP),
        "tool_call": params.get("tool_call") is True,
        "reasoning": params.get("reasoning") is True,
        "cost_input_usd": _usd_text(cost.get("input")),
        "cost_output_usd": _usd_text(cost.get("output")),
    }


def search_candidates(query: str, *, limit: int = 20) -> dict[str, Any]:
    """Search the STORED snapshot by model id / display name / provider.

    Vendors rename ids (nvidia/nemotron-3.5-embed-8b is not
    NVIDIA-Nemotron-3-Ultra), so exact-name matching is not enough: the picker
    lets the operator find the intended row explicitly. Every whitespace token
    must appear in id, provider or display name; an empty query returns nothing
    (the snapshot holds thousands of rows — the picker asks for a keyword).
    """
    needle = query.strip().lower()
    rows = _snapshot_rows()
    fetched_at_ms = rows[0].fetched_at_ms if rows else 0
    if not needle:
        return {"items": [], "total": 0, "fetched_at_ms": fetched_at_ms}
    tokens = needle.split()
    matches: list[tuple[tuple[int, int, int, str, str], SnapshotRow]] = []
    for row in rows:
        name = str(_params_of(row).get("name") or "")
        haystack = f"{row.model} {row.provider} {name}".lower()
        if not all(token in haystack for token in tokens):
            continue
        matches.append((_candidate_rank(row, needle), row))
    matches.sort(key=lambda item: item[0])
    return {
        "items": [_candidate_body(row) for _key, row in matches[:limit]],
        "total": len(matches),
        "fetched_at_ms": fetched_at_ms,
    }


# --------------------------------------------------------------------- adopt


def _params_of(row: SnapshotRow) -> dict[str, Any]:
    try:
        parsed = json.loads(row.params_json)
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _cost_of(row: SnapshotRow) -> dict[str, Any]:
    try:
        parsed = json.loads(row.pricing_json)
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _mapped_modalities(raw: object, allowed: tuple[str, ...], extra: dict[str, str]) -> list[str]:
    """models.dev modality list -> this repo's vocabulary, order kept, dupes dropped."""
    if not isinstance(raw, list):
        return []
    mapped: list[str] = []
    for item in raw:
        value = extra.get(str(item), str(item))
        if value in allowed and value not in mapped:
            mapped.append(value)
    return mapped


def _positive_int(raw: object) -> int:
    if isinstance(raw, bool) or not isinstance(raw, int):
        return 0
    return raw if 0 < raw <= MAX_TOKEN_LIMIT else 0


#: models.dev reasoning_options entries of type "effort" name explicit effort
#: levels. "toggle" (on/off) and "budget_tokens" (a token budget) do not name a
#: discrete level, so they deliberately fill nothing — inventing low/medium/high
#: for them would fabricate capabilities models.dev never declared. This is the
#: documented safe mapping for the two other option types.
_EFFORT_OPTION_TYPE = "effort"

#: A parameter key is blank (= 未声明, adoptable) exactly when its current value
#: equals the undeclared default: 0 for limits, False for flags, the mandated
#: single-entry list for modalities, [] / "" for the reasoning declaration.
#: reasoning_level (singular) has no models.dev equivalent, so it is never
#: adoptable; reasoning_levels / default_reasoning_level are adoptable from
#: models.dev effort options only (see _merge_reasoning_levels).
_BLANK_DEFAULTS = {
    "max_input_tokens": 0,
    "max_output_tokens": 0,
    "reasoning_level": "",
    "reasoning_levels": [],
    "default_reasoning_level": "",
    "input_types": ["text"],
    "output_types": ["text"],
    "tool_call": False,
    "reasoning": False,
    "attachment": False,
    "structured_output": False,
}


def _merge_limits(snapshots: list[SnapshotRow]) -> tuple[int, int]:
    """(max input, max output) over the duplicate group; 0 = undeclared.

    Both models.dev's nested limit.context / limit.output and the flat
    max_input_tokens / max_output_tokens spelling some mirrors use are read;
    duplicates merge by MAX so a bare mirror can never shrink a limit.
    """
    max_input = 0
    max_output = 0
    for snapshot in snapshots:
        source = _params_of(snapshot)
        raw_limit = source.get("limit")
        limit: dict[str, Any] = raw_limit if isinstance(raw_limit, dict) else {}
        max_input = max(
            max_input,
            _positive_int(limit.get("context")),
            _positive_int(source.get("max_input_tokens")),
        )
        max_output = max(
            max_output,
            _positive_int(limit.get("output")),
            _positive_int(source.get("max_output_tokens")),
        )
    return max_input, max_output


def _merge_modalities(
    snapshots: list[SnapshotRow],
    raw_field: str,
    allowed: tuple[str, ...],
    extra: dict[str, str],
) -> list[str]:
    """Union of the duplicate group's modalities, order kept, dupes dropped."""
    merged: list[str] = []
    for snapshot in snapshots:
        source = _params_of(snapshot)
        raw_modalities = source.get("modalities")
        modalities: dict[str, Any] = raw_modalities if isinstance(raw_modalities, dict) else {}
        for value in _mapped_modalities(modalities.get(raw_field), allowed, extra):
            if value not in merged:
                merged.append(value)
    return merged


def _merge_flags(snapshots: list[SnapshotRow]) -> dict[str, bool]:
    """Capability flags OR-ed over the duplicate group (True is authoritative)."""
    return {
        key: any(_params_of(snapshot).get(key) is True for snapshot in snapshots)
        for key in BOOL_FIELDS
    }


def _merge_reasoning_levels(snapshots: list[SnapshotRow]) -> list[str]:
    """Union of models.dev effort values mapped onto our reasoning levels.

    Only effort values that exist in REASONING_LEVELS are accepted. When the
    group exposes at least one effort, "default" (= 不传) is declared as well:
    it is always a legal choice and the safe stand-in for the provider default
    that models.dev does not spell out. Order follows REASONING_LEVELS.
    """
    found: set[str] = set()
    for snapshot in snapshots:
        options = _params_of(snapshot).get("reasoning_options")
        if not isinstance(options, list):
            continue
        for option in options:
            if not isinstance(option, dict) or option.get("type") != _EFFORT_OPTION_TYPE:
                continue
            values = option.get("values")
            if not isinstance(values, list):
                continue
            for value in values:
                if isinstance(value, str) and value in REASONING_LEVELS:
                    found.add(value)
    if not found:
        return []
    return [level for level in REASONING_LEVELS if level == "default" or level in found]


def _usd_number(raw: object) -> int | float | None:
    """Display helper: finite non-negative models.dev number; bool rejected."""
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return None
    if not math.isfinite(raw) or raw < 0:
        return None
    return raw


#: (stored column, models.dev cost key) pairs — the four price buckets.
_COST_BUCKETS = (
    ("cost_input_per_1m_micro", "input"),
    ("cost_output_per_1m_micro", "output"),
    ("cache_read_per_1m_micro", "cache_read"),
    ("cache_write_per_1m_micro", "cache_write"),
)


def _quote_decimal(raw: object) -> Decimal | None:
    """One valid auto quote: non-bool, finite numeric value strictly > 0."""
    if isinstance(raw, bool) or not isinstance(raw, (int, float, Decimal)):
        return None
    if isinstance(raw, float) and not math.isfinite(raw):
        return None
    if isinstance(raw, Decimal) and not raw.is_finite():
        return None
    value = raw if isinstance(raw, Decimal) else Decimal(str(raw))
    if not value.is_finite() or value <= 0:
        return None
    return value


def _market_median(quotes: list[Decimal]) -> Decimal | None:
    """Decimal median: middle value for odd count, middle-two mean for even."""
    if not quotes:
        return None
    ordered = sorted(quotes)
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return ordered[middle]
    return (ordered[middle - 1] + ordered[middle]) / Decimal(2)


def _adopt_from_snapshots(
    row: UpstreamModelORM,
    snapshots: list[SnapshotRow],
    *,
    provider_hints: tuple[str, ...] = (),
    bound: bool = False,
) -> dict[str, str]:
    """Fill blank keys from the matched group; returns per-key status.

    Parameters merge across ALL rows: limits by max, modalities / reasoning
    levels by union, flags by OR; provider hints only keep the historical
    parameter merge order. Unbound prices are DIFFERENT: each bucket is the
    Decimal median of all strictly positive quotes from every matched
    provider row, ignoring provider hints and existing prices; an explicit
    bound row stays the exact whole-row quote and also only writes positive
    quotes. Fill-blank semantics stay: only NULL prices are written, existing
    non-null prices (including manual 0) are never overwritten.
    """
    results: dict[str, str] = {}
    params = decode_parameters(row.parameters_json)
    group = _order_group(snapshots, provider_hints)

    def _record(key: str, filled: bool) -> None:
        results[_PARAM_RESULT_PREFIX + key] = FILLED if filled else SKIPPED_MANUAL

    max_input, max_output = _merge_limits(group)
    for key, merged in (
        ("max_input_tokens", max_input),
        ("max_output_tokens", max_output),
    ):
        if params[key] != _BLANK_DEFAULTS[key]:
            _record(key, False)
        elif merged > 0:
            params[key] = merged
            _record(key, True)
        else:
            _record(key, False)

    for key, raw_field, allowed, extra in (
        ("input_types", "input", INPUT_TYPES, _INPUT_MODALITY_MAP),
        ("output_types", "output", OUTPUT_TYPES, _OUTPUT_MODALITY_MAP),
    ):
        if params[key] != _BLANK_DEFAULTS[key]:
            _record(key, False)
            continue
        merged_modalities = _merge_modalities(group, raw_field, allowed, extra)
        if merged_modalities:
            params[key] = merged_modalities
            _record(key, True)
        else:
            _record(key, False)

    flags = _merge_flags(group)
    for key in BOOL_FIELDS:
        if params[key] is not _BLANK_DEFAULTS[key]:
            _record(key, False)
        elif flags[key]:
            params[key] = True
            _record(key, True)
        else:
            _record(key, False)

    # reasoning_levels / default_reasoning_level: effort values only. "default"
    # (不传) is included whenever efforts exist and becomes the declared default,
    # matching the old console where "default" was always an offered level.
    effort_levels = _merge_reasoning_levels(group)
    if params["reasoning_levels"] != _BLANK_DEFAULTS["reasoning_levels"]:
        results[_PARAM_RESULT_PREFIX + "reasoning_levels"] = SKIPPED_MANUAL
    elif effort_levels:
        params["reasoning_levels"] = effort_levels
        results[_PARAM_RESULT_PREFIX + "reasoning_levels"] = FILLED
    else:
        results[_PARAM_RESULT_PREFIX + "reasoning_levels"] = SKIPPED_MANUAL
    if params["default_reasoning_level"] != _BLANK_DEFAULTS["default_reasoning_level"]:
        results[_PARAM_RESULT_PREFIX + "default_reasoning_level"] = SKIPPED_MANUAL
    elif "default" in params["reasoning_levels"]:
        params["default_reasoning_level"] = "default"
        results[_PARAM_RESULT_PREFIX + "default_reasoning_level"] = FILLED
    else:
        results[_PARAM_RESULT_PREFIX + "default_reasoning_level"] = SKIPPED_MANUAL

    # Costs: stored as USD per 1M tokens DIRECTLY (the system default currency);
    # no FX conversion. Only NULL costs are blank; existing non-null prices
    # (including a manual explicit 0) are never overwritten. Auto quotes must
    # be strictly positive: models.dev 0 / missing buckets are not written.
    bound_source = _sorted_group(snapshots)[0] if bound and snapshots else None
    for column, usd_key in _COST_BUCKETS:
        if getattr(row, column) is not None:
            results[column] = SKIPPED_MANUAL
            continue
        if bound_source is not None:
            # Explicit binding: one exact (provider, model) row as a whole quote;
            # missing or zero-only buckets stay NULL, never borrow another
            # provider, a manual zero, or the unbound market median.
            price = _quote_decimal(_cost_of(bound_source).get(usd_key))
        else:
            # Unbound: every matched provider row's strictly positive quote is a
            # market sample; zeros are ignored. Provider hints, manual prices
            # (even 0 in another bucket) and old max rules never filter samples.
            price = _market_median(
                [
                    quote
                    for snapshot in snapshots
                    if (quote := _quote_decimal(_cost_of(snapshot).get(usd_key))) is not None
                ]
            )
        if price is None:
            results[column] = SKIPPED_MANUAL
            continue
        setattr(row, column, validate_cost(price, column))
        results[column] = FILLED

    if any(
        status == FILLED for key, status in results.items() if key.startswith(_PARAM_RESULT_PREFIX)
    ):
        row.parameters_json = canonical_parameters(params)
        row.params_source = "models.dev"
    return results


def _refresh_best_effort(
    session: Session,
    *,
    fetch: Callable[[], dict[str, Any]] | None,
    settings: Settings,
) -> tuple[bool, dict[str, int]]:
    """Try ONE live refresh (single request, no retry); on failure keep snapshot."""
    if fetch is None:
        url = settings.models_dev_url
        timeout = settings.models_dev_timeout_seconds
        fetch = lambda: fetch_snapshot(url, timeout=timeout)  # noqa: E731
    try:
        counts = refresh_snapshot(session, fetch())
        session.flush()
        return True, counts
    except ModelsDevError as exc:
        LOGGER.warning("models.dev 刷新失败，改用库内快照兑入: %s", exc.message)
        return False, {}


def _adopt_item(
    row: UpstreamModelORM,
    *,
    rows: list[SnapshotRow],
    refreshed: bool,
    provider_hints: tuple[str, ...] = (),
) -> dict[str, Any]:
    # A manual binding (W11) names the exact (provider, model) snapshot entry
    # and is the sole match source. Both parts must still exist: a vanished
    # provider is reported even when another provider publishes the same model
    # id, never silently replaced by another quote or a name guess.
    binding_model = (row.modelsdev_model or "").strip()
    binding_provider = (row.modelsdev_provider or "").strip()
    bound = bool(binding_model)
    if binding_model:
        snapshots = [
            snapshot
            for snapshot in rows
            if snapshot.provider == binding_provider and snapshot.model == binding_model
        ]
        if not snapshots:
            return {
                "id": row.id,
                "name": row.name,
                "matched": False,
                "status": BINDING_MISSING,
                "provider": binding_provider,
                "model": binding_model,
                "refreshed": refreshed,
                "results": {},
                "filled": [],
            }
        matched = True
    else:
        matched, snapshots = _match_from_rows(rows, row.name)
    if not matched:
        return {
            "id": row.id,
            "name": row.name,
            "matched": False,
            "status": NO_MATCH,
            "results": {},
            "filled": [],
        }
    results = _adopt_from_snapshots(row, snapshots, provider_hints=provider_hints, bound=bound)
    filled = sorted(key for key, status in results.items() if status == FILLED)
    chosen = _sorted_group(snapshots)[0]  # deterministic metadata, never a pricing pick
    return {
        "id": row.id,
        "name": row.name,
        "matched": True,
        "provider": chosen.provider,
        "model": chosen.model,
        "refreshed": refreshed,
        "status": FILLED if filled else NOTHING_TO_FILL,
        "results": results,
        "filled": filled,
        "params_source": row.params_source,
    }


def adopt_model(
    session: Session,
    row: UpstreamModelORM,
    *,
    fetch: Callable[[], dict[str, Any]] | None = None,
    settings: Settings | None = None,
) -> dict[str, Any]:
    """Refresh the snapshot (best effort) then fill one row's blank keys.

    Network failure keeps the stored snapshot (ticket: 失败保留旧快照); with no
    snapshot at all the row is reported ``no-match`` and nothing is written.
    """
    resolved = settings or get_settings()
    refreshed, _counts = _refresh_best_effort(session, fetch=fetch, settings=resolved)
    rows = _snapshot_rows()
    return _adopt_item(
        row,
        rows=rows,
        refreshed=refreshed,
        provider_hints=_provider_hints(session, row),
    )


def _draft_row(row: UpstreamModelORM, *, provider: str, model: str) -> UpstreamModelORM:
    """Transient clone for preview: copies every column, never attached to session."""
    draft = UpstreamModelORM()
    for column in UpstreamModelORM.__table__.columns:
        setattr(draft, column.name, getattr(row, column.name))
    draft.modelsdev_provider = provider
    draft.modelsdev_model = model
    draft.params_source = row.params_source or "manual"
    return draft


def preview_adopt(
    session: Session,
    row: UpstreamModelORM,
    *,
    provider: str = "",
    model: str = "",
) -> dict[str, Any]:
    """Pure drawer preview against the stored snapshot; writes nothing anywhere.

    ``provider``/``model`` are the local draft binding: both empty means auto
    name matching (overriding any persisted binding on the server row); both
    non-empty must exist in the stored snapshot (404 otherwise); one-sided is a
    422 validation error. Only a transient clone is passed to ``_adopt_item``.
    """
    if bool(provider) != bool(model):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "models.dev 绑定 provider 与 model 必须同时填写或同时留空",
        )
    rows = _snapshot_rows()
    if (
        provider
        and model
        and not any(snapshot.provider == provider and snapshot.model == model for snapshot in rows)
    ):
        raise AppError(
            ErrorCode.NOT_FOUND,
            f"models.dev 快照里没有该条目：{provider}/{model}",
        )
    draft = _draft_row(row, provider=provider, model=model)
    result = _adopt_item(
        draft,
        rows=rows,
        refreshed=False,
        provider_hints=_provider_hints(session, row),
    )
    return {
        "id": row.id,
        "name": row.name,
        "matched": bool(result.get("matched")),
        "status": result["status"],
        "provider": result.get("provider", ""),
        "model": result.get("model", ""),
        "refreshed": False,
        "results": result.get("results", {}),
        "filled": result.get("filled", []),
        "params_source": draft.params_source or row.params_source or "manual",
        "parameters": decode_parameters(draft.parameters_json),
        "cost_input_per_1m": micro_text(draft.cost_input_per_1m_micro),
        "cost_output_per_1m": micro_text(draft.cost_output_per_1m_micro),
        "cache_read_per_1m": micro_text(draft.cache_read_per_1m_micro),
        "cache_write_per_1m": micro_text(draft.cache_write_per_1m_micro),
        "modelsdev_provider": provider,
        "modelsdev_model": model,
    }


def adopt_model_from_cache(
    session: Session,
    row: UpstreamModelORM,
    *,
    fetch: Callable[[], dict[str, Any]] | None = None,
    settings: Settings | None = None,
) -> dict[str, Any]:
    """Fill one row from the STORED snapshot; fetch only when the snapshot is empty.

    W11 feedback: a console click must not hit models.dev every time. The daily
    job (and the toolbar's explicit "同步 models.dev") keep the file fresh, so
    the common path is pure disk + DB. An empty snapshot still triggers ONE
    best-effort fetch so a fresh deployment can adopt on first use.
    """
    resolved = settings or get_settings()
    rows = _snapshot_rows()
    refreshed = False
    if not rows:
        refreshed, _counts = _refresh_best_effort(session, fetch=fetch, settings=resolved)
        rows = _snapshot_rows()
    return _adopt_item(
        row,
        rows=rows,
        refreshed=refreshed,
        provider_hints=_provider_hints(session, row),
    )


def bind_and_adopt(
    session: Session,
    row: UpstreamModelORM,
    *,
    provider: str,
    model: str,
    fetch: Callable[[], dict[str, Any]] | None = None,
    settings: Settings | None = None,
) -> dict[str, Any] | None:
    """Persist an explicit binding and adopt from that models.dev entry.

    Returns None when the snapshot publishes no such (provider, model) row, so
    the route can answer 404 instead of storing a binding that can never
    resolve. The binding is only written after validation; an empty snapshot
    gets ONE best-effort fetch first (the console normally syncs before this).
    """
    resolved = settings or get_settings()
    rows = _snapshot_rows()
    refreshed = False
    if not rows:
        refreshed, _counts = _refresh_best_effort(session, fetch=fetch, settings=resolved)
        rows = _snapshot_rows()
    if not any(snapshot.provider == provider and snapshot.model == model for snapshot in rows):
        return None
    row.modelsdev_provider = provider
    row.modelsdev_model = model
    result = _adopt_item(
        row,
        rows=rows,
        refreshed=refreshed,
        provider_hints=_provider_hints(session, row),
    )
    if refreshed:
        result["refreshed"] = True
    return result


def clear_binding(row: UpstreamModelORM) -> None:
    """Drop the explicit binding; later adopt passes fall back to name matching."""
    row.modelsdev_provider = ""
    row.modelsdev_model = ""


def adopt_rows_from_cache(
    session: Session,
    rows: Iterable[UpstreamModelORM],
) -> dict[str, int]:
    """Fill blank keys on freshly created rows from the stored snapshot only.

    Import / manual creation must stay fast and offline-tolerant: no network
    here, a missing or stale snapshot simply fills nothing (the daily job or the
    toolbar sync catches up). Returns {filled_models, filled_keys}.
    """
    snapshot_rows = _snapshot_rows()
    filled_models = 0
    filled_keys = 0
    for row in rows:
        item = _adopt_item(
            row,
            rows=snapshot_rows,
            refreshed=False,
            provider_hints=_provider_hints(session, row),
        )
        if item["filled"]:
            filled_models += 1
            filled_keys += len(item["filled"])
    return {"filled_models": filled_models, "filled_keys": filled_keys}


def adopt_all(
    session: Session,
    *,
    fetch: Callable[[], dict[str, Any]] | None = None,
    settings: Settings | None = None,
    actor: str,
) -> dict[str, Any]:
    """One adopt pass over every upstream model (batch endpoint / daily job)."""
    audit.require_actor(actor, operation="models.dev 同步")
    resolved = settings or get_settings()
    refreshed, counts = _refresh_best_effort(session, fetch=fetch, settings=resolved)
    rows_snapshot = _snapshot_rows()
    items: list[dict[str, Any]] = []
    for row in session.scalars(select(UpstreamModelORM)).all():
        items.append(
            _adopt_item(
                row,
                rows=rows_snapshot,
                refreshed=refreshed,
                provider_hints=_provider_hints(session, row),
            )
        )
    return {
        "refreshed": refreshed,
        "snapshot": counts,
        "total": len(items),
        "matched": sum(1 for item in items if item["matched"]),
        "filled_models": sum(1 for item in items if item["status"] == FILLED),
        "filled_keys": sum(len(item["filled"]) for item in items),
        "no_match": sum(1 for item in items if not item["matched"]),
        "items": items,
    }


# ------------------------------------------------------------- user exposure


def _merge_member_parameters(base: dict[str, Any], incoming: dict[str, Any]) -> None:
    """Fill base's blank keys from a member (same 只填空 semantics, no source)."""
    if base["max_input_tokens"] == 0 and incoming["max_input_tokens"] > 0:
        base["max_input_tokens"] = incoming["max_input_tokens"]
    if base["max_output_tokens"] == 0 and incoming["max_output_tokens"] > 0:
        base["max_output_tokens"] = incoming["max_output_tokens"]
    for key in ("input_types", "output_types"):
        if base[key] == _BLANK_DEFAULTS[key] and incoming[key] != _BLANK_DEFAULTS[key]:
            base[key] = list(incoming[key])
    for key in BOOL_FIELDS:
        if base[key] is False and incoming[key] is True:
            base[key] = True
    if base["reasoning_level"] == "" and incoming["reasoning_level"]:
        base["reasoning_level"] = incoming["reasoning_level"]
    if base["reasoning_levels"] == [] and incoming["reasoning_levels"]:
        base["reasoning_levels"] = list(incoming["reasoning_levels"])
    if base["default_reasoning_level"] == "" and incoming["default_reasoning_level"]:
        base["default_reasoning_level"] = incoming["default_reasoning_level"]


def user_model_parameters(session: Session) -> list[dict[str, Any]]:
    """Enabled public models -> merged parameter block for GET /api/v1/my/models.

    Members are walked in priority order; the first enabled member seeds the
    block and later members fill its blank keys (same 只填空 semantics, no
    source tracking). No cost/markup key is ever included: this response feeds
    the playground and the 我的 page, which must not surface money.
    """
    public_rows = list(
        session.scalars(
            select(PublicModelORM).where(PublicModelORM.enabled).order_by(PublicModelORM.name)
        ).all()
    )
    items: list[dict[str, Any]] = []
    for public in public_rows:
        targets = list(
            session.scalars(
                select(ModelTargetORM)
                .where(
                    ModelTargetORM.public_model_id == public.id,
                    ModelTargetORM.enabled,
                )
                .order_by(ModelTargetORM.priority, ModelTargetORM.position, ModelTargetORM.id)
            ).all()
        )
        merged: dict[str, Any] | None = None
        sources: list[str] = []
        model_type = ""
        for target in targets:
            member = session.get(UpstreamModelORM, target.upstream_model_id)
            if member is None or not member.enabled:
                continue
            decoded = decode_parameters(member.parameters_json)
            if merged is None:
                merged = decoded
                model_type = member.model_type
            else:
                _merge_member_parameters(merged, decoded)
            sources.append(member.name)
        if merged is None:
            continue
        items.append(
            {
                "name": public.name,
                "model_type": model_type,
                "parameters": merged,
                "sources": sources,
            }
        )
    return items
