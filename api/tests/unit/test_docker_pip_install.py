"""Contract tests for the build-only Python dependency failover."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "docker-pip-install.sh"
SH = shutil.which("sh")
OFFICIAL = "https://pypi.org/simple"
DOMESTIC = "https://mirrors.cloud.tencent.com/pypi/simple"

pytestmark = pytest.mark.skipif(
    SH is None, reason="POSIX shell is required for the image installer"
)

_FAKE_PIP = """
import os
import sys
import time

with open(os.environ["FAKE_PIP_LOG"], "a", encoding="utf-8") as log:
    log.write(" ".join(sys.argv[1:]) + "\\n")
index = sys.argv[sys.argv.index("--index-url") + 1]
if index == os.environ["FAKE_PRIMARY_URL"]:
    mode = os.environ["FAKE_PRIMARY_MODE"]
elif index == os.environ["FAKE_FALLBACK_URL"]:
    mode = os.environ["FAKE_FALLBACK_MODE"]
else:
    print("unexpected index: " + index, file=sys.stderr)
    raise SystemExit(99)
if mode == "ok":
    raise SystemExit(0)
if mode == "fail":
    print("simulated source failure", file=sys.stderr)
    raise SystemExit(int(os.environ.get("FAKE_FAIL_CODE", "7")))
if mode == "timeout":
    raise SystemExit(124)
if mode == "slow":
    time.sleep(10)
    raise SystemExit(0)
print("unexpected fake mode: " + mode, file=sys.stderr)
raise SystemExit(98)
"""


@dataclass
class Outcome:
    returncode: int
    stdout: str
    stderr: str
    calls: list[str]
    elapsed: float


@pytest.fixture
def run_pip(tmp_path: Path):
    shim_root = tmp_path / "shims"
    pip_module = shim_root / "pip"
    pip_module.mkdir(parents=True)
    (pip_module / "__main__.py").write_text(_FAKE_PIP, encoding="utf-8", newline="\n")
    log = tmp_path / "calls.log"

    def run(**overrides: str) -> Outcome:
        log.write_text("", encoding="utf-8")
        env = os.environ.copy()
        for key in list(env):
            if key.startswith("PIP_"):
                del env[key]
        env.update(
            {
                "PYTHONPATH": str(shim_root),
                "PIP_PYTHON_BIN": Path(sys.executable).as_posix(),
                "FAKE_PIP_LOG": str(log),
                "FAKE_PRIMARY_URL": OFFICIAL,
                "FAKE_FALLBACK_URL": DOMESTIC,
                "FAKE_PRIMARY_MODE": "ok",
                "FAKE_FALLBACK_MODE": "ok",
            }
        )
        env.update(overrides)
        started = time.monotonic()
        result = subprocess.run(
            [SH, str(SCRIPT), "-e", "/app/api"],
            cwd=tmp_path,
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=10,
            check=False,
        )
        elapsed = time.monotonic() - started
        return Outcome(
            result.returncode,
            result.stdout,
            result.stderr,
            log.read_text(encoding="utf-8").splitlines(),
            elapsed,
        )

    return run


def test_default_primary_success_does_not_touch_fallback(run_pip) -> None:
    result = run_pip()

    assert result.returncode == 0, result.stderr
    assert len(result.calls) == 1
    args = result.calls[0]
    assert args.startswith("install ")
    assert "--no-cache-dir" in args
    assert "--timeout 15 --retries 0" in args
    assert f"--index-url {OFFICIAL}" in args
    assert args.endswith("-e /app/api")
    assert "slipstream-pip: primary source" in result.stdout
    assert "fallback source" not in result.stdout
    assert "switching to fallback" not in result.stderr


def test_primary_failure_switches_to_domestic_mirror(run_pip) -> None:
    result = run_pip(FAKE_PRIMARY_MODE="fail")

    assert result.returncode == 0, result.stderr
    assert len(result.calls) == 2
    assert f"--index-url {OFFICIAL}" in result.calls[0]
    assert f"--index-url {DOMESTIC}" in result.calls[1]
    assert "primary source failed with exit code 7" in result.stderr
    assert "switching to fallback" in result.stderr
    assert "slipstream-pip: fallback source" in result.stdout


def test_timeout_status_switches_to_domestic_mirror(run_pip) -> None:
    result = run_pip(FAKE_PRIMARY_MODE="timeout", PIP_PRIMARY_TIMEOUT_SECONDS="0.15")

    assert result.returncode == 0, result.stderr
    assert len(result.calls) == 2
    assert f"--index-url {OFFICIAL}" in result.calls[0]
    assert f"--index-url {DOMESTIC}" in result.calls[1]
    assert "primary source timed out after 0.15s" in result.stderr
    assert "switching to fallback" in result.stderr


@pytest.mark.skipif(
    sys.platform == "win32",
    reason="MSYS timeout cannot bound native Windows child; Linux covered by CI and real build",
)
def test_slow_trickle_is_bounded_and_switches_to_domestic_mirror(run_pip) -> None:
    result = run_pip(FAKE_PRIMARY_MODE="slow", PIP_PRIMARY_TIMEOUT_SECONDS="0.15")

    assert result.returncode == 0, result.stderr
    assert len(result.calls) == 2
    assert f"--index-url {OFFICIAL}" in result.calls[0]
    assert f"--index-url {DOMESTIC}" in result.calls[1]
    assert "primary source timed out after 0.15s" in result.stderr
    assert "switching to fallback" in result.stderr
    assert result.elapsed < 4


def test_failed_fallback_is_not_reported_as_success(run_pip) -> None:
    result = run_pip(FAKE_PRIMARY_MODE="fail", FAKE_FALLBACK_MODE="fail", FAKE_FAIL_CODE="23")

    assert result.returncode == 23
    assert len(result.calls) == 2
    assert "fallback source failed with exit code 23" in result.stderr


def test_explicit_private_index_is_sole_source(run_pip) -> None:
    private = "https://packages.example.invalid/simple"
    result = run_pip(
        PIP_INDEX_URL=private,
        FAKE_PRIMARY_URL=private,
        FAKE_PRIMARY_MODE="fail",
    )

    assert result.returncode == 7
    assert len(result.calls) == 1
    assert f"--index-url {private}" in result.calls[0]
    assert "no fallback configured" in result.stderr


def test_explicit_fallback_overrides_builtin_mirror(run_pip) -> None:
    alternate = "https://mirror.example.test/simple"
    result = run_pip(
        PIP_FALLBACK_INDEX_URL=alternate,
        FAKE_FALLBACK_URL=alternate,
        FAKE_PRIMARY_MODE="fail",
    )

    assert result.returncode == 0, result.stderr
    assert len(result.calls) == 2
    assert f"--index-url {OFFICIAL}" in result.calls[0]
    assert f"--index-url {alternate}" in result.calls[1]


def test_empty_explicit_fallback_disables_builtin_mirror(run_pip) -> None:
    result = run_pip(PIP_FALLBACK_INDEX_URL="", FAKE_PRIMARY_MODE="fail")

    assert result.returncode == 7
    assert len(result.calls) == 1
    assert "no fallback configured" in result.stderr


def test_dockerfile_installs_during_build_not_runtime_entrypoint() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    entrypoint = (ROOT / "entrypoint.sh").read_text(encoding="utf-8")

    assert "ARG PIP_FALLBACK_INDEX_URL=auto" in dockerfile
    assert "COPY docker-pip-install.sh /usr/local/bin/slipstream-pip-install" in dockerfile
    assert "/usr/local/bin/slipstream-pip-install -e /app/api" in dockerfile
    assert "RUN pip install" not in dockerfile
    assert dockerfile.index("slipstream-pip-install -e /app/api") < dockerfile.index(
        "USER slipstream"
    )
    assert 'ENTRYPOINT ["/usr/local/bin/slipstream-entrypoint"]' in dockerfile
    assert "pip install" not in entrypoint
    assert 'exec "$@"' in entrypoint
