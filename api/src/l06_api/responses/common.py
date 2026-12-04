"""Response shapes shared by more than one router domain."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class DeletedOut(BaseModel):
    """DELETE acknowledgement: the id that no longer exists."""

    model_config = ConfigDict(extra="forbid")

    deleted: str


class BatchFailureOut(BaseModel):
    """One row a batch action refused; the console shows message, code stays machine-readable."""

    id: str
    code: str
    message: str
    #: 409 blockers ride along (which reference stopped a delete, which window is open).
    details: dict[str, Any] | None = None


class WindowSkipOut(BaseModel):
    """A periodic availability window this enable skipped instead of cooling through.

    The single-row PATCH responses carry no id (the route already names the row);
    the batch result adds one so the console can attribute the skip per row.
    """

    id: str | None = None
    rule_ids: list[str] = Field(default_factory=list)
    skip_until_ms: int
    message: str
