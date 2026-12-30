"""Docker build dependency source contract: one standard pip environment variable."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_INDEX = "https://mirrors.cloud.tencent.com/pypi/simple"


def test_dockerfile_defaults_pip_to_domestic_mirror_via_standard_env() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")

    assert f"ARG PIP_INDEX_URL={DEFAULT_INDEX}" in dockerfile
    assert (
        "RUN pip install --no-cache-dir --disable-pip-version-check "
        "--timeout 15 --retries 1 -e /app/api" in dockerfile
    )
    assert "pypi.org" not in dockerfile
    assert "PIP_FALLBACK" not in dockerfile
    assert "slipstream-pip-install" not in dockerfile
    assert not (ROOT / "docker-pip-install.sh").exists()


def test_compose_and_env_example_forward_one_standard_override() -> None:
    compose = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    example = (ROOT / ".env.docker.example").read_text(encoding="utf-8")

    assert f"PIP_INDEX_URL: ${{PIP_INDEX_URL:-{DEFAULT_INDEX}}}" in compose
    assert "PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple/" in example
    assert "PIP_FALLBACK" not in compose
    assert "PIP_TIMEOUT_SECONDS" not in compose


def test_runtime_entrypoint_remains_unrelated_to_dependency_installation() -> None:
    entrypoint = (ROOT / "entrypoint.sh").read_text(encoding="utf-8")

    assert "pip install" not in entrypoint
    assert 'exec "$@"' in entrypoint
