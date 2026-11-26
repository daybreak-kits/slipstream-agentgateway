"""Availability rule routes (ADR-004: two kinds, one table).

The router is intentionally thin: validation, writes and projection sync live in
``l05_service.availability``. Ticket 10 removed the standalone availability page;
model availability is edited as row state on the model page, while this rule API
stays for scoped bans/cooldowns.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session, aliased

from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import now_ms
from l03_adapters.spi import DataPlaneAdapter
from l04_repo.orm import (
    AvailabilityRuleORM,
    ModelTargetORM,
    PublicModelORM,
    UpstreamModelORM,
    UpstreamORM,
)
from l04_repo.paging import CappedCount
from l05_service import availability
from l05_service.availability import report_timezone, rule_is_active
from l05_service.concurrency import bump, require_version
from l05_service.rollout import Rollout
from l06_api.deps import get_adapter, page_params, require, session_of
from l06_api.list_models import AvailabilityRuleOut
from l06_api.list_support import (
    ListEnvelope,
    envelope,
    exact_count,
    fetch_page,
    keyword_clause,
    order_by_stable,
    parse_sort,
)
from l06_api.schemas import RuleCreate, RulePatch

router = APIRouter(prefix="/api/v1/availability-rules", tags=["availability"])

AVAILABILITY_SORTS = {"created_at_ms": AvailabilityRuleORM.created_at_ms}
AVAILABILITY_RULE_SCOPES = {
    "upstream": "upstream_id",
    "upstream_model": "upstream_model_id",
    "public_model": "public_model_id",
    "model_target": "model_target_id",
}


def _apply(session: Session, adapter: DataPlaneAdapter, principal, *, reason: str) -> None:
    """Write-then-apply (ticket 02): availability writes push the data plane.

    rules_changed_since only sees rules whose effective state *changed over
    time*, so create/update/delete of a rule would otherwise wait for a manual
    apply (or the job's window boundary) before the router honoured it.
    """
    # keep-booked：行已提交，渲染失败（例如所有目标临时冷却导致无路由可下发）
    # 不应把已生效的业务写入变成 502；下一次可用性写或 job 会再次下发。
    Rollout(session, adapter).apply(principal.username, reason=reason, on_failure="keep-booked")
    session.commit()


def _body(row: AvailabilityRuleORM) -> dict:
    return {
        "id": row.id,
        "kind": row.kind,
        "scope": row.scope,
        "scope_id": row.scope_id,
        "recurrence": row.recurrence,
        "expires_at_ms": row.expires_at_ms,
        "schedule_json": row.schedule_json,
        "note": row.note,
        "created_at_ms": row.created_at_ms,
        # Optimistic-concurrency token for PATCH /api/v1/availability-rules/{id}.
        "version": row.version,
        "updated_at_ms": row.updated_at_ms,
    }


@router.post("", status_code=201)
def create_rule(
    payload: RuleCreate,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("availability:write")),
) -> dict:
    row = availability.create_rule(
        session,
        kind=payload.kind,
        scope=payload.scope,
        scope_id=payload.scope_id,
        recurrence=payload.recurrence,
        expires_at_ms=payload.expires_at_ms,
        schedule_json=payload.schedule_json,
        note=payload.note,
    )
    session.commit()
    _apply(session, adapter, principal, reason="availability-rule-create")
    return _body(row)


@router.get("", response_model=ListEnvelope[AvailabilityRuleOut])
def list_rules(
    session: Session = Depends(session_of),
    page_size: int = 50,
    offset: int = 0,
    q: str = "",
    sort: str = "",
    order: str = "",
    scope: str = "",
    kind: str = "",
    active: bool | None = None,
    principal=Depends(require("availability:read")),
) -> ListEnvelope[AvailabilityRuleOut]:
    """Availability rules: q over the attached object's name and the note.

    Filters: scope（挂在哪类对象）、kind（ban/cooldown）、active（当前是否生效）.
    Sort key: created_at_ms (default created_at_ms.asc, id tie-break). Total is
    exact (rules are a small table). The active filter is evaluated with the
    same rule engine the data plane uses, then the page is sliced server-side.
    """
    limit, off = page_params(page_size, offset)
    key, descending = parse_sort(
        sort,
        allowed=AVAILABILITY_SORTS,
        default="created_at_ms",
        order=order,
    )
    if scope and scope not in AVAILABILITY_RULE_SCOPES:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "scope: 只接受 " + "、".join(AVAILABILITY_RULE_SCOPES),
            details={"scope": scope},
        )
    target_model = aliased(UpstreamModelORM)
    statement = (
        select(AvailabilityRuleORM)
        .outerjoin(UpstreamORM, UpstreamORM.id == AvailabilityRuleORM.upstream_id)
        .outerjoin(UpstreamModelORM, UpstreamModelORM.id == AvailabilityRuleORM.upstream_model_id)
        .outerjoin(PublicModelORM, PublicModelORM.id == AvailabilityRuleORM.public_model_id)
        .outerjoin(ModelTargetORM, ModelTargetORM.id == AvailabilityRuleORM.model_target_id)
        .outerjoin(target_model, target_model.id == ModelTargetORM.upstream_model_id)
    )
    clause = keyword_clause(
        [
            AvailabilityRuleORM.note,
            UpstreamORM.name,
            UpstreamModelORM.name,
            PublicModelORM.name,
            target_model.name,
        ],
        q,
    )
    if clause is not None:
        statement = statement.where(clause)
    if scope:
        statement = statement.where(
            getattr(AvailabilityRuleORM, AVAILABILITY_RULE_SCOPES[scope]).is_not(None)
        )
    if kind:
        statement = statement.where(AvailabilityRuleORM.kind == kind)
    if active is None:
        count = exact_count(session, statement)
        statement = order_by_stable(
            statement,
            column=AVAILABILITY_SORTS[key],
            descending=descending,
            tiebreak=AvailabilityRuleORM.id,
        )
        rows, has_more = fetch_page(session, statement, limit=limit, offset=off)
    else:
        moment = now_ms()
        tz = report_timezone(session)
        rows = [
            rule
            for rule in session.scalars(statement).all()
            if rule_is_active(rule, moment, tz) is active
        ]
        rows.sort(key=lambda rule: (rule.created_at_ms, rule.id), reverse=descending)
        count = CappedCount(total=len(rows), capped=False)
        has_more = off + limit < len(rows)
        rows = rows[off : off + limit]
    items = [_body(rule) for rule in rows]
    return ListEnvelope(**envelope(items, count=count, has_more=has_more, limit=limit, offset=off))


@router.get("/{rule_id}", response_model=AvailabilityRuleOut)
def get_rule(
    rule_id: str,
    session: Session = Depends(session_of),
    principal=Depends(require("availability:read")),
) -> dict:
    """One rule — the detail page stops pulling the list (甲-3)."""
    rule = session.get(AvailabilityRuleORM, rule_id)
    if rule is None:
        raise AppError(ErrorCode.NOT_FOUND, f"availability rule not found: {rule_id}")
    return _body(rule)


@router.patch("/{rule_id}")
def update_rule(
    rule_id: str,
    payload: RulePatch,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("availability:write")),
) -> dict:
    current = session.get(AvailabilityRuleORM, rule_id)
    if current is None:
        raise AppError(ErrorCode.NOT_FOUND, f"availability rule not found: {rule_id}")
    changes = payload.model_dump(exclude_unset=True)
    version = changes.pop("version", None)
    require_version(current, version, entity="可用性规则")
    row = availability.update_rule(session, rule_id, changes)
    bump(row)
    session.commit()
    _apply(session, adapter, principal, reason="availability-rule-update")
    return _body(row)


@router.delete("/{rule_id}", status_code=204)
def delete_rule(
    rule_id: str,
    session: Session = Depends(session_of),
    adapter: DataPlaneAdapter = Depends(get_adapter),
    principal=Depends(require("availability:write")),
) -> None:
    availability.delete_rule(session, rule_id)
    session.commit()
    _apply(session, adapter, principal, reason="availability-rule-delete")
