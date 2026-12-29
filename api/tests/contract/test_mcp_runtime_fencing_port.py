"""Ticket 05 runtime generation fencing contract for fenced adapters/fake."""

from __future__ import annotations

import dataclasses

from l02_domain.mcp import McpInstanceSpec, McpRecycleReceipt
from l03_adapters.fake_mcp_runtime import FakeMcpRuntime, default_fake_sources
from l03_adapters.mcp_runtime import UnavailableMcpRuntime, UnconfiguredMcpRuntime


def _spec(
    *,
    service_id: str = "mcp_alpha",
    token: str,
    revision: int = 1,
    secret: str = "tok_FENCED_PORT_ALPHA_0123456789abcdef",
) -> McpInstanceSpec:
    source = default_fake_sources()[0]
    return McpInstanceSpec(
        service_id=service_id,
        config_revision=revision,
        source_id=source.source_id,
        source_version=source.version,
        params={"collection": "handbook"},
        secret_values={"access_token": secret},
        ownership_token=token,
    )


def test_fenced_enable_fence_and_idempotent_replay_never_touch_new_winner():
    now = {"value": 10_000}
    runtime = FakeMcpRuntime(clock=lambda: now["value"])
    token_one = "a" * 64
    token_two = "b" * 64
    first = runtime.ensure_instance(_spec(token=token_one))
    assert first.accepted is True
    assert first.ownership_token == token_one
    first_id = first.instance_id
    assert first_id.startswith("fake-inst:mcp_alpha:")
    assert runtime.delivered_secrets("mcp_alpha") == {
        "access_token": "tok_FENCED_PORT_ALPHA_0123456789abcdef"
    }

    # Same generation/revision stays idempotent.
    again = runtime.ensure_instance(_spec(token=token_one))
    assert again.accepted is True
    assert again.action == "unchanged"
    assert again.instance_id == first_id
    updated = runtime.ensure_instance(
        _spec(token=token_one, revision=2, secret="tok_ROTATED_BETA_0123456789abcdef")
    )
    assert updated.accepted is True
    assert updated.action == "updated"
    assert updated.instance_id == first_id

    # Wrong expected id must not remove the active instance.
    wrong = runtime.recycle_instance(
        "mcp_alpha", ownership_token=token_one, expected_instance_id="fake-inst:WRONG"
    )
    assert isinstance(wrong, McpRecycleReceipt)
    assert wrong.confirmed_no_active_instances is False
    assert wrong.active_instances == 1
    assert wrong.ownership_token == token_one
    assert runtime.active_instance_count("mcp_alpha") == 1

    now["value"] = 11_000
    reclaimed = runtime.recycle_instance(
        "mcp_alpha", ownership_token=token_one, expected_instance_id=first_id
    )
    assert reclaimed.confirmed_no_active_instances is True
    assert reclaimed.active_instances == 0
    assert reclaimed.reclaimed_instance_id == first_id
    assert reclaimed.ownership_token == token_one
    assert reclaimed.already_reclaimed is False
    assert reclaimed.observed_at_ms == 11_000
    assert runtime.active_instance_count("mcp_alpha") == 0
    assert runtime.delivered_secrets("mcp_alpha") == {}

    # Late ensure for the retired generation is atomically rejected, without secrets.
    now["value"] = 12_000
    late = runtime.ensure_instance(
        _spec(token=token_one, secret="tok_STALE_FIRST_0123456789abcdef")
    )
    assert late.accepted is False
    assert late.action == "fenced"
    assert late.instance_id == ""
    assert late.ownership_token == token_one
    assert runtime.active_instance_count("mcp_alpha") == 0
    assert runtime.delivered_secrets("mcp_alpha") == {}

    # A new generation may win, with a distinct exact instance identity.
    winner = runtime.ensure_instance(
        _spec(token=token_two, revision=3, secret="tok_WINNER_SECOND_0123456789abcdef")
    )
    assert winner.accepted is True
    assert winner.ownership_token == token_two
    assert winner.instance_id != first_id
    assert runtime.active_instance_count("mcp_alpha") == 1

    # Replaying the old confirmed receipt is fresh, repeats the same id and cannot
    # delete the new winner.
    now["value"] = 13_500
    replay = runtime.recycle_instance(
        "mcp_alpha", ownership_token=token_one, expected_instance_id=first_id
    )
    assert replay.confirmed_no_active_instances is True
    assert replay.active_instances == 0
    assert replay.reclaimed_instance_id == first_id
    assert replay.ownership_token == token_one
    assert replay.already_reclaimed is True
    assert replay.observed_at_ms == 13_500
    assert runtime.active_instance_count("mcp_alpha") == 1
    observed = runtime.observe_service("mcp_alpha")
    assert observed.ready is True
    assert observed.instance_id == winner.instance_id
    assert runtime.delivered_secrets("mcp_alpha") == {
        "access_token": "tok_WINNER_SECOND_0123456789abcdef"
    }

    # Even a mismatched expected ref on a retired generation cannot confirm anything.
    rejected_replay = runtime.recycle_instance(
        "mcp_alpha", ownership_token=token_one, expected_instance_id="fake-inst:OTHER"
    )
    assert rejected_replay.confirmed_no_active_instances is False
    assert runtime.active_instance_count("mcp_alpha") == 1

    # A second generation cannot be overwritten by another stale token attempt.
    other = runtime.ensure_instance(_spec(token="c" * 64))
    assert other.accepted is False
    assert other.action == "fenced"
    assert runtime.delivered_secrets("mcp_alpha") == {
        "access_token": "tok_WINNER_SECOND_0123456789abcdef"
    }
    final = runtime.recycle_instance(
        "mcp_alpha", ownership_token=token_two, expected_instance_id=winner.instance_id
    )
    assert final.confirmed_no_active_instances is True
    assert final.reclaimed_instance_id == winner.instance_id


def test_fence_before_ensure_retires_ghost_generation_and_keeps_legacy_empty_token():
    runtime = FakeMcpRuntime()
    ghost = "d" * 64
    fenced = runtime.recycle_instance("mcp_ghost", ownership_token=ghost, expected_instance_id="")
    assert fenced.confirmed_no_active_instances is True
    assert fenced.active_instances == 0
    assert fenced.reclaimed_instance_id == ""
    assert fenced.ownership_token == ghost
    assert fenced.already_reclaimed is False
    late = runtime.ensure_instance(_spec(service_id="mcp_ghost", token=ghost))
    assert late.accepted is False
    assert late.action == "fenced"
    assert runtime.active_instance_count("mcp_ghost") == 0
    assert runtime.delivered_secrets("mcp_ghost") == {}
    replay = runtime.recycle_instance("mcp_ghost", ownership_token=ghost, expected_instance_id="")
    assert replay.confirmed_no_active_instances is True
    assert replay.reclaimed_instance_id == ""
    assert replay.already_reclaimed is True
    assert replay.ownership_token == ghost

    # Direct legacy port callers keep the unfenced in-memory fixture behavior.
    legacy_spec = dataclasses.replace(_spec(service_id="mcp_legacy", token=""), secret_values={})
    first = runtime.ensure_instance(legacy_spec)
    assert first.accepted is True
    assert first.instance_id == "fake-inst:mcp_legacy"
    second = runtime.ensure_instance(legacy_spec)
    assert second.accepted is True
    assert second.action == "unchanged"
    assert second.instance_id == first.instance_id
    removed = runtime.recycle_instance("mcp_legacy")
    assert removed.confirmed_no_active_instances is True
    assert removed.reclaimed_instance_id == "fake-inst:mcp_legacy"


def test_default_adapters_echo_generation_but_never_confirm_unavailable_cleanup():
    for runtime in (UnconfiguredMcpRuntime(), UnavailableMcpRuntime()):
        token = "e" * 64
        receipt = runtime.recycle_instance(
            "mcp_alpha", ownership_token=token, expected_instance_id="fake-inst:x"
        )
        assert receipt.confirmed_no_active_instances is False
        assert receipt.ownership_token == token
        assert receipt.already_reclaimed is False
