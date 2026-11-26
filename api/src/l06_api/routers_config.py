"""Configuration rollout routes: apply, rollback, revision history."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l04_repo.orm import ConfigRevisionORM
from l05_service.auth import Principal
from l05_service.rollout import Rollout, TriggerKind, save_and_apply
from l06_api.deps import apply_queue_turn, get_adapter, page_params, require, session_of
from l06_api.list_support import (
    ListEnvelope,
    contains_ci,
    envelope,
    exact_count,
    fetch_page,
    keyword_clause,
    order_by_stable,
    parse_sort,
)
from l06_api.schemas import ApplyIn, ConfigRevisionOut, ConfigStatusOut

router = APIRouter(prefix="/api/v1/config", tags=["config"])

REVISION_SORTS = {"created_at_ms": ConfigRevisionORM.created_at_ms}


def _body(row: ConfigRevisionORM) -> ConfigRevisionOut:
    return ConfigRevisionOut.model_validate(row)


@router.post(
    "/apply",
    response_model=ConfigRevisionOut,
    dependencies=[Depends(apply_queue_turn)],
)
def apply_config(
    payload: ApplyIn,
    session: Session = Depends(session_of),
    adapter=Depends(get_adapter),
    principal: Principal = Depends(require("config:write")),
) -> ConfigRevisionOut:
    """Manual retry: render, write, wait for the gateway, archive, commit.

    Ticket 56 routing saves do this automatically; this endpoint stays for a
    failed apply and never skips an unchanged render (manual means apply).
    """
    outcome = save_and_apply(
        session, adapter, principal.username, reason=payload.reason, trigger=TriggerKind.MANUAL
    )
    if outcome.revision is None:
        raise AppError(ErrorCode.APPLY_FAILED, outcome.detail or "没有可下发的公开模型，无法下发")
    return _body(outcome.revision)


@router.post("/rollback/{revision_id}", response_model=ConfigRevisionOut)
def rollback(
    revision_id: str,
    session: Session = Depends(session_of),
    adapter=Depends(get_adapter),
    principal: Principal = Depends(require("config:write")),
) -> ConfigRevisionOut:
    row = Rollout(session, adapter).rollback(revision_id, principal.username)
    session.commit()
    return _body(row)


@router.get("/status", response_model=ConfigStatusOut)
def config_status(
    session: Session = Depends(session_of),
    adapter=Depends(get_adapter),
    _principal: Principal = Depends(require("config:read")),
) -> ConfigStatusOut:
    """What the data plane serves now: real file hash / drift detail (S5).

    The driver compares the file on disk with the last apply marker; the JSON
    mirrors DataPlaneStatus and attaches the active archived revision so the
    dashboard can explain the source of truth without a second request.
    """
    snapshot = Rollout(session, adapter).status()
    return ConfigStatusOut(
        config_hash=snapshot.data_plane.config_hash,
        process_version=snapshot.data_plane.process_version,
        listening=snapshot.data_plane.listening,
        detail=snapshot.data_plane.detail,
        active_revision=_body(snapshot.active_revision) if snapshot.active_revision else None,
    )


@router.get("/revisions", response_model=ListEnvelope[ConfigRevisionOut])
def list_revisions(
    session: Session = Depends(session_of),
    _principal: Principal = Depends(require("config:read")),
    page_size: int = 50,
    offset: int = 0,
    q: str = "",
    sort: str = "",
    order: str = "",
    trigger: str = "",
    status: str = "",
    operator: str = "",
    from_ms: int = 0,
    to_ms: int = 0,
) -> ListEnvelope[ConfigRevisionOut]:
    """Configuration revisions: q over operator/reason, filters, stable server sort.

    Filters: trigger、status、operator、from_ms/to_ms（created_at_ms 时间窗）.
    Sort key: created_at_ms (default created_at_ms.desc, id tie-break). Total is
    exact (history is bounded by the retained revision count).
    """
    limit, off = page_params(page_size, offset)
    key, descending = parse_sort(
        sort,
        allowed=REVISION_SORTS,
        default="created_at_ms",
        order=order,
        default_descending=True,
    )
    statement = select(ConfigRevisionORM)
    clause = keyword_clause([ConfigRevisionORM.operator, ConfigRevisionORM.reason], q)
    if clause is not None:
        statement = statement.where(clause)
    if trigger:
        statement = statement.where(ConfigRevisionORM.trigger == trigger)
    if status:
        statement = statement.where(ConfigRevisionORM.status == status)
    if operator:
        statement = statement.where(contains_ci(ConfigRevisionORM.operator, operator))
    if from_ms > 0:
        statement = statement.where(ConfigRevisionORM.created_at_ms >= from_ms)
    if to_ms > 0:
        statement = statement.where(ConfigRevisionORM.created_at_ms <= to_ms)
    count = exact_count(session, statement)
    statement = order_by_stable(
        statement,
        column=REVISION_SORTS[key],
        descending=descending,
        tiebreak=ConfigRevisionORM.id,
    )
    rows, has_more = fetch_page(session, statement, limit=limit, offset=off)
    return ListEnvelope(
        **envelope(
            [_body(row) for row in rows],
            count=count,
            has_more=has_more,
            limit=limit,
            offset=off,
        )
    )
