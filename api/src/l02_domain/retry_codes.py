"""Admin-facing retry-code tokens (ADR-024).

The stored policy keeps what the admin typed: single status codes ("429") or
inclusive ranges ("500-504"). agentgateway retry.codes only accepts a u16
sequence (E21 probe: string entries are rejected with "invalid type: string"),
so the adapter expands tokens with expand_retry_codes() right before render.

Grammar: NNN or NNN-NNN, endpoints inside 400-599, start <= end. Whitespace is
trimmed; empty entries are ignored. Keeping tokens (not the expanded 200-code
list) is what lets the contract and the UI round-trip the admin's intent.
"""

from __future__ import annotations

import re

MIN_RETRY_CODE = 400
MAX_RETRY_CODE = 599
_TOKEN_RE = re.compile(r"^(\d{3})(?:-(\d{3}))?$")


def parse_retry_code_token(token: str) -> tuple[int, int] | None:
    """Return (start, end) for "429" / "500-504"; None when the token is invalid."""
    match = _TOKEN_RE.match(token.strip())
    if match is None:
        return None
    start = int(match.group(1))
    end = int(match.group(2) or match.group(1))
    if not (MIN_RETRY_CODE <= start <= MAX_RETRY_CODE):
        return None
    if not (MIN_RETRY_CODE <= end <= MAX_RETRY_CODE):
        return None
    if start > end:
        return None
    return start, end


def expand_retry_codes(tokens: tuple[str, ...] | list[str]) -> list[int]:
    """Expand tokens into the sorted, de-duplicated u16 list agentgateway wants."""
    codes: set[int] = set()
    for token in tokens:
        parsed = parse_retry_code_token(token)
        if parsed is not None:
            start, end = parsed
            codes.update(range(start, end + 1))
    return sorted(codes)


def retry_code_tokens_problem(tokens: tuple[str, ...] | list[str]) -> str | None:
    """Validation message for a token list; None when every token is legal."""
    cleaned = [token.strip() for token in tokens if token.strip()]
    if not cleaned:
        return "policies.retry.codes 不能为空（如 429, 500-504）"
    invalid = [token for token in cleaned if parse_retry_code_token(token) is None]
    if invalid:
        return (
            f"policies.retry.codes 含非法项: {invalid!r}"
            "（仅允许 400-599 的状态码或区间，如 429 或 500-504）"
        )
    return None


def four_xx_retry_tokens(tokens: tuple[str, ...] | list[str]) -> list[str]:
    """Tokens whose range covers at least one 400-499 code (pairing rule input)."""
    matched: list[str] = []
    for token in tokens:
        parsed = parse_retry_code_token(token)
        if parsed is None:
            continue
        start, end = parsed
        if start <= 499 and end >= 400:
            matched.append(token.strip())
    return matched
