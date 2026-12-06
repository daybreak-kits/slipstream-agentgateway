"""Filter facets for the configuration lists (W13 ticket 103).

Every console list with a small dropdown asks two questions under the same
conditions: which rows the page returns, and how many rows each option alone
would return. An option count drops only its own dimension and keeps every other
filter applied, so the numbers can be read next to the page without contradicting
it (ADR-053 / spec 6.7).

The counting SQL and the filter clauses live here rather than in the routers
(W13 ticket 103 review finding): a route parses parameters, checks permission and
renders the envelope, while what an option means - including "a user_id outside
the caller's visible set is 403" - stays in the service layer. Wire vocabulary
(the "all" bucket, the group key) stays in l06_api, so this module never names a
JSON key.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l04_repo.orm import (
    AdminRoleORM,
    ApiKeyORM,
    PublicModelORM,
    UpstreamModelORM,
    UpstreamORM,
    UserORM,
)
from l04_repo.query import keyword_clause
from l05_service import auth, client_keys, user_tree

#: User statuses the console offers as the finite-set status filter (W13 ticket 103).
USER_STATUS_VALUES = ("active", "disabled", "deleted")


@dataclass(frozen=True, slots=True)
class FacetCounts:
    """One filter dimension measured: all rows, and rows per option.

    total is the "all" bucket (this dimension unconstrained, every other filter
    applied); by_option holds a measured count per offered value, zero included -
    a zero that was measured is an answer, not a missing measurement. The route
    layer renames the total bucket, so this module stays free of wire vocabulary.
    """

    total: int
    by_option: dict[str, int]


def enabled_facet(rows: Iterable[Any]) -> FacetCounts:
    """Fold GROUP BY enabled rows into the status dimension's two options.

    ``rows`` is any iterable of (enabled, count) pairs - the shape one GROUP BY
    returns - so all three enabled/disabled lists share one fold (W13 ticket 103:
    the routers had two copies of it). Both options are always present: a list with
    no disabled row still answers "disabled: 0", because that zero was measured.
    """
    enabled = sum(int(count) for value, count in rows if value)
    disabled = sum(int(count) for value, count in rows if not value)
    return FacetCounts(
        total=enabled + disabled,
        by_option={"enabled": enabled, "disabled": disabled},
    )


def _enabled_group(session: Session, model: Any, filters: Sequence[Any]) -> list[Any]:
    """One GROUP BY query for a model whose enabled column is a Boolean."""
    statement = select(model.enabled, func.count()).where(*filters).group_by(model.enabled)
    return list(session.execute(statement).all())


# ---------------------------------------------------------------- upstreams


def upstream_filters(q: str) -> list:
    """Filters shared by the upstream list and its filter-counts endpoint.

    The status dimension (enabled) is deliberately absent: an option count drops
    the dimension's own condition while every other filter stays applied, so the
    number equals what the list returns when that option is chosen (ADR-053).
    """
    clause = keyword_clause([UpstreamORM.name, UpstreamORM.alias, UpstreamORM.base_url], q)
    return [] if clause is None else [clause]


def upstream_enabled_counts(session: Session, *, q: str) -> FacetCounts:
    """Per-status hit counts for the upstream list."""
    return enabled_facet(_enabled_group(session, UpstreamORM, upstream_filters(q)))


# ---------------------------------------------------------------- models


def upstream_model_filters(
    *, q: str, upstream_id: str, priced: bool | None, model_type: str
) -> list:
    """Filters shared by the upstream-model list and its filter-counts endpoint.

    The status dimension (enabled) is absent on purpose: an option count drops the
    dimension's own condition and keeps every other filter applied, so the number
    equals what the list returns when that status is chosen (ADR-053 / spec 6.7).
    """
    filters: list = []
    clause = keyword_clause([UpstreamModelORM.name, UpstreamORM.name], q)
    if clause is not None:
        filters.append(clause)
    if upstream_id:
        filters.append(UpstreamModelORM.upstream_id == upstream_id)
    if priced is not None:
        filters.append(
            UpstreamModelORM.cost_input_per_1m_micro.is_not(None)
            if priced
            else UpstreamModelORM.cost_input_per_1m_micro.is_(None)
        )
    if model_type:
        filters.append(UpstreamModelORM.model_type == model_type)
    return filters


def upstream_model_enabled_counts(
    session: Session, *, q: str, upstream_id: str, priced: bool | None, model_type: str
) -> FacetCounts:
    """Per-status hit counts for the upstream-model list."""
    filters = upstream_model_filters(
        q=q, upstream_id=upstream_id, priced=priced, model_type=model_type
    )
    statement = (
        select(UpstreamModelORM.enabled, func.count())
        .select_from(UpstreamModelORM)
        .join(UpstreamORM, UpstreamORM.id == UpstreamModelORM.upstream_id)
        .where(*filters)
        .group_by(UpstreamModelORM.enabled)
    )
    return enabled_facet(session.execute(statement).all())


def public_model_filters(*, q: str) -> list:
    """Filters shared by the public-model list and its filter-counts endpoint.

    The status dimension (enabled) is absent on purpose (ADR-053). auto_generated
    is not a filter but a view split: the console paints the manual and the
    automatic group together, so the counts cover both and neither is counted
    alone.
    """
    clause = keyword_clause([PublicModelORM.name, PublicModelORM.note], q)
    return [] if clause is None else [clause]


def public_model_enabled_counts(session: Session, *, q: str) -> FacetCounts:
    """Per-status hit counts for the public-model list."""
    return enabled_facet(_enabled_group(session, PublicModelORM, public_model_filters(q=q)))


# ---------------------------------------------------------------- users


def user_filters(
    session: Session, principal: auth.Principal, *, q: str, parent_user_id: str
) -> tuple[list, bool]:
    """WHERE clauses shared by the user list and its filter-counts endpoint.

    Returns (clauses, visible); visible=False means this caller may see no user at
    all, so the list answers an empty page and every count is a measured zero. The
    status and role dimensions are absent on purpose: an option count drops only
    its own dimension and keeps the other one applied (ADR-053 / spec 6.7).
    """
    filters: list = []
    visible = user_tree.visible_ids(session, principal)
    if visible is not None:
        if not visible:
            return [], False
        filters.append(UserORM.id.in_(visible))
    clause = keyword_clause([UserORM.name, UserORM.username], q)
    if clause is not None:
        filters.append(clause)
    if parent_user_id:
        filters.append(UserORM.parent_user_id == parent_user_id)
    return filters, True


def user_facet_counts(
    session: Session,
    principal: auth.Principal,
    *,
    q: str,
    parent_user_id: str,
    role: str,
    status: str,
) -> tuple[FacetCounts, FacetCounts]:
    """Status and role hit counts for the user list, in that order.

    One GROUP BY (role, status) under the same scope and keyword filters the list
    uses: the status group keeps the selected role filter, and the role group
    keeps the selected status filter, because each number is "this option only,
    every other filter stays applied" (ADR-053 / spec 6.7). Every offered option
    is filled in - zero is measured, not guessed - and roles come from the role
    dictionary so a role nobody holds reads 0 instead of disappearing.
    """
    filters, visible = user_filters(session, principal, q=q, parent_user_id=parent_user_id)
    status_counts: dict[str, int] = {value: 0 for value in USER_STATUS_VALUES}
    role_counts: dict[str, int] = {}
    if visible:
        rows = session.execute(
            select(UserORM.role, UserORM.status, func.count())
            .where(*filters)
            .group_by(UserORM.role, UserORM.status)
        ).all()
        for raw_role, row_status, count in rows:
            hits = int(count)
            # role 列可空（历史数据）；空角色单独成桶，不丢命中数，也不冒充任何角色。
            row_role = raw_role or ""
            if not role or row_role == role:
                status_counts[row_status] = status_counts.get(row_status, 0) + hits
            if not status or row_status == status:
                role_counts[row_role] = role_counts.get(row_role, 0) + hits
    for role_key in session.scalars(select(AdminRoleORM.key)).all():
        role_counts.setdefault(role_key, 0)
    return (
        FacetCounts(total=sum(status_counts.values()), by_option=status_counts),
        FacetCounts(total=sum(role_counts.values()), by_option=role_counts),
    )


# ---------------------------------------------------------------- client keys


def key_filters(
    session: Session, principal: auth.Principal, *, q: str, user_id: str
) -> tuple[list, bool]:
    """WHERE clauses shared by the key list and its filter-counts endpoint.

    Same subtree rule as the user routes; a user_id outside the caller's visible
    set is 403 here too, so a count can never say anything the list would refuse
    to show. The status dimension is absent on purpose (ADR-053).
    """
    filters: list = []
    visible = user_tree.visible_ids(session, principal)
    if visible is not None:
        if not visible:
            return [], False
        filters.append(ApiKeyORM.user_id.in_(visible))
    clause = keyword_clause([ApiKeyORM.name, ApiKeyORM.prefix], q)
    if clause is not None:
        filters.append(clause)
    if user_id:
        if visible is not None and user_id not in visible:
            raise AppError(ErrorCode.FORBIDDEN, "无权查看该用户的密钥")
        filters.append(ApiKeyORM.user_id == user_id)
    return filters, True


def key_status_counts(
    session: Session, principal: auth.Principal, *, q: str, user_id: str
) -> FacetCounts:
    """Per-status hit counts for the client-key list."""
    filters, visible = key_filters(session, principal, q=q, user_id=user_id)
    rows = (
        session.execute(
            select(ApiKeyORM.status, func.count()).where(*filters).group_by(ApiKeyORM.status)
        ).all()
        if visible
        else []
    )
    by_option = {key_status: int(count) for key_status, count in rows}
    # Every offered status is present; a zero is measured, not a missing answer.
    for known in client_keys.KEY_STATUSES:
        by_option.setdefault(known, 0)
    return FacetCounts(total=sum(by_option.values()), by_option=by_option)
