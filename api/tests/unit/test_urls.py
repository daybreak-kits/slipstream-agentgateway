"""Shared URL helper seam: one normalization for system and adapter callers."""

from __future__ import annotations

from l01_core.urls import normalize_base_url


def test_normalize_base_url_adds_a_scheme_and_trims_slashes():
    assert normalize_base_url("") == ""
    assert normalize_base_url("   ") == ""
    assert normalize_base_url("gateway:15000") == "http://gateway:15000"
    assert normalize_base_url("  gateway:15000  ") == "http://gateway:15000"
    assert normalize_base_url("http://gateway:15000/") == "http://gateway:15000"
    assert normalize_base_url("https://gw.example.com/base//") == ("https://gw.example.com/base")
