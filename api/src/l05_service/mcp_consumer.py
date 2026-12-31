"""Live shared-API-key predicates used by agentgateway's extAuthz hook.

Only the key owner and the owner's current role grant are consulted. Nothing is
cached; keys remain usable for model traffic when MCP permission is absent.
"""

from __future__ import annotations

import string
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from l02_domain.mcp import MCP_USE_PERMISSION
from l04_repo.orm import ApiKeyORM, UserORM
from l05_service import rbac, roles, suspension
from l05_service.client_keys import hash_client_key

MAX_AUTHORIZATION_HEADER_LENGTH = 1024
MAX_API_KEY_LENGTH = 256
MIN_API_KEY_LENGTH = 4
_KEY_PREFIX = "sk-"
_KEY_ALPHABET = frozenset(string.ascii_letters + string.digits + "._-")


class McpConsumerError(Exception):
    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = int(status_code)


@dataclass(frozen=True, slots=True)
class ClientKeyPrincipal:
    key_id: str
    user_id: str
    actor: str


def _parse_bearer_key(values: Sequence[str]) -> str | None:
    if len(values) != 1:
        return None
    raw = values[0]
    if not isinstance(raw, str) or not raw or len(raw) > MAX_AUTHORIZATION_HEADER_LENGTH:
        return None
    if "\r" in raw or "\n" in raw:
        return None
    parts = raw.strip(" \t").split()
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    token = parts[1]
    if not (MIN_API_KEY_LENGTH <= len(token) <= MAX_API_KEY_LENGTH):
        return None
    if not token.startswith(_KEY_PREFIX) or any(ch not in _KEY_ALPHABET for ch in token):
        return None
    return token


def authenticate_client_key(
    session: Session, authorization_values: Sequence[str]
) -> ClientKeyPrincipal:
    token = _parse_bearer_key(authorization_values)
    if token is None:
        raise McpConsumerError(401, "unauthorized")
    key_row = session.scalars(
        select(ApiKeyORM).where(ApiKeyORM.key_hash == hash_client_key(token))
    ).first()
    if key_row is None or key_row.status != "active":
        raise McpConsumerError(401, "unauthorized")
    owner = session.get(UserORM, key_row.user_id)
    if owner is None or owner.status != "active":
        raise McpConsumerError(401, "unauthorized")
    if not suspension.is_key_entitled(
        key_status=key_row.status,
        user_status=owner.status,
        balance_micro=owner.balance_micro,
    ):
        raise McpConsumerError(403, "forbidden")
    actor = (owner.username or owner.name or owner.id or key_row.user_id)[:128]
    return ClientKeyPrincipal(key_id=key_row.id, user_id=key_row.user_id, actor=actor)


def require_use_permission(session: Session, principal: ClientKeyPrincipal) -> None:
    user = session.get(UserORM, principal.user_id)
    if user is None or user.status != "active":
        raise McpConsumerError(401, "unauthorized")
    role_key = user.role or rbac.BUILTIN_ROLE_CUSTOMER
    if MCP_USE_PERMISSION not in roles.permissions_for(session, role_key):
        raise McpConsumerError(403, "forbidden")
