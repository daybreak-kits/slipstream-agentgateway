"""Filter facets: measured counts, never guessed ones (W13 ticket 103)."""

from __future__ import annotations

from l05_service.list_facets import FacetCounts, enabled_facet
from l06_api.list_support import FILTER_COUNT_ALL_KEY, filter_counts_payload


def test_enabled_facet_folds_both_options() -> None:
    counts = enabled_facet([(True, 2), (False, 1)])
    assert counts == FacetCounts(total=3, by_option={"enabled": 2, "disabled": 1})


def test_enabled_facet_keeps_an_option_nobody_matched() -> None:
    counts = enabled_facet([(True, 3)])
    assert counts.total == 3
    assert counts.by_option == {"enabled": 3, "disabled": 0}


def test_enabled_facet_measures_an_empty_list_as_zero() -> None:
    counts = enabled_facet([])
    assert counts.total == 0
    assert counts.by_option == {"enabled": 0, "disabled": 0}


def test_filter_counts_payload_names_the_all_bucket_and_keeps_zeros() -> None:
    payload = filter_counts_payload(3, {"enabled": 2, "disabled": 1})
    assert payload == {FILTER_COUNT_ALL_KEY: 3, "enabled": 2, "disabled": 1}
    assert payload[FILTER_COUNT_ALL_KEY] == 3
    assert filter_counts_payload(0, {"enabled": 0}) == {FILTER_COUNT_ALL_KEY: 0, "enabled": 0}
