"""Correlation keys for request attempts (ADR-028).

A trace id alone is not a request identity. W3C trace context lets a client
reuse one trace id for every request it makes in a session (the opencode client
does exactly that: 661 gateway requests shared 89 traces, one trace carrying 77).
Keying attempts by trace id merges those requests into one chain, so the console
shows "尝试 N 次" for requests that were never retried.

The adapter therefore keys a chain by (trace id, root server span id): the root
span is one per HTTP request even when the trace repeats. Both the OTLP attempt
export and the request_logs reader build the key here so they always agree.
"""

from __future__ import annotations

_SEPARATOR = ":"


def attempt_key(trace_id: str, root_span_id: str) -> str:
    """Return the per-request chain key; falls back to the bare trace id.

    Old rows and fixtures may carry no span id; the trace id alone keeps those
    readable instead of dropping the chain.
    """
    trace = (trace_id or "").strip()
    if not trace:
        return ""
    root = (root_span_id or "").strip()
    return f"{trace}{_SEPARATOR}{root}" if root else trace
