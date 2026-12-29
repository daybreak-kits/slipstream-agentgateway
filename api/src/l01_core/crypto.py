"""At-rest cryptography: upstream keys (Fernet) and authenticated AES-GCM boxes (ADR-008).

AesGcmBox accepts an optional associated_data value: it is authenticated by GCM but
not stored in the token, so a caller can bind a ciphertext to an immutable row
context (for example an MCP service/slot identity). Existing callers omit it and
keep their previous wire format.
"""

from __future__ import annotations

import base64
import hashlib
import os

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from l01_core.errors import AppError, ErrorCode


class SecretBox:
    """Fernet box for upstream keys; recoverable for key-file materialization."""

    def __init__(self, master_key: str) -> None:
        digest = hashlib.sha256(master_key.encode("utf-8")).digest()
        self._fernet = Fernet(base64.urlsafe_b64encode(digest))

    def encrypt(self, plaintext: str) -> str:
        return self._fernet.encrypt(plaintext.encode("utf-8")).decode("ascii")

    def decrypt(self, token: str) -> str:
        try:
            return self._fernet.decrypt(token.encode("ascii")).decode("utf-8")
        except InvalidToken:
            raise AppError(
                ErrorCode.CRYPTO_FAILED,
                "上游密钥解密失败：服务端加密密钥可能已更换，请到该上游渠道重新录入密钥",
            ) from None


class AesGcmBox:
    """AES-256-GCM box for recoverable secrets (ADR-008 / managed MCP bindings)."""

    _NONCE_BYTES = 12

    def __init__(self, master_key: str, *, associated_data: bytes | None = None) -> None:
        self._key = hashlib.sha256(master_key.encode("utf-8")).digest()
        self._associated_data = associated_data

    def encrypt(self, plaintext: str) -> str:
        nonce = os.urandom(self._NONCE_BYTES)
        ciphertext = AESGCM(self._key).encrypt(
            nonce, plaintext.encode("utf-8"), self._associated_data
        )
        return base64.urlsafe_b64encode(nonce + ciphertext).decode("ascii")

    def decrypt(self, token: str) -> str:
        try:
            raw = base64.urlsafe_b64decode(token.encode("ascii"))
            nonce, ciphertext = raw[: self._NONCE_BYTES], raw[self._NONCE_BYTES :]
            plaintext = AESGCM(self._key).decrypt(nonce, ciphertext, self._associated_data)
            return plaintext.decode("utf-8")
        except Exception:
            raise AppError(
                ErrorCode.CRYPTO_FAILED,
                "客户端密钥解密失败：服务端加密密钥与数据不匹配，请重新签发这把密钥",
            ) from None


def fingerprint(text: str) -> str:
    """Short stable fingerprint for logs/diffs; never used as a key hash."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def sha256_hex(text: str) -> str:
    """Plain sha256 hex form; exactly what AG keyHash expects (ADR-008 item 4)."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()
