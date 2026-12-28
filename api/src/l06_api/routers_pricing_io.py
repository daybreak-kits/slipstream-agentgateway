"""ADR-020 price JSON one-click export/import.

GET /api/v1/prices/export and POST /api/v1/prices/import.

Isolated router so the billing-router owner stays untouched. Both endpoints read
and write the upstream-model rows (ADR-020 authority); the legacy versioned
books are history only. Price documents cover all four cost buckets on the
upstream-model row (input, output, cache_read, cache_write); cache prices are
no longer edited through a separate versioned endpoint.

Permissions reuse the upstream-model registry keys (no new permission keys):
export = upstream_models:read; import = billing:cost plus upstream_models:write,
the same pair a single-row price save needs (a batch import is a money write).
Cost fields in the export response are still removed by the central money filter
for callers without billing:cost (docs §0.5).

The import body is validated via PriceImportIn.model_validate instead of a
typed signature parameter: a request model referenced by FastAPI would land in
components.schemas and make the committed web/src/generated/contract.ts stale,
and web/ is owned by another worker in this phase. The import is all-or-
nothing: the service raises per-line 422s before any write, and the session is
committed only after a fully valid batch.
"""

from __future__ import annotations

from fastapi import APIRouter, Body, Depends
from pydantic import ValidationError
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l03_adapters.spi import DataPlaneAdapter
from l04_repo.orm import UpstreamModelORM
from l05_service import pricing, usage_ingest
from l05_service.rollout import save_and_apply
from l06_api.deps import apply_queue_turn, get_adapter, require, session_of
from l06_api.error_text import validation_error_lines
from l06_api.responses.ops import PriceExportOut
from l06_api.schemas import PriceImportIn, PriceImportResult

router = APIRouter(tags=["pricing-io"])


@router.get(
    "/api/v1/prices/export",
    response_model=PriceExportOut,
    dependencies=[Depends(require("upstream_models:read"))],
)
def export_prices(session: Session = Depends(session_of)) -> dict:
    """Current effective prices of every upstream model as one editable JSON file."""
    return pricing.export_model_prices(session)


@router.post(
    "/api/v1/prices/import",
    response_model=PriceImportResult,
    dependencies=[Depends(require("billing:cost")), Depends(apply_queue_turn)],
)
def import_prices(
    payload: dict = Body(...),
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("upstream_models:write")),
) -> dict:
    """Bulk-edit prices from an exported file; rejected batches change nothing.

    Money write: needs billing:cost, exactly like the single-row PATCH. Rows may
    carry a per-row version (the batch editor does); a stale one answers 409 and
    the whole batch is not applied. After a valid write, each touched model's
    pending events are re-priced by the same service as the single-row PATCH.
    The response reports how many were re-priced and how much was deducted; if a
    deduction crosses the prepaid line, one rollout follows (ticket 42).
    """
    try:
        body = PriceImportIn.model_validate(payload)
    except ValidationError as exc:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "价目导入请求格式不正确",
            # Same 「字段：原因」 lines as every other 422, capped (甲-4).
            details={"errors": validation_error_lines(exc.errors())},
        ) from None
    applied: list[UpstreamModelORM] = []
    result = pricing.import_model_prices(
        session,
        [row.model_dump() for row in body.upstream_models],
        applied_models=applied,
    )
    reprice = usage_ingest.reprice_unpriced_events(session, applied)
    save_and_apply(
        session,
        adapter,
        principal.username,
        reason=reprice.crossings.reason() if reprice.crossings else "prices-import",
    )
    result["reprice"] = reprice.as_dict()
    return result
