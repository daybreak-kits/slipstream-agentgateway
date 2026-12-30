"""Write-only encrypted secret bindings for managed MCP drafts.

This module owns the storage boundary: AES-256-GCM under a key domain separated
from client keys and OIDC, plus an AAD bound to the immutable binding identity,
source coordinates and revision. It never logs values and no HTTP router exposes
decryption. The controlled-runtime lifecycle may call the internal
resolve_service_secrets() only for the target service's current draft snapshot
and an approved source that declares each slot.
"""

from __future__ import annotations

import hashlib
import hmac
import json
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from l01_core.crypto import AesGcmBox
from l01_core.errors import AppError, ErrorCode
from l01_core.ids import new_id
from l01_core.settings import get_settings
from l02_domain.mcp import McpApprovedSource, McpSecretSlotSpec
from l04_repo.orm import McpSecretBindingORM, McpServiceORM

CRYPTO_VERSION = "v1"
ENCRYPTION_KEY_LABEL = "mcp-secret-binding:v1"
VERSION_KEY_LABEL = "mcp-secret-version-id:v1"
MAX_SECRET_LENGTH = 4096

_TOKEN_FORMATS = frozenset({"token", "bearer", "api_key", "api-key"})
_UNREADABLE_MESSAGE = (
    "MCP 服务秘密绑定无法解密：服务端加密密钥或绑定数据不匹配，请重新设置该秘密绑定"
)


def _unreadable() -> AppError:
    return AppError(ErrorCode.CRYPTO_FAILED, _UNREADABLE_MESSAGE)


def _canonical(parts: list[Any]) -> bytes:
    return json.dumps(parts, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def _binding_aad(
    *,
    binding_id: str,
    binding_version: int,
    service_id: str,
    slot_key: str,
    source_id: str,
    source_version: str,
    version_id: str,
) -> bytes:
    return _canonical(
        [
            "mcp-secret-binding",
            CRYPTO_VERSION,
            binding_id,
            int(binding_version),
            service_id,
            slot_key,
            source_id,
            source_version,
            version_id,
        ]
    )


def _version_tag(
    *,
    master_key: str,
    binding_id: str,
    binding_version: int,
    service_id: str,
    slot_key: str,
    source_id: str,
    source_version: str,
    plaintext: str,
) -> str:
    key = hashlib.sha256((master_key + ":" + VERSION_KEY_LABEL).encode("utf-8")).digest()
    message = _canonical(
        [
            "mcp-secret-version",
            CRYPTO_VERSION,
            binding_id,
            int(binding_version),
            service_id,
            slot_key,
            source_id,
            source_version,
            plaintext,
        ]
    )
    return f"{CRYPTO_VERSION}_" + hmac.new(key, message, hashlib.sha256).hexdigest()


def _seal(
    *,
    master_key: str,
    binding_id: str,
    binding_version: int,
    service_id: str,
    slot_key: str,
    source_id: str,
    source_version: str,
    plaintext: str,
) -> tuple[str, str]:
    """Return (full-strength keyed version tag, authenticated ciphertext)."""
    version_id = _version_tag(
        master_key=master_key,
        binding_id=binding_id,
        binding_version=binding_version,
        service_id=service_id,
        slot_key=slot_key,
        source_id=source_id,
        source_version=source_version,
        plaintext=plaintext,
    )
    aad = _binding_aad(
        binding_id=binding_id,
        binding_version=binding_version,
        service_id=service_id,
        slot_key=slot_key,
        source_id=source_id,
        source_version=source_version,
        version_id=version_id,
    )
    box = AesGcmBox(master_key + ":" + ENCRYPTION_KEY_LABEL, associated_data=aad)
    return version_id, box.encrypt(plaintext)


def _open_binding(row: McpSecretBindingORM, master_key: str) -> str:
    if (
        row.revoked_at_ms is not None
        or not row.ciphertext
        or not row.version_id
        or row.crypto_version != CRYPTO_VERSION
    ):
        raise _unreadable()
    aad = _binding_aad(
        binding_id=row.id,
        binding_version=int(row.version or 0),
        service_id=row.service_id,
        slot_key=row.slot_key,
        source_id=row.source_id,
        source_version=row.source_version,
        version_id=row.version_id,
    )
    try:
        box = AesGcmBox(master_key + ":" + ENCRYPTION_KEY_LABEL, associated_data=aad)
        plaintext = box.decrypt(row.ciphertext)
    except AppError:
        raise _unreadable() from None
    except Exception:
        raise _unreadable() from None
    expected_tag = _version_tag(
        master_key=master_key,
        binding_id=row.id,
        binding_version=int(row.version or 0),
        service_id=row.service_id,
        slot_key=row.slot_key,
        source_id=row.source_id,
        source_version=row.source_version,
        plaintext=plaintext,
    )
    if not hmac.compare_digest(expected_tag, row.version_id):
        raise _unreadable()
    return plaintext


def validate_secret_value(spec: McpSecretSlotSpec, value: Any) -> str | None:
    """Validate a submitted value against the declared slot; never echo the value."""
    if value is None:
        return "缺少秘密值"
    if not isinstance(value, str):
        return "秘密值必须是字符串"
    if value == "":
        return "秘密值不能为空；空白不会清空或覆盖已有绑定"
    if value.strip() == "":
        return "秘密值不能全为空白；空白不会清空或覆盖已有绑定"
    if spec.min_length is not None and len(value) < spec.min_length:
        return f"秘密值长度不能少于 {spec.min_length} 个字符"
    effective_max = MAX_SECRET_LENGTH
    if spec.max_length is not None:
        effective_max = min(effective_max, spec.max_length)
    if len(value) > effective_max:
        if spec.max_length is not None and spec.max_length <= MAX_SECRET_LENGTH:
            return f"秘密值长度不能超过 {spec.max_length} 个字符"
        return f"秘密值长度不能超过 {MAX_SECRET_LENGTH} 个字符"
    if spec.format.strip().lower() in _TOKEN_FORMATS:
        if any(not (0x21 <= ord(ch) <= 0x7E) for ch in value):
            return f"秘密值格式不符合模板要求：{spec.format} 只允许可见 ASCII 非空白字符"
        return None
    for ch in value:
        code = ord(ch)
        if code == 0 or code == 0x7F or (code < 0x20 and ch not in "\n\r\t"):
            return "秘密值包含不允许的控制字符"
    return None


def binding_metadata(
    session: Session, service_id: str, service_version: int
) -> list[dict[str, Any]]:
    """Redacted metadata for active bindings on one service draft snapshot."""
    rows = session.scalars(
        select(McpSecretBindingORM)
        .where(
            McpSecretBindingORM.service_id == service_id,
            McpSecretBindingORM.service_version == int(service_version),
            McpSecretBindingORM.revoked_at_ms.is_(None),
        )
        .order_by(McpSecretBindingORM.slot_key)
    ).all()
    return [
        {
            "slot_key": row.slot_key,
            "binding_version": int(row.version or 0),
            "version_id": row.version_id,
            "updated_at_ms": int(row.updated_at_ms or 0),
        }
        for row in rows
    ]


def load_slot_rows(
    session: Session, *, service_id: str, service_version: int
) -> dict[str, McpSecretBindingORM]:
    """All rows (active and revoked revision floors) for one draft snapshot."""
    rows = session.scalars(
        select(McpSecretBindingORM).where(
            McpSecretBindingORM.service_id == service_id,
            McpSecretBindingORM.service_version == int(service_version),
        )
    ).all()
    return {row.slot_key: row for row in rows}


def carry_forward_bindings(
    session: Session,
    *,
    service_id: str,
    from_service_version: int,
    to_service_version: int,
) -> None:
    """Re-attach existing bindings to the new draft snapshot when source is unchanged."""
    if int(from_service_version) == int(to_service_version):
        return
    session.execute(
        update(McpSecretBindingORM)
        .where(
            McpSecretBindingORM.service_id == service_id,
            McpSecretBindingORM.service_version == int(from_service_version),
        )
        .values(service_version=int(to_service_version))
    )


def set_binding(
    session: Session,
    *,
    service: McpServiceORM,
    slot_key: str,
    plaintext: str,
    existing: McpSecretBindingORM | None,
    actor: str,
    stamp: int,
    master_key: str,
) -> McpSecretBindingORM:
    """Create a fresh binding, or reset a revoked slot with a strictly newer version."""
    if existing is None:
        row = McpSecretBindingORM(
            id=new_id("mcps_"),
            service_id=service.id,
            service_version=int(service.version or 1),
            slot_key=slot_key,
            source_id=service.source_id,
            source_version=service.source_version,
            ciphertext="",
            crypto_version=CRYPTO_VERSION,
            version=1,
            version_id="",
            revoked_at_ms=None,
            created_by=actor,
            updated_by=actor,
            created_at_ms=stamp,
            updated_at_ms=stamp,
        )
        session.add(row)
        binding_version = 1
    else:
        if existing.revoked_at_ms is None:
            raise RuntimeError("set_binding requires an unbound or revoked slot")
        row = existing
        binding_version = int(row.version or 0) + 1
        row.service_version = int(service.version or 1)
        row.source_id = service.source_id
        row.source_version = service.source_version
        row.version = binding_version
        row.crypto_version = CRYPTO_VERSION
        row.revoked_at_ms = None
        row.created_by = actor
        row.created_at_ms = stamp
        row.updated_by = actor
        row.updated_at_ms = stamp
    version_id, ciphertext = _seal(
        master_key=master_key,
        binding_id=row.id,
        binding_version=binding_version,
        service_id=row.service_id,
        slot_key=row.slot_key,
        source_id=row.source_id,
        source_version=row.source_version,
        plaintext=plaintext,
    )
    row.version_id = version_id
    row.ciphertext = ciphertext
    return row


def replace_binding(
    *,
    row: McpSecretBindingORM,
    plaintext: str,
    actor: str,
    stamp: int,
    master_key: str,
) -> McpSecretBindingORM:
    """Rotate only this active binding in place and advance its own version."""
    if row.revoked_at_ms is not None:
        raise RuntimeError("replace_binding requires an active binding")
    binding_version = int(row.version or 0) + 1
    version_id, ciphertext = _seal(
        master_key=master_key,
        binding_id=row.id,
        binding_version=binding_version,
        service_id=row.service_id,
        slot_key=row.slot_key,
        source_id=row.source_id,
        source_version=row.source_version,
        plaintext=plaintext,
    )
    row.version = binding_version
    row.crypto_version = CRYPTO_VERSION
    row.version_id = version_id
    row.ciphertext = ciphertext
    row.revoked_at_ms = None
    row.updated_by = actor
    row.updated_at_ms = stamp
    return row


def revoke_binding(
    *,
    row: McpSecretBindingORM,
    actor: str,
    stamp: int,
) -> int:
    """Erase credential material while keeping a non-sensitive revision floor."""
    if row.revoked_at_ms is not None:
        raise RuntimeError("revoke_binding requires an active binding")
    old_version = int(row.version or 0)
    row.ciphertext = ""
    row.version_id = ""
    row.revoked_at_ms = stamp
    row.updated_by = actor
    row.updated_at_ms = stamp
    return old_version


def tombstone_snapshot_bindings(
    session: Session,
    *,
    service_id: str,
    service_version: int,
    actor: str,
    stamp: int,
) -> list[tuple[str, int, str]]:
    """Revoke every still-active binding on one snapshot and erase its credential material.

    Return non-sensitive (slot_key, prior binding version, prior keyed tag) records
    so the caller can append one revoke audit per tombstoned slot in its transaction.
    Already-revoked rows are left untouched as version floors and tombstones.
    """
    rows = load_slot_rows(session, service_id=service_id, service_version=service_version)
    revoked: list[tuple[str, int, str]] = []
    for slot_key in sorted(rows):
        row = rows[slot_key]
        if row.revoked_at_ms is not None:
            continue
        old_tag = row.version_id
        old_version = revoke_binding(row=row, actor=actor, stamp=stamp)
        revoked.append((slot_key, old_version, old_tag))
    return revoked


@dataclass(frozen=True, slots=True)
class TombstonedBinding:
    """Non-sensitive facts of one active binding erased by a service-wide cleanup."""

    slot_key: str
    binding_version: int
    version_id: str
    service_version: int
    source_id: str
    source_version: str


def tombstone_service_bindings(
    session: Session,
    *,
    service_id: str,
    actor: str,
    stamp: int,
) -> list[TombstonedBinding]:
    """Erase every still-active binding for a service across all of its snapshots.

    Source changes are semantic unbinds for the whole service, including valid-looking
    rows left on skipped historical snapshots. Rows are processed in snapshot/slot order
    and keep their revision floors plus original source/snapshot metadata for the audit.
    """
    rows = session.scalars(
        select(McpSecretBindingORM)
        .where(
            McpSecretBindingORM.service_id == service_id,
            McpSecretBindingORM.revoked_at_ms.is_(None),
        )
        .order_by(
            McpSecretBindingORM.service_version,
            McpSecretBindingORM.slot_key,
            McpSecretBindingORM.id,
        )
    ).all()
    revoked: list[TombstonedBinding] = []
    for row in rows:
        old_tag = row.version_id
        old_version = revoke_binding(row=row, actor=actor, stamp=stamp)
        revoked.append(
            TombstonedBinding(
                slot_key=row.slot_key,
                binding_version=old_version,
                version_id=old_tag,
                service_version=int(row.service_version),
                source_id=row.source_id,
                source_version=row.source_version,
            )
        )
    return revoked


def resolve_service_secrets(
    session: Session,
    *,
    service_id: str,
    approved_source: McpApprovedSource,
    master_key: str | None = None,
) -> dict[str, str]:
    """Internal ticket-05 boundary: decrypt only one service's current declared bindings.

    The target service must currently reference the exact approved source coordinates;
    only active bindings on its current draft snapshot whose slot is declared by that
    source are returned. No router exposes this function and it never logs values.
    """
    key = get_settings().secret_key if master_key is None else master_key
    service = session.get(McpServiceORM, service_id)
    if service is None:
        raise AppError(ErrorCode.NOT_FOUND, "MCP 服务不存在，不能解析其秘密绑定")
    if (
        approved_source.source_id != service.source_id
        or approved_source.version != service.source_version
    ):
        raise AppError(
            ErrorCode.CONFLICT,
            "批准来源版本与目标服务当前版本不一致，不能解析其秘密绑定",
        )
    declared = {slot.key for slot in approved_source.secret_slots}
    rows = load_slot_rows(session, service_id=service.id, service_version=int(service.version or 1))
    values: dict[str, str] = {}
    for slot_key, row in rows.items():
        if row.revoked_at_ms is not None or slot_key not in declared:
            continue
        if (
            row.source_id != approved_source.source_id
            or row.source_version != approved_source.version
        ):
            continue
        values[slot_key] = _open_binding(row, key)
    return values
