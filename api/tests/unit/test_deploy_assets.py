"""W10 ticket 37: the Docker/reverse-proxy boundary and the env examples.

The compose file is the deployment contract: the console is loopback-only, the
gateway port stays public, and the three agentgateway listeners are never
published. docker compose config is the syntax gate (run in the ticket receipt;
the api venv has no YAML library, so these assertions pin the boundary text).
"""

from __future__ import annotations

import re
from pathlib import Path
from types import SimpleNamespace

from l01_core.settings import Settings
from l05_service.gateway_addresses import resolve_admin_address

REPO_ROOT = Path(__file__).resolve().parents[3]
COMPOSE = REPO_ROOT / "docker-compose.yml"
ENV_EXAMPLE = REPO_ROOT / ".env.example"
ENV_DOCKER_EXAMPLE = REPO_ROOT / ".env.docker.example"

DEPLOYMENT_VARS = (
    "SLIPSTREAM_AG_TRACE_HOST",
    "SLIPSTREAM_AG_TRACE_BIND",
    "SLIPSTREAM_AG_TRACE_TOKEN",
    "SLIPSTREAM_AG_ADMIN_ADDR",
    "SLIPSTREAM_AG_ADMIN_URL",
    "SLIPSTREAM_AG_STATS_ADDR",
    "SLIPSTREAM_AG_READINESS_ADDR",
)


def _compose_text() -> str:
    return COMPOSE.read_text(encoding="utf-8")


def _service_block(service: str) -> str:
    text = _compose_text()
    start = text.index(f"\n  {service}:\n") + len(f"\n  {service}:\n")
    match = re.search(r"\n  \S", text[start:])
    return text[start : start + match.start()] if match else text[start:]


def _environment(service: str) -> dict[str, str]:
    env: dict[str, str] = {}
    in_environment = False
    for line in _service_block(service).splitlines():
        if line.strip() == "environment:":
            in_environment = True
            continue
        if in_environment:
            match = re.match(r"^      ([A-Z0-9_]+): (.*)$", line)
            if match:
                env[match.group(1)] = match.group(2).strip().strip('"')
            elif line.strip() and not line.startswith("      "):
                break
    return env


def _ports(service: str) -> list[str]:
    ports: list[str] = []
    in_ports = False
    for line in _service_block(service).splitlines():
        if line.strip() == "ports:":
            in_ports = True
            continue
        if in_ports:
            match = re.match(r'^      - "([^"]+)"$', line)
            if match:
                ports.append(match.group(1))
            elif line.strip() and not line.startswith("      "):
                break
    return ports


def test_console_is_published_on_loopback_only():
    assert _ports("app") == ["${SLIPSTREAM_BIND_ADDR:-127.0.0.1}:${SLIPSTREAM_PORT:-3700}:3700"]


def test_gateway_port_stays_public():
    assert _ports("gateway") == ["${AG_PORT:-3600}:3600"]


def test_agentgateway_listeners_are_never_published():
    published = [port for service in ("app", "gateway", "db") for port in _ports(service)]
    for listener in ("15000", "15020", "15021"):
        assert all(listener not in entry for entry in published), published


def test_compose_passes_the_deployment_contract_to_the_app():
    environment = _environment("app")
    assert environment["SLIPSTREAM_AG_TRACE_HOST"] == "${SLIPSTREAM_AG_TRACE_HOST:-http://app:4318}"
    assert environment["SLIPSTREAM_AG_TRACE_BIND"] == "${SLIPSTREAM_AG_TRACE_BIND:-0.0.0.0}"
    assert environment["SLIPSTREAM_AG_ADMIN_ADDR"] == "${SLIPSTREAM_AG_ADMIN_ADDR:-0.0.0.0:15000}"
    assert environment["SLIPSTREAM_AG_STATS_ADDR"] == "${SLIPSTREAM_AG_STATS_ADDR:-off}"
    assert environment["SLIPSTREAM_AG_READINESS_ADDR"] == "${SLIPSTREAM_AG_READINESS_ADDR:-off}"


def test_compose_ships_a_placeholder_token_with_a_change_me_note():
    raw = _compose_text()
    environment = _environment("app")
    assert environment["SLIPSTREAM_AG_TRACE_TOKEN"] == (
        "${SLIPSTREAM_AG_TRACE_TOKEN:-change-me-before-going-live}"
    )
    assert "change-me-before-going-live" in raw
    assert "上线前必须改成随机值" in raw


def test_env_example_documents_every_new_variable():
    text = ENV_EXAMPLE.read_text(encoding="utf-8")
    assert "SLIPSTREAM_DOCS_ENABLED" in text
    for name in DEPLOYMENT_VARS:
        assert name in text, name
    assert "上线前必须改成随机值" in text


def test_env_docker_example_documents_every_new_variable():
    text = ENV_DOCKER_EXAMPLE.read_text(encoding="utf-8")
    assert "SLIPSTREAM_DOCS_ENABLED" in text
    for name in DEPLOYMENT_VARS:
        assert name in text, name
    assert "上线前必须改成随机值" in text
    assert "127.0.0.1" in text


def test_docker_app_dials_the_gateway_service_and_gateway_still_binds_all_interfaces():
    """管理绑定 0.0.0.0:15000 是监听事实；app 在容器网络里拨 http://gateway:15000。"""
    environment = _environment("app")
    assert (
        environment["SLIPSTREAM_AG_ADMIN_URL"] == "${SLIPSTREAM_AG_ADMIN_URL:-http://gateway:15000}"
    )
    assert environment["SLIPSTREAM_AG_ADMIN_ADDR"] == "${SLIPSTREAM_AG_ADMIN_ADDR:-0.0.0.0:15000}"
    assert all("15000" not in entry for entry in _ports("gateway"))


def test_local_env_example_leaves_the_management_dial_address_empty():
    text = ENV_EXAMPLE.read_text(encoding="utf-8")
    assert "SLIPSTREAM_AG_ADMIN_URL=" in text


def _compose_default(value: str, name: str) -> str:
    """The fallback in ${NAME:-fallback}; fails loudly if compose drops it."""
    match = re.fullmatch(r"\$\{" + name + r":-([^}]+)\}", value)
    assert match is not None, value
    return match.group(1)


def test_the_docker_default_management_address_is_a_dialable_deployment_url():
    """compose 默认的 0.0.0.0:15000 只用于监听；app 实际拨 http://gateway:15000。"""
    environment = _environment("app")
    admin_url = _compose_default(environment["SLIPSTREAM_AG_ADMIN_URL"], "SLIPSTREAM_AG_ADMIN_URL")
    admin_addr = _compose_default(
        environment["SLIPSTREAM_AG_ADMIN_ADDR"], "SLIPSTREAM_AG_ADMIN_ADDR"
    )
    assert admin_addr == "0.0.0.0:15000"

    resolved = resolve_admin_address(
        SimpleNamespace(gateway_admin_url=""),
        Settings(_env_file=None, admin_url=admin_url, admin_addr=admin_addr),
    )

    assert resolved.effective == "http://gateway:15000"
    assert resolved.source == "deployment"
