"""W6 ticket 70: the benchmark and the nightly browser audits are actually wired.

The ticket asks for a verify switch, a nightly perf job (report only) and a
nightly browser audit job; the scripts existing is not enough, they have to be
reachable from the two entry points people and CI actually use.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def _read(relative: str) -> str:
    return (ROOT / relative).read_text(encoding="utf-8-sig")


def test_verify_scripts_expose_the_perf_switch():
    for name in ("ops/verify.sh", "ops/verify.ps1"):
        text = _read(name)
        assert "--perf" in text, name
        assert "backend-perf-baseline" in text, name
        assert "report-only" in text, name
        assert "perf_baseline.py" in text, name


def test_ci_runs_the_benchmark_on_every_main_push_and_every_night():
    ci = _read(".github/workflows/ci.yml")
    assert "perf-baseline:" in ci
    assert "perf_baseline.py" in ci
    assert "--target-factor 2.0" in ci
    assert ci.count("continue-on-error: true") >= 2
    # 推送 main 与每晚都要量；只出报告，不让 main 变红。
    assert "github.event_name == 'push'" in ci


def test_ci_runs_the_existing_browser_audits_nightly():
    ci = _read(".github/workflows/ci.yml")
    runner = _read("ops/checks/nightly_browser_audit.mjs")
    assert "browser-audit:" in ci
    assert "nightly_browser_audit.mjs" in ci
    assert "responsive_matrix.mjs" in runner
    assert "interaction_audit.mjs" in runner
    # 截图与报告必须作为 artifact 留下来。
    assert "upload-artifact" in ci
    assert "ops/checks/.logs/ci-browser" in ci
