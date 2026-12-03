"""Non-blocking connectivity probe for the three operator-facing addresses.

W10 ticket 65: the settings page can test one address on its own. This module is
the system-side half: it validates the base with the same settings rule the save
path uses and maps the address key to a neutral probe purpose. The concrete
endpoints and the HTTP call live in the adapter (W10 ticket 65 / SYSTEM-BOUNDARY
§3: the system layer never hardcodes data-plane endpoints). Nothing is
persisted and no configuration is applied.
"""

from __future__ import annotations

from typing import Any

from l01_core.errors import AppError, ErrorCode
from l03_adapters.spi import AddressProbeResult, address_probe
from l05_service import settings_schema

#: Neutral purposes the adapter maps to its own endpoints; no wire path lives here.
PROBE_PURPOSES: dict[str, str] = {
    "gateway_base_url": "models.list",
    "gateway_internal_url": "models.list",
    "gateway_admin_url": "admin.runtime",
}


def probe_address(adapter: Any, key: str, base_url: str) -> AddressProbeResult:
    """Validate one address and delegate the read-only dial to the adapter.

    Validation errors (unknown key, empty or malformed base) are AppError 422:
    those are request mistakes, not a connection verdict. The adapter owns the
    endpoint path, timeout and no-retry behaviour and never persists anything.
    """
    purpose = PROBE_PURPOSES.get(key)
    if purpose is None:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            f"未知的地址项：{key}",
            details={"key": key, "known": sorted(PROBE_PURPOSES)},
        )
    base = settings_schema.coerce_setting(key, base_url)
    if not base:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "地址为空，无法测试连接",
            details={"key": key},
        )
    return address_probe(adapter, purpose, base)
