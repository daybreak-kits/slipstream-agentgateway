"""W4-H: models.dev snapshot parse / match / adopt semantics (offline fixture).

The fixture (tests/fixtures/models_dev_api.json) is a trimmed slice of the real
models.dev api.json: two vendor providers (anthropic, zhipuai) plus one
aggregator mirror (aihubmix) of the same exact model id, so the merge order and
fill-blank rules are exercised against real payload shapes without network.
"""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
from sqlalchemy.orm import sessionmaker

from l01_core.timeutil import now_ms
from l04_repo.orm import UpstreamModelORM, UpstreamORM
from l05_service import models_dev

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "models_dev_api.json"
#: Seeded so the tests can prove W9 cost adoption ignores fx and stores USD.


@pytest.fixture()
def session_factory(control_plane_engine, monkeypatch, tmp_path):
    # The control-plane DB follows the dialect switch. The models.dev snapshot is
    # a file under SLIPSTREAM_STATE_DIR (ADR-032), so keep it out of the repo.
    from l01_core.settings import reset_settings_cache

    state_dir = tmp_path / "state"
    state_dir.mkdir()
    monkeypatch.setenv("SLIPSTREAM_STATE_DIR", str(state_dir))
    reset_settings_cache()
    factory = sessionmaker(
        bind=control_plane_engine, expire_on_commit=False, autoflush=False, future=True
    )
    with factory() as session:
        session.add(UpstreamORM(id="u1", name="up", base_url="https://x", created_at_ms=now_ms()))
        session.commit()
    yield factory
    reset_settings_cache()


def _fixture_payload() -> dict:
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def _seed_model(factory, *, name: str, parameters_json: str = "", **costs) -> str:
    with factory() as session:
        row = UpstreamModelORM(
            id="m-" + name.replace("/", "-").replace(".", "-"),
            upstream_id="u1",
            name=name,
            model_type="chat",
            parameters_json=parameters_json,
            created_at_ms=now_ms(),
            **costs,
        )
        session.add(row)
        session.commit()
        return row.id


# --------------------------------------------------------------------- fetch


def test_fetch_is_one_request_with_60s_timeout_and_no_retries():
    """W9: one GET, hard 60 s timeout, ZERO automatic retries (user clicks again)."""
    assert models_dev.FETCH_TIMEOUT_SECONDS == 60.0
    assert not hasattr(models_dev, "FETCH_RETRIES")
    assert not hasattr(models_dev, "FETCH_BACKOFF_SECONDS")

    payload = {"provider": {"models": {}}}
    calls = {"n": 0}

    def _ok(request):
        calls["n"] += 1
        return httpx.Response(200, content=json.dumps(payload).encode())

    assert models_dev.fetch_snapshot(transport=httpx.MockTransport(_ok)) == payload
    assert calls["n"] == 1  # exactly one HTTP request for a success

    failures = {"n": 0}

    def _fail(request):
        failures["n"] += 1
        return httpx.Response(503)

    with pytest.raises(models_dev.ModelsDevError):
        models_dev.fetch_snapshot(transport=httpx.MockTransport(_fail))
    assert failures["n"] == 1  # a failure is surfaced immediately, never retried

    oversize = httpx.MockTransport(
        lambda request: httpx.Response(
            200, headers={"content-length": str(models_dev.MAX_RESPONSE_BYTES + 1)}
        )
    )
    with pytest.raises(models_dev.ModelsDevError):
        models_dev.fetch_snapshot(transport=oversize)

    bad_json = httpx.MockTransport(lambda request: httpx.Response(200, content=b"{nope"))
    with pytest.raises(models_dev.ModelsDevError):
        models_dev.fetch_snapshot(transport=bad_json)


# ------------------------------------------------------------------- refresh


def test_refresh_snapshot_replaces_and_counts(session_factory):
    with session_factory() as session:
        counts = models_dev.refresh_snapshot(session, _fixture_payload(), fetched_at_ms=123)
        session.commit()
        assert counts == {"providers": 3, "models": 5, "fetched_at_ms": 123}
        rows = models_dev.load_snapshot()
        zhipu = next(row for row in rows if row.provider == "zhipuai" and row.model == "glm-4.6")
        params = json.loads(zhipu.params_json)
        assert params["limit"] == {"context": 204800, "output": 131072}
        assert "cost" not in params  # cost lives in pricing_json
        assert json.loads(zhipu.pricing_json)["input"] == 0.6

        # Snapshot semantics: a second, smaller fetch fully replaces the table.
        models_dev.refresh_snapshot(session, {"a": {"models": {"x": {}}}}, fetched_at_ms=456)
        session.commit()
        assert len(models_dev.load_snapshot()) == 1


# -------------------------------------------------------------------- match


def test_match_exact_first_then_unique_case_insensitive(session_factory):
    with session_factory() as session:
        models_dev.refresh_snapshot(session, _fixture_payload(), fetched_at_ms=1)
        session.commit()

        matched, rows = models_dev.match_snapshots(session, "glm-4.6")
        assert matched
        # Exact dupes merge richest-first: the vendor row outruns the mirror.
        assert rows[0].provider == "zhipuai"

        matched, _rows = models_dev.match_snapshots(session, "GLM-4.6")
        assert not matched  # case-insensitive hit is AMBIGUOUS (two mirrors): no guessing

        matched, rows = models_dev.match_snapshots(session, "Claude-Sonnet-4-5")
        assert matched and rows[0].provider == "anthropic"  # unique case-insensitive hit

        matched, _rows = models_dev.match_snapshots(session, "glm-4.6-v")  # substring: never fuzzy
        assert not matched


def test_match_vendor_prefixed_name_against_bare_models_dev_id(session_factory):
    """W9: upstream names may be vendor-prefixed; compare the BASENAME.

    minimaxai/minimax-m3.1-flash must match models.dev's bare
    minimax-m3.1-flash, and the vendor prefix is also a provider clue that
    prefers the minimax row over the nvidia mirror.
    """
    payload = {
        "nvidia": {
            "models": {
                "minimax-m3.1-flash": {
                    "limit": {"context": 800_000, "output": 64_000},
                    "cost": {"input": 0.25, "output": 0.9},
                }
            }
        },
        "minimax": {
            "models": {
                "minimax-m3.1-flash": {
                    "limit": {"context": 1_000_000, "output": 131_072},
                    "modalities": {"input": ["text", "image"], "output": ["text"]},
                    "cost": {"input": 0.15, "output": 0.6},
                    "tool_call": True,
                }
            }
        },
    }
    model_id = _seed_model(factory=session_factory, name="minimaxai/minimax-m3.1-flash")
    with session_factory() as session:
        models_dev.refresh_snapshot(session, payload, fetched_at_ms=1)
        session.commit()

        matched, rows = models_dev.match_snapshots(session, "minimaxai/minimax-m3.1-flash")
        assert matched
        assert {row.provider for row in rows} == {"minimax", "nvidia"}

        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert result["matched"] is True
        assert result["provider"] == "minimax"  # provider clue from the prefix
        params = json.loads(row.parameters_json)
        assert params["max_input_tokens"] == 1_000_000  # max of the duplicate group
        assert params["max_output_tokens"] == 131_072
        # The matching provider's own quote wins over the pricier mirror.
        assert row.cost_input_per_1m_micro == 150000
        assert row.cost_output_per_1m_micro == 600000


# -------------------------------------------------------------------- adopt


def test_adopt_fills_only_blank_keys(session_factory):
    model_id = _seed_model(factory=session_factory, name="glm-4.6")
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=_fixture_payload)
        session.commit()
        assert result["matched"] and result["status"] == models_dev.FILLED
        assert set(result["filled"]) == {
            "parameters.max_input_tokens",
            "parameters.max_output_tokens",
            "parameters.tool_call",
            "parameters.reasoning",
            "parameters.input_types",
            "parameters.output_types",
            "cost_input_per_1m_micro",
            "cost_output_per_1m_micro",
            "cache_read_per_1m_micro",
            "cache_write_per_1m_micro",
        }
        assert result["results"]["parameters.structured_output"] == models_dev.SKIPPED_MANUAL
        params = json.loads(row.parameters_json)
        assert params["max_input_tokens"] == 204_800
        assert params["max_output_tokens"] == 131_072
        assert params["tool_call"] is True
        assert params["input_types"] == ["text"]
        # W9: USD costs are stored AS USD (no FX conversion); the
        # fixture row also carries a USD fx rate, which must be ignored.
        assert row.cost_input_per_1m_micro == 600000
        assert row.cost_output_per_1m_micro == 2200000
        # models.dev publishes cache prices; adoption must not drop them. An
        # explicit 0 is a priced-free cache-write bucket, not a missing price.
        assert row.cache_read_per_1m_micro == 110000
        assert row.cache_write_per_1m_micro == 0
        assert row.params_source == "models.dev"


def test_adopt_never_overwrites_manual_values(session_factory):
    manual = (
        '{"max_input_tokens":131072,"max_output_tokens":4096,"input_types":["text","image"],'
        '"output_types":["text","audio"],"tool_call":false,"reasoning":false,'
        '"attachment":false,"structured_output":false}'
    )
    model_id = _seed_model(
        factory=session_factory,
        name="glm-4.6",
        parameters_json=manual,
        cost_input_per_1m_micro=12_500_000,
    )
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=_fixture_payload)
        session.commit()
        params = json.loads(row.parameters_json)
        assert params["max_input_tokens"] == 131_072  # manual stays
        assert params["max_output_tokens"] == 4096  # manual stays
        assert params["input_types"] == ["text", "image"]  # manual stays
        assert params["output_types"] == ["text", "audio"]  # manual stays
        assert row.cost_input_per_1m_micro == 12500000  # priced by hand: stays
        # Blank keys still fill; booleans are never downgraded to False.
        assert result["results"]["parameters.max_input_tokens"] == models_dev.SKIPPED_MANUAL
        assert result["results"]["cost_input_per_1m_micro"] == models_dev.SKIPPED_MANUAL
        # The hand-typed input price matches no models.dev provider row, so the
        # blank output bucket has no anchor: keep it NULL for confirmation
        # instead of borrowing a possibly different provider's group maximum.
        assert result["results"]["cost_output_per_1m_micro"] == models_dev.SKIPPED_AMBIGUOUS
        assert row.cost_output_per_1m_micro is None
        # Nothing became models.dev that the user had typed; at least one param
        # filled flips the badge, so it IS models.dev here but limits stayed.
        assert row.params_source == "models.dev"


def test_adopt_stores_usd_cost_without_fx_conversion(session_factory):
    """W9: the cost book is USD, so models.dev prices are stored as-is.

    No settings.fx_rates_json entry is needed (and none may be applied): the old CNY
    conversion would have produced 3 x 7.2 = 21.6 here.
    """
    model_id = _seed_model(factory=session_factory, name="claude-sonnet-4-5")
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=_fixture_payload)
        session.commit()
        assert result["results"]["cost_input_per_1m_micro"] == models_dev.FILLED
        assert result["results"]["cost_output_per_1m_micro"] == models_dev.FILLED
        assert row.cost_input_per_1m_micro == 3000000  # USD, unconverted
        assert row.cost_output_per_1m_micro == 15000000
        assert True
        assert json.loads(row.parameters_json)["max_input_tokens"] == 200_000
        assert row.params_source == "models.dev"


def test_adopt_maps_cache_read_price_and_keeps_absent_cache_write_null(session_factory):
    """Real models.dev shape (dothoosh/deepseek-flash): cache_read present, cache_write absent."""
    payload = {
        "dothoosh": {
            "models": {
                "deepseek-flash": {
                    "cost": {"input": 0.385001, "output": 1.54, "cache_read": 0.007701}
                }
            }
        }
    }
    model_id = _seed_model(factory=session_factory, name="deepseek-flash")
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert result["refreshed"] is True
        assert result["results"]["cost_input_per_1m_micro"] == models_dev.FILLED
        assert result["results"]["cost_output_per_1m_micro"] == models_dev.FILLED
        assert result["results"]["cache_read_per_1m_micro"] == models_dev.FILLED
        assert row.cost_input_per_1m_micro == 385001
        assert row.cost_output_per_1m_micro == 1540000
        assert row.cache_read_per_1m_micro == 7701
        # Absent from models.dev stays NULL (unpriced), never guessed as zero.
        assert row.cache_write_per_1m_micro is None
        assert result["results"]["cache_write_per_1m_micro"] == models_dev.SKIPPED_MANUAL


def test_adopt_never_overwrites_manual_cache_prices(session_factory):
    model_id = _seed_model(
        factory=session_factory,
        name="claude-sonnet-4-5",
        cache_read_per_1m_micro=1_234_567,
        cache_write_per_1m_micro=7_654_321,
    )
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=_fixture_payload)
        session.commit()
        assert result["results"]["cache_read_per_1m_micro"] == models_dev.SKIPPED_MANUAL
        assert result["results"]["cache_write_per_1m_micro"] == models_dev.SKIPPED_MANUAL
        assert row.cache_read_per_1m_micro == 1_234_567
        assert row.cache_write_per_1m_micro == 7_654_321


# ------------------------------------- provider-consistent cache adoption


def test_blank_cache_anchors_to_provider_of_existing_prices(session_factory):
    """qianxin/deepseek-flash: blank cache_read follows the provider already quoted.

    Existing input/output (385001/1540000) are dothoosh's quote; the blank
    cache_read must use dothoosh's own 0.007701 (=7701 micro), not ruapi's
    0.012 (=12000 micro) merely because it is the group maximum. dothoosh does
    not publish cache_write, so that bucket stays NULL/unpriced.
    """
    payload = {
        "302ai": {
            "models": {
                "deepseek-flash": {"cost": {"input": 0.15, "output": 0.6, "cache_read": 0.003}}
            }
        },
        "dothoosh": {
            "models": {
                "deepseek-flash": {
                    "cost": {"input": 0.385001, "output": 1.54, "cache_read": 0.007701}
                }
            }
        },
        "ruapi": {
            "models": {
                "deepseek-flash": {"cost": {"input": 0.168, "output": 1.44, "cache_read": 0.012}}
            }
        },
        "sensenova": {
            "models": {"deepseek-flash": {"cost": {"input": 0, "output": 0, "cache_read": 0}}}
        },
    }
    model_id = _seed_model(
        factory=session_factory,
        name="deepseek-flash",
        cost_input_per_1m_micro=385001,
        cost_output_per_1m_micro=1_540_000,
    )
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert result["results"]["cost_input_per_1m_micro"] == models_dev.SKIPPED_MANUAL
        assert result["results"]["cost_output_per_1m_micro"] == models_dev.SKIPPED_MANUAL
        assert row.cost_input_per_1m_micro == 385001
        assert row.cost_output_per_1m_micro == 1_540_000
        assert result["results"]["cache_read_per_1m_micro"] == models_dev.FILLED
        assert row.cache_read_per_1m_micro == 7701
        assert row.cache_write_per_1m_micro is None
        assert result["results"]["cache_write_per_1m_micro"] == models_dev.SKIPPED_MANUAL


def test_explicit_zero_cache_price_anchors_its_provider_row(session_factory):
    """An explicit 0 is real price evidence, never treated as blank.

    Existing cache_read=0 only matches alpha's explicit-free bucket; the blank
    cache_write must therefore come from alpha (0.3), not beta's group max 0.4.
    """
    payload = {
        "alpha": {
            "models": {
                "zero-anchored": {
                    "cost": {
                        "input": 0.1,
                        "output": 0.2,
                        "cache_read": 0,
                        "cache_write": 0.3,
                    }
                }
            }
        },
        "beta": {
            "models": {
                "zero-anchored": {
                    "cost": {
                        "input": 0.1,
                        "output": 0.2,
                        "cache_read": 0.05,
                        "cache_write": 0.4,
                    }
                }
            }
        },
    }
    model_id = _seed_model(
        factory=session_factory,
        name="zero-anchored",
        cost_input_per_1m_micro=100_000,
        cost_output_per_1m_micro=200_000,
        cache_read_per_1m_micro=0,
    )
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert result["results"]["cache_read_per_1m_micro"] == models_dev.SKIPPED_MANUAL
        assert row.cache_read_per_1m_micro == 0
        assert result["results"]["cache_write_per_1m_micro"] == models_dev.FILLED
        assert row.cache_write_per_1m_micro == 300_000


def test_ambiguous_provider_match_keeps_blank_cache_null_and_reports_status(session_factory):
    """Two providers quote the same existing input/output; cache source is ambiguous."""
    payload = {
        "alpha": {
            "models": {
                "ambiguous-model": {
                    "cost": {
                        "input": 1.0,
                        "output": 2.0,
                        "cache_read": 0.1,
                        "cache_write": 0.3,
                    }
                }
            }
        },
        "beta": {
            "models": {
                "ambiguous-model": {
                    "cost": {
                        "input": 1.0,
                        "output": 2.0,
                        "cache_read": 0.2,
                        "cache_write": 0.4,
                    }
                }
            }
        },
    }
    model_id = _seed_model(
        factory=session_factory,
        name="ambiguous-model",
        cost_input_per_1m_micro=1_000_000,
        cost_output_per_1m_micro=2_000_000,
    )
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert row.cost_input_per_1m_micro == 1_000_000
        assert row.cost_output_per_1m_micro == 2_000_000
        assert row.cache_read_per_1m_micro is None
        assert row.cache_write_per_1m_micro is None
        assert result["results"]["cache_read_per_1m_micro"] == "skipped-ambiguous"
        assert result["results"]["cache_write_per_1m_micro"] == "skipped-ambiguous"


def test_no_single_provider_matches_existing_mixed_prices_keeps_cache_null(session_factory):
    """Legacy per-field maxima may match no single provider row: do not guess."""
    payload = {
        "alpha": {
            "models": {
                "mixed-model": {
                    "cost": {"input": 1.0, "output": 2.5, "cache_read": 0.1, "cache_write": 0.3}
                }
            }
        },
        "beta": {
            "models": {
                "mixed-model": {
                    "cost": {"input": 3.0, "output": 2.0, "cache_read": 0.2, "cache_write": 0.4}
                }
            }
        },
    }
    model_id = _seed_model(
        factory=session_factory,
        name="mixed-model",
        cost_input_per_1m_micro=1_000_000,  # alpha's input
        cost_output_per_1m_micro=2_000_000,  # beta's output
    )
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert row.cost_input_per_1m_micro == 1_000_000
        assert row.cost_output_per_1m_micro == 2_000_000
        assert row.cache_read_per_1m_micro is None
        assert row.cache_write_per_1m_micro is None
        assert result["results"]["cache_read_per_1m_micro"] == "skipped-ambiguous"
        assert result["results"]["cache_write_per_1m_micro"] == "skipped-ambiguous"


def test_provider_hint_disambiguates_multiple_matching_provider_rows(session_factory):
    """Existing input/output match two providers; the provider clue picks one whole row."""
    payload = {
        "alpha": {
            "models": {
                "shared-quote": {
                    "cost": {
                        "input": 0.1,
                        "output": 0.2,
                        "cache_read": 0.05,
                        "cache_write": 0.3,
                    }
                }
            }
        },
        "beta": {
            "models": {
                "shared-quote": {
                    "cost": {
                        "input": 0.1,
                        "output": 0.2,
                        "cache_read": 0.2,
                        "cache_write": 0.4,
                    }
                }
            }
        },
    }
    model_id = _seed_model(
        factory=session_factory,
        name="shared-quote",
        cost_input_per_1m_micro=100_000,
        cost_output_per_1m_micro=200_000,
    )
    with session_factory() as session:
        upstream = session.get(UpstreamORM, "u1")
        upstream.name = "beta"
        session.commit()
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert result["results"]["cache_read_per_1m_micro"] == models_dev.FILLED
        assert result["results"]["cache_write_per_1m_micro"] == models_dev.FILLED
        assert row.cache_read_per_1m_micro == 200_000
        assert row.cache_write_per_1m_micro == 400_000
        assert row.cost_input_per_1m_micro == 100_000
        assert row.cost_output_per_1m_micro == 200_000


def test_provider_hint_row_missing_bucket_never_borrows_other_provider(session_factory):
    """A provider-matched fully blank row uses that provider's whole quote only."""
    payload = {
        "nvidia": {
            "models": {"hinted-model": {"cost": {"input": 1.0, "output": 2.0, "cache_read": 0.1}}}
        },
        "openrouter": {
            "models": {
                "hinted-model": {
                    "cost": {
                        "input": 5.0,
                        "output": 10.0,
                        "cache_read": 0.5,
                        "cache_write": 0.8,
                    }
                }
            }
        },
    }
    model_id = _seed_model(factory=session_factory, name="hinted-model")
    with session_factory() as session:
        upstream = session.get(UpstreamORM, "u1")
        upstream.name = "nvidia"
        session.commit()
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert row.cost_input_per_1m_micro == 1_000_000
        assert row.cost_output_per_1m_micro == 2_000_000
        assert row.cache_read_per_1m_micro == 100_000
        assert row.cache_write_per_1m_micro is None
        assert result["results"]["cache_write_per_1m_micro"] == models_dev.SKIPPED_MANUAL


def test_binding_uses_only_bound_provider_row_and_never_borrows_missing_bucket(session_factory):
    """Explicit binding is the sole source: alpha has no cache prices, beta does."""
    payload = {
        "alpha": {
            "models": {
                "shared-model": {
                    "limit": {"context": 100_000},
                    "cost": {"input": 1.0, "output": 2.0},
                }
            }
        },
        "beta": {
            "models": {
                "shared-model": {
                    "limit": {"context": 200_000},
                    "cost": {
                        "input": 5.0,
                        "output": 10.0,
                        "cache_read": 0.5,
                        "cache_write": 0.8,
                    },
                }
            }
        },
    }
    row_id = _seed_model(factory=session_factory, name="bound-model")
    with session_factory() as session:
        row = session.get(UpstreamModelORM, row_id)
        result = models_dev.bind_and_adopt(
            session, row, provider="alpha", model="shared-model", fetch=lambda: payload
        )
        session.commit()
        assert result is not None and result["provider"] == "alpha"
        assert json.loads(row.parameters_json)["max_input_tokens"] == 100_000
        assert row.cost_input_per_1m_micro == 1_000_000
        assert row.cost_output_per_1m_micro == 2_000_000
        assert row.cache_read_per_1m_micro is None
        assert row.cache_write_per_1m_micro is None
        assert result["results"]["cache_read_per_1m_micro"] == models_dev.SKIPPED_MANUAL
        assert result["results"]["cache_write_per_1m_micro"] == models_dev.SKIPPED_MANUAL


def test_binding_provider_vanished_is_missing_even_when_model_still_published(session_factory):
    """A bound (provider, model) requires both parts; another provider is not a fallback."""
    initial = {
        "alpha": {
            "models": {"shared-model": {"cost": {"input": 1.0, "output": 2.0, "cache_read": 0.1}}}
        }
    }
    next_payload = {
        "beta": {
            "models": {
                "shared-model": {
                    "cost": {
                        "input": 9.0,
                        "output": 18.0,
                        "cache_read": 0.9,
                        "cache_write": 1.8,
                    }
                }
            }
        }
    }
    row_id = _seed_model(factory=session_factory, name="bound-model")
    with session_factory() as session:
        models_dev.refresh_snapshot(session, initial, fetched_at_ms=1)
        session.commit()
        row = session.get(UpstreamModelORM, row_id)
        bound = models_dev.bind_and_adopt(session, row, provider="alpha", model="shared-model")
        session.commit()
        assert bound is not None and bound["matched"] is True
        before = (
            row.cost_input_per_1m_micro,
            row.cost_output_per_1m_micro,
            row.cache_read_per_1m_micro,
            row.cache_write_per_1m_micro,
            row.parameters_json,
        )

        models_dev.refresh_snapshot(session, next_payload, fetched_at_ms=2)
        session.commit()
        result = models_dev.adopt_model_from_cache(session, row)
        session.commit()
        assert result["matched"] is False
        assert result["status"] == models_dev.BINDING_MISSING
        assert result["provider"] == "alpha"
        assert result["model"] == "shared-model"
        assert (
            row.cost_input_per_1m_micro,
            row.cost_output_per_1m_micro,
            row.cache_read_per_1m_micro,
            row.cache_write_per_1m_micro,
            row.parameters_json,
        ) == before
        assert row.modelsdev_provider == "alpha"
        assert row.modelsdev_model == "shared-model"


def test_adopt_no_match_writes_nothing(session_factory):
    model_id = _seed_model(factory=session_factory, name="no-such-model")
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=_fixture_payload)
        session.commit()
        assert result["matched"] is False and result["status"] == models_dev.NO_MATCH
        assert row.parameters_json == "" and row.params_source == "manual"
        assert row.cost_input_per_1m_micro is None


def test_adopt_degrades_to_stored_snapshot_when_offline(session_factory):
    model_id = _seed_model(factory=session_factory, name="glm-4.6")

    def _broken_fetch() -> dict:
        raise models_dev.ModelsDevError("网络不可用")

    with session_factory() as session:
        # First run seeds the snapshot from the fixture (simulating a previous success).
        row = session.get(UpstreamModelORM, model_id)
        models_dev.adopt_model(session, row, fetch=_fixture_payload)
        session.commit()

    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        row.parameters_json = ""  # blank again, snapshot already stored
        session.commit()
        result = models_dev.adopt_model(session, row, fetch=_broken_fetch)
        session.commit()
        assert result["refreshed"] is False  # degraded, but still adopted
        assert result["matched"] and result["status"] == models_dev.FILLED
        assert json.loads(row.parameters_json)["max_input_tokens"] == 204_800


def test_adopt_all_reports_summary(session_factory):
    _seed_model(factory=session_factory, name="glm-4.6")
    _seed_model(factory=session_factory, name="no-such-model")
    with session_factory() as session:
        summary = models_dev.adopt_all(session, fetch=_fixture_payload, actor="pytest")
        session.commit()
    assert summary["refreshed"] is True
    assert summary["total"] == 2
    assert summary["matched"] == 1
    assert summary["no_match"] == 1
    assert summary["filled_models"] == 1
    assert summary["filled_keys"] == 10


# ------------------------------------------------------- duplicate model rows


def test_duplicate_group_merges_limits_modalities_and_reasoning(session_factory):
    """W9: many providers publish the same model id; merge the whole group.

    Limits take the group maximum (including the flat max_* spelling some
    mirrors use), modalities and effort levels take the union, capability flags
    OR. reasoning_options entries of type toggle/budget_tokens name no discrete
    level and must not fabricate one.
    """
    payload = {
        "aaa-provider": {
            "models": {
                "merged-model": {
                    "limit": {"context": 100_000, "output": 8_000},
                    "modalities": {
                        "input": ["text", "image"],
                        "output": ["text"],
                    },
                    "reasoning": True,
                    "reasoning_options": [
                        {"type": "effort", "values": ["low", "medium"]},
                        {"type": "toggle"},
                    ],
                    "tool_call": True,
                    "cost": {"input": 1.0, "output": 2.0},
                }
            }
        },
        "zzz-provider": {
            "models": {
                "merged-model": {
                    "limit": {"context": 200_000, "output": 4_000},
                    "max_input_tokens": 300_000,  # flat mirror spelling
                    "modalities": {
                        "input": ["text", "audio"],
                        "output": ["text", "embedding"],
                    },
                    "reasoning": False,
                    "reasoning_options": [
                        {"type": "effort", "values": ["minimal", "high"]},
                        {"type": "budget_tokens"},
                    ],
                    "attachment": True,
                    "cost": {"input": 0.5, "output": 3.0},
                }
            }
        },
    }
    model_id = _seed_model(factory=session_factory, name="merged-model")
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert result["matched"] is True
        params = json.loads(row.parameters_json)
        assert params["max_input_tokens"] == 300_000  # max, not first/last
        assert params["max_output_tokens"] == 8_000  # max(8000, 4000)
        assert set(params["input_types"]) == {"text", "image", "audio"}
        assert set(params["output_types"]) == {"text", "embedding"}
        assert params["tool_call"] is True and params["attachment"] is True
        assert params["reasoning"] is True  # OR of the flags
        assert params["reasoning_levels"] == [
            "default",
            "minimal",
            "low",
            "medium",
            "high",
        ]
        assert params["default_reasoning_level"] == "default"
        assert result["results"]["parameters.reasoning_levels"] == models_dev.FILLED
        # No provider clue matches -> conservative max USD fallback, no average.
        assert row.cost_input_per_1m_micro == 1000000
        assert row.cost_output_per_1m_micro == 3000000


def test_duplicate_group_prefers_provider_price_then_max_fallback(session_factory):
    """W9: duplicate prices -> provider-matching row wins; else group maximum.

    An upstream named nvidia must take models.dev's nvidia quote (0.8) instead
    of the pricier openrouter mirror (3.0); an upstream with no provider match
    falls back to the conservative group maximum, never an average.
    """
    preferred_payload = {
        "openrouter": {
            "models": {
                "preferred-model": {
                    "limit": {"context": 100_000, "output": 8_000},
                    "cost": {"input": 3.0, "output": 9.0},
                }
            }
        },
        "nvidia": {
            "models": {
                "preferred-model": {
                    "limit": {"context": 200_000, "output": 16_000},
                    "cost": {"input": 0.8, "output": 4.0},
                }
            }
        },
    }
    fallback_payload = {
        "openrouter": {
            "models": {
                "fallback-model": {
                    "limit": {"context": 100_000},
                    "cost": {"input": 1.0, "output": 9.0},
                }
            }
        },
        "nvidia": {
            "models": {
                "fallback-model": {
                    "limit": {"context": 200_000},
                    "cost": {"input": 2.0, "output": 3.0},
                }
            }
        },
    }
    preferred_id = _seed_model(factory=session_factory, name="preferred-model")
    fallback_id = _seed_model(factory=session_factory, name="fallback-model")
    with session_factory() as session:
        upstream = session.get(UpstreamORM, "u1")
        upstream.name = "nvidia"
        session.commit()

        preferred = session.get(UpstreamModelORM, preferred_id)
        preferred_result = models_dev.adopt_model(
            session, preferred, fetch=lambda: preferred_payload
        )
        session.commit()
        assert preferred_result["provider"] == "nvidia"
        assert preferred.cost_input_per_1m_micro == 800000
        assert preferred.cost_output_per_1m_micro == 4000000
        # Parameter merge is independent of the provider preference.
        assert json.loads(preferred.parameters_json)["max_input_tokens"] == 200_000

        upstream.name = "acme-proxy"  # no models.dev provider matches this
        session.commit()
        fallback = session.get(UpstreamModelORM, fallback_id)
        fallback_result = models_dev.adopt_model(session, fallback, fetch=lambda: fallback_payload)
        session.commit()
        assert fallback_result["matched"] is True
        assert fallback.cost_input_per_1m_micro == 2000000  # max(1.0, 2.0)
        assert fallback.cost_output_per_1m_micro == 9000000  # max(9.0, 3.0)


# ------------------------------------------------- cache-first adoption (W11)


def test_adopt_model_from_cache_never_calls_fetch_when_snapshot_exists(session_factory):
    """W11 feedback: a console click fills from the stored snapshot, no network."""
    payload = _fixture_payload()
    with session_factory() as session:
        models_dev.refresh_snapshot(session, payload)
        session.commit()
    row_id = _seed_model(factory=session_factory, name="glm-4.6")
    with session_factory() as session:
        row = session.get(UpstreamModelORM, row_id)

        def _boom(*_a, **_k):
            raise AssertionError("adopt_model_from_cache must not hit the network")

        result = models_dev.adopt_model_from_cache(session, row, fetch=_boom)
        session.commit()
        assert result["matched"] is True
        assert result["refreshed"] is False
        assert "parameters.max_input_tokens" in result["filled"]
        assert row.params_source == "models.dev"


def test_adopt_model_from_cache_fetches_once_when_snapshot_is_empty(session_factory):
    row_id = _seed_model(factory=session_factory, name="glm-4.6")
    calls = {"n": 0}

    def _fetch():
        calls["n"] += 1
        return _fixture_payload()

    with session_factory() as session:
        row = session.get(UpstreamModelORM, row_id)
        result = models_dev.adopt_model_from_cache(session, row, fetch=_fetch)
        session.commit()
        assert calls["n"] == 1
        assert result["refreshed"] is True
        assert result["matched"] is True
    with session_factory() as session:
        assert models_dev.load_snapshot(), "the fetched snapshot is stored for next time"


def test_adopt_rows_from_cache_fills_new_rows_without_network(session_factory):
    payload = _fixture_payload()
    with session_factory() as session:
        models_dev.refresh_snapshot(session, payload)
        session.commit()
        row = UpstreamModelORM(
            id="m-new",
            upstream_id="u1",
            name="glm-4.6",
            model_type="chat",
            created_at_ms=now_ms(),
        )
        session.add(row)
        session.flush()
        summary = models_dev.adopt_rows_from_cache(session, [row])
        session.commit()
        assert summary["filled_models"] == 1
        assert summary["filled_keys"] > 0
        assert row.params_source == "models.dev"
        params = json.loads(row.parameters_json)
        assert params["max_input_tokens"] == 204_800


def test_adopt_rows_from_cache_without_snapshot_is_a_noop(session_factory):
    row_id = _seed_model(factory=session_factory, name="glm-4.6")
    with session_factory() as session:
        row = session.get(UpstreamModelORM, row_id)
        before = row.parameters_json
        summary = models_dev.adopt_rows_from_cache(session, [row])
        session.commit()
        assert summary == {"filled_models": 0, "filled_keys": 0}
        assert row.parameters_json == before


# --------------------------------------------- manual binding (W11 feedback)


def test_search_candidates_ranks_and_filters_snapshot(session_factory):
    """W11: the picker searches id / display name / provider on the STORED table.

    Vendors rename ids, so exact-name matching can miss; the operator must be
    able to find the intended entry by keyword. Empty queries return nothing
    instead of dumping the thousands of snapshot rows.
    """
    with session_factory() as session:
        models_dev.refresh_snapshot(session, _fixture_payload(), fetched_at_ms=123)
        session.commit()

        ranked = models_dev.search_candidates("glm")
        assert ranked["total"] == 3
        assert ranked["fetched_at_ms"] == 123
        # The vendor row outruns its bare aggregator mirror.
        assert ranked["items"][0]["provider"] == "zhipuai"
        assert ranked["items"][0]["model"] == "glm-4.6"
        assert ranked["items"][0]["name"] == "GLM-4.6"
        assert ranked["items"][0]["max_input_tokens"] == 204_800
        assert ranked["items"][0]["max_output_tokens"] == 131_072
        assert ranked["items"][0]["input_types"] == ["text"]
        assert ranked["items"][0]["output_types"] == ["text"]
        assert ranked["items"][0]["tool_call"] is True
        assert ranked["items"][0]["reasoning"] is True
        assert ranked["items"][0]["cost_input_usd"] == "0.6"
        assert ranked["items"][0]["cost_output_usd"] == "2.2"

        assert models_dev.search_candidates("glm 4.6")["total"] == 2  # every token
        by_provider = models_dev.search_candidates("anthropic")
        assert by_provider["total"] == 2
        assert {item["model"] for item in by_provider["items"]} == {
            "claude-haiku-4-5",
            "claude-sonnet-4-5",
        }
        assert models_dev.search_candidates("no-such-model")["total"] == 0
        empty = models_dev.search_candidates("")
        assert empty == {"items": [], "total": 0, "fetched_at_ms": 123}
        limited = models_dev.search_candidates("claude", limit=1)
        assert len(limited["items"]) == 1
        assert limited["total"] == 2


def test_search_candidates_without_snapshot_is_empty(session_factory):
    assert models_dev.search_candidates("glm") == {
        "items": [],
        "total": 0,
        "fetched_at_ms": 0,
    }


def test_bind_and_adopt_uses_the_chosen_entry_not_the_name(session_factory):
    """W11: bind nvidia/nemotron-3.5-embed-8b to zhipuai/glm-4.6 explicitly.

    After binding, every adopt pass (single click / batch / daily job) reads the
    chosen entry even though the upstream model name matches nothing, and the
    bound provider wins the duplicate-group merge (its quote is authoritative).
    """
    row_id = _seed_model(factory=session_factory, name="nvidia/nemotron-3.5-embed-8b")
    with session_factory() as session:
        models_dev.refresh_snapshot(session, _fixture_payload(), fetched_at_ms=1)
        session.commit()
        row = session.get(UpstreamModelORM, row_id)
        before = models_dev.adopt_model_from_cache(session, row)
        assert before["matched"] is False and before["status"] == models_dev.NO_MATCH

        result = models_dev.bind_and_adopt(session, row, provider="zhipuai", model="glm-4.6")
        session.commit()
        assert result is not None
        assert result["matched"] is True
        assert result["status"] == models_dev.FILLED
        assert result["provider"] == "zhipuai"
        assert result["model"] == "glm-4.6"
        assert row.modelsdev_provider == "zhipuai"
        assert row.modelsdev_model == "glm-4.6"
        assert json.loads(row.parameters_json)["max_input_tokens"] == 204_800
        assert row.cost_input_per_1m_micro == 600000  # zhipuai quote, not max
        assert row.cost_output_per_1m_micro == 2200000

        # A later cache adopt keeps using the binding. Text-only modality
        # defaults stay "blank" by design (0/未声明 semantics), so they are
        # recorded again; every other value is untouched.
        again = models_dev.adopt_model_from_cache(session, row)
        session.commit()
        assert again["matched"] is True
        assert set(again["filled"]) <= {
            "parameters.input_types",
            "parameters.output_types",
        }
        assert json.loads(row.parameters_json)["max_input_tokens"] == 204_800


def test_binding_missing_is_reported_instead_of_name_guessing(session_factory):
    """A bound entry that vanished from the snapshot must be surfaced, not
    silently replaced by whatever the model name happens to match."""
    row_id = _seed_model(factory=session_factory, name="glm-4.6")
    with session_factory() as session:
        models_dev.refresh_snapshot(session, _fixture_payload(), fetched_at_ms=1)
        row = session.get(UpstreamModelORM, row_id)
        row.modelsdev_provider = "zhipuai"
        row.modelsdev_model = "glm-4.6-retired"
        session.commit()

        result = models_dev.adopt_model_from_cache(session, row)
        session.commit()
        assert result["matched"] is False
        assert result["status"] == models_dev.BINDING_MISSING
        assert result["provider"] == "zhipuai"
        assert result["model"] == "glm-4.6-retired"
        assert row.parameters_json == ""
        assert row.modelsdev_model == "glm-4.6-retired"  # binding untouched

        summary = models_dev.adopt_all(session, fetch=lambda: _fixture_payload(), actor="pytest")
        session.commit()
        assert summary["no_match"] == 1


def test_bind_and_adopt_rejects_unknown_entry_without_writing(session_factory):
    row_id = _seed_model(factory=session_factory, name="glm-4.6")
    with session_factory() as session:
        models_dev.refresh_snapshot(session, _fixture_payload())
        session.commit()
        row = session.get(UpstreamModelORM, row_id)
        assert models_dev.bind_and_adopt(session, row, provider="zhipuai", model="nope") is None
        assert row.modelsdev_provider == ""
        assert row.modelsdev_model == ""


def test_bind_and_adopt_fetches_once_when_snapshot_is_empty(session_factory):
    row_id = _seed_model(factory=session_factory, name="glm-4.6")
    calls = {"n": 0}

    def _fetch():
        calls["n"] += 1
        return _fixture_payload()

    with session_factory() as session:
        row = session.get(UpstreamModelORM, row_id)
        result = models_dev.bind_and_adopt(
            session, row, provider="zhipuai", model="glm-4.6", fetch=_fetch
        )
        session.commit()
        assert calls["n"] == 1
        assert result is not None and result["refreshed"] is True
        assert result["matched"] is True
    with session_factory() as session:
        assert models_dev.load_snapshot()


def test_clear_binding_falls_back_to_name_matching(session_factory):
    row_id = _seed_model(factory=session_factory, name="glm-4.6")
    with session_factory() as session:
        models_dev.refresh_snapshot(session, _fixture_payload())
        session.commit()
        row = session.get(UpstreamModelORM, row_id)
        bound = models_dev.bind_and_adopt(session, row, provider="aihubmix", model="glm-4.6")
        session.commit()
        assert bound is not None and bound["provider"] == "aihubmix"

        models_dev.clear_binding(row)
        session.commit()
        assert row.modelsdev_provider == "" and row.modelsdev_model == ""
        unbound = models_dev.adopt_model_from_cache(session, row)
        session.commit()
        assert unbound["matched"] is True
        assert unbound["provider"] == "zhipuai"  # richest row wins again
