"""AG provider naming facts shared by the renderer and the usage reader.

The rendered provider name is the protocol implementation name (openai,
anthropic, gemini), not an upstream access point. The access point is a
different fact: the renderer's per-key provider id "<upstream_id>#<seq>",
which telemetry registers per rendered base URL. Keeping one source of truth
here prevents the usage reader from mistaking the protocol name for an access
point.
"""

from __future__ import annotations

PROVIDER_BY_API_STYLE: dict[str, str] = {
    "openai_chat": "openai",
    "openai_responses": "openai",
    "anthropic_messages": "anthropic",
    "gemini": "gemini",
}

#: The provider config names AG writes to request_logs.gen_ai_provider_name.
PROTOCOL_PROVIDER_NAMES = frozenset(PROVIDER_BY_API_STYLE.values())

__all__ = ["PROTOCOL_PROVIDER_NAMES", "PROVIDER_BY_API_STYLE"]
