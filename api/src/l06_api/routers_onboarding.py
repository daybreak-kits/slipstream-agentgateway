"""First-run checklist status (W10 ticket 64, 乙-1).

One login-only read route for the console's 快速上手 page. The page used to
render three static cards; it now derives its checklist from facts, and this
route is where those facts come from — computed on every request, never stored:

* whether the caller still uses the shipped default password (administrators
  only; checked by verifying the default against the caller's own hash, so it
  clears the moment the account changes its password);
* upstream totals (only for a caller that may read upstreams — other roles get
  0, because the configuration is not theirs);
* whether the caller's balance is above the suspension line;
* how many of the caller's client keys are active;
* whether any usage event was billed to the caller.

The payload is booleans and counts only: no amounts, no key material, nothing
about other accounts. That keeps it safe to be readable by every signed-in
role (客户 sees their own two steps) without a permission key.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import exists, func, select
from sqlalchemy.orm import Session

from l01_core.settings import DEV_ADMIN_PASSWORD
from l04_repo.orm import (
    ApiKeyORM,
    GatewayUsageEventORM,
    UpstreamModelORM,
    UpstreamORM,
    UserORM,
)
from l05_service import auth, rbac, suspension
from l06_api.deps import current_principal, session_of

router = APIRouter(tags=["meta"])


class OnboardingOut(BaseModel):
    """Per-step truth for the quick-start checklist; booleans and counts only."""

    is_admin: bool
    #: null for non-administrators: the flag is about the console's own login.
    default_password: bool | None
    upstreams_total: int
    upstreams_enabled: int
    #: Imported upstream models; named without the ``upstream_`` prefix on
    #: purpose, because that prefix is the upstreams:read field gate.
    imported_models_total: int
    balance_ok: bool
    active_keys: int
    has_requests: bool


def _count(session: Session, column, *criteria) -> int:
    return int(session.scalar(select(func.count()).select_from(column).where(*criteria)) or 0)


@router.get("/api/v1/onboarding", response_model=OnboardingOut)
def onboarding(
    principal: auth.Principal = Depends(current_principal),
    session: Session = Depends(session_of),
) -> OnboardingOut:
    """Checklist state for the signed-in account (login is the only gate)."""
    is_admin = principal.role == rbac.BUILTIN_ROLE_ADMIN
    default_password: bool | None = None
    if is_admin:
        user = session.get(UserORM, principal.admin_id)
        # The shipped default, not the configured one: an operator who set
        # SLIPSTREAM_ADMIN_PASSWORD to a real secret is not "still on default".
        default_password = bool(
            user is not None
            and user.password_hash
            and auth.verify_password(DEV_ADMIN_PASSWORD, user.password_hash)
        )

    upstreams_total = 0
    upstreams_enabled = 0
    if "upstreams:read" in principal.permissions:
        upstreams_total = _count(session, UpstreamORM)
        upstreams_enabled = _count(session, UpstreamORM, UpstreamORM.enabled.is_(True))
    imported_models_total = 0
    if "upstream_models:read" in principal.permissions:
        imported_models_total = _count(session, UpstreamModelORM)

    user = session.get(UserORM, principal.admin_id)
    balance_micro = int(user.balance_micro or 0) if user is not None else 0
    active_keys = _count(
        session,
        ApiKeyORM,
        ApiKeyORM.user_id == principal.admin_id,
        ApiKeyORM.status == "active",
    )
    has_requests = bool(
        session.scalar(
            select(exists().where(GatewayUsageEventORM.charge_user_id == principal.admin_id))
        )
    )
    return OnboardingOut(
        is_admin=is_admin,
        default_password=default_password,
        upstreams_total=upstreams_total,
        upstreams_enabled=upstreams_enabled,
        imported_models_total=imported_models_total,
        # Exactly the suspension line: at or below it the account cannot call.
        balance_ok=balance_micro > suspension.SUSPEND_THRESHOLD_MICRO,
        active_keys=active_keys,
        has_requests=has_requests,
    )
