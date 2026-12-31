"""W6 ticket 06: the boundary gate is strict by default and honest about exceptions.

Tickets 02/03/04/05 migrated every system-side concrete-adapter reference and
ticket 06 clears the frontend copy, so the default mode must enforce (EXIT=1 on
any finding) instead of reporting. Historical exceptions are explicit whitelists
in the script, not silent allowances: the raw_json keyword-search haystack in
routers_ops (ticket 05 Lead note) is registered, and any new raw_json reader in
the system layers fails the gate.
"""

from __future__ import annotations

import ast
import importlib.util
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPT = REPO_ROOT / "api" / "tests" / "import_lint.py"

#: Ticket-02/03/04/06 migrations: system files that must never reappear as
#: concrete-adapter importers, client-contract hardcodes or frontend copies.
CLEARED_PATHS = (
    "api/src/l06_api/routers_log_payload.py",
    "api/src/l07_jobs/log_cleanup.py",
    "api/src/l06_api/routers_upstreams.py",
    "api/src/l06_api/adapter_factory.py",
    "api/src/l06_api/routers_health.py",
    "api/src/l06_api/routers_meta.py",
    "api/src/l06_api/routers_ops.py",
    "web/src/lib/mock.ts",
)


def _load_module():
    spec = importlib.util.spec_from_file_location("import_lint_gate", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    # Dataclass machinery resolves globals through sys.modules during exec.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _run(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )


def test_clean_boundary_passes_in_default_mode() -> None:
    """Ticket 06: default mode IS the gate; the zero-leak boundary exits 0."""
    result = _run()
    assert result.returncode == 0, result.stderr or result.stdout
    assert "findings: 0" in result.stdout
    for path in CLEARED_PATHS:
        assert path not in result.stdout, path


def test_strict_flag_is_kept_as_the_documented_alias() -> None:
    """Docs and gate chains call --strict; it must keep working (same verdict)."""
    result = _run("--strict")
    assert result.returncode == 0, result.stderr or result.stdout
    assert "findings: 0" in result.stdout


def test_default_mode_fails_on_a_new_finding() -> None:
    """A fresh leak must block by default, with no extra flag needed."""
    import_lint = _load_module()
    planted = import_lint.Finding(
        "api/src/l05_service/planted_leak.py",
        7,
        "adapter-import",
        "imports concrete implementation module l03_adapters.agentgateway.usage",
    )
    original_scan = import_lint.scan
    import_lint.scan = lambda: [planted]
    try:
        assert import_lint.main([]) == 1
        assert import_lint.main(["--strict"]) == 1
    finally:
        import_lint.scan = original_scan


def test_system_layer_cannot_import_concrete_adapter_helpers(tmp_path) -> None:
    """New branch code may only use the SPI/registry or a named composition root."""
    import_lint = _load_module()
    source = tmp_path / "new_service.py"
    source.write_text(
        "from l03_adapters.yaml_dumps import to_yaml\n"
        "from l03_adapters.mcp_runtime import UnconfiguredMcpRuntime\n",
        encoding="utf-8",
    )
    findings = import_lint._import_findings(source, ast.parse(source.read_text(encoding="utf-8")))
    assert {finding.line for finding in findings} == {1, 2}
    assert all(finding.rule == "adapter-import" for finding in findings)
    assert any("yaml_dumps" in finding.detail for finding in findings)
    assert any("mcp_runtime" in finding.detail for finding in findings)


def test_only_the_admin_probe_egress_may_import_its_concrete_http_client() -> None:
    import_lint = _load_module()
    upstreams = REPO_ROOT / "api" / "src" / "l05_service" / "mcp_upstreams.py"
    original = upstreams.read_text(encoding="utf-8")
    assert import_lint._import_findings(upstreams, ast.parse(original)) == []
    added = original + "\nfrom l03_adapters.http_mcp_upstream import HttpMcpUpstreamClient\n"
    assert import_lint._import_findings(upstreams, ast.parse(added)) == []
    denied = original + "\nfrom l03_adapters.stdio_runner import StdioRunnerClient\n"
    findings = import_lint._import_findings(upstreams, ast.parse(denied))
    assert len(findings) == 1
    assert findings[0].rule == "adapter-import"


def test_admin_probe_allowlist_is_exact_file_and_module_pairs() -> None:
    """Only the admin metadata probe's HTTP client is allowlisted; system layers use SPI."""
    import_lint = _load_module()
    upstreams_path = "api/src/l05_service/mcp_upstreams.py"
    assert set(import_lint.ADAPTER_IMPORT_ALLOWLIST) == {
        (upstreams_path, "l03_adapters.http_mcp_upstream"),
    }
    upstreams = REPO_ROOT / upstreams_path
    original = upstreams.read_text(encoding="utf-8")
    assert import_lint._import_findings(upstreams, ast.parse(original)) == []
    neutral = "from l03_adapters.spi import DataPlaneAdapter\nfrom l03_adapters import registry\n"
    assert import_lint._import_findings(upstreams, ast.parse(original + "\n" + neutral)) == []
    other = REPO_ROOT / "api" / "src" / "l06_api" / "routers_mcp_upstreams.py"
    other_original = other.read_text(encoding="utf-8")
    denied = (
        (
            "from l03_adapters.http_mcp_upstream import HttpMcpUpstreamClient",
            "l03_adapters.http_mcp_upstream",
        ),
        ("import l03_adapters.mcp_runtime", "l03_adapters.mcp_runtime"),
        ("import l03_adapters.http_mcp_upstream.extra", "l03_adapters.http_mcp_upstream.extra"),
    )
    for statement, module in denied:
        leaks = import_lint._import_findings(other, ast.parse(other_original + "\n" + statement))
        assert len(leaks) == 1, statement
        assert module in leaks[0].detail
