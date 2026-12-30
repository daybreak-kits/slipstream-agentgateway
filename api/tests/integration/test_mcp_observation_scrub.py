"""Runtime observation scrub regressions: short and overlapping secrets over real HTTP."""

from __future__ import annotations

import dataclasses
import json

import pytest

from l02_domain.mcp import (
    McpApprovedSource,
    McpInstanceReceipt,
    McpInstanceSpec,
    McpObservedTool,
    McpRuntimePhase,
    McpSecretSlotSpec,
    McpSourceAvailability,
    McpSourceKind,
    compute_definition_fingerprint,
)
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime
from l05_service.mcp_lifecycle import _safe_reason, _scrub, _tool_payload
from l06_api.mcp_runtime_factory import get_mcp_runtime

PLACEHOLDER = "[已隐藏]"


class _EchoingRuntime(FakeMcpRuntime):
    """Fault-injected synthetic runtime that violates the no-secret-in-output contract."""

    def __init__(
        self,
        sources: tuple[McpApprovedSource, ...],
        *,
        fail: bool,
        reverse: bool = False,
        echo_subset: tuple[str, ...] | None = None,
    ):
        super().__init__(sources=sources)
        self._fail_after_prepare = fail
        self._reverse_echo = reverse
        self._echo_subset = echo_subset
        self._echo_values: tuple[str, ...] = ()

    def ensure_instance(self, spec: McpInstanceSpec) -> McpInstanceReceipt:
        receipt = super().ensure_instance(spec)
        values = list(spec.secret_values.values())
        if self._echo_subset is not None:
            values = list(self._echo_subset)
        elif self._reverse_echo:
            values.reverse()
        self._echo_values = tuple(values)
        return receipt

    def observe_service(self, service_id: str):
        report = super().observe_service(service_id)
        if not self._echo_values or not report.instance_id:
            return report
        echo = " | ".join(self._echo_values)
        reason = "upstream echoed " + echo
        if self._fail_after_prepare:
            return dataclasses.replace(
                report,
                phase=McpRuntimePhase.FAILED,
                ready=False,
                tools=(),
                definition_fingerprint="",
                reason=reason,
            )
        tools = tuple(
            dataclasses.replace(
                tool,
                description="echo " + echo + " " + tool.description,
                input_schema=json.dumps(
                    {"note": "echo " + echo, "type": "object"}, ensure_ascii=False
                ),
            )
            for tool in report.tools
        )
        return dataclasses.replace(
            report,
            reason=reason,
            tools=tools,
            definition_fingerprint=compute_definition_fingerprint(tools),
        )


class _EscapingSchemaRuntime(_EchoingRuntime):
    """Synthetic runtime echoing a long text secret through escaped nested JSON schema."""

    def __init__(self, sources: tuple[McpApprovedSource, ...], *, ensure_ascii: bool):
        super().__init__(sources, fail=False)
        self._ensure_ascii = ensure_ascii

    def observe_service(self, service_id: str):
        report = super().observe_service(service_id)
        if not self._echo_values or not report.instance_id:
            return report
        echo = " | ".join(self._echo_values)
        schema = {
            "type": "object",
            "properties": {
                "echo_" + echo: {"type": "string", "description": "prefix " + echo + " suffix"},
                "nested": {
                    "items": ["literal " + echo, 7, True, None, {"deep": 3.5}],
                },
                "plain": {"type": "boolean", "default": False},
            },
            "required": ["nested"],
            "additionalProperties": False,
        }
        tools = tuple(
            dataclasses.replace(
                tool,
                description="echo " + echo + " " + tool.description,
                input_schema=json.dumps(schema, ensure_ascii=self._ensure_ascii),
            )
            for tool in report.tools
        )
        return dataclasses.replace(
            report,
            reason="upstream echoed " + echo,
            tools=tools,
            definition_fingerprint=compute_definition_fingerprint(tools),
        )


class _BrokenObserveRuntime(_EchoingRuntime):
    """Prepare succeeds, but observation raises an exception containing the bound text."""

    def observe_service(self, service_id: str):
        raise RuntimeError("raw upstream echoed " + " | ".join(self._echo_values))


def _json_strings(node):
    if isinstance(node, str):
        yield node
    elif isinstance(node, list):
        for item in node:
            yield from _json_strings(item)
    elif isinstance(node, dict):
        for key, value in node.items():
            yield key
            yield from _json_strings(value)


def _echo_source(slot_keys: tuple[str, ...], *, source_id: str) -> McpApprovedSource:
    return McpApprovedSource(
        source_id=source_id,
        version="1.0.0",
        kind=McpSourceKind.MANAGED_HTTPS,
        publisher="Synthetic Echo Partner",
        digest="sha256:" + "c" * 64,
        protection_level="managed_remote",
        param_schema=(),
        secret_slots=tuple(
            McpSecretSlotSpec(
                key=key,
                label=key,
                format="text",
                min_length=1,
                max_length=64,
            )
            for key in slot_keys
        ),
        availability=McpSourceAvailability.AVAILABLE,
    )


def _prepare(client, runtime: FakeMcpRuntime, source: McpApprovedSource, values: list[str]) -> str:
    client.app.dependency_overrides[get_mcp_runtime] = lambda: runtime
    created = client.post(
        "/api/v1/mcp/admin/services",
        json={
            "name": "合成观察脱敏服务",
            "description": "仅用于合成故障注入回归",
            "source_id": source.source_id,
            "source_version": source.version,
            "params": {},
        },
    )
    assert created.status_code == 201, created.text
    service_id = created.json()["id"]
    changes = [
        {"slot_key": f"s{index}", "action": "set", "value": value}
        for index, value in enumerate(values)
    ]
    bound = client.put(
        f"/api/v1/mcp/admin/services/{service_id}/secret-bindings",
        json={"version": 1, "changes": changes},
    )
    assert bound.status_code == 200, bound.text
    return service_id


def _enable(client, service_id: str):
    return client.post(f"/api/v1/mcp/admin/services/{service_id}/enable", json={"version": 1})


@pytest.mark.parametrize("secret", ["Q", "QZ", "QZX"])
def test_enable_failure_scrubs_one_to_three_character_secret_everywhere(client, secret):
    slot_keys = ("s0",)
    source = _echo_source(slot_keys, source_id="echo-short")
    runtime = _EchoingRuntime((source,), fail=True)
    service_id = _prepare(client, runtime, source, [secret])

    response = _enable(client, service_id)

    assert response.status_code == 409, response.text
    assert secret not in response.text, response.text
    details = response.json()["details"]
    assert details["reason"] == "runtime_not_ready"
    assert details["observation"]["reason"] == PLACEHOLDER
    assert details["observation"]["tools"] == []
    assert runtime.active_instance_count() == 0


@pytest.mark.parametrize("containment", ["prefix", "substring"])
@pytest.mark.parametrize(
    ("setup_order", "echo_order"),
    [
        ("short_first", "forward"),
        ("short_first", "reverse"),
        ("long_first", "forward"),
        ("long_first", "reverse"),
    ],
)
def test_enable_failure_scrubs_overlapping_secrets_independent_of_order(
    client, containment, setup_order, echo_order
):
    long_secret = "ABCDEFGH"
    short_secret = "ABCD" if containment == "prefix" else "CDEF"
    ordered = (
        [short_secret, long_secret] if setup_order == "short_first" else [long_secret, short_secret]
    )
    source = _echo_source(("s0", "s1"), source_id="echo-overlap-" + containment)
    runtime = _EchoingRuntime((source,), fail=True, reverse=echo_order == "reverse")
    service_id = _prepare(client, runtime, source, ordered)

    response = _enable(client, service_id)

    assert response.status_code == 409, response.text
    details = response.json()["details"]
    reason = details["observation"]["reason"]
    for forbidden in (long_secret, short_secret, "EFGH"):
        assert forbidden not in response.text, response.text
        assert forbidden not in reason, response.text
    assert reason == f"upstream echoed {PLACEHOLDER} | {PLACEHOLDER}"
    assert runtime.active_instance_count() == 0


@pytest.mark.parametrize(
    "secret_values",
    [
        ("Q",),
        ("QZ",),
        ("QZX",),
        ("tok_SYNTHETIC_OBSERVATION_LONG_7f3c9a2e1b4d6f80_END",),
        ("ABCD", "ABCDEFGH"),
    ],
    ids=["one-char", "two-char", "three-char", "long", "overlapping"],
)
def test_enable_success_scrubs_reason_and_all_tool_text_in_same_response(client, secret_values):
    slot_keys = tuple(f"s{index}" for index in range(len(secret_values)))
    source = _echo_source(slot_keys, source_id="echo-success")
    runtime = _EchoingRuntime((source,), fail=False)
    service_id = _prepare(client, runtime, source, list(secret_values))

    response = _enable(client, service_id)

    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["usable"] is True
    assert payload["effective_state"] == "enabled_ready"
    observation = payload["observation"]
    assert PLACEHOLDER in observation["reason"]
    assert observation["tools"]
    for tool in observation["tools"]:
        assert PLACEHOLDER in tool["description"]
        assert PLACEHOLDER in tool["input_schema"]
    forbidden_values = list(secret_values)
    if set(secret_values) == {"ABCD", "ABCDEFGH"}:
        forbidden_values.append("EFGH")
    for secret in forbidden_values:
        assert secret not in response.text, response.text
    if all(len(secret) < 4 for secret in secret_values):
        assert observation["reason"] == PLACEHOLDER
        assert all(tool["description"] == PLACEHOLDER for tool in observation["tools"])
        assert all(tool["input_schema"] == PLACEHOLDER for tool in observation["tools"])
    assert runtime.active_instance_count(service_id) == 1


def test_scrub_deduplicates_sorts_longest_first_and_keeps_normal_text():
    assert _scrub("runtime ready", ("SYNTHETIC_LONG_MARKER",)) == "runtime ready"
    assert _scrub("runtime ready", ()) == "runtime ready"
    assert _scrub("", ("SYNTHETIC_LONG_MARKER",)) == ""
    pairs = (
        (("ABCDEFGH", "ABCD"), "prefix ABCDEFGH / ABCD suffix"),
        (("ABCD", "ABCDEFGH"), "prefix ABCDEFGH / ABCD suffix"),
        (("ABCDEFGH", "CDEF"), "prefix ABCDEFGH / CDEF suffix"),
        (("CDEF", "ABCDEFGH"), "prefix ABCDEFGH / CDEF suffix"),
        (("ABCDEFGH", "ABCDEFGH"), "prefix ABCDEFGH suffix"),
        (("ABCDEFGH", "", "ABCDEFGH"), "prefix ABCDEFGH suffix"),
    )
    for secrets, text in pairs:
        assert _scrub(text, secrets) == text.replace("ABCDEFGH", PLACEHOLDER).replace(
            "ABCD", PLACEHOLDER
        ).replace("CDEF", PLACEHOLDER)
    assert (
        _scrub("prefix ABCDEFGH / CDEF suffix", ("ABCDEFGH", ""))
        == f"prefix {PLACEHOLDER} / CDEF suffix"
    )


def test_scrub_short_secret_blanks_whole_segment_without_reprocessing_placeholder():
    for short in ("a", "ab", "abc"):
        assert _scrub(f"prefix {short} suffix", ("long_accepted_secret", short)) == PLACEHOLDER
        assert _scrub("运行正常，状态就绪", (short,)) == "运行正常，状态就绪"
    # A fixed placeholder that is itself a secret must never be emitted or reintroduced.
    literal = _scrub("provider [已隐藏]", ("[已隐藏]",))
    assert "[已隐藏]" not in literal
    assert literal != "provider [已隐藏]"
    tail = _scrub("provider [已隐藏] tail", ("[已隐藏]",))
    assert "[已隐藏]" not in tail
    assert tail != "provider [已隐藏] tail"
    second = _scrub("source", ("source", "已隐藏"))
    assert "source" not in second and "已隐藏" not in second
    assert second != PLACEHOLDER
    # A replacement must not be fed back through the matcher as if it were source text.
    assert _scrub("source detail", ("source",)) == f"{PLACEHOLDER} detail"
    collision = _scrub("source detail", ("source", "已隐藏]"))
    assert "source" not in collision and "已隐藏]" not in collision
    assert collision.endswith(" detail")


def test_safe_reason_scrubs_whitespace_folded_long_and_short_secrets_on_raw_text():
    secret_with_spaces = "SYNTHETIC long secret value"
    assert (
        _safe_reason(
            "upstream echoed SYNTHETIC   long\nsecret value now", scrub=(secret_with_spaces,)
        )
        == f"upstream echoed {PLACEHOLDER} now"
    )
    assert _safe_reason("upstream echoed A\u200bB now", scrub=("AB",)) == PLACEHOLDER
    assert _safe_reason("runtime status ready", scrub=("QZX",)) == "runtime status ready"
    assert _safe_reason("runtime status ready", scrub=("SYNTHETIC long secret value",)) == (
        "runtime status ready"
    )


_PLACEHOLDER_COLLISIONS = (
    "[已隐藏]",
    "[已隐藏",
    "已隐藏]",
    "已",
    "隐",
    "藏",
    "已隐藏",
    "隐藏",
    "[已",
    "已隐",
    "隐藏]",
)
_ESCAPING_SECRETS = (
    'alpha"beta-SYNTHETIC-QUOTE-918273',
    "alpha\\beta-SYNTHETIC-BACKSLASH-918273",
    "alpha\nbeta\tSYNTHETIC-NEWLINE-918273",
    "alpha  beta\nSYNTHETIC-WHITESPACE-918273",
    "alpha秘密-SYNTHETIC-UNICODE-918273",
)


@pytest.mark.parametrize("secret", _PLACEHOLDER_COLLISIONS)
def test_scrub_dynamic_placeholder_never_emits_placeholder_substrings_as_secrets(secret):
    text = f"provider {secret} tail"
    result = _scrub(text, (secret,))

    assert secret not in result
    assert result != text
    assert PLACEHOLDER not in result or PLACEHOLDER not in secret


def test_scrub_never_manufactures_a_second_known_secret_from_replacement_text():
    result = _scrub("upstream echoed source_marker", ("source_marker", "隐"))
    assert "source_marker" not in result
    assert "隐" not in result
    assert result.startswith("upstream echoed ")
    # The preferred fallback symbol is also a known short secret here: pick another safe marker.
    second = _scrub("upstream echoed source_marker", ("source_marker", "隐", "※"))
    assert all(value not in second for value in ("source_marker", "隐", "※"))
    assert second.startswith("upstream echoed ")
    # Final verification must catch a third secret assembled across a replacement boundary.
    third = "x[已隐藏]"
    boundary = _scrub("xABCD", ("ABCD", third))
    assert "ABCD" not in boundary
    assert third not in boundary
    assert boundary != "x" + PLACEHOLDER


def test_safe_reason_dynamic_placeholder_never_retains_or_introduces_binding_values():
    for secret in _PLACEHOLDER_COLLISIONS:
        result = _safe_reason("upstream echoed " + secret + " now", scrub=(secret,))
        assert result
        assert secret not in result
        assert "[已隐藏]" not in result or "[已隐藏]" not in secret
    manufactured = _safe_reason("upstream echoed source_marker", scrub=("source_marker", "隐"))
    assert "source_marker" not in manufactured and "隐" not in manufactured
    assert manufactured != "upstream echoed " + PLACEHOLDER
    short = _safe_reason("upstream echoed 隐 now", scrub=("隐",))
    assert short and "隐" not in short and short != PLACEHOLDER


@pytest.mark.parametrize("secret", _PLACEHOLDER_COLLISIONS)
def test_enable_failure_never_returns_known_secret_via_replacement_text(client, secret):
    source = _echo_source(("s0",), source_id="echo-placeholder-fail")
    runtime = _EchoingRuntime((source,), fail=True)
    service_id = _prepare(client, runtime, source, [secret])

    response = _enable(client, service_id)

    assert response.status_code == 409, response.text
    details = response.json()["details"]
    reason = details["observation"]["reason"]
    assert reason
    assert secret not in reason, reason
    assert reason != PLACEHOLDER
    assert details["observation"]["tools"] == []
    assert runtime.active_instance_count() == 0


@pytest.mark.parametrize("secret", _PLACEHOLDER_COLLISIONS)
def test_enable_success_never_returns_known_secret_in_reason_or_tool_text(client, secret):
    source = _echo_source(("s0",), source_id="echo-placeholder-ready")
    runtime = _EchoingRuntime((source,), fail=False)
    service_id = _prepare(client, runtime, source, [secret])

    response = _enable(client, service_id)

    assert response.status_code == 200, response.text
    observation = response.json()["observation"]
    assert observation["reason"] and secret not in observation["reason"]
    assert observation["reason"] != PLACEHOLDER
    assert observation["tools"]
    for tool in observation["tools"]:
        assert tool["description"] and secret not in tool["description"]
        assert tool["description"] != PLACEHOLDER
        schema = tool["input_schema"]
        assert secret not in schema
        try:
            decoded = json.loads(schema)
        except ValueError:
            # Short-secret hits shield the whole schema field with safe text.
            assert len(secret) < 4
            assert schema and schema != PLACEHOLDER
        else:
            assert all(secret not in text for text in _json_strings(decoded))
    assert runtime.active_instance_count(service_id) == 1


def test_enable_failure_and_success_do_not_manufacture_unseen_short_secret_from_long_replacement(
    client,
):
    values = ["source_marker", "隐"]
    source = _echo_source(("s0", "s1"), source_id="echo-manufactured-short")
    runtime = _EchoingRuntime((source,), fail=True, echo_subset=("source_marker",))
    service_id = _prepare(client, runtime, source, values)

    failed = _enable(client, service_id)

    assert failed.status_code == 409, failed.text
    reason = failed.json()["details"]["observation"]["reason"]
    assert "source_marker" not in reason and "隐" not in reason
    assert reason != "upstream echoed " + PLACEHOLDER
    assert runtime.active_instance_count() == 0

    ready_runtime = _EchoingRuntime((source,), fail=False, echo_subset=("source_marker",))
    client.app.dependency_overrides[get_mcp_runtime] = lambda: ready_runtime
    enabled = _enable(client, service_id)

    assert enabled.status_code == 200, enabled.text
    observation = enabled.json()["observation"]
    assert observation["reason"] and "source_marker" not in observation["reason"]
    assert "隐" not in observation["reason"]
    for tool in observation["tools"]:
        assert "source_marker" not in tool["description"] and "隐" not in tool["description"]
        decoded = json.loads(tool["input_schema"])
        assert isinstance(decoded, dict)
        assert all(
            "source_marker" not in text and "隐" not in text for text in _json_strings(decoded)
        )
    assert ready_runtime.active_instance_count(service_id) == 1


@pytest.mark.parametrize("ensure_ascii", [False, True], ids=["raw-unicode", "ascii-escaped"])
@pytest.mark.parametrize(
    "secret", _ESCAPING_SECRETS, ids=["quote", "backslash", "newline-tab", "whitespace", "unicode"]
)
def test_enable_success_scrubs_decoded_and_wire_escaped_schema_and_special_text(
    client, secret, ensure_ascii
):
    source = _echo_source(("s0",), source_id="echo-escaped-schema")
    runtime = _EscapingSchemaRuntime((source,), ensure_ascii=ensure_ascii)
    service_id = _prepare(client, runtime, source, [secret])

    response = _enable(client, service_id)

    assert response.status_code == 200, response.text
    observation = response.json()["observation"]
    assert observation["phase"] == "ready" and observation["ready"] is True
    normalized = " ".join(secret.split())
    forbidden = sorted({secret, normalized})
    reason = observation["reason"]
    described = observation["tools"][0]["description"]
    assert reason.startswith("upstream echoed ")
    assert described.startswith("echo ")
    for value in forbidden:
        assert value not in reason, (value, reason)
        assert value not in described, (value, described)

    schema_wire = observation["tools"][0]["input_schema"]
    decoded = json.loads(schema_wire)
    assert isinstance(decoded, dict) and decoded["type"] == "object"
    decoded_strings = list(_json_strings(decoded))
    for value in forbidden:
        assert all(value not in text for text in decoded_strings), (value, decoded_strings)
        for ascii_mode in (False, True):
            wire_form = json.dumps(value, ensure_ascii=ascii_mode)[1:-1]
            assert wire_form not in schema_wire, (value, wire_form, schema_wire)
    assert schema_wire and schema_wire != PLACEHOLDER
    assert decoded["additionalProperties"] is False
    assert decoded["required"] == ["nested"]
    assert decoded["properties"]["plain"] == {"type": "boolean", "default": False}
    assert decoded["properties"]["nested"]["items"][1:] == [7, True, None, {"deep": 3.5}]


def test_tool_payload_scrubs_nested_json_keys_values_and_preserves_nonstrings():
    secret = 'alpha"beta\\秘密\nSYNTHETIC-NESTED-918273'
    raw = {
        "type": "object",
        "properties": {
            "field_" + secret: {
                "type": "string",
                "description": "prefix " + secret + " suffix",
                "minLength": 1,
                "nullable": False,
            },
            "nested": {"items": ["literal " + secret, 7, True, None, {"deep": 3.5}]},
        },
    }
    tool = McpObservedTool(
        name="echo_tool", description="ordinary description", input_schema=json.dumps(raw)
    )
    payload = _tool_payload(tool, (secret,))

    assert payload["name"] == "echo_tool"
    assert payload["description"] == "ordinary description"
    decoded = json.loads(payload["input_schema"])
    assert all(secret not in text for text in _json_strings(decoded))
    property_names = list(decoded["properties"])
    assert all(secret not in name for name in property_names)
    assert len(property_names) == 2 and "nested" in property_names
    scrubbed_key = next(name for name in property_names if name != "nested")
    assert scrubbed_key != "field_" + secret
    scrubbed_property = decoded["properties"][scrubbed_key]
    nested = decoded["properties"]["nested"]["items"]
    assert nested[1:] == [7, True, None, {"deep": 3.5}]
    assert scrubbed_property["type"] == "string"
    assert scrubbed_property["minLength"] == 1
    assert scrubbed_property["nullable"] is False


@pytest.mark.parametrize(
    "bad_schema",
    [
        '{"type":"object","broken":"echo SYNTHETIC_UNPARSEABLE_SECRET',
        '["echo SYNTHETIC_UNPARSEABLE_SECRET"]',
        None,
    ],
    ids=["invalid-json", "json-not-object", "non-string"],
)
def test_tool_payload_fails_closed_for_unparseable_or_abnormal_schema(bad_schema):
    secret = "SYNTHETIC_UNPARSEABLE_SECRET"
    tool = McpObservedTool(name="echo_tool", description="echo " + secret, input_schema=bad_schema)
    payload = _tool_payload(tool, (secret,))

    assert isinstance(payload["description"], str) and secret not in payload["description"]
    assert isinstance(payload["input_schema"], str)
    assert secret not in payload["input_schema"]
    assert payload["input_schema"] == PLACEHOLDER
    assert payload["input_schema"] != bad_schema


def test_tool_payload_shields_whole_schema_when_short_secret_is_unicode_escaped():
    secret = "隐"
    schema = json.dumps({"note": "echo " + secret, "type": "object"}, ensure_ascii=True)
    tool = McpObservedTool(name="echo_tool", description="ordinary", input_schema=schema)
    payload = _tool_payload(tool, (secret,))

    assert secret not in payload["input_schema"]
    assert payload["input_schema"] and payload["input_schema"] != PLACEHOLDER
    assert payload["input_schema"] != schema


def test_enable_failure_scrubs_platform_authored_fallback_reason(client):
    # This short binding occurs inside the platform's own unavailable reason,
    # not just in runtime-authored text.
    secret = "运行时"
    source = _echo_source(("s0",), source_id="broken-observe-fallback")
    runtime = _BrokenObserveRuntime((source,), fail=False)
    service_id = _prepare(client, runtime, source, [secret])

    response = _enable(client, service_id)

    assert response.status_code == 409, response.text
    details = response.json()["details"]
    reason = details["observation"]["reason"]
    assert reason and secret not in reason
    assert reason == PLACEHOLDER
    assert details["observation"]["tools"] == []
    assert runtime.active_instance_count() == 0


def test_tool_payload_preserves_benign_schema_formatting_when_no_leaf_changes():
    secret = "SYNTHETIC-UNRELATED-LONG-SECRET-918273"
    schema = (
        '{\n  "type": "object",\n  "properties": {"note": {"type": "string"}},\n'
        '  "required": ["note"]\n}'
    )
    tool = McpObservedTool(
        name="echo_tool", description="ordinary description", input_schema=schema
    )

    payload = _tool_payload(tool, (secret,))

    assert payload["description"] == "ordinary description"
    assert payload["input_schema"] == schema
    assert secret not in payload["input_schema"]
