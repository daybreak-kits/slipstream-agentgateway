"""Typed policy/guardrail blocks (IR M4) shared by rendering and the API.

The IR builder (what the next apply enforces) and the read-only admin endpoints
both call these builders, so a documented policy cannot diverge from the state
the render path uses. Pure data: no driver is created here (S2) - the caller
injects an adapter when it wants the capability matrix filled.
"""

from __future__ import annotations

from l01_core.cors import cors_origins
from l02_domain.ir import (
    ApiKeyPolicySpec,
    CorsPolicySpec,
    GuardrailItemSpec,
    GuardrailsSpec,
    LocalRateLimitPolicySpec,
    PoliciesSpec,
    TransformsPolicySpec,
)
from l03_adapters.spi import DataPlaneAdapter

GUARDRAILS_NOTE = (
    "supported=False 为路线图说明而非今日可配置；verified=False 表示尚未经基座网关实测"
)
def policies_spec() -> PoliciesSpec:
    """Static control-plane policy contract (defaults are code-enforced)."""
    return PoliciesSpec(
        cors=CorsPolicySpec(allow_origins=tuple(cors_origins())),
        api_key=ApiKeyPolicySpec(),
        local_rate_limit=LocalRateLimitPolicySpec(),
        transforms_defaults=TransformsPolicySpec(),
    )


def guardrails_spec(adapter: DataPlaneAdapter | None = None) -> GuardrailsSpec:
    """Adapter capability matrix; empty when the caller has no driver instance."""
    if adapter is None:
        return GuardrailsSpec()
    info = adapter.describe()
    return GuardrailsSpec(
        adapter=info.adapter_id,
        items=tuple(
            GuardrailItemSpec(
                key=cap.key,
                supported=cap.supported,
                since_version=cap.since_version,
                note=cap.note,
                verified=cap.verified,
            )
            for cap in info.capabilities
        ),
    )


def build_policy_blocks(
    adapter: DataPlaneAdapter | None = None,
) -> tuple[PoliciesSpec, GuardrailsSpec]:
    """The two editable M4 blocks in IR order (MCP is not a gateway policy, ticket 02)."""
    return policies_spec(), guardrails_spec(adapter)
