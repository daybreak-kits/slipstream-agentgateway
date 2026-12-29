"""Response models for the user / client-key / role / console-session routes.

These models are the wire contract published in /openapi.json (ADR-007/008/011/
019/023). They mirror the dicts the routers already return; a response_model
filters the payload down to exactly these keys, so a field the console reads
must be declared here.

List rows reuse the shared UserOut / ApiKeyOut from list_models so a list and a
detail response publish the same component. This file owns only the shapes that
exist nowhere else: one-time secrets, the user tree envelope, write
acknowledgements, the role catalogue and the console session payloads.
"""

from __future__ import annotations

from pydantic import BaseModel, Field

from l05_service.settings_schema import Theme
from l06_api.list_models import UserOut
from l06_api.responses.common import BatchFailureOut


class UserCreatedOut(UserOut):
    """POST /api/v1/users: the created row plus its one-time initial password."""

    #: Plaintext password returned exactly once here (ADR-019); never retrievable.
    initial_password: str


class UserTreeOut(BaseModel):
    """GET /api/v1/users/tree: the caller-scoped forest in depth order."""

    #: The root user of the whole tree; None before a root exists.
    root_id: str | None
    #: Visible nodes whose parent is outside the caller's scope (forest roots).
    root_ids: list[str]
    total: int
    nodes: list[UserOut]


class UserBatchResultOut(BaseModel):
    """PATCH /api/v1/users/batch: 逐行回执（删除走整批预检，拒绝时是 409 而不是这个形状）。

    changed 含「本来就是这个状态」的行：请求的终态已经成立，控制台可以照常报
    「已启用 N 个」；failed 一行一条，message 就是单条动作会给出的那句话。
    """

    action: str
    changed: list[str] = Field(default_factory=list)
    missing: list[str] = Field(default_factory=list)
    failed: list[BatchFailureOut] = Field(default_factory=list)


class UserDeletedOut(BaseModel):
    """DELETE /api/v1/users/{id}: soft-delete acknowledgement (status=deleted)."""

    id: str
    status: str


class UserPasswordOut(BaseModel):
    """PUT /api/v1/users/{id}/password: the target's id and login name."""

    id: str
    username: str | None


class BalanceChangeOut(BaseModel):
    """Top-up / adjust result: the ledger row and the new balance."""

    ledger_id: str
    balance_after_micro: int


class ApiKeyIssuedOut(BaseModel):
    """POST /api/v1/users/{id}/api-keys: plaintext key, shown exactly once.

    key_hash stays out of the wire contract on purpose: it is internal state and
    the console only reads id/key.
    """

    id: str
    name: str
    key: str
    note: str


class ApiKeyRotatedOut(BaseModel):
    """POST /api/v1/api-keys/{id}/rotate: the replacement key material."""

    id: str
    key: str
    note: str


class ApiKeyRevealedOut(BaseModel):
    """POST /api/v1/api-keys/{id}/reveal: audited plaintext recovery."""

    id: str
    key: str


class PermissionEntryOut(BaseModel):
    """One permission key in the registry."""

    key: str
    label: str
    description: str
    high_risk: bool
    default_for_new_role: bool


class PermissionGroupOut(BaseModel):
    """One labelled section of the permission registry."""

    group: str
    permissions: list[PermissionEntryOut]


class PermissionCatalogOut(BaseModel):
    """GET /api/v1/permissions: grouped registry plus the flat key list."""

    groups: list[PermissionGroupOut]
    keys: list[str]


class RoleOut(BaseModel):
    """One admin_roles row with its live grant set and member count."""

    id: str
    key: str
    name: str
    description: str
    builtin: bool
    all_permissions: bool
    permissions: list[str]
    member_count: int
    created_at_ms: int
    updated_at_ms: int
    #: Optimistic-concurrency token for PATCH /api/v1/roles/{id}.
    version: int


class RoleListOut(BaseModel):
    """GET /api/v1/roles: built-ins first, then custom roles (no pagination)."""

    items: list[RoleOut]
    total: int


class AuthUserOut(BaseModel):
    """Console identity shared by login and PATCH /api/v1/auth/me."""

    id: str
    username: str
    name: str
    role: str
    status: str
    #: Live grant set, expanded from the role (all_permissions roles get all).
    permissions: list[str]


class LoginOut(BaseModel):
    """POST /api/v1/auth/login: the identity plus the session cookie lifetime."""

    user: AuthUserOut
    expires_in: int


class LoginNoticeOut(BaseModel):
    """GET /api/v1/auth/login-notice: what the login page may warn about before login.

    A boolean and nothing else: this answer is readable without a session, so it
    must not carry a username, a password, or any deployment detail.
    """

    default_password: bool


class LogoutOut(BaseModel):
    """POST /api/v1/auth/logout: idempotent acknowledgement."""

    ok: bool


class AuthMeOut(AuthUserOut):
    """GET /api/v1/auth/me: identity plus session expiry."""

    expires_at: str
    auth_disabled: bool


class ChangePasswordOut(BaseModel):
    """POST /api/v1/auth/change-password: other sessions were revoked."""

    ok: bool
    revoked_sessions: int


class UserPreferencesOut(BaseModel):
    """PUT /api/v1/auth/preferences: the saved theme, echoed back."""

    theme: Theme
