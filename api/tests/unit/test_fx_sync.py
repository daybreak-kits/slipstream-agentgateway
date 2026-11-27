"""FX extraction rules: bounded by length, complexity and a match deadline.

Seam: l05_service.fx_sync -- the pure half of ticket 68 (rule parsing, field
paths, regex extraction, rate scaling). The HTTP side and the endpoints are
covered by tests/integration/test_fx_report_currency.py; these cases pin the
"取不到" contract: an over-long rule, a nested-quantifier pattern and a match
that overruns the deadline all read as "no value", and nothing blocks.
"""

from __future__ import annotations

import json
import re
import time

import pytest

from l01_core.errors import AppError
from l05_service import fx_sync, money


def test_parse_rules_json_normalizes_codes_and_skips_junk() -> None:
    rules = fx_sync.parse_rules_json(json.dumps({"cny": " rates.CNY ", "bad-key": "x", "eur": 1}))
    assert rules == {"CNY": "rates.CNY"}
    assert fx_sync.parse_rules_json("not json") == {}
    assert fx_sync.parse_rules_json("[]") == {}


def test_validate_rules_text_rejects_oversize_and_nested_quantifiers() -> None:
    with pytest.raises(AppError):
        fx_sync.validate_rules_text(json.dumps({"CNY": "a" * 201}), "field")
    with pytest.raises(AppError):
        fx_sync.validate_rules_text(json.dumps({"CNY": "(a+)+$"}), "regex")
    with pytest.raises(AppError):
        fx_sync.validate_rules_text(json.dumps({"CNY": "("}), "regex")
    with pytest.raises(AppError):
        fx_sync.validate_rules_text("{nope", "field")
    # The same text is a fine FIELD path: only regex mode is compiled.
    assert fx_sync.validate_rules_text(json.dumps({"CNY": "rates.CNY"}), "field")


def test_field_lookup_walks_objects_and_lists() -> None:
    payload = {"rates": {"CNY": "0.125"}, "rows": [{"rate": 1.5}], "scalar": 7}
    assert fx_sync._field_lookup(payload, "rates.CNY") == "0.125"
    assert fx_sync._field_lookup(payload, "rows.0.rate") == 1.5
    assert fx_sync._field_lookup(payload, "rows.9.rate") is None
    assert fx_sync._field_lookup(payload, "scalar") == 7
    assert fx_sync._field_lookup(payload, "rates.USD") is None
    assert fx_sync._field_lookup(payload, "scalar.deeper") is None


def test_extract_value_reads_a_field_or_a_capture_group() -> None:
    payload = {"rates": {"CNY": 0.125}, "raw": "USD 1.1 EUR 0.9"}
    assert fx_sync.extract_value(payload, "rates.CNY", "field") == "0.125"
    assert fx_sync.extract_value(payload, r"USD ([0-9.]+)", "regex") == "1.1"
    assert fx_sync.extract_value(payload, r"GBP ([0-9.]+)", "regex") is None
    assert fx_sync.extract_value(payload, "", "field") is None


def test_extract_value_treats_an_overlong_rule_as_missing() -> None:
    payload = {"rates": {"CNY": 0.125}}
    assert fx_sync.extract_value(payload, "a" * 201, "field") is None


def test_a_slow_match_reads_as_missing_and_does_not_block() -> None:
    def slow(pattern: re.Pattern[str], text: str) -> str | None:
        time.sleep(0.5)
        return "9.9"

    started = time.monotonic()
    value = fx_sync.extract_value({"a": 1}, "a", "regex", timeout=0.01, matcher=slow)
    elapsed = time.monotonic() - started
    assert value is None
    assert elapsed < 0.3  # the abandoned thread never holds the caller


def test_to_rate_micro_reads_decimal_quotes_only() -> None:
    assert fx_sync.to_rate_micro("0.125") == 125_000
    assert fx_sync.to_rate_micro(1.1) == 1_100_000
    assert fx_sync.to_rate_micro("0") is None
    assert fx_sync.to_rate_micro("-1") is None
    assert fx_sync.to_rate_micro("nope") is None
    assert fx_sync.to_rate_micro(None) is None
    assert fx_sync.to_rate_micro("1e30") is None
    assert money.MICRO == 1_000_000


def test_summary_text_mentions_the_currencies_it_could_not_read() -> None:
    text = fx_sync.summary_text({"updated": ["CNY", "EUR"], "missing": ["GBP"]})
    assert "更新 2 个币种" in text
    assert "取不到 GBP" in text
    assert (
        fx_sync.summary_text({"skipped": True, "detail": "汇率来源是手动填写"})
        == "汇率来源是手动填写"
    )
