"""Small URL-shape helpers shared by the system and adapter boundaries."""

from __future__ import annotations


def normalize_base_url(value: str) -> str:
    """Normalize a dialable base URL, not validate it.

    Operators may configure a host:port without a scheme; a scheme-less value
    is treated as http. Surrounding whitespace and trailing slashes are
    removed so callers can append /v1 or /api/... consistently. Validation of
    scheme, host, credentials, path and endpoint suffixes stays with the caller
    that knows the setting contract.
    """
    text = (value or "").strip()
    if not text:
        return ""
    if "://" not in text:
        text = "http://" + text
    return text.rstrip("/")
