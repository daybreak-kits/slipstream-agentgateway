"""Model-level pricing engine for integer micro columns (W2 target schema).

One truth source per upstream model: five integer micro-per-1M prices plus one
integer basis-point markup (12000 = 1.2x). Money stays integer end to end and is
rounded HALF_UP exactly once per request, at the micro boundary. A missing unit
price is "unpriced" (None), never a silent zero.

The public HTTP shape keeps the historical decimal dollars form for this
baseline (the contract workstream owns the wire change): helpers here convert
between decimal display strings and the stored micro/bp integers.
"""

from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal, DecimalException

from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import now_ms
from l04_repo.orm import (
    GatewayUsageEventORM,
    ModelTargetORM,
    PublicModelORM,
    UpstreamModelORM,
)
from l05_service.concurrency import (
    CONFLICT_MESSAGE,
    current_updated_at_ms,
    current_version,
)
from l05_service.money import MICRO, round_micro

BP_SCALE = 10_000  # markup 12000 bp == 1.2x
MAX_MARKUP_BP = 1_000_000  # 100x ceiling for typos
#: Cost/charge are both signed 64-bit INTEGER micro columns. The worst-case
#: charge is cost x 100x markup, so cap the stored cost at floor(INT64_MAX/100):
#: 92_233_720_368_547_758 micro per 1M tokens (= 92_233_720_368.547758 USD/1M).
MAX_MARKUP_FACTOR = MAX_MARKUP_BP // BP_SCALE  # 100
MAX_COST_MICRO = ((1 << 63) - 1) // MAX_MARKUP_FACTOR
MAX_COST_USD = Decimal(MAX_COST_MICRO) / Decimal(MICRO)
MAX_COST_USD_TEXT = format(MAX_COST_USD, "f")
#: Smallest positive ratio whose HALF_UP quantization reaches one basis point.
MIN_MARKUP = Decimal(1) / Decimal(BP_SCALE * 2)  # 0.00005
MAX_MARKUP_RATIO = Decimal(MAX_MARKUP_BP) / Decimal(BP_SCALE)  # 100
#: Price-import row diagnostics shown in one 422 (甲-4: 价目导入同样设上限).
PRICE_IMPORT_MAX_ERRORS = 50
_MICRO_QUANTUM = Decimal("0.000001")
_MARKUP_QUANTUM = Decimal("0.0001")


def _decimal(value: object) -> Decimal | None:
    """Best-effort Decimal conversion; None for empty / invalid values."""
    if value is None or value == "":
        return None
    if isinstance(value, Decimal):
        return value
    try:
        return Decimal(str(value))
    except (DecimalException, ValueError, TypeError, OverflowError):
        return None


def decimal_text(value: Decimal | None, quantum: Decimal = _MICRO_QUANTUM) -> str | None:
    """Stable string form for JSON (Decimal is not JSON-serialisable by default)."""
    if value is None:
        return None
    return format(value.quantize(quantum, rounding=ROUND_HALF_UP), "f")


def micro_text(micro: int | None) -> str | None:
    """Stored micro-per-1M integer rendered as the historical dollar string."""
    if micro is None:
        return None
    return decimal_text(Decimal(int(micro)) / MICRO)


def markup_text(markup_bp: int | None) -> str:
    """Stored basis points rendered as the historical ratio string (default 1.2000)."""
    bp = 12_000 if markup_bp is None else int(markup_bp)
    return format((Decimal(bp) / BP_SCALE).quantize(_MARKUP_QUANTUM), "f")


def _cost_too_large(field: str) -> AppError:
    return AppError(
        ErrorCode.VALIDATION_ERROR,
        f"{field} 超出支持范围（最多 {MAX_COST_USD_TEXT} USD/1M tokens）",
        details={"field": field, "max_usd_per_1m": MAX_COST_USD_TEXT},
    )


def _markup_too_large(value: object) -> AppError:
    return AppError(
        ErrorCode.VALIDATION_ERROR,
        "markup 不能超过 100",
        details={"markup": str(value)[:80], "max": "100"},
    )


def _markup_too_small() -> AppError:
    return AppError(
        ErrorCode.VALIDATION_ERROR,
        "markup 过小：四舍五入后不足 1 个基点（0.0001），最小为 0.00005",
        details={"min_markup": "0.00005", "min_markup_bp": 1},
    )


def validate_cost(value: object, field: str) -> int | None:
    """Validate one cost price given in dollars; returns micro per 1M tokens.

    Decimal inputs can be non-finite or have enormous exponents; every such
    value becomes an actionable 422 AppError before any database write. The
    upper bound fits both the cost column and the worst-case marked-up charge
    in signed 64-bit INTEGER micro units.
    """
    parsed = _decimal(value)
    if parsed is None:
        if value in (None, ""):
            return None
        raise AppError(ErrorCode.VALIDATION_ERROR, field + " 必须是数字")
    try:
        finite = parsed.is_finite()
    except DecimalException:
        finite = False
    if not finite:
        raise AppError(ErrorCode.VALIDATION_ERROR, field + " 必须是有限数字")
    try:
        if parsed < 0:
            raise AppError(ErrorCode.VALIDATION_ERROR, field + " 不能为负数")
        if parsed > MAX_COST_USD:
            raise _cost_too_large(field)
        rounded = (parsed * MICRO).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
        if not rounded.is_finite():
            raise _cost_too_large(field)
        micro = int(rounded)
    except AppError:
        raise
    except (DecimalException, OverflowError, ValueError, TypeError):
        raise _cost_too_large(field) from None
    if micro < 0:
        raise AppError(ErrorCode.VALIDATION_ERROR, field + " 不能为负数")
    if micro > MAX_COST_MICRO:
        raise _cost_too_large(field)
    return micro


def validate_markup(value: object) -> int:
    """Validate a markup ratio; returns integer basis points.

    Only effective markups in [1 bp, 100x] are accepted: explicit 0, negative,
    non-finite and positive values rounding below 0.0001 (for example 0.00004)
    are rejected, never silently stored as free. The smallest accepted ratio is
    0.00005 because HALF_UP quantization maps it to 1 bp.
    """
    parsed = _decimal(value)
    if parsed is None:
        raise AppError(ErrorCode.VALIDATION_ERROR, "markup 必须是数字")
    try:
        finite = parsed.is_finite()
    except DecimalException:
        finite = False
    if not finite:
        raise AppError(ErrorCode.VALIDATION_ERROR, "markup 必须是有限数字")
    try:
        if parsed <= 0:
            raise AppError(ErrorCode.VALIDATION_ERROR, "markup 必须大于 0（花费 = 成本 × 倍率）")
        if parsed > MAX_MARKUP_RATIO:
            raise _markup_too_large(value)
        if parsed < MIN_MARKUP:
            raise _markup_too_small()
        bp = int((parsed * BP_SCALE).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    except AppError:
        raise
    except (DecimalException, OverflowError, ValueError, TypeError):
        raise AppError(ErrorCode.VALIDATION_ERROR, "markup 数值精度过高或超出可计算范围") from None
    if bp <= 0:
        raise _markup_too_small()
    if bp > MAX_MARKUP_BP:
        raise _markup_too_large(value)
    return bp


def cost_numerator(
    input_tokens: int,
    output_tokens: int,
    cost_input_per_1m_micro: int | None,
    cost_output_per_1m_micro: int | None,
    *,
    cache_read_tokens: int = 0,
    cache_write_tokens: int = 0,
    cache_read_per_1m_micro: int | None = None,
    cache_write_per_1m_micro: int | None = None,
) -> int | None:
    """Unrounded micro numerator for one request; None when a bucket has no price.

    micro-per-1M x tokens still needs one division by 1M. Keep the numerator
    unrounded so input, output and cache buckets add together before one HALF_UP
    division at the micro boundary. Cache read/write are separate buckets:
    cached = read + write. When input_tokens >= cached the input is the
    cache-folded figure and only net = input - cached is billed at the input
    price; otherwise the vendor reported input in parallel/net form and the
    original input_tokens stays billable. A cache bucket with tokens > 0 needs
    its own price: NULL means unpriced, while an explicit 0 is a priced free
    bucket. Missing cache prices for zero-token cache buckets never matter.
    """
    input_tokens = max(int(input_tokens or 0), 0)
    output_tokens = max(int(output_tokens or 0), 0)
    cache_read_tokens = max(int(cache_read_tokens or 0), 0)
    cache_write_tokens = max(int(cache_write_tokens or 0), 0)
    if cost_input_per_1m_micro is None and cost_output_per_1m_micro is None:
        return None
    if input_tokens > 0 and cost_input_per_1m_micro is None:
        return None
    if output_tokens > 0 and cost_output_per_1m_micro is None:
        return None
    if cache_read_tokens > 0 and cache_read_per_1m_micro is None:
        return None
    if cache_write_tokens > 0 and cache_write_per_1m_micro is None:
        return None
    cached_tokens = cache_read_tokens + cache_write_tokens
    if input_tokens >= cached_tokens:
        net_input_tokens = max(input_tokens - cached_tokens, 0)
    else:
        net_input_tokens = input_tokens
    numerator = 0
    if cost_input_per_1m_micro is not None:
        numerator += net_input_tokens * int(cost_input_per_1m_micro)
    if cost_output_per_1m_micro is not None:
        numerator += output_tokens * int(cost_output_per_1m_micro)
    if cache_read_per_1m_micro is not None:
        numerator += cache_read_tokens * int(cache_read_per_1m_micro)
    if cache_write_per_1m_micro is not None:
        numerator += cache_write_tokens * int(cache_write_per_1m_micro)
    return numerator


def cost_micro(
    input_tokens: int,
    output_tokens: int,
    cost_input_per_1m_micro: int | None,
    cost_output_per_1m_micro: int | None,
    *,
    cache_read_tokens: int = 0,
    cache_write_tokens: int = 0,
    cache_read_per_1m_micro: int | None = None,
    cache_write_per_1m_micro: int | None = None,
) -> int | None:
    """Exact request cost in micro; one HALF_UP division at the micro boundary."""
    numerator = cost_numerator(
        input_tokens,
        output_tokens,
        cost_input_per_1m_micro,
        cost_output_per_1m_micro,
        cache_read_tokens=cache_read_tokens,
        cache_write_tokens=cache_write_tokens,
        cache_read_per_1m_micro=cache_read_per_1m_micro,
        cache_write_per_1m_micro=cache_write_per_1m_micro,
    )
    return None if numerator is None else round_micro(numerator)


def event_cost_micro(event: GatewayUsageEventORM, model: UpstreamModelORM) -> int | None:
    """Single pricing entry point for one usage event and its upstream model.

    First billing and the pending re-price both call this helper, so the cache
    bucket split, missing-price rule and single rounding cannot drift between
    the two paths.
    """
    return cost_micro(
        event.input_tokens,
        event.output_tokens,
        model.cost_input_per_1m_micro,
        model.cost_output_per_1m_micro,
        cache_read_tokens=event.cache_read_tokens,
        cache_write_tokens=event.cache_write_tokens,
        cache_read_per_1m_micro=model.cache_read_per_1m_micro,
        cache_write_per_1m_micro=model.cache_write_per_1m_micro,
    )


def spend_micro(cost_amount_micro: int | None, markup_bp: int | None) -> int | None:
    """花费 = 成本 × 倍率 (one rounding); None stays unpriced."""
    if cost_amount_micro is None or markup_bp is None:
        return None
    return round_micro(int(cost_amount_micro) * int(markup_bp), BP_SCALE)


def margin_micro(spend: int | None, cost: int | None) -> int | None:
    """毛利 = 花费 - 成本; either side missing means unknown (None)."""
    if spend is None or cost is None:
        return None
    return spend - cost


def markup_ratio(spend: int | None, cost: int | None) -> Decimal | None:
    """Effective markup = 花费 / 成本; None when cost is unknown or zero."""
    if spend is None or cost is None or cost == 0:
        return None
    return (Decimal(spend) / Decimal(cost)).quantize(_MARKUP_QUANTUM, rounding=ROUND_HALF_UP)


def unit_prices(model: UpstreamModelORM) -> tuple[Decimal | None, Decimal | None]:
    """(input, output) effective unit prices in micro-per-1M = cost x markup."""
    # Explicit 0 is a real stored value (legacy free row) and settles as free;
    # only NULL/missing falls back to the house default 1.2x. Never use `or`: it
    # would turn 0 into 12000 and advertise 1.2x while billing zero.
    markup_bp = getattr(model, "markup_bp", None)
    effective_bp = 12_000 if markup_bp is None else int(markup_bp)
    markup = Decimal(effective_bp) / BP_SCALE
    cost_input = getattr(model, "cost_input_per_1m_micro", None)
    cost_output = getattr(model, "cost_output_per_1m_micro", None)
    return (
        (Decimal(int(cost_input)) * markup) if cost_input is not None else None,
        (Decimal(int(cost_output)) * markup) if cost_output is not None else None,
    )


def _weight(context: str, target: ModelTargetORM) -> Decimal:
    """Member weight: routing mode decides; weighted uses the stored weight."""
    if context == "weighted":
        return Decimal(max(int(target.weight or 0), 0))
    return Decimal(1)


def public_model_price(
    model: PublicModelORM,
    targets: list[ModelTargetORM],
    models: dict[str, UpstreamModelORM],
) -> dict:
    """Derived, read-only price for one public model (weighted average of members)."""
    context = model.routing_mode
    input_numer = Decimal(0)
    output_numer = Decimal(0)
    input_weight = Decimal(0)
    output_weight = Decimal(0)
    priced_members = 0
    for target in targets:
        member = models.get(target.upstream_model_id)
        if member is None:
            continue
        weight = _weight(context, target)
        price_input, price_output = unit_prices(member)
        counted = False
        if price_input is not None:
            input_numer += price_input * weight
            input_weight += weight
            counted = True
        if price_output is not None:
            output_numer += price_output * weight
            output_weight += weight
            counted = True
        if counted:
            priced_members += 1
    reason = ""
    if context == "weighted" and targets and input_weight == 0 and output_weight == 0:
        reason = "weights_zero"
    elif priced_members == 0:
        reason = "no_priced_members"
    available = priced_members > 0 and not reason
    price_input = input_numer / input_weight if input_weight > 0 else None
    price_output = output_numer / output_weight if output_weight > 0 else None
    return {
        "public_model_id": model.id,
        "name": model.name,
        "routing_mode": context,
        "currency": "USD",
        "price_input_per_1m": (
            decimal_text(price_input / MICRO) if price_input is not None else None
        ),
        "price_output_per_1m": (
            decimal_text(price_output / MICRO) if price_output is not None else None
        ),
        "priced_members": priced_members,
        "total_members": len(targets),
        "weight_basis": "weight" if context == "weighted" else "equal",
        "available": available,
        "reason": reason,
        "read_only": True,
    }


def public_model_price_rows(session: Session) -> list[dict]:
    """All public models with their derived price; public models are never priced in a book."""
    models = {row.id: row for row in session.scalars(select(UpstreamModelORM)).all()}
    grouped: dict[str, list[ModelTargetORM]] = {}
    for target in session.scalars(select(ModelTargetORM)).all():
        grouped.setdefault(target.public_model_id, []).append(target)
    output = []
    for public in session.scalars(
        select(PublicModelORM).order_by(PublicModelORM.created_at_ms, PublicModelORM.id)
    ).all():
        output.append(public_model_price(public, grouped.get(public.id, []), models))
    return output


# ------------------------------------------------------- price JSON export/import

PRICE_EXPORT_SCHEMA_VERSION = 1
#: v1 scope note: cache prices live on the model row now and are still not part
#: of the legacy three-field export file.
CACHE_PRICES_SCOPE = "on_model_row"


def export_model_prices(session: Session) -> dict:
    """Current effective prices for every upstream model (micro columns)."""
    rows = session.scalars(
        select(UpstreamModelORM).order_by(
            UpstreamModelORM.upstream_id, UpstreamModelORM.name, UpstreamModelORM.id
        )
    ).all()
    return {
        "schema_version": PRICE_EXPORT_SCHEMA_VERSION,
        "exported_at_ms": now_ms(),
        "meta": {"cache_prices": CACHE_PRICES_SCOPE},
        "upstream_models": [
            {
                "id": row.id,
                "name": row.name,
                "model_type": row.model_type,
                "cost_input_per_1m": micro_text(row.cost_input_per_1m_micro),
                "cost_output_per_1m": micro_text(row.cost_output_per_1m_micro),
                "cache_read_per_1m": micro_text(row.cache_read_per_1m_micro),
                "cache_write_per_1m": micro_text(row.cache_write_per_1m_micro),
                "markup": markup_text(row.markup_bp),
            }
            for row in rows
        ],
    }


def _locate_import_target(
    models: dict[str, UpstreamModelORM],
    by_name: dict[str, list[UpstreamModelORM]],
    model_id: str,
    name: str,
) -> UpstreamModelORM:
    if model_id:
        if model_id not in models:
            raise LookupError(f"未知上游模型 id: {model_id}")
        return models[model_id]
    if name:
        matches = by_name.get(name, [])
        if len(matches) > 1:
            raise LookupError(
                f"模型名重名歧义: {name}（{len(matches)} 条同名模型，请改用 id 定位）"
            )
        if not matches:
            raise LookupError(f"未知上游模型: {name}")
        return matches[0]
    raise LookupError("缺少 id 或 name，无法定位上游模型")


def import_model_prices(
    session: Session,
    rows: list[dict],
    *,
    applied_models: list[UpstreamModelORM] | None = None,
) -> dict:
    """Validate the whole batch, then update model rows in one transaction.

    ``applied_models`` is an optional out-parameter for the caller that re-prices
    pending events: it receives the rows whose price patch was actually written
    (skipped blank rows are not included).

    A row may carry the version of the upstream model it was read from (the
    console batch editor does; a JSON file does not). A stale version rejects the
    whole batch with the same 409 as a single-row save, so a batch never
    overwrites a row someone else edited meanwhile.
    """
    models = {row.id: row for row in session.scalars(select(UpstreamModelORM)).all()}
    by_name: dict[str, list[UpstreamModelORM]] = {}
    for row in models.values():
        by_name.setdefault(row.name, []).append(row)

    errors: list[dict] = []
    conflicts: list[dict] = []
    updates: list[tuple[UpstreamModelORM, dict[str, int]]] = []
    claimed: set[str] = set()
    for index, item in enumerate(rows):
        model_id = str(item.get("id") or "").strip()
        name = str(item.get("name") or "").strip()
        where = {"index": index, "id": model_id or None, "name": name or None}
        try:
            target = _locate_import_target(models, by_name, model_id, name)
        except LookupError as exc:
            errors.append({**where, "message": str(exc)})
            continue
        if target.id in claimed:
            errors.append(
                {
                    **where,
                    "message": f"重复条目：模型 {target.id}（{target.name}）在本批中出现多次",
                }
            )
            continue
        problems: list[str] = []
        patch: dict[str, int] = {}
        for field, column in (
            ("cost_input_per_1m", "cost_input_per_1m_micro"),
            ("cost_output_per_1m", "cost_output_per_1m_micro"),
            ("cache_read_per_1m", "cache_read_per_1m_micro"),
            ("cache_write_per_1m", "cache_write_per_1m_micro"),
            ("markup", "markup_bp"),
        ):
            value = item.get(field)
            if value is None:
                continue
            try:
                if field == "markup":
                    patch[column] = validate_markup(value)
                else:
                    parsed = validate_cost(value, field)
                    if parsed is not None:
                        patch[column] = parsed
            except AppError as exc:
                problems.append(exc.message)
        if problems:
            errors.append({**where, "message": "；".join(problems)})
            continue
        # A blank row (no price field at all) writes nothing, so its version
        # precondition would only reject a harmless no-op.
        if patch and item.get("version") is not None:
            yours = int(item["version"])
            latest = current_version(target)
            if yours != latest:
                conflicts.append(
                    {
                        "id": target.id,
                        "name": target.name,
                        "your_version": yours,
                        "latest_version": latest,
                        "updated_at_ms": current_updated_at_ms(target),
                    }
                )
                continue
        claimed.add(target.id)
        updates.append((target, patch))

    if errors:
        # Cap the per-row list (甲-4): a 500-row file must not echo 500 lines.
        total = len(errors)
        shown = errors[:PRICE_IMPORT_MAX_ERRORS]
        if total > len(shown):
            shown = [*shown, {"message": f"另有 {total - len(shown)} 行有误，未逐条列出"}]
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"价目导入校验失败，全部未生效（{total} 行有误）",
            details={"errors": shown},
        )

    if conflicts:
        first = conflicts[0]
        raise AppError(
            ErrorCode.CONFLICT,
            CONFLICT_MESSAGE,
            details={
                "entity": "上游模型",
                "id": first["id"],
                "latest_version": first["latest_version"],
                "updated_at_ms": first["updated_at_ms"],
                "your_version": first["your_version"],
                "conflicts": conflicts,
            },
        )

    changed = 0
    skipped = 0
    for target, patch in updates:
        if not patch:
            skipped += 1
            continue
        for field, value in patch.items():
            setattr(target, field, value)
        changed += 1
        if applied_models is not None:
            applied_models.append(target)
    return {"changed": changed, "missing": [], "skipped": skipped}
