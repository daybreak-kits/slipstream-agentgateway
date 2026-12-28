"""W4-H: models.dev snapshot parse / match / adopt semantics (offline fixture).

The fixture (tests/fixtures/models_dev_api.json) is a trimmed slice of the real
models.dev api.json: two vendor providers (anthropic, zhipuai) plus one
aggregator mirror (aihubmix) of the same exact model id, so the merge order and
fill-blank rules are exercised against real payload shapes without network.
"""

from __future__ import annotations

import json
from decimal import Decimal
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


def test_match_normalized_exact_group_aggregates_mirrors(session_factory):
    with session_factory() as session:
        models_dev.refresh_snapshot(session, _fixture_payload(), fetched_at_ms=1)
        session.commit()

        matched, rows = models_dev.match_snapshots(session, "glm-4.6")
        assert matched
        assert {row.provider for row in rows} == {"zhipuai", "aihubmix"}
        # Exact dupes merge richest-first: the vendor row outruns the mirror.
        assert rows[0].provider == "zhipuai"

        # Case is normalized: every mirror of the same model joins the group.
        matched, rows = models_dev.match_snapshots(session, "GLM-4.6")
        assert matched
        assert {row.provider for row in rows} == {"zhipuai", "aihubmix"}

        matched, rows = models_dev.match_snapshots(session, "Claude-Sonnet-4-5")
        assert matched and [row.provider for row in rows] == ["anthropic"]

        # No delimiter boundary -> not a same-family suffix variant.
        matched, _rows = models_dev.match_snapshots(session, "glm-4.6v")
        assert not matched


def test_match_normalizes_trim_tilde_case_and_vendor_namespace(session_factory):
    payload = {
        "deepseek": {"models": {"deepseek/deepseek-flash": {"cost": {"input": 0.15}}}},
        "mirror": {"models": {"~DeepSeek/DeepSeek-Flash": {"cost": {"input": 0.2}}}},
        "bare": {"models": {"  DEEPSEEK-FLASH  ": {"cost": {"input": 0.25}}}},
        "other": {"models": {"deepseek/deepseek-flash-lite": {"cost": {"input": 9.0}}}},
    }
    with session_factory() as session:
        models_dev.refresh_snapshot(session, payload, fetched_at_ms=1)
        session.commit()

        matched, rows = models_dev.match_snapshots(session, "  ~cbai/DeepSeek-Flash ")
        assert matched
        assert {row.provider for row in rows} == {"deepseek", "mirror", "bare"}
        assert "other" not in {row.provider for row in rows}


def test_match_exact_group_does_not_expand_to_flash_variants(session_factory):
    payload = {
        "zhipuai": {"models": {"glm-5.3": {"cost": {"input": 0.2}}}},
        "mirror": {"models": {"GLM-5.3": {"cost": {"input": 0.4}}}},
        "flash-provider": {"models": {"glm-5.3-flash": {"cost": {"input": 9.0}}}},
    }
    with session_factory() as session:
        models_dev.refresh_snapshot(session, payload, fetched_at_ms=1)
        session.commit()

        matched, rows = models_dev.match_snapshots(session, "glm-5.3")
        assert matched
        assert {row.provider for row in rows} == {"zhipuai", "mirror"}
        assert all(row.model.casefold() == "glm-5.3" for row in rows)

        matched, rows = models_dev.match_snapshots(session, "GLM-5.3-Flash")
        assert matched and [row.provider for row in rows] == ["flash-provider"]


def test_match_forward_prefix_family_requires_delimiter_boundary(session_factory):
    models = {
        "dash": "sensenova-6.8-flash-lite",
        "colon": "sensenova-6.8-flash:free",
        "underscore": "sensenova-6.8-flash_preview",
        "dot": "sensenova-6.8-flash.v2",
        "at": "sensenova-6.8-flash@2026",
        "space": "sensenova-6.8-flash preview",
        "no-boundary-extra": "sensenova-6.8-flashextra",
        "no-boundary-digit": "sensenova-6.8-flash2",
    }
    payload = {
        provider: {"models": {model: {"cost": {"input": 0.2}}}}
        for provider, model in models.items()
    }
    with session_factory() as session:
        models_dev.refresh_snapshot(session, payload, fetched_at_ms=1)
        session.commit()

        matched, rows = models_dev.match_snapshots(session, "sensenova-6.8-flash")
        assert matched
        assert {row.provider for row in rows} == {
            "dash",
            "colon",
            "underscore",
            "dot",
            "at",
            "space",
        }


def test_match_forward_family_takes_precedence_over_shorter_ancestor(session_factory):
    payload = {
        "ancestor": {"models": {"deepseek-flash": {"cost": {"input": 0.1}}}},
        "forward": {"models": {"deepseek-flash-internal-preview": {"cost": {"input": 0.2}}}},
        "forward-mirror": {"models": {"~deepseek/deepseek-flash-internal:free": {}}},
    }
    with session_factory() as session:
        models_dev.refresh_snapshot(session, payload, fetched_at_ms=1)
        session.commit()

        matched, rows = models_dev.match_snapshots(session, "deepseek-flash-internal")
        assert matched
        assert {row.provider for row in rows} == {"forward", "forward-mirror"}


def test_match_reverse_fallback_uses_longest_shorter_base_only(session_factory):
    payload = {
        "old": {"models": {"muse-ember": {"cost": {"input": 0.1}}}},
        "old-mirror": {"models": {"meta/muse-ember": {"cost": {"input": 0.1}}}},
        "current": {"models": {"muse-ember-1.1": {"cost": {"input": 0.5}}}},
        "current-mirror": {"models": {"meta/Muse-Ember-1.1": {"cost": {"input": 0.7}}}},
        "other-generation": {"models": {"muse-ember-1.0": {"cost": {"input": 0.3}}}},
        "flash-a": {"models": {"deepseek-flash": {"cost": {"input": 0.15}}}},
        "flash-b": {"models": {"~deepseek/deepseek-flash": {"cost": {"input": 0.6}}}},
        "flash-ancestor": {"models": {"deepseek": {"cost": {"input": 0.01}}}},
        "flash-variant": {"models": {"deepseek-flash-lite": {"cost": {"input": 9.0}}}},
    }
    with session_factory() as session:
        models_dev.refresh_snapshot(session, payload, fetched_at_ms=1)
        session.commit()

        matched, rows = models_dev.match_snapshots(session, "muse-ember-1.1:free")
        assert matched
        assert {row.provider for row in rows} == {"current", "current-mirror"}
        assert all(row.model.casefold().rsplit("/", 1)[-1] == "muse-ember-1.1" for row in rows)

        matched, rows = models_dev.match_snapshots(session, "deepseek-flash-internal")
        assert matched
        assert {row.provider for row in rows} == {"flash-a", "flash-b"}


def test_match_vendor_prefixed_name_against_bare_models_dev_id(session_factory):
    """W9: upstream names may be vendor-prefixed; compare the BASENAME.

    minimaxai/minimax-m3.1-flash must match models.dev's bare
    minimax-m3.1-flash; ALL providers publishing that model stay in the group
    for the market median (the vendor prefix never picks one provider).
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
        assert result["provider"] == "minimax"  # richest deterministic metadata row
        params = json.loads(row.parameters_json)
        assert params["max_input_tokens"] == 1_000_000  # max of the duplicate group
        assert params["max_output_tokens"] == 131_072
        # Per-bucket median of nvidia (0.25/0.9) and minimax (0.15/0.6).
        assert row.cost_input_per_1m_micro == 200000
        assert row.cost_output_per_1m_micro == 750000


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
        }
        assert result["results"]["parameters.structured_output"] == models_dev.SKIPPED_MANUAL
        params = json.loads(row.parameters_json)
        assert params["max_input_tokens"] == 204_800
        assert params["max_output_tokens"] == 131_072
        assert params["tool_call"] is True
        assert params["input_types"] == ["text"]
        # W9: USD costs are stored AS USD (no FX conversion). Unbound prices
        # are per-bucket market medians across zhipuai and its aihubmix mirror:
        # input (0.6 + 0.273974)/2, output (2.2 + 1.095896)/2,
        # cache_read (0.11 + 0.0547948)/2. cache_write has only zhipuai's
        # explicit 0, which is not a positive auto quote: stay NULL.
        assert row.cost_input_per_1m_micro == 436987
        assert row.cost_output_per_1m_micro == 1647948
        assert row.cache_read_per_1m_micro == 82397
        assert row.cache_write_per_1m_micro is None
        assert result["results"]["cache_write_per_1m_micro"] == models_dev.SKIPPED_MANUAL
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
        # The hand-typed input price is never overwritten or used to anchor a
        # provider; the blank output bucket fills from the full market median.
        assert result["results"]["cost_output_per_1m_micro"] == models_dev.FILLED
        assert row.cost_output_per_1m_micro == 1_647_948
        assert row.cost_input_per_1m_micro == 12_500_000
        assert not any(
            status == models_dev.SKIPPED_AMBIGUOUS for status in result["results"].values()
        )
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


# ------------------------------- unbound market median (models.dev)


def test_existing_prices_are_not_overwritten_or_used_to_anchor_market_median(session_factory):
    """Existing input/output stay untouched and never anchor blank cache buckets."""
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
        # Blank cache_read uses strictly positive quotes only: [0.003,
        # 0.007701, 0.012] -> median 0.007701 -> 7701; sensenova's 0 is ignored.
        assert result["results"]["cache_read_per_1m_micro"] == models_dev.FILLED
        assert row.cache_read_per_1m_micro == 7701
        # No provider quotes cache_write: stay NULL/unpriced.
        assert row.cache_write_per_1m_micro is None
        assert result["results"]["cache_write_per_1m_micro"] == models_dev.SKIPPED_MANUAL
        assert models_dev.SKIPPED_AMBIGUOUS not in result["results"].values()


def test_unbound_provider_hint_uses_market_median_not_single_provider(session_factory):
    """An upstream named after one provider still prices from the whole market."""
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
    model_id = _seed_model(factory=session_factory, name="deepseek-flash")
    with session_factory() as session:
        upstream = session.get(UpstreamORM, "u1")
        upstream.name = "dothoosh"
        session.commit()
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert result["matched"] is True
        # Metadata is deterministic (richest, then provider id), never the hint.
        assert result["provider"] == "302ai"
        assert result["model"] == "deepseek-flash"
        assert row.cost_input_per_1m_micro == 168000  # positive median(0.15,0.168,0.385001)
        assert row.cost_output_per_1m_micro == 1440000  # positive median(0.6,1.44,1.54)
        assert row.cache_read_per_1m_micro == 7701  # positive median(0.003,0.007701,0.012)
        assert row.cache_write_per_1m_micro is None
        assert result["results"]["cache_write_per_1m_micro"] == models_dev.SKIPPED_MANUAL


def test_manual_zero_is_preserved_without_filtering_other_buckets_positive_samples(
    session_factory,
):
    payload = {
        "alpha": {
            "models": {
                "zero-price": {
                    "cost": {"input": 0.1, "output": 0.2, "cache_read": 0, "cache_write": 0.3}
                }
            }
        },
        "beta": {
            "models": {
                "zero-price": {
                    "cost": {"input": 0.3, "output": 0.6, "cache_read": 0.05, "cache_write": 0.4}
                }
            }
        },
        "gamma": {
            "models": {
                "zero-price": {
                    "cost": {"input": 0.5, "output": 0.4, "cache_read": 0, "cache_write": 0.5}
                }
            }
        },
    }
    model_id = _seed_model(factory=session_factory, name="zero-price", cache_read_per_1m_micro=0)
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert result["results"]["cache_read_per_1m_micro"] == models_dev.SKIPPED_MANUAL
        assert row.cache_read_per_1m_micro == 0
        # The user's manual cache_read=0 is preserved for that bucket only and
        # never filters rows out of other buckets: all matched rows' positive
        # quotes still participate (alpha/gamma have zero cache_read quotes).
        assert row.cost_input_per_1m_micro == 300000  # median(0.1, 0.3, 0.5)
        assert row.cost_output_per_1m_micro == 400000  # median(0.2, 0.6, 0.4)
        assert result["results"]["cache_write_per_1m_micro"] == models_dev.FILLED
        assert row.cache_write_per_1m_micro == 400000  # median(0.3, 0.4, 0.5)


def test_zero_only_market_quotes_are_not_written_as_zero(session_factory):
    payload = {
        "alpha": {
            "models": {
                "all-zero": {"cost": {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0}}
            }
        },
        "beta": {
            "models": {
                "all-zero": {
                    "cost": {"input": 0.0, "output": 0.0, "cache_read": 0, "cache_write": 0}
                }
            }
        },
    }
    model_id = _seed_model(factory=session_factory, name="all-zero")
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert result["matched"] is True and result["status"] == models_dev.NOTHING_TO_FILL
        assert result["filled"] == []
        for column in (
            "cost_input_per_1m_micro",
            "cost_output_per_1m_micro",
            "cache_read_per_1m_micro",
            "cache_write_per_1m_micro",
        ):
            assert getattr(row, column) is None
            assert result["results"][column] == models_dev.SKIPPED_MANUAL


def test_positive_market_median_excludes_zero_quotes(session_factory):
    payload = {
        "alpha": {
            "models": {
                "mixed-zero": {
                    "cost": {"input": 0, "output": 0.1, "cache_read": 0, "cache_write": 0}
                }
            }
        },
        "beta": {
            "models": {
                "mixed-zero": {
                    "cost": {"input": 0.15, "output": 0.2, "cache_read": 0.05, "cache_write": 0.4}
                }
            }
        },
        "gamma": {
            "models": {
                "mixed-zero": {
                    "cost": {"input": 0.3, "output": 0, "cache_read": 0, "cache_write": 0}
                }
            }
        },
        "delta": {
            "models": {
                "mixed-zero": {
                    "cost": {"input": 0.6, "output": 0.8, "cache_read": 0.1, "cache_write": 0.8}
                }
            }
        },
    }
    model_id = _seed_model(factory=session_factory, name="mixed-zero")
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        # Zero quotes are excluded, so every median differs from including 0:
        assert row.cost_input_per_1m_micro == 300000  # median(0.15,0.3,0.6)
        assert row.cost_output_per_1m_micro == 200000  # median(0.1,0.2,0.8)
        assert row.cache_read_per_1m_micro == 75000  # median(0.05,0.1)
        assert row.cache_write_per_1m_micro == 600000  # median(0.4,0.8)
        for column in (
            "cost_input_per_1m_micro",
            "cost_output_per_1m_micro",
            "cache_read_per_1m_micro",
            "cache_write_per_1m_micro",
        ):
            assert result["results"][column] == models_dev.FILLED


def test_multiple_provider_matches_use_median_never_ambiguous(session_factory):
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
    model_id = _seed_model(factory=session_factory, name="ambiguous-model")
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert row.cost_input_per_1m_micro == 1_000_000
        assert row.cost_output_per_1m_micro == 2_000_000
        assert row.cache_read_per_1m_micro == 150000
        assert row.cache_write_per_1m_micro == 350000
        assert result["results"]["cache_read_per_1m_micro"] == models_dev.FILLED
        assert result["results"]["cache_write_per_1m_micro"] == models_dev.FILLED
        assert models_dev.SKIPPED_AMBIGUOUS not in result["results"].values()


def test_mixed_existing_prices_never_block_or_anchor_blank_buckets(session_factory):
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
        assert row.cache_read_per_1m_micro == 150000
        assert row.cache_write_per_1m_micro == 350000
        assert result["results"]["cache_read_per_1m_micro"] == models_dev.FILLED
        assert result["results"]["cache_write_per_1m_micro"] == models_dev.FILLED
        assert models_dev.SKIPPED_AMBIGUOUS not in result["results"].values()


def test_market_median_is_not_distorted_by_outliers(session_factory):
    payload = {
        "p1": {"models": {"outlier-model": {"cost": {"input": 0.1, "output": 0.01}}}},
        "p2": {"models": {"outlier-model": {"cost": {"input": 0.2, "output": 0.02}}}},
        "p3": {"models": {"outlier-model": {"cost": {"input": 0.3, "output": 0.04}}}},
        "p4": {"models": {"outlier-model": {"cost": {"input": 0.4, "output": 0.5}}}},
        "p5": {"models": {"outlier-model": {"cost": {"input": 50.0, "output": 999.0}}}},
    }
    model_id = _seed_model(factory=session_factory, name="outlier-model")
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert row.cost_input_per_1m_micro == 300000  # median 0.3, not max 50.0
        assert row.cost_output_per_1m_micro == 40000  # median 0.04, not max 999.0


def test_market_median_uses_decimal_for_odd_and_even_counts():
    odd = models_dev._market_median([Decimal("0.3"), Decimal("0.1"), Decimal("0.2")])
    even = models_dev._market_median(
        [Decimal("0.4"), Decimal("0.1"), Decimal("0.3"), Decimal("0.2")]
    )
    assert isinstance(odd, Decimal) and odd == Decimal("0.2")
    assert isinstance(even, Decimal) and even == Decimal("0.25")
    assert models_dev._market_median([]) is None


def test_market_median_rounds_half_up_into_micro_storage(session_factory):
    payload = {
        "a": {
            "models": {
                "half-up": {
                    "cost": {
                        "input": 0.000001,
                        "output": 0.000002,
                        "cache_read": 0.000002,
                        "cache_write": 0.000003,
                    }
                }
            }
        },
        "b": {
            "models": {
                "half-up": {
                    "cost": {
                        "input": 0.000002,
                        "output": 0.000003,
                        "cache_read": 0.000002,
                        "cache_write": 0.000003,
                    }
                }
            }
        },
    }
    model_id = _seed_model(factory=session_factory, name="half-up")
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert row.cost_input_per_1m_micro == 2  # 1.5 micro HALF_UP
        assert row.cost_output_per_1m_micro == 3  # 2.5 micro HALF_UP
        assert row.cache_read_per_1m_micro == 2
        assert row.cache_write_per_1m_micro == 3


def test_market_quotes_skip_bool_negative_nonfinite_and_non_numeric(session_factory):
    payload = {
        "p1": {
            "models": {
                "invalid-quote": {
                    "cost": {
                        "input": True,
                        "output": -1,
                        "cache_read": "0.1",
                        "cache_write": float("nan"),
                    }
                }
            }
        },
        "p2": {
            "models": {
                "invalid-quote": {
                    "cost": {
                        "input": 0.2,
                        "output": 0.4,
                        "cache_read": float("inf"),
                        "cache_write": 0.0,
                    }
                }
            }
        },
        "p3": {
            "models": {
                "invalid-quote": {
                    "cost": {
                        "input": 0.4,
                        "output": 0.8,
                        "cache_read": 0.06,
                        "cache_write": False,
                    }
                }
            }
        },
    }
    model_id = _seed_model(factory=session_factory, name="invalid-quote")
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert row.cost_input_per_1m_micro == 300000  # median(0.2, 0.4)
        assert row.cost_output_per_1m_micro == 600000  # median(0.4, 0.8)
        assert row.cache_read_per_1m_micro == 60000  # only 0.06 is valid
        assert row.cache_write_per_1m_micro is None  # 0.0 is not a positive quote
        assert result["results"]["cache_write_per_1m_micro"] == models_dev.SKIPPED_MANUAL


def test_missing_buckets_stay_null_independently_while_other_buckets_fill(session_factory):
    payload = {
        "alpha": {"models": {"sparse-price": {"cost": {"input": 0.2, "output": 0.8}}}},
        "beta": {
            "models": {"sparse-price": {"cost": {"input": 0.4, "output": 0.6, "cache_read": 0.06}}}
        },
    }
    model_id = _seed_model(factory=session_factory, name="sparse-price")
    with session_factory() as session:
        row = session.get(UpstreamModelORM, model_id)
        result = models_dev.adopt_model(session, row, fetch=lambda: payload)
        session.commit()
        assert row.cost_input_per_1m_micro == 300000
        assert row.cost_output_per_1m_micro == 700000
        assert row.cache_read_per_1m_micro == 60000
        assert row.cache_write_per_1m_micro is None
        assert result["results"]["cache_write_per_1m_micro"] == models_dev.SKIPPED_MANUAL


def test_binding_uses_only_bound_provider_row_and_never_borrows_missing_bucket(session_factory):
    """Explicit binding is exact: alpha's whole row wins, never the market median."""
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


def test_binding_auto_adoption_ignores_zero_quotes_and_other_provider_positives(
    session_factory,
):
    payload = {
        "alpha": {
            "models": {
                "bound-zero": {
                    "limit": {"context": 100_000},
                    "cost": {"input": 0, "output": 2.0, "cache_read": 0, "cache_write": 0},
                }
            }
        },
        "beta": {
            "models": {
                "bound-zero": {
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
    row_id = _seed_model(factory=session_factory, name="bound-zero")
    with session_factory() as session:
        row = session.get(UpstreamModelORM, row_id)
        result = models_dev.bind_and_adopt(
            session, row, provider="alpha", model="bound-zero", fetch=lambda: payload
        )
        session.commit()
        assert result is not None and result["matched"] is True
        assert result["provider"] == "alpha" and result["model"] == "bound-zero"
        assert row.modelsdev_provider == "alpha" and row.modelsdev_model == "bound-zero"
        # Bound auto adoption also ignores zero quotes and never borrows beta.
        assert row.cost_input_per_1m_micro is None
        assert row.cost_output_per_1m_micro == 2_000_000
        assert row.cache_read_per_1m_micro is None
        assert row.cache_write_per_1m_micro is None
        for column in (
            "cost_input_per_1m_micro",
            "cache_read_per_1m_micro",
            "cache_write_per_1m_micro",
        ):
            assert result["results"][column] == models_dev.SKIPPED_MANUAL
        assert result["results"]["cost_output_per_1m_micro"] == models_dev.FILLED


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
        assert row.cost_output_per_1m_micro is None
        assert row.cache_read_per_1m_micro is None
        assert row.cache_write_per_1m_micro is None
        assert result["results"] == {}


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
    assert summary["filled_keys"] == 9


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
        # Parameter merge keeps max/union/OR; prices are per-bucket medians.
        assert row.cost_input_per_1m_micro == 750000  # median(1.0, 0.5)
        assert row.cost_output_per_1m_micro == 2500000  # median(2.0, 3.0)


def test_provider_name_never_selects_one_provider_quote_for_prices(session_factory):
    """An upstream named nvidia still prices from the whole mirror group."""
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
        # Market medians of openrouter (3.0/9.0) and nvidia (0.8/4.0); the
        # provider clue does not collapse the sample to nvidia's own row.
        assert preferred.cost_input_per_1m_micro == 1900000
        assert preferred.cost_output_per_1m_micro == 6500000
        # Parameter merge is independent of the provider preference.
        assert json.loads(preferred.parameters_json)["max_input_tokens"] == 200_000

        upstream.name = "acme-proxy"  # no models.dev provider matches this
        session.commit()
        fallback = session.get(UpstreamModelORM, fallback_id)
        fallback_result = models_dev.adopt_model(session, fallback, fetch=lambda: fallback_payload)
        session.commit()
        assert fallback_result["matched"] is True
        assert fallback.cost_input_per_1m_micro == 1500000  # median(1.0, 2.0)
        assert fallback.cost_output_per_1m_micro == 6000000  # median(9.0, 3.0)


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
        assert row.cost_input_per_1m_micro == 600000  # exact zhipuai quote, not median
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
