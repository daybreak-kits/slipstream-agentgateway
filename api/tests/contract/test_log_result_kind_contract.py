"""The log result classification contract (W13 ticket 103).

The console paints the same three classes as the backend
(web/src/components/logs/result-kind.ts), and web/scripts/check-ui-foundation.mjs
keeps the two copies equal by reading the Python literals out of
l05_service/log_result.py with a regular expression. Both couplings fail silently:
a reworded marker paints a timed-out attempt as a plain upstream error, and a
reformat of the tuple makes the sync check read nothing at all and still pass.

So the backend contract is pinned here rather than only exercised through the
service: the literals themselves, the source shape the checker's regex depends on,
and the precedence timeout > upstream_error > client_abort > "" (ADR-053). The
precedence is behavioural: a request whose attempt chain has a timeout *and* an
upstream rejection must be labelled timeout, and the console relies on that order.

Why not one machine-readable source shared by both languages: Python and the
console bundle cannot import each other, and this ticket may not change web/** or
the check script, so the cheapest honest option is to pin the backend side and
keep its literal shape readable by the existing checker. The follow-up that would
remove the copy is regenerating web/src/components/logs/result-kind.ts from this
module (or moving the markers into the generated contract), not editing the
checker in this ticket.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from l05_service import log_result

# The three classes as the console orders them (web/src/components/logs/result-kind.ts
# RESULT_KINDS). This order is the wire vocabulary; changing it changes contract.ts.
EXPECTED_RESULT_KINDS = ("timeout", "client_abort", "upstream_error")

# The literal markers, verbatim. These are duplicated on purpose: the console
# mirrors them and the checker compares the two copies, so a reworded marker must
# be a deliberate two-sided change, not an incidental edit.
EXPECTED_MARKERS: dict[str, list[str]] = {
    "TIMEOUT_ERROR_TYPES": ["upstream_timeout", "timeout"],
    "TIMEOUT_TEXT_MARKERS": [
        "deadline has elapsed",
        "deadline exceeded",
        "timed out",
        "timeout",
    ],
    "CLIENT_ABORT_TEXT_MARKERS": [
        "client disconnected before response",
        "request did not complete",
    ],
}

_SOURCE_PATH = Path(__file__).resolve().parents[2] / "src" / "l05_service" / "log_result.py"

# web/scripts/check-ui-foundation.mjs reads the constants with this expression:
#   new RegExp(name + "\\s*=\\s*(?:frozenset\\()?[\\{\\(]([\\s\\S]*?)[\\}\\)]\\s*\\n\\n")
# It is copied here so the test fails if the Python shape stops matching it,
# instead of the checker quietly finding nothing.
_READER = re.compile(r"\s*=\s*(?:frozenset\()?[\{\(]([\s\S]*?)[\}\)]\s*\n\n")


def _read_by_the_console_checker(name: str) -> list[str]:
    source = _SOURCE_PATH.read_text(encoding="utf-8")
    match = re.search(name + _READER.pattern, source)
    assert match is not None, (
        f"web/scripts/check-ui-foundation.mjs 再也读不到 {name}；"
        "常量必须以 NAME = (...) 或 frozenset({...}) 定义并以空行结尾"
    )
    return [item for item in re.findall(r'"([^"]+)"', match.group(1))]


def test_result_kinds_are_the_three_classes_in_console_order() -> None:
    assert log_result.RESULT_KINDS == EXPECTED_RESULT_KINDS
    assert log_result.RESULT_KINDS == (
        log_result.RESULT_TIMEOUT,
        log_result.RESULT_CLIENT_ABORT,
        log_result.RESULT_UPSTREAM_ERROR,
    )


@pytest.mark.parametrize("name", sorted(EXPECTED_MARKERS))
def test_marker_literals_are_what_the_console_mirrors(name: str) -> None:
    expected = EXPECTED_MARKERS[name]
    actual = getattr(log_result, name)
    assert sorted(actual) == sorted(expected)


@pytest.mark.parametrize("name", sorted(EXPECTED_MARKERS))
def test_marker_literals_keep_the_shape_the_console_checker_reads(name: str) -> None:
    assert _read_by_the_console_checker(name) == EXPECTED_MARKERS[name]


def facts(**overrides) -> log_result.AttemptFacts:
    return log_result.AttemptFacts(**overrides)


def test_timeout_wins_over_an_upstream_rejection() -> None:
    result = log_result.classify_log_result(
        http_status=502,
        attempts=[facts(status_code=502), facts(status_code=504)],
    )
    assert result.kind == log_result.RESULT_TIMEOUT


def test_timeout_wins_over_a_client_abort_text() -> None:
    result = log_result.classify_log_result(
        http_status=0,
        attempts=[
            facts(status_code=504),
            facts(error_message="client disconnected before response"),
        ],
    )
    assert result.kind == log_result.RESULT_TIMEOUT


def test_upstream_error_wins_over_a_client_abort_text() -> None:
    result = log_result.classify_log_result(
        http_status=0,
        attempts=[
            facts(status_code=502),
            facts(error_message="client disconnected before response"),
        ],
    )
    assert result.kind == log_result.RESULT_UPSTREAM_ERROR


def test_client_abort_is_only_the_third_case() -> None:
    result = log_result.classify_log_result(
        http_status=0,
        attempts=[facts(error_message="request did not complete")],
    )
    assert result.kind == log_result.RESULT_CLIENT_ABORT


def test_unclassified_requests_stay_empty() -> None:
    assert log_result.classify_log_result(http_status=200).kind == ""
    # 4xx is the caller's own mistake; the console filters it by status, not by class.
    assert log_result.classify_log_result(http_status=429, error="rate limited").kind == ""


def test_classify_only_returns_a_kind_from_the_contract() -> None:
    allowed = set(EXPECTED_RESULT_KINDS) | {""}
    cases = [
        dict(http_status=200),
        dict(http_status=500),
        dict(http_status=504),
        dict(http_status=429),
        dict(http_status=0, error="client disconnected before response"),
        dict(http_status=0, attempts=[facts(status_code=502)]),
        dict(http_status=502, attempts=[facts(error_type="timeout")]),
    ]
    for case in cases:
        assert log_result.classify_log_result(**case).kind in allowed
