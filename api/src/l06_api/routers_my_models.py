"""User-facing model exposure (W4-H): GET /api/v1/my/models.

Every logged-in console user may read the parameter block of every ENABLED
public model (逐用户可见 = 所有启用中的公开模型): name, type, merged capability
parameters and the upstream member names that produced them. This is the
playground / 我的 data source.

Deliberately NOT here: any cost, markup or price key. The money filter strips
known money keys for principals without billing:cost, but this endpoint simply
never emits them — defense in depth instead of one more filtered projection.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from l05_service.models_dev import user_model_parameters
from l06_api.deps import DEFAULT_PAGE_SIZE, current_principal, page_params, session_of
from l06_api.list_support import ListEnvelope, parse_sort
from l06_api.schemas import MyModelOut

router = APIRouter(tags=["my"])


@router.get("/api/v1/my/models", response_model=ListEnvelope[MyModelOut])
def my_models(
    session: Session = Depends(session_of),
    principal=Depends(current_principal),
    page_size: int = DEFAULT_PAGE_SIZE,
    offset: int = 0,
    q: str = "",
    sort: str = "",
    order: str = "",
) -> ListEnvelope[MyModelOut]:
    """Enabled public models with merged member parameters; login only.

    q searches the public model name; sort key: name (default name.asc). The
    merged parameter block is computed server-side and the page is sliced here
    (the enabled-model set is small and bounded by the public-model catalog).
    """
    limit, off = page_params(page_size, offset)
    key, descending = parse_sort(sort, allowed={"name": None}, default="name", order=order)
    items = user_model_parameters(session)
    needle = (q or "").strip().lower()
    if needle:
        items = [item for item in items if needle in str(item.get("name", "")).lower()]
    items.sort(key=lambda item: str(item.get("name", "")), reverse=descending)
    total = len(items)
    # Declared envelope type: validate the page here (same shape the response
    # model enforces) so mypy sees ListEnvelope[MyModelOut], not list[dict].
    page = [MyModelOut.model_validate(item) for item in items[off : off + limit]]
    return ListEnvelope(
        items=page,
        total=total,
        total_capped=False,
        next_offset=off + limit if off + limit < total else None,
    )
