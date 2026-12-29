"""Managed MCP domain vocabulary shared by the admin service and runtime port.

Ticket 03 owns the approved-source catalog contract and disabled admin drafts only.
Nothing in this module starts a process, opens a network connection or carries a
secret value: runtime adapters publish declarations; the platform validates them.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum


class McpSourceKind(StrEnum):
    """How a controlled runtime would obtain an approved source (informational here)."""

    MANAGED_PACKAGE = "managed_package"
    CONTAINER_IMAGE = "container_image"
    MANAGED_HTTPS = "managed_https"


class McpSourceAvailability(StrEnum):
    """Availability observed in the runtime catalog; never proof that a service can run."""

    AVAILABLE = "available"
    UNAVAILABLE = "unavailable"


class McpParamKind(StrEnum):
    """Supported non-sensitive parameter value kinds."""

    STRING = "string"
    INTEGER = "integer"
    BOOLEAN = "boolean"
    ENUM = "enum"


@dataclass(frozen=True, slots=True)
class McpParamSpec:
    """One allowed non-sensitive parameter declared by an approved source template."""

    key: str
    label: str
    kind: McpParamKind
    required: bool = False
    description: str = ""
    default: str | int | bool | None = None
    choices: tuple[str, ...] = ()
    min_length: int | None = None
    max_length: int | None = None
    minimum: int | None = None
    maximum: int | None = None


@dataclass(frozen=True, slots=True)
class McpSecretSlotSpec:
    """Declaration of a secret slot required by the template. No value is carried here.

    Ticket 04 adds write-only encrypted bindings against these slot keys; ticket 03
    only publishes their names/metadata so the admin page and validators can plan
    for them without accepting or storing any secret material.
    """

    key: str
    label: str
    description: str = ""
    required: bool = True
    format: str = "text"
    min_length: int | None = None
    max_length: int | None = None


@dataclass(frozen=True, slots=True)
class McpApprovedSource:
    """One immutable source version currently approved by the controlled runtime."""

    source_id: str
    version: str
    kind: McpSourceKind
    publisher: str
    digest: str
    protection_level: str
    param_schema: tuple[McpParamSpec, ...] = ()
    secret_slots: tuple[McpSecretSlotSpec, ...] = ()
    availability: McpSourceAvailability = McpSourceAvailability.AVAILABLE
    unavailable_reason: str = ""


@dataclass(frozen=True, slots=True)
class McpRuntimeState:
    """Runtime capability observation returned by the controlled-runtime port.

    capability_enabled=False is the explicit "not configured/not enabled" answer;
    available=False means the runtime is configured but cannot currently serve its
    catalog. Neither state authorizes execution or makes a draft usable.
    """

    capability_enabled: bool
    available: bool
    runtime_id: str
    simulated: bool = False
    reason: str = ""
    observed_at_ms: int = 0


@dataclass(frozen=True, slots=True)
class McpSourceCatalog:
    """The approved-source catalog snapshot returned by the runtime port."""

    state: McpRuntimeState
    sources: tuple[McpApprovedSource, ...] = ()
