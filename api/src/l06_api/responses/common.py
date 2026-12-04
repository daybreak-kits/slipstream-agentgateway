"""Response shapes shared by more than one router domain."""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict


class DeletedOut(BaseModel):
    """DELETE acknowledgement: the id that no longer exists."""

    model_config = ConfigDict(extra="forbid")

    deleted: str
