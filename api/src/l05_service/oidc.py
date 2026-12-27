"""OIDC（Casdoor / 标准 OpenID Connect）服务：运营配置、Discovery、授权码 + PKCE 与 ID Token 校验。

边界约定（ADR-073）：
- 只管控制台人员登录；API Key、客户端凭据与数据面模型流量认证一律不经过这里；
- 只信配置的单个 Issuer 的 Discovery 文档；端点必须 https（本机回环地址允许 http 联调）；
- 机密客户端：授权码 + PKCE S256，令牌端点用 client_secret_basic/post；
- ID Token 必须验签（RS/PS/ES，禁止 none/HMAC）并校验 iss/aud/azp/exp/nonce；
- 外部身份严格按 (issuer, sub) 绑定既有 users 行，不按用户名/邮箱认领，不自动建号；
- 客户端密钥只存 AES-GCM 密文，接口不回显；启用前必须对当前配置完成一次成功探测。
"""

from __future__ import annotations

import base64
import hashlib
import ipaddress
import json
import re
import secrets
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote, urlencode, urlsplit

import httpx
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from l01_core.crypto import AesGcmBox, sha256_hex
from l01_core.errors import AppError, ErrorCode
from l01_core.ids import new_id
from l01_core.settings import get_settings
from l01_core.timeutil import now_ms
from l04_repo.orm import OidcConfigORM, OidcFlowStateORM, OidcIdentityORM, UserORM

FLOW_TTL_SECONDS = 600
HTTP_TIMEOUT_SECONDS = 5.0
MAX_JSON_BYTES = 256 * 1024
OIDC_TX_COOKIE = "slipstream_oidc_tx"
DEFAULT_SCOPES = "openid profile email"

_SCOPE_RE = re.compile(r"^[A-Za-z0-9._:/-]+$")
_SUPPORTED_ALGS = frozenset(
    {"RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512"}
)
_HASH_BY_SUFFIX = {"256": hashes.SHA256, "384": hashes.SHA384, "512": hashes.SHA512}
_CURVES = {"P-256": ec.SECP256R1, "P-384": ec.SECP384R1, "P-521": ec.SECP521R1}
_SUPPORTED_CLIENT_AUTH = frozenset({"client_secret_basic", "client_secret_post"})


class OidcError(Exception):
    """OIDC 边界错误：code 用于回调重定向，message 给管理员/登录者看的中文说明。"""

    def __init__(self, code: str, message: str, *, mode: str = "login") -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.mode = mode


def _is_loopback_host(hostname: str | None) -> bool:
    if not hostname:
        return False
    host = hostname.rstrip(".").lower()
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _is_blocked_host(hostname: str | None) -> bool:
    if not hostname:
        return True
    try:
        addr = ipaddress.ip_address(hostname)
    except ValueError:
        return False
    return bool(addr.is_link_local or addr.is_multicast or addr.is_unspecified)


def validate_url(raw: str, *, field: str, max_len: int = 1024) -> str:
    """校验运营填写的 OIDC URL：http(s)、带主机名、无凭据/查询/锚点；http 仅限本机回环。"""
    if not isinstance(raw, str):
        raise OidcError("invalid_config", f"{field} 必须是字符串")
    text = raw.strip()
    if not text or len(text) > max_len:
        raise OidcError("invalid_config", f"{field} 不能为空且不能超过 {max_len} 个字符")
    try:
        parts = urlsplit(text)
        port = parts.port
    except ValueError as exc:
        raise OidcError("invalid_config", f"{field} 不是有效的 URL") from exc
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        raise OidcError("invalid_config", f"{field} 必须是完整的 http(s) URL")
    if parts.username is not None or parts.password is not None:
        raise OidcError("invalid_config", f"{field} 不能包含账号或密码")
    if parts.query or parts.fragment:
        raise OidcError("invalid_config", f"{field} 不能带查询参数或锚点")
    if port is not None and not (1 <= port <= 65535):
        raise OidcError("invalid_config", f"{field} 的端口不合法")
    if _is_blocked_host(parts.hostname):
        raise OidcError("invalid_config", f"{field} 不能指向链路本地、组播或未指定地址")
    if parts.scheme.lower() == "http" and not _is_loopback_host(parts.hostname):
        raise OidcError(
            "invalid_config", f"{field} 只允许 https；仅 localhost/回环地址可用 http 联调"
        )
    return text


def normalize_issuer(raw: str) -> str:
    """Issuer 的规范存储形态：去首尾空白与末尾斜杠；验证协议/主机规则。"""
    return validate_url(raw.strip(), field="Issuer URL", max_len=512).rstrip("/")


def validate_scopes(raw: str) -> str:
    """Scopes 以空格分隔，必须包含 openid；去重保序，限制长度与字符集。"""
    if not isinstance(raw, str):
        raise OidcError("invalid_config", "Scopes 必须是字符串")
    tokens = raw.split()
    if not tokens:
        raise OidcError("invalid_config", "Scopes 不能为空，且必须包含 openid")
    if len(tokens) > 32:
        raise OidcError("invalid_config", "Scopes 数量过多")
    seen: list[str] = []
    for token in tokens:
        if not _SCOPE_RE.match(token):
            raise OidcError("invalid_config", f"Scopes 含不合法的值：{token[:40]}")
        if token not in seen:
            seen.append(token)
    if "openid" not in seen:
        raise OidcError("invalid_config", "Scopes 必须包含 openid")
    joined = " ".join(seen)
    if len(joined) > 255:
        raise OidcError("invalid_config", "Scopes 过长（最多 255 个字符）")
    return joined


def validate_client_id(raw: str) -> str:
    text = raw.strip()
    if not text or len(text) > 255 or any(ch.isspace() or ord(ch) < 32 for ch in text):
        raise OidcError("invalid_config", "Client ID 不能为空、不能含空白，最长 255 个字符")
    return text


def validate_client_secret(raw: str) -> str:
    if len(raw) > 512 or any(ord(ch) < 32 or ord(ch) == 127 for ch in raw):
        raise OidcError("invalid_config", "Client Secret 过长或含控制字符，请重新复制")
    return raw


@dataclass(frozen=True, slots=True)
class OidcMetadata:
    """从 Discovery 文档提取并校验过的最小端点集合。"""

    issuer: str
    authorization_endpoint: str
    token_endpoint: str
    userinfo_endpoint: str
    jwks_uri: str
    token_endpoint_auth_methods_supported: tuple[str, ...]
    id_token_signing_alg_values_supported: tuple[str, ...]

    @property
    def issuer_key(self) -> str:
        return self.issuer.rstrip("/")

    def to_dict(self) -> dict[str, Any]:
        return {
            "issuer": self.issuer,
            "authorization_endpoint": self.authorization_endpoint,
            "token_endpoint": self.token_endpoint,
            "userinfo_endpoint": self.userinfo_endpoint,
            "jwks_uri": self.jwks_uri,
            "token_endpoint_auth_methods_supported": list(
                self.token_endpoint_auth_methods_supported
            ),
            "id_token_signing_alg_values_supported": list(
                self.id_token_signing_alg_values_supported
            ),
        }


def validate_metadata(raw: Any, *, expected_issuer: str) -> OidcMetadata:
    """校验 Discovery 文档：issuer 一致、四类端点齐全合法、支持 code + PKCE S256。"""
    if not isinstance(raw, dict):
        raise OidcError("discovery_invalid", "发现文档不是 JSON 对象")
    issuer = raw.get("issuer")
    if not isinstance(issuer, str) or not issuer.strip():
        raise OidcError("discovery_invalid", "发现文档缺少 issuer")
    try:
        canonical_issuer = validate_url(issuer, field="发现文档 issuer", max_len=512)
    except OidcError as exc:
        raise OidcError("discovery_invalid", exc.message) from exc
    if canonical_issuer.rstrip("/") != expected_issuer.rstrip("/"):
        raise OidcError(
            "issuer_mismatch",
            "发现文档的 issuer 与填写的 Issuer URL 不一致；请填 IdP 的规范 Issuer",
        )
    endpoints: dict[str, str] = {}
    for name in ("authorization_endpoint", "token_endpoint", "userinfo_endpoint", "jwks_uri"):
        value = raw.get(name)
        if not isinstance(value, str) or not value.strip():
            raise OidcError("discovery_invalid", f"发现文档缺少 {name}")
        try:
            endpoints[name] = validate_url(value, field=name, max_len=1024)
        except OidcError as exc:
            raise OidcError("discovery_invalid", exc.message) from exc
    response_types = raw.get("response_types_supported")
    if not isinstance(response_types, list) or "code" not in response_types:
        raise OidcError("discovery_invalid", "身份提供方不支持 authorization code 流程")
    pkce = raw.get("code_challenge_methods_supported")
    if not isinstance(pkce, list) or "S256" not in pkce:
        raise OidcError("discovery_invalid", "身份提供方不支持 PKCE S256")
    auth_methods_raw = raw.get("token_endpoint_auth_methods_supported")
    if auth_methods_raw is None:
        auth_methods = ("client_secret_basic",)
    elif isinstance(auth_methods_raw, list):
        auth_methods = tuple(
            item
            for item in auth_methods_raw
            if isinstance(item, str) and item in _SUPPORTED_CLIENT_AUTH
        )
    else:
        raise OidcError("discovery_invalid", "token_endpoint_auth_methods_supported 格式不合法")
    if not auth_methods:
        raise OidcError(
            "discovery_invalid", "身份提供方不支持 client_secret_basic/post 机密客户端认证"
        )
    algs_raw = raw.get("id_token_signing_alg_values_supported")
    if not isinstance(algs_raw, list):
        raise OidcError("discovery_invalid", "发现文档缺少 id_token_signing_alg_values_supported")
    algs = tuple(item for item in algs_raw if isinstance(item, str) and item in _SUPPORTED_ALGS)
    if not algs:
        raise OidcError("discovery_invalid", "身份提供方的 ID Token 签名算法不在支持列表内")
    return OidcMetadata(
        issuer=canonical_issuer,
        authorization_endpoint=endpoints["authorization_endpoint"],
        token_endpoint=endpoints["token_endpoint"],
        userinfo_endpoint=endpoints["userinfo_endpoint"],
        jwks_uri=endpoints["jwks_uri"],
        token_endpoint_auth_methods_supported=auth_methods,
        id_token_signing_alg_values_supported=algs,
    )


def _new_client() -> httpx.Client:
    return httpx.Client(
        timeout=httpx.Timeout(HTTP_TIMEOUT_SECONDS),
        follow_redirects=False,
        headers={"Accept": "application/json", "User-Agent": "slipstream-oidc/1.0"},
    )


def _read_json_response(response: httpx.Response, *, field: str) -> Any:
    if response.status_code != 200:
        raise OidcError("provider_error", f"获取 {field} 失败：HTTP {response.status_code}")
    content = response.content
    if len(content) > MAX_JSON_BYTES:
        raise OidcError("provider_error", f"{field} 响应过大（超过 256 KB）")
    try:
        return json.loads(content.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise OidcError("provider_error", f"{field} 返回的不是合法 JSON") from exc


def _get_json(client: httpx.Client, url: str, *, field: str) -> Any:
    try:
        response = client.get(url)
    except httpx.HTTPError as exc:
        raise OidcError("provider_unreachable", f"无法访问 {field}：网络错误或超时") from exc
    return _read_json_response(response, field=field)


def discover_metadata(issuer: str, *, client: httpx.Client | None = None) -> OidcMetadata:
    """从 issuer/.well-known/openid-configuration 拉取并校验 Discovery 文档（容忍尾斜杠）。"""
    try:
        normalized = normalize_issuer(issuer)
    except OidcError as exc:
        raise OidcError("invalid_config", exc.message) from exc
    url = normalized + "/.well-known/openid-configuration"
    if client is not None:
        raw = _get_json(client, url, field="OIDC Discovery")
    else:
        with _new_client() as owned:
            raw = _get_json(owned, url, field="OIDC Discovery")
    return validate_metadata(raw, expected_issuer=normalized)


def fetch_jwks(jwks_uri: str, *, client: httpx.Client | None = None) -> list[dict[str, Any]]:
    """取 JWKS 并确认至少有一把可用的 RSA/EC 签名公钥。"""
    if client is not None:
        raw = _get_json(client, jwks_uri, field="JWKS")
    else:
        with _new_client() as owned:
            raw = _get_json(owned, jwks_uri, field="JWKS")
    if not isinstance(raw, dict) or not isinstance(raw.get("keys"), list):
        raise OidcError("jwks_invalid", "JWKS 响应缺少 keys 数组")
    keys = [item for item in raw["keys"] if isinstance(item, dict)]
    if not keys:
        raise OidcError("jwks_invalid", "JWKS 中没有公钥")
    usable = False
    for key in keys:
        kty = key.get("kty")
        alg = key.get("alg")
        use = key.get("use")
        if use not in (None, "sig"):
            continue
        if alg is not None and alg not in _SUPPORTED_ALGS:
            continue
        if kty == "RSA" and "n" in key and "e" in key:
            usable = True
            break
        if kty == "EC" and key.get("crv") in _CURVES and "x" in key and "y" in key:
            usable = True
            break
    if not usable:
        raise OidcError("jwks_invalid", "JWKS 中没有受支持的签名公钥")
    return keys


def probe_provider(issuer: str, *, client: httpx.Client | None = None) -> OidcMetadata:
    """拉取 Discovery 并实际取一次 JWKS（启用前的“拉取信息并测试”）。"""
    if client is not None:
        metadata = discover_metadata(issuer, client=client)
        fetch_jwks(metadata.jwks_uri, client=client)
        return metadata
    with _new_client() as owned:
        metadata = discover_metadata(issuer, client=owned)
        fetch_jwks(metadata.jwks_uri, client=owned)
        return metadata


def _b64url_decode(value: str) -> bytes:
    if not isinstance(value, str) or not value or not re.fullmatch(r"[A-Za-z0-9_-]+", value):
        raise ValueError("not base64url")
    raw = value.encode("ascii")
    return base64.urlsafe_b64decode(raw + b"=" * (-len(raw) % 4))


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _load_public_key(jwk: dict[str, Any], alg: str) -> Any:
    kty = jwk.get("kty")
    if alg[:2] in ("RS", "PS"):
        if kty != "RSA":
            raise ValueError("kty mismatch")
        n = int.from_bytes(_b64url_decode(jwk.get("n", "")), "big")
        e = int.from_bytes(_b64url_decode(jwk.get("e", "")), "big")
        if n <= 0 or e <= 1:
            raise ValueError("bad RSA key")
        return rsa.RSAPublicNumbers(e, n).public_key()
    if alg.startswith("ES"):
        if kty != "EC":
            raise ValueError("kty mismatch")
        curve_cls = _CURVES.get(jwk.get("crv", ""))
        if curve_cls is None:
            raise ValueError("unsupported curve")
        x = int.from_bytes(_b64url_decode(jwk.get("x", "")), "big")
        y = int.from_bytes(_b64url_decode(jwk.get("y", "")), "big")
        return ec.EllipticCurvePublicNumbers(x, y, curve_cls()).public_key()
    raise ValueError("unsupported alg")


def _verify_signature(public_key: Any, alg: str, signing_input: bytes, signature: bytes) -> None:
    digest = _HASH_BY_SUFFIX[alg[-3:]]()
    if alg[:2] in ("RS", "PS"):
        if not isinstance(public_key, rsa.RSAPublicKey):
            raise ValueError("not RSA")
        if alg.startswith("PS"):
            pad = padding.PSS(mgf=padding.MGF1(digest), salt_length=digest.digest_size)
        else:
            pad = padding.PKCS1v15()
        public_key.verify(signature, signing_input, pad, digest)
        return
    if not isinstance(public_key, ec.EllipticCurvePublicKey):
        raise ValueError("not EC")
    size = (public_key.curve.key_size + 7) // 8
    if len(signature) != size * 2:
        raise InvalidSignature()
    r = int.from_bytes(signature[:size], "big")
    s = int.from_bytes(signature[size:], "big")
    public_key.verify(encode_dss_signature(r, s), signing_input, ec.ECDSA(digest))


def validate_id_token(
    id_token: str,
    *,
    jwks: list[dict[str, Any]],
    issuer: str,
    client_id: str,
    nonce: str,
    now: float | None = None,
    leeway: float = 60.0,
) -> dict[str, Any]:
    """验签并校验 OIDC ID Token 声明；任何一项不过都抛 OidcError("invalid_id_token")。"""

    def bad(reason: str) -> OidcError:
        return OidcError("invalid_id_token", f"ID Token 校验失败：{reason}")

    try:
        header_b64, payload_b64, signature_b64 = id_token.split(".")
        header = json.loads(_b64url_decode(header_b64).decode("utf-8"))
        claims = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        signature = _b64url_decode(signature_b64)
    except (ValueError, AttributeError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise bad("格式不是合法 JWT") from exc
    if not isinstance(header, dict) or not isinstance(claims, dict):
        raise bad("头部或载荷不是 JSON 对象")
    alg = header.get("alg")
    if not isinstance(alg, str) or alg not in _SUPPORTED_ALGS:
        raise bad("签名算法不受支持")
    kid = header.get("kid")
    kty = "RSA" if alg[:2] in ("RS", "PS") else "EC"
    candidates = []
    for jwk in jwks:
        if jwk.get("kty") != kty:
            continue
        if kid is not None and jwk.get("kid") != kid:
            continue
        if jwk.get("use") not in (None, "sig"):
            continue
        if jwk.get("alg") not in (None, alg):
            continue
        ops = jwk.get("key_ops")
        if ops is not None and "verify" not in ops:
            continue
        candidates.append(jwk)
    if not candidates:
        raise bad("找不到匹配的签名公钥")
    signing_input = (header_b64 + "." + payload_b64).encode("ascii")
    verified = False
    for jwk in candidates:
        try:
            public_key = _load_public_key(jwk, alg)
            _verify_signature(public_key, alg, signing_input, signature)
            verified = True
            break
        except (ValueError, InvalidSignature, TypeError):
            continue
    if not verified:
        raise bad("签名无效")
    if claims.get("iss") != issuer:
        raise bad("iss 不一致")
    aud = claims.get("aud")
    if isinstance(aud, str):
        audiences = [aud]
    elif isinstance(aud, list) and all(isinstance(item, str) for item in aud):
        audiences = aud
    else:
        raise bad("aud 缺失或格式不合法")
    if client_id not in audiences:
        raise bad("aud 不含本客户端")
    if "azp" in claims and claims.get("azp") != client_id:
        raise bad("azp 不是本客户端")
    if len(audiences) > 1 and claims.get("azp") != client_id:
        raise bad("多受众 ID Token 缺少匹配的 azp")
    current = now if now is not None else time.time()
    exp = claims.get("exp")
    if isinstance(exp, bool) or not isinstance(exp, (int, float)):
        raise bad("exp 缺失或格式不合法")
    if current >= float(exp) + leeway:
        raise bad("已过期")
    nbf = claims.get("nbf")
    if nbf is not None:
        if isinstance(nbf, bool) or not isinstance(nbf, (int, float)):
            raise bad("nbf 格式不合法")
        if float(nbf) > current + leeway:
            raise bad("尚未生效")
    iat = claims.get("iat")
    if iat is not None:
        if isinstance(iat, bool) or not isinstance(iat, (int, float)):
            raise bad("iat 格式不合法")
        if float(iat) > current + leeway:
            raise bad("签发时间在未来")
    token_nonce = claims.get("nonce")
    if not isinstance(token_nonce, str) or not secrets.compare_digest(token_nonce, nonce):
        raise bad("nonce 不匹配")
    subject = claims.get("sub")
    if not isinstance(subject, str) or not subject or len(subject) > 255:
        raise bad("sub 缺失或过长")
    return claims


def verify_id_token(
    id_token: str,
    *,
    jwks_uri: str,
    issuer: str,
    client_id: str,
    nonce: str,
    client: httpx.Client | None = None,
    now: float | None = None,
) -> dict[str, Any]:
    """取 JWKS 并验签校验 ID Token（回调路径使用）。"""
    jwks = fetch_jwks(jwks_uri, client=client)
    return validate_id_token(
        id_token,
        jwks=jwks,
        issuer=issuer,
        client_id=client_id,
        nonce=nonce,
        now=now,
    )


def exchange_code(
    *,
    token_endpoint: str,
    code: str,
    redirect_uri: str,
    code_verifier: str,
    client_id: str,
    client_secret: str,
    auth_methods: tuple[str, ...] = ("client_secret_basic", "client_secret_post"),
    client: httpx.Client | None = None,
) -> dict[str, Any]:
    """授权码换令牌：优先 client_secret_basic；提供方只支持 post 时改用表单凭据。"""
    form: dict[str, str] = {
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": redirect_uri,
        "code_verifier": code_verifier,
    }
    use_basic = "client_secret_basic" in auth_methods
    auth: tuple[str, str] | None = None
    if use_basic:
        auth = (client_id, client_secret)
    else:
        form["client_id"] = client_id
        form["client_secret"] = client_secret
    headers = {"Accept": "application/json"}
    if client is not None:
        return _finish_token_request(client, token_endpoint, form, auth, headers)
    with _new_client() as owned:
        return _finish_token_request(owned, token_endpoint, form, auth, headers)


def _finish_token_request(
    client: httpx.Client,
    token_endpoint: str,
    form: dict[str, str],
    auth: tuple[str, str] | None,
    headers: dict[str, str],
) -> dict[str, Any]:
    try:
        response = client.post(token_endpoint, data=form, auth=auth, headers=headers)
    except httpx.HTTPError as exc:
        raise OidcError("token_exchange_failed", "令牌端点不可达：网络错误或超时") from exc
    raw = _read_json_response(response, field="令牌端点")
    if not isinstance(raw, dict):
        raise OidcError("token_exchange_failed", "令牌端点响应不是 JSON 对象")
    error = raw.get("error")
    if error:
        raise OidcError("token_exchange_failed", f"令牌端点拒绝授权码：{str(error)[:80]}")
    id_token = raw.get("id_token")
    if not isinstance(id_token, str) or not id_token:
        raise OidcError("token_exchange_failed", "令牌响应没有 id_token")
    return raw


# ── 运营配置（单行、密钥只写不回显）────────────────────────────────────────


def _secret_box() -> AesGcmBox:
    return AesGcmBox(get_settings().secret_key + ":oidc:v1")


def encrypt_secret(secret: str) -> str:
    return _secret_box().encrypt(secret)


def decrypt_secret(ciphertext: str) -> str:
    if not ciphertext:
        return ""
    try:
        return _secret_box().decrypt(ciphertext)
    except AppError as exc:
        raise OidcError(
            "secret_unreadable", "已保存的 OIDC 客户端密钥无法解密，请重新填写并保存"
        ) from exc


@dataclass(frozen=True, slots=True)
class EffectiveConfig:
    issuer: str
    client_id: str
    client_secret: str
    scopes: str


def ensure_config(session: Session) -> OidcConfigORM:
    row = session.get(OidcConfigORM, 1)
    if row is None:
        row = OidcConfigORM(id=1, scopes=DEFAULT_SCOPES)
        session.add(row)
        session.flush()
    return row


def effective_config(
    row: OidcConfigORM,
    *,
    issuer: str | None = None,
    client_id: str | None = None,
    scopes: str | None = None,
    client_secret: str | None = None,
) -> EffectiveConfig:
    """把请求草稿与已存配置合成生效值；客户端密钥空白表示沿用已存密文。"""
    raw_issuer = row.issuer if issuer is None else issuer.strip()
    normalized_issuer = normalize_issuer(raw_issuer) if raw_issuer else ""
    raw_client_id = row.client_id if client_id is None else client_id
    normalized_client = validate_client_id(raw_client_id) if raw_client_id.strip() else ""
    joined_scopes = validate_scopes(row.scopes if scopes is None else scopes)
    if client_secret:
        secret = validate_client_secret(client_secret)
    else:
        secret = decrypt_secret(row.client_secret_enc)
    return EffectiveConfig(
        issuer=normalized_issuer,
        client_id=normalized_client,
        client_secret=secret,
        scopes=joined_scopes,
    )


def config_fingerprint(config: EffectiveConfig) -> str:
    payload = json.dumps(
        [config.issuer, config.client_id, config.client_secret, config.scopes],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _metadata_from_row(row: OidcConfigORM) -> dict[str, Any] | None:
    if not row.metadata_json or row.metadata_json in ("", "{}"):
        return None
    try:
        parsed = json.loads(row.metadata_json)
    except json.JSONDecodeError:
        return None
    if not isinstance(parsed, dict) or not parsed.get("issuer"):
        return None
    allowed = (
        "issuer",
        "authorization_endpoint",
        "token_endpoint",
        "userinfo_endpoint",
        "jwks_uri",
        "token_endpoint_auth_methods_supported",
        "id_token_signing_alg_values_supported",
    )
    return {key: parsed[key] for key in allowed if key in parsed}


def config_payload(row: OidcConfigORM, *, redirect_uri: str) -> dict[str, Any]:
    """GET/PUT 统一响应：永不包含客户端密钥明文或密文。"""
    tested = False
    if row.test_ok and row.issuer and row.client_id and row.scopes:
        try:
            current = effective_config(row)
        except OidcError:
            current = None
        if current is not None and config_fingerprint(current) == row.test_fingerprint:
            tested = True
    fresh = bool(row.test_ok and tested)
    if fresh:
        test_error = ""
    elif row.test_ok:
        test_error = "当前配置与上次成功测试不一致，请重新拉取信息并测试"
    else:
        test_error = row.test_error or ""
    return {
        "enabled": bool(row.enabled),
        "issuer": row.issuer or "",
        "client_id": row.client_id or "",
        "has_client_secret": bool(row.client_secret_enc),
        "scopes": row.scopes or DEFAULT_SCOPES,
        "redirect_uri": redirect_uri,
        "tested": tested,
        "test_ok": fresh,
        "tested_at_ms": row.tested_at_ms or None,
        "test_error": test_error,
        "metadata": _metadata_from_row(row) if fresh else None,
        "updated_at_ms": row.updated_at_ms or None,
    }


def _audit_config(session: Session, actor: str, row: OidcConfigORM) -> None:
    from l05_service import audit

    audit.write_audit(
        session,
        actor=actor,
        action="update",
        entity_type="oidc_config",
        entity_id="1",
        detail_json=json.dumps(
            {
                "enabled": bool(row.enabled),
                "issuer": row.issuer,
                "client_id": row.client_id,
                "scopes": row.scopes,
                "secret_updated": bool(row.client_secret_enc),
            },
            ensure_ascii=False,
        ),
    )


def save_config(
    session: Session,
    *,
    enabled: bool,
    issuer: str,
    client_id: str,
    client_secret: str | None,
    scopes: str,
    actor: str,
) -> OidcConfigORM:
    """保存运营配置：启用必须与上一次成功测试的生效配置指纹完全一致。"""
    row = ensure_config(session)
    try:
        eff = effective_config(
            row,
            issuer=issuer,
            client_id=client_id,
            scopes=scopes,
            client_secret=client_secret,
        )
    except OidcError as exc:
        raise AppError(ErrorCode.VALIDATION_ERROR, exc.message) from exc
    if enabled:
        if not eff.issuer or not eff.client_id or not eff.client_secret:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                "启用前必须填写完整的 Issuer URL、Client ID 与 Client Secret",
            )
        if not row.test_ok or row.test_fingerprint != config_fingerprint(eff):
            raise AppError(
                ErrorCode.CONFLICT,
                "当前配置尚未通过「拉取信息并测试」或配置已有改动，请先测试成功再启用",
            )
    row.enabled = bool(enabled)
    row.issuer = eff.issuer
    row.client_id = eff.client_id
    row.scopes = eff.scopes
    if client_secret:
        row.client_secret_enc = encrypt_secret(eff.client_secret)
    row.updated_at_ms = now_ms()
    _audit_config(session, actor, row)
    session.flush()
    return row


def test_config(
    session: Session,
    *,
    issuer: str,
    client_id: str,
    client_secret: str | None,
    scopes: str,
    client: httpx.Client | None = None,
) -> dict[str, Any]:
    """拉取 Discovery 并验证 JWKS；结果（成功/失败）写入配置行供启用校验与页面展示。"""
    row = ensure_config(session)
    stamp = now_ms()
    try:
        if not issuer.strip():
            raise OidcError("invalid_config", "Issuer URL 不能为空")
        if not client_id.strip():
            raise OidcError("invalid_config", "Client ID 不能为空")
        eff = effective_config(
            row,
            issuer=issuer,
            client_id=client_id,
            scopes=scopes,
            client_secret=client_secret,
        )
        metadata = probe_provider(eff.issuer, client=client)
    except OidcError as exc:
        row.test_ok = False
        row.test_fingerprint = ""
        row.test_error = exc.message
        row.tested_at_ms = stamp
        row.metadata_json = "{}"
        session.flush()
        return {
            "ok": False,
            "message": exc.message,
            "tested_at_ms": stamp,
            "metadata": None,
        }
    row.test_ok = True
    row.test_fingerprint = config_fingerprint(eff)
    row.test_error = ""
    row.tested_at_ms = stamp
    row.metadata_json = json.dumps(metadata.to_dict(), ensure_ascii=False)
    session.flush()
    return {
        "ok": True,
        "message": "拉取信息成功：Discovery 与 JWKS 可用，Issuer 一致",
        "tested_at_ms": stamp,
        "metadata": metadata.to_dict(),
    }


# ── 授权流程状态 ──────────────────────────────────────────────────────────


def pkce_challenge(code_verifier: str) -> str:
    return _b64url_encode(hashlib.sha256(code_verifier.encode("ascii")).digest())


def authorize_url(
    metadata: OidcMetadata,
    *,
    client_id: str,
    redirect_uri: str,
    scopes: str,
    state: str,
    nonce: str,
    code_verifier: str,
) -> str:
    params = {
        "response_type": "code",
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "scope": scopes,
        "state": state,
        "nonce": nonce,
        "code_challenge": pkce_challenge(code_verifier),
        "code_challenge_method": "S256",
    }
    endpoint = metadata.authorization_endpoint
    separator = "&" if "?" in endpoint else "?"
    return endpoint + separator + urlencode(params, quote_via=quote)


def begin_flow(
    session: Session,
    *,
    mode: str,
    user_id: str | None,
    redirect_uri: str,
    client: httpx.Client | None = None,
) -> tuple[str, str, OidcFlowStateORM]:
    """创建一次性流程状态并返回 (authorize_url, raw_state, row)。网络失败抛 OidcError。"""
    row = ensure_config(session)
    if not row.enabled:
        raise OidcError("disabled", "单点登录未启用")
    if not row.issuer or not row.client_id:
        raise OidcError("not_configured", "单点登录配置不完整，请联系管理员")
    try:
        secret = decrypt_secret(row.client_secret_enc)
    except OidcError as exc:
        raise OidcError("not_configured", exc.message) from exc
    if not secret:
        raise OidcError("not_configured", "单点登录缺少客户端密钥，请联系管理员重新配置")
    metadata = discover_metadata(row.issuer, client=client)
    if metadata.issuer_key != row.issuer:
        raise OidcError(
            "issuer_mismatch",
            "身份提供方的 issuer 已变化，请联系管理员在运营设置重新测试保存",
        )
    stamp = now_ms()
    session.execute(delete(OidcFlowStateORM).where(OidcFlowStateORM.expires_at_ms <= stamp))
    state = secrets.token_urlsafe(32)
    nonce = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(64)
    flow = OidcFlowStateORM(
        id=new_id("ofl_"),
        state_hash=sha256_hex(state),
        mode=mode,
        user_id=user_id,
        nonce=nonce,
        code_verifier=verifier,
        redirect_uri=redirect_uri,
        issuer=row.issuer,
        metadata_json=json.dumps(metadata.to_dict(), ensure_ascii=False),
        created_at_ms=stamp,
        expires_at_ms=stamp + FLOW_TTL_SECONDS * 1000,
        consumed_at_ms=None,
    )
    session.add(flow)
    session.flush()
    url = authorize_url(
        metadata,
        client_id=row.client_id,
        redirect_uri=redirect_uri,
        scopes=row.scopes,
        state=state,
        nonce=nonce,
        code_verifier=verifier,
    )
    return url, state, flow


def consume_flow(
    session: Session,
    *,
    state: str | None,
    tx_state: str | None,
    now: int | None = None,
) -> OidcFlowStateORM:
    """校验浏览器事务 cookie + state，并原子标记一次性消费；错误带 mode 供回调跳转。"""
    if not state or not tx_state or not secrets.compare_digest(state, tx_state):
        raise OidcError("state_mismatch", "登录请求与当前浏览器不匹配，请重新发起")
    row = session.scalars(
        select(OidcFlowStateORM).where(OidcFlowStateORM.state_hash == sha256_hex(state))
    ).first()
    if row is None:
        raise OidcError("state_invalid", "登录请求不存在或已失效，请重新发起")
    mode = row.mode if row.mode in ("login", "bind") else "login"
    stamp = now_ms() if now is None else now
    if row.consumed_at_ms is not None:
        raise OidcError("state_used", "该登录请求已经使用过，请重新发起", mode=mode)
    if row.expires_at_ms <= stamp:
        raise OidcError("state_expired", "登录请求已超时，请重新发起", mode=mode)
    result = session.execute(
        update(OidcFlowStateORM)
        .where(
            OidcFlowStateORM.id == row.id,
            OidcFlowStateORM.consumed_at_ms.is_(None),
        )
        .values(consumed_at_ms=stamp)
    )
    if result.rowcount != 1:
        session.rollback()
        raise OidcError("state_used", "该登录请求已经使用过，请重新发起", mode=mode)
    row.consumed_at_ms = stamp
    session.commit()
    return row


def flow_metadata(flow: OidcFlowStateORM) -> OidcMetadata:
    try:
        raw = json.loads(flow.metadata_json)
    except (TypeError, json.JSONDecodeError) as exc:
        raise OidcError("state_invalid", "登录请求元数据损坏，请重新发起", mode=flow.mode) from exc
    return OidcMetadata(
        issuer=str(raw.get("issuer", "")),
        authorization_endpoint=str(raw.get("authorization_endpoint", "")),
        token_endpoint=str(raw.get("token_endpoint", "")),
        userinfo_endpoint=str(raw.get("userinfo_endpoint", "")),
        jwks_uri=str(raw.get("jwks_uri", "")),
        token_endpoint_auth_methods_supported=tuple(
            raw.get("token_endpoint_auth_methods_supported") or []
        ),
        id_token_signing_alg_values_supported=tuple(
            raw.get("id_token_signing_alg_values_supported") or []
        ),
    )


def find_identity(session: Session, *, issuer: str, subject: str) -> OidcIdentityORM | None:
    return session.scalars(
        select(OidcIdentityORM).where(
            OidcIdentityORM.issuer == issuer, OidcIdentityORM.subject == subject
        )
    ).first()


def bind_identity(session: Session, *, issuer: str, subject: str, user_id: str) -> OidcIdentityORM:
    """把外部身份绑定到当前用户；已绑定他人则拒绝，同用户重绑幂等。"""
    existing = find_identity(session, issuer=issuer, subject=subject)
    if existing is not None:
        if existing.user_id != user_id:
            raise OidcError("already_bound", "该 Casdoor 账号已绑定其他驭流用户，请联系管理员")
        return existing
    row = OidcIdentityORM(
        id=new_id("oid_"),
        issuer=issuer,
        subject=subject,
        user_id=user_id,
        created_at_ms=now_ms(),
        last_login_at_ms=None,
    )
    session.add(row)
    session.flush()
    return row


def identity_user(session: Session, identity: OidcIdentityORM) -> UserORM | None:
    return session.get(UserORM, identity.user_id)
