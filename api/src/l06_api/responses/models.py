"""Response models for the model catalogue: upstream models and public models.

UpstreamModelOut / PublicModelOut / ModelTargetOut live in
l06_api.list_models (shared with the list envelopes); the batch action result
is the only shape this domain adds on top of them.
"""

from __future__ import annotations

from pydantic import BaseModel, Field

from l06_api.list_models import PublicModelOut, UpstreamModelOut
from l06_api.responses.common import BatchFailureOut, WindowSkipOut
from l06_api.schemas import RepriceSummary


class ModelBatchResultOut(BaseModel):
    """Result of PATCH /{upstream,public}-models/batch: per-row, never all-or-nothing.

    Delete is the exception (ADR-027 修订注记): a refused delete is a 409 and
    never reaches this shape, so a 200 here still reports every row.
    """

    action: str
    changed: list[str] = Field(default_factory=list)
    missing: list[str] = Field(default_factory=list)
    failed: list[BatchFailureOut] = Field(default_factory=list)
    #: Only an enable carries it: periodic windows this enable skipped.
    window_skipped: list[WindowSkipOut] | None = None


class UpstreamModelPatchOut(UpstreamModelOut):
    """PATCH /api/v1/upstream-models/{id}: the row plus what the save changed underneath.

    window_skip: a periodic window this enable skipped (null otherwise).
    reprice: the automatic pending-event re-price after a price save (null when
    the patch carried no price field).
    """

    window_skip: WindowSkipOut | None = None
    reprice: RepriceSummary | None = None


class PublicModelPatchOut(PublicModelOut):
    """PATCH /api/v1/public-models/{id}: the row plus a skipped periodic window."""

    window_skip: WindowSkipOut | None = None
