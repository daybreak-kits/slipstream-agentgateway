"""OIDC 核心纯逻辑红绿测试：URL/Scopes 校验、Discovery 校验、ID Token 验签与声明校验。"""

from __future__ import annotations

import base64
import json
from pathlib import Path

import httpx
import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

from l05_service import oidc


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _int_b64(value: int) -> str:
    return _b64(value.to_bytes((value.bit_length() + 7) // 8, "big"))


_RSA = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_EC = ec.generate_private_key(ec.SECP256R1())


def _jwk_rsa(public_key: rsa.RSAPublicKey, kid: str = "r1") -> dict:
    numbers = public_key.public_numbers()
    return {
        "kty": "RSA",
        "kid": kid,
        "use": "sig",
        "alg": "RS256",
        "n": _int_b64(numbers.n),
        "e": _int_b64(numbers.e),
    }


def _jwk_ec(public_key: ec.EllipticCurvePublicKey, kid: str = "e1") -> dict:
    numbers = public_key.public_numbers()
    return {
        "kty": "EC",
        "kid": kid,
        "use": "sig",
        "alg": "ES256",
        "crv": "P-256",
        "x": _int_b64(numbers.x),
        "y": _int_b64(numbers.y),
    }


def _sign_jwt(header: dict, claims: dict, key, alg: str) -> str:
    head = _b64(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    body = _b64(json.dumps(claims, separators=(",", ":")).encode("utf-8"))
    signing_input = (head + "." + body).encode("ascii")
    if alg == "RS256":
        signature = key.sign(signing_input, padding.PKCS1v15(), hashes.SHA256())
    elif alg == "ES256":
        der = key.sign(signing_input, ec.ECDSA(hashes.SHA256()))
        r, s = decode_dss_signature(der)
        signature = r.to_bytes(32, "big") + s.to_bytes(32, "big")
    else:
        raise AssertionError(alg)
    return head + "." + body + "." + _b64(signature)


def _claims(**overrides) -> dict:
    base = {
        "iss": "https://idp.example.com",
        "sub": "ext-user-1",
        "aud": "slipstream-console",
        "exp": 1_000_300,
        "iat": 1_000_000,
        "nonce": "nonce-abc",
    }
    base.update(overrides)
    return base


def test_issuer_and_url_validation_handles_trailing_slash_and_http_loopback_only() -> None:
    assert oidc.normalize_issuer("  http://localhost:18000/ ") == "http://localhost:18000"
    assert oidc.normalize_issuer("https://idp.example.com/realms/x/") == (
        "https://idp.example.com/realms/x"
    )
    with pytest.raises(oidc.OidcError):
        oidc.normalize_issuer("http://idp.example.com")
    with pytest.raises(oidc.OidcError):
        oidc.normalize_issuer("http://169.254.169.254/latest")
    with pytest.raises(oidc.OidcError):
        oidc.normalize_issuer("https://user:pw@idp.example.com")
    with pytest.raises(oidc.OidcError):
        oidc.normalize_issuer("https://idp.example.com?x=1")


def test_scopes_require_openid_and_are_deduplicated() -> None:
    assert oidc.validate_scopes("openid  profile email openid") == "openid profile email"
    for bad in ("", "profile email", "openid bad\\scope"):
        with pytest.raises(oidc.OidcError):
            oidc.validate_scopes(bad)


def _metadata_doc() -> dict:
    return {
        "issuer": "https://idp.example.com",
        "authorization_endpoint": "https://idp.example.com/authorize",
        "token_endpoint": "https://idp.example.com/token",
        "userinfo_endpoint": "https://idp.example.com/userinfo",
        "jwks_uri": "https://idp.example.com/jwks",
        "response_types_supported": ["code"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["client_secret_basic"],
        "id_token_signing_alg_values_supported": ["RS256"],
    }


def test_metadata_validation_requires_issuer_match_all_endpoints_pkce_and_supported_alg() -> None:
    meta = oidc.validate_metadata(_metadata_doc(), expected_issuer="https://idp.example.com/")
    assert meta.issuer_key == "https://idp.example.com"
    assert meta.authorization_endpoint == "https://idp.example.com/authorize"
    assert meta.token_endpoint_auth_methods_supported == ("client_secret_basic",)

    for field in ("authorization_endpoint", "token_endpoint", "userinfo_endpoint", "jwks_uri"):
        bad = _metadata_doc()
        bad.pop(field)
        with pytest.raises(oidc.OidcError):
            oidc.validate_metadata(bad, expected_issuer="https://idp.example.com")
    mismatch = _metadata_doc()
    mismatch["issuer"] = "https://evil.example.com"
    with pytest.raises(oidc.OidcError) as exc:
        oidc.validate_metadata(mismatch, expected_issuer="https://idp.example.com")
    assert exc.value.code == "issuer_mismatch"
    for key, value in (
        ("response_types_supported", ["id_token"]),
        ("code_challenge_methods_supported", ["plain"]),
        ("id_token_signing_alg_values_supported", ["HS256", "none"]),
        ("token_endpoint_auth_methods_supported", ["none"]),
    ):
        bad = _metadata_doc()
        bad[key] = value
        with pytest.raises(oidc.OidcError):
            oidc.validate_metadata(bad, expected_issuer="https://idp.example.com")
    http_endpoint = _metadata_doc()
    http_endpoint["jwks_uri"] = "http://idp.example.com/jwks"
    with pytest.raises(oidc.OidcError):
        oidc.validate_metadata(http_endpoint, expected_issuer="https://idp.example.com")


def test_probe_provider_fetches_discovery_and_jwks_without_following_redirects() -> None:
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        if request.url.path == "/.well-known/openid-configuration":
            return httpx.Response(200, json=_metadata_doc())
        if request.url.path == "/jwks":
            return httpx.Response(200, json={"keys": [_jwk_rsa(_RSA.public_key())]})
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        meta = oidc.probe_provider("https://idp.example.com/", client=client)
    assert meta.issuer == "https://idp.example.com"
    assert seen == [
        "https://idp.example.com/.well-known/openid-configuration",
        "https://idp.example.com/jwks",
    ]


def test_rs256_id_token_valid_and_rejects_tampering_claims_and_weak_algorithms() -> None:
    jwks = [_jwk_rsa(_RSA.public_key())]
    token = _sign_jwt({"alg": "RS256", "kid": "r1", "typ": "JWT"}, _claims(), _RSA, "RS256")
    claims = oidc.validate_id_token(
        token,
        jwks=jwks,
        issuer="https://idp.example.com",
        client_id="slipstream-console",
        nonce="nonce-abc",
        now=1_000_100,
    )
    assert claims["sub"] == "ext-user-1"

    # 篡改载荷（换 sub）后签名不再匹配。
    head, _body, sig = token.split(".")
    forged_body = _b64(json.dumps(_claims(sub="attacker")).encode("utf-8"))
    with pytest.raises(oidc.OidcError):
        oidc.validate_id_token(
            head + "." + forged_body + "." + sig,
            jwks=jwks,
            issuer="https://idp.example.com",
            client_id="slipstream-console",
            nonce="nonce-abc",
            now=1_000_100,
        )

    bad_cases = [
        {"nonce": "wrong"},
        {"aud": "other-client"},
        {"iss": "https://evil.example.com"},
        {"exp": 1_000_000},
        {"aud": ["slipstream-console", "other"], "azp": "other"},
        {"sub": ""},
    ]
    for overrides in bad_cases:
        bad = _sign_jwt({"alg": "RS256", "kid": "r1"}, _claims(**overrides), _RSA, "RS256")
        with pytest.raises(oidc.OidcError) as exc:
            oidc.validate_id_token(
                bad,
                jwks=jwks,
                issuer="https://idp.example.com",
                client_id="slipstream-console",
                nonce="nonce-abc",
                now=1_000_100,
            )
        assert exc.value.code == "invalid_id_token"

    for alg in ("none", "HS256"):
        header = _b64(json.dumps({"alg": alg, "kid": "r1"}).encode("utf-8"))
        body = _b64(json.dumps(_claims()).encode("utf-8"))
        with pytest.raises(oidc.OidcError):
            oidc.validate_id_token(
                header + "." + body + ".AAAA",
                jwks=jwks,
                issuer="https://idp.example.com",
                client_id="slipstream-console",
                nonce="nonce-abc",
                now=1_000_100,
            )


def test_es256_id_token_valid_and_wrong_kid_rejected() -> None:
    jwks = [_jwk_ec(_EC.public_key())]
    token = _sign_jwt({"alg": "ES256", "kid": "e1"}, _claims(), _EC, "ES256")
    assert (
        oidc.validate_id_token(
            token,
            jwks=jwks,
            issuer="https://idp.example.com",
            client_id="slipstream-console",
            nonce="nonce-abc",
            now=1_000_100,
        )["sub"]
        == "ext-user-1"
    )
    wrong_kid = _sign_jwt({"alg": "ES256", "kid": "e2"}, _claims(), _EC, "ES256")
    with pytest.raises(oidc.OidcError):
        oidc.validate_id_token(
            wrong_kid,
            jwks=jwks,
            issuer="https://idp.example.com",
            client_id="slipstream-console",
            nonce="nonce-abc",
            now=1_000_100,
        )


def test_pkce_challenge_is_s256_base64url() -> None:
    verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
    assert oidc.pkce_challenge(verifier) == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"


def test_user_visible_oidc_copy_is_provider_neutral() -> None:
    """回归门禁：api/src 与 web/src 的源码、文案和测试夹具都不得绑定特定身份提供方品牌。"""
    repo_root = Path(__file__).resolve().parents[3]
    suffixes = {".py", ".ts", ".tsx", ".json", ".css", ".html"}
    offenders: list[str] = []
    for folder in ("api/src", "web/src"):
        for path in sorted((repo_root / folder).rglob("*")):
            if path.is_file() and path.suffix in suffixes:
                if "casdoor" in path.read_text(encoding="utf-8").lower():
                    offenders.append(str(path.relative_to(repo_root)))
    assert offenders == []
