"""OIDC 接口的响应模型（供 FastAPI 校验与前端契约生成）。"""

from __future__ import annotations

from pydantic import BaseModel


class OidcMetadataOut(BaseModel):
    issuer: str
    authorization_endpoint: str
    token_endpoint: str
    userinfo_endpoint: str
    jwks_uri: str
    token_endpoint_auth_methods_supported: list[str]
    id_token_signing_alg_values_supported: list[str]


class OidcSettingsOut(BaseModel):
    enabled: bool
    issuer: str
    client_id: str
    has_client_secret: bool
    scopes: str
    redirect_uri: str
    tested: bool
    test_ok: bool
    tested_at_ms: int | None
    test_error: str
    metadata: OidcMetadataOut | None
    updated_at_ms: int | None


class OidcTestOut(BaseModel):
    ok: bool
    message: str
    tested_at_ms: int
    metadata: OidcMetadataOut | None


class OidcStatusOut(BaseModel):
    enabled: bool


class OidcBindingOut(BaseModel):
    id: str
    issuer: str
    subject: str
    created_at_ms: int
    last_login_at_ms: int | None


class OidcBindingsOut(BaseModel):
    provider_enabled: bool
    bindings: list[OidcBindingOut]


class OidcBindStartOut(BaseModel):
    authorize_url: str
