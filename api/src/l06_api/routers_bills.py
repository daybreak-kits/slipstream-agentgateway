"""User-level bills (ticket 17): 我的花费, own node or visible subtree.

The route stays thin: scope math and aggregation live in `l05_service.bills`,
and the finished payload is field-filtered so cost/margin keys are absent (not
null) for callers without `billing:cost`.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from l05_service import auth, bills
from l06_api.deps import require, session_of, window_override
from l06_api.responses.ops import MySpendOut

router = APIRouter(tags=["bills"])


@router.get("/api/v1/bills/my-spend", response_model=MySpendOut)
def my_spend(
    session: Session = Depends(session_of),
    principal: auth.Principal = Depends(require("billing:spend")),
    range: str = "30d",
    scope: str = "self",
    user_id: str = "",
    tz: str = "",
    from_ms: int | None = None,
    to_ms: int | None = None,
) -> dict:
    """Spend by time range for the caller or its subtree.

    `scope=subtree` requires `billing:subtree` (管理用户 + 分销商 hold it;
    客户 is rejected with 403). Passing `user_id` narrows the window to one
    visible node, which is how the page switches between subtree branches.

    An explicit from_ms/to_ms epoch-ms pair overrides the range enum; a half
    window answers the same 422 as every other report route (spec 93).
    """
    window = window_override(from_ms, to_ms)
    payload = bills.my_spend(
        session,
        principal,
        range_key=range,
        scope=scope,
        user_id=user_id,
        tz_name=tz or None,
        window=window,
    )
    return payload
