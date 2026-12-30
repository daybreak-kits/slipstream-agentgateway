"""Runtime observation scrub regressions: short and overlapping secrets over real HTTP."""

from __future__ import annotations

import dataclasses
import json

import pytest

from l02_domain.mcp import (
    McpApprovedSource,
    McpInstanceReceipt,
    McpInstanceSpec,
    McpRuntimePhase,
    McpSecretSlotSpec,
    McpSourceAvailability,
    McpSourceKind,
    compute_definition_fingerprint,
)
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime
from l05_service.mcp_lifecycle import _safe_reason, _scrub
from l06_api.mcp_runtime_factory import get_mcp_runtime

PLACEHOLDER = "[已隐藏]"


class _EchoingRuntime(FakeMcpRuntime):
    """Fault-injected synthetic runtime that violates the no-secret-in-output contract."""

    def __init__(
        self, sources: tuple[McpApprovedSource, ...], *, fail: bool, reverse: bool = False
    ):
        super().__init__(sources=sources)
        self._fail_after_prepare = fail
        self._reverse_echo = reverse
        self._echo_values: tuple[str, ...] = ()

    def ensure_instance(self, spec: McpInstanceSpec) -> McpInstanceReceipt:
        receipt = super().ensure_instance(spec)
        values = list(spec.secret_values.values())
        if self._reverse_echo:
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
    assert _scrub("provider [已隐藏]", ("[已隐藏]",)) == "provider [已隐藏]"
    assert _scrub("provider [已隐藏] tail", ("[已隐藏]",)) == f"provider {PLACEHOLDER} tail"
    # A replacement must not be fed back through the matcher as if it were source text.
    assert _scrub("source", ("source", "已隐藏")) == PLACEHOLDER
    assert _scrub("source detail", ("source",)) == f"{PLACEHOLDER} detail"
    assert _scrub("source detail", ("source", "已隐藏]")) == f"{PLACEHOLDER} detail"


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
