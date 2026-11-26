"""The merged balance-ledger list (W10 ticket 50).

Ticket 17 collapsed the three old ledger endpoints
(GET /api/v1/billing/ledger, GET /api/v1/usage/ledger and
GET /api/v1/users/{id}/ledger) into this one list. The visible range follows
the logged-in principal (a customer sees only its own branch); cash movement
is append-only, so the total stops at 10000 and total_capped marks "at least".
Per-request cost/spend/margin stays on GET /api/v1/logs; this endpoint is the
balance book only.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from l04_repo.orm import LedgerEntryORM
from l04_repo.paging import CappedCount, capped_count
from l05_service import auth, user_tree
from l06_api.deps import page_params, require, session_of
from l06_api.list_models import LedgerEntryOut
from l06_api.list_support import (
    ListEnvelope,
    envelope,
    fetch_page,
    keyword_clause,
    order_by_stable,
    parse_sort,
)

router = APIRouter(tags=["ledger"])

LEDGER_SORTS = {"created_at_ms": LedgerEntryORM.created_at_ms}


@router.get(
    "/api/v1/ledger",
    response_model=ListEnvelope[LedgerEntryOut],
    dependencies=[Depends(require("ledger:read"))],
)
def list_ledger(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("ledger:read")),
    page_size: int = 50,
    offset: int = 0,
    q: str = "",
    sort: str = "",
    order: str = "",
    user_id: str = "",
    kind: str = "",
    from_ms: int = 0,
    to_ms: int = 0,
) -> ListEnvelope[LedgerEntryOut]:
    """One balance ledger for every visible user.

    Filters: user_id（跨分支 403）、kind（topup/charge/refund/adjust）、
    from_ms/to_ms（created_at_ms 时间窗）; q searches note/created_by. Sort key:
    created_at_ms (default created_at_ms.desc). Rows sharing one millisecond
    keep their write order via the id tie-break, so refreshes are stable.
    Append-only table: the total stops at 10000 and total_capped is true beyond.
    """
    limit, off = page_params(page_size, offset)
    key, descending = parse_sort(
        sort,
        allowed=LEDGER_SORTS,
        default="created_at_ms",
        order=order,
        default_descending=True,
    )
    statement = select(LedgerEntryORM)
    if user_id:
        user_tree.get_visible(session, principal, user_id)
        statement = statement.where(LedgerEntryORM.user_id == user_id)
    else:
        visible = user_tree.visible_ids(session, principal)
        if visible is not None:
            if not visible:
                return ListEnvelope(
                    **envelope(
                        [],
                        count=CappedCount(total=0, capped=False),
                        has_more=False,
                        limit=limit,
                        offset=off,
                    )
                )
            statement = statement.where(LedgerEntryORM.user_id.in_(visible))
    clause = keyword_clause([LedgerEntryORM.note, LedgerEntryORM.created_by], q)
    if clause is not None:
        statement = statement.where(clause)
    if kind:
        statement = statement.where(LedgerEntryORM.kind == kind)
    if from_ms > 0:
        statement = statement.where(LedgerEntryORM.created_at_ms >= from_ms)
    if to_ms > 0:
        statement = statement.where(LedgerEntryORM.created_at_ms <= to_ms)
    count = capped_count(session, statement)
    statement = order_by_stable(
        statement,
        column=LEDGER_SORTS[key],
        descending=descending,
        tiebreak=LedgerEntryORM.id,
    )
    rows, has_more = fetch_page(session, statement, limit=limit, offset=off)
    items = [
        {
            "id": row.id,
            "user_id": row.user_id,
            "kind": row.kind,
            "delta_micro": row.delta_micro,
            "balance_after_micro": row.balance_after_micro,
            "currency": row.currency,
            "ref_type": row.ref_type,
            "ref_id": row.ref_id,
            "note": row.note,
            "created_by": row.created_by,
            "created_at_ms": row.created_at_ms,
        }
        for row in rows
    ]
    return ListEnvelope(**envelope(items, count=count, has_more=has_more, limit=limit, offset=off))
