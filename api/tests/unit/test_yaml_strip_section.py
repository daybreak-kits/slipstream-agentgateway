"""Unit contract for ticket 02's retired top-level YAML section scrubber."""

from __future__ import annotations

from l03_adapters.yaml_dumps import strip_top_level_section


def test_strips_only_the_top_level_mcp_block_and_its_renderer_comment():
    archived = (
        "# generated\n"
        "# mcp: 1 top-level target(s); not inside llm\n"
        "llm:\n"
        "  models:\n"
        "    - name: m\n"
        "      mcp:\n"
        "        nested: keep-me\n"
        "mcp:\n"
        "  targets:\n"
        "    - name: fs\n"
        "      stdio:\n"
        "        cmd: retired-cmd-marker\n"
        "        env:\n"
        "          TOKEN: retired-env-marker\n"
        "  policies:\n"
        "    cors:\n"
        "      allowOrigins:\n"
        "        - https://old.example\n"
        "\n"
        "config:\n"
        "  adminAddr: 127.0.0.1:15000\n"
    )
    sanitized = strip_top_level_section(archived, "mcp")
    assert sanitized == (
        "# generated\n"
        "llm:\n"
        "  models:\n"
        "    - name: m\n"
        "      mcp:\n"
        "        nested: keep-me\n"
        "config:\n"
        "  adminAddr: 127.0.0.1:15000\n"
    )
    for marker in ("retired-cmd-marker", "retired-env-marker", "top-level target", "old.example"):
        assert marker not in sanitized
    assert "nested: keep-me" in sanitized
    assert strip_top_level_section(sanitized, "mcp") == sanitized


def test_inline_retired_section_and_comment_only_line_are_removed():
    archived = "# mcp:\nmcp: inline-secret\nconfig:\n  a: 1\n"
    assert strip_top_level_section(archived, "mcp") == "config:\n  a: 1\n"


def test_absent_section_is_byte_for_byte_unchanged():
    clean = "# generated\r\nconfig:\r\n  note: 'mcp: nested text only'\r\n\r\n"
    assert strip_top_level_section(clean, "mcp") == clean
    assert strip_top_level_section("", "mcp") == ""
