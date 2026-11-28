"""票57 黄金用例：AG 自己写回的 session 状态不能掩盖后面的配置漂移。

```normalized_text``` 只该丢掉 session 那一小段：`session:` 行连同比它缩进更深的
行，遇到同级或更浅就停。票56 之前按「任意缩进 session: 之后全是 session」删，
会把 `config:` 里的兄弟字段整段吃掉（研究票 05 的 R05-007），之后的漂移因此被
比较掩盖。内联写法（`session: {key: abc}`）只删那一行。
"""

from __future__ import annotations

import os

from l03_adapters.agentgateway.adapter import AgentgatewayAdapter
from l03_adapters.agentgateway.apply import (
    _replace_with_retry,
    normalized_text,
    strip_session_fields,
)
from l03_adapters.spi import current_config_text, normalize_config

BASE = """llm:
  providers:
    - name: ups#1
      params:
        baseUrl: https://upstream.example/v1
        apiKey:
          file: keys/ups#1.key
  models: []
  virtualModels: []
config:
  adminAddr: 127.0.0.1:15000
  statsAddr: "off"
  readinessAddr: "off"
  session:
    key: abc123
frontendPolicies: {}
"""


def test_nested_session_block_stops_at_the_sibling_fields() -> None:
    rewritten = BASE.replace("key: abc123", "key: rewritten-by-the-gateway")

    assert normalized_text(rewritten) == normalized_text(BASE)
    # 兄弟字段和 config 段后面的顶层段都还在（旧实现会把它们一起删掉）。
    kept = normalized_text(BASE)
    assert "statsAddr" in kept
    assert "readinessAddr" in kept
    assert "adminAddr" in kept
    assert "frontendPolicies" in kept
    assert "session" not in kept.replace("session.key", "")


def test_drift_after_a_nested_session_block_is_not_masked() -> None:
    sibling_drift = BASE.replace('statsAddr: "off"', 'statsAddr: "127.0.0.1:15020"')
    after_config = BASE.replace("frontendPolicies: {}", "frontendPolicies: {retry: 2}")

    assert normalized_text(sibling_drift) != normalized_text(BASE)
    assert normalized_text(after_config) != normalized_text(BASE)


def test_inline_session_map_drops_only_its_own_line() -> None:
    inline = BASE.replace("  session:\n    key: abc123\n", "  session: {key: abc123}\n")
    expected = inline.replace("  session: {key: abc123}\n", "")
    assert normalized_text(inline) == expected
    assert 'statsAddr: "off"' in expected

    inline_drift = inline.replace('statsAddr: "off"', 'statsAddr: "127.0.0.1:15020"')
    assert normalized_text(inline_drift) != normalized_text(inline)


def test_top_level_session_block_and_dotted_key_are_ignored() -> None:
    # 票56 起 AG 的 session 状态在 config 里，顶层写法在个别版本/旧文件里仍然出现。
    with_top_level = BASE + "session:\n  key: top-level\nsession.key: dotted\n"
    assert normalized_text(with_top_level) == normalized_text(BASE)


def test_normalization_is_idempotent_and_keeps_the_trailing_newline() -> None:
    once = normalized_text(BASE)
    assert once.endswith("\n")
    assert normalized_text(once) == once
    assert "\n".join(strip_session_fields(BASE)) + "\n" == once


def test_adapter_exposes_normalized_text_and_the_serving_config(tmp_path) -> None:
    """票57：l05 只能通过可选 SPI 端口读到「当前运行版本」的归一化文本。"""
    adapter = AgentgatewayAdapter(str(tmp_path), ag_binary="")
    config = tmp_path / "config.yaml"
    config.write_text(BASE, encoding="utf-8")

    assert adapter.normalize_config(BASE) == normalized_text(BASE)
    assert adapter.current_config_text() == normalized_text(BASE)

    config.unlink()
    assert adapter.current_config_text() is None


def test_optional_port_helpers_fall_back_for_plain_drivers() -> None:
    class _Plain:
        pass

    driver = _Plain()
    assert normalize_config(driver, BASE) == BASE
    assert current_config_text(driver) is None


def test_replace_retries_while_the_gateway_briefly_holds_the_file(tmp_path, monkeypatch) -> None:
    target = tmp_path / "config.yaml"
    target.write_text("old", encoding="utf-8")
    source = tmp_path / "config.yaml.tmp"
    source.write_text("new", encoding="utf-8")
    real_replace = os.replace
    calls: list[str] = []

    def flaky_replace(src: str, dst: str) -> None:
        calls.append(src)
        if len(calls) < 3:
            error = OSError(13, "busy")
            error.winerror = 5  # type: ignore[attr-defined]
            raise error
        real_replace(src, dst)

    monkeypatch.setattr("l03_adapters.agentgateway.apply.os.replace", flaky_replace)

    _replace_with_retry(str(source), str(target))

    assert target.read_text(encoding="utf-8") == "new"
    assert len(calls) == 3
