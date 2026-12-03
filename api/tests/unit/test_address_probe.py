"""W10 ticket 65: read-only connectivity probe for the three addresses.

Seam: AgentgatewayAdapter.probe_address with an httpx.MockTransport, so every
response/transport behaviour is scripted without a real network. The system
half (settings validation + neutral purpose mapping) is covered here too; the
route-level contract is covered by tests/integration/test_address_test_api.py.
"""

from __future__ import annotations

import httpx
import pytest

from l01_core.errors import AppError
from l03_adapters import spi
from l03_adapters.agentgateway.adapter import AgentgatewayAdapter
from l03_adapters.spi import AddressProbeResult
from l05_service.address_probe import probe_address


def _adapter(tmp_path) -> AgentgatewayAdapter:
    return AgentgatewayAdapter(str(tmp_path), ag_binary="")


def _transport(
    status: int = 200,
    *,
    content: bytes = b'{"data": []}',
    content_type: str = "application/json",
    seen: list[str] | None = None,
) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append(str(request.url))
        return httpx.Response(
            status,
            content=content,
            headers={"content-type": content_type},
        )

    return httpx.MockTransport(handler)


class _RecordingAdapter:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []

    def probe_address(self, purpose: str, base_url: str) -> AddressProbeResult:
        self.calls.append((purpose, base_url))
        return AddressProbeResult(
            probe_url=base_url + "/recorded",
            http_status=200,
            content_type="application/json",
            is_json=True,
            ok=True,
            message="recorded",
            elapsed_ms=1,
        )


def test_json_200_is_a_healthy_connection(tmp_path):
    seen: list[str] = []
    result = _adapter(tmp_path).probe_address(
        "models.list",
        "http://gateway.lan:3600/prefix/",
        transport=_transport(200, seen=seen),
    )

    assert seen == ["http://gateway.lan:3600/prefix/v1/models"]
    assert result.probe_url == seen[0]
    assert result.http_status == 200
    assert result.content_type == "application/json"
    assert result.is_json is True
    assert result.ok is True
    assert "连接正常" in result.message
    assert "HTTP 200" in result.message
    assert result.elapsed_ms >= 0


def test_json_404_is_still_a_healthy_connection(tmp_path):
    """A gateway that answers 404 with JSON is reachable; only transport/HTML fails."""
    result = _adapter(tmp_path).probe_address(
        "models.list",
        "http://gateway.lan:3600",
        transport=_transport(404, content=b'{"error": {"message": "not found"}}'),
    )

    assert result.http_status == 404
    assert result.is_json is True
    assert result.ok is True
    assert "连接正常" in result.message
    assert "HTTP 404" in result.message


def test_html_200_is_not_a_healthy_connection(tmp_path):
    result = _adapter(tmp_path).probe_address(
        "models.list",
        "http://gateway.lan:3600",
        transport=_transport(
            200,
            content=b"<html><body>portal</body></html>",
            content_type="text/html; charset=utf-8",
        ),
    )

    assert result.http_status == 200
    assert result.content_type == "text/html; charset=utf-8"
    assert result.is_json is False
    assert result.ok is False
    assert "不是 JSON" in result.message


def test_timeout_is_reported_without_raising(tmp_path):
    def handler(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("timed out")

    result = _adapter(tmp_path).probe_address(
        "admin.runtime",
        "http://gateway:15000",
        transport=httpx.MockTransport(handler),
    )

    assert result.ok is False
    assert result.http_status is None
    assert result.is_json is False
    assert "超时" in result.message
    assert result.elapsed_ms >= 0


def test_connection_failure_is_reported_without_raising(tmp_path):
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        raise httpx.ConnectError("connection refused")

    result = _adapter(tmp_path).probe_address(
        "models.list",
        "http://gateway.lan:3600",
        transport=httpx.MockTransport(handler),
    )

    assert seen == ["http://gateway.lan:3600/v1/models"]  # one attempt, no retry
    assert result.ok is False
    assert result.http_status is None
    assert "连接失败" in result.message
    assert "connection refused" in result.message


def test_management_address_uses_the_runtime_path(tmp_path):
    seen: list[str] = []
    result = _adapter(tmp_path).probe_address(
        "admin.runtime",
        "http://gateway:15000/gateway/",
        transport=_transport(200, seen=seen),
    )

    assert seen == ["http://gateway:15000/gateway/api/runtime"]
    assert result.probe_url == seen[0]
    assert result.ok is True


def test_data_plane_address_uses_the_models_path(tmp_path):
    seen: list[str] = []
    result = _adapter(tmp_path).probe_address(
        "models.list",
        "https://gw.example.com/slipstream",
        transport=_transport(200, seen=seen),
    )

    assert seen == ["https://gw.example.com/slipstream/v1/models"]
    assert result.probe_url == seen[0]


def test_redirects_are_not_followed(tmp_path):
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(
            302,
            content=b"",
            headers={"location": "http://elsewhere.example/v1/models"},
        )

    result = _adapter(tmp_path).probe_address(
        "models.list",
        "http://gateway.lan:3600",
        transport=httpx.MockTransport(handler),
    )

    assert seen == ["http://gateway.lan:3600/v1/models"]
    assert result.http_status == 302
    assert result.ok is False


def test_unknown_purpose_is_reported_without_dialing(tmp_path):
    result = _adapter(tmp_path).probe_address("pricing.feed", "http://gateway.lan:3600")

    assert result.ok is False
    assert result.probe_url == ""
    assert "未知的探测目标" in result.message


def test_adapter_without_the_optional_port_answers_unavailable():
    class _NoProbe:
        pass

    result = spi.address_probe(_NoProbe(), "models.list", "http://gateway.lan:3600")

    assert result.ok is False
    assert "不支持" in result.message


def test_system_layer_maps_each_address_key_to_a_purpose():
    adapter = _RecordingAdapter()

    for key in ("gateway_base_url", "gateway_internal_url", "gateway_admin_url"):
        result = probe_address(adapter, key, "http://gateway.lan:3600/prefix/")
        assert result.message == "recorded"

    assert adapter.calls == [
        ("models.list", "http://gateway.lan:3600/prefix"),
        ("models.list", "http://gateway.lan:3600/prefix"),
        ("admin.runtime", "http://gateway.lan:3600/prefix"),
    ]


def test_empty_base_is_a_validation_error_not_a_probe():
    adapter = _RecordingAdapter()
    for key in ("gateway_base_url", "gateway_internal_url", "gateway_admin_url"):
        with pytest.raises(AppError, match="地址为空"):
            probe_address(adapter, key, "   ")
    assert adapter.calls == []


def test_invalid_base_uses_the_existing_address_rule():
    adapter = _RecordingAdapter()
    with pytest.raises(AppError, match="不能以 /v1 或 /api 结尾"):
        probe_address(adapter, "gateway_base_url", "http://gateway.lan:3600/v1")
    with pytest.raises(AppError, match="不能以 /v1 或 /api 结尾"):
        probe_address(adapter, "gateway_admin_url", "http://gateway:15000/api")
    assert adapter.calls == []


def test_unknown_key_is_rejected():
    with pytest.raises(AppError, match="未知的地址项"):
        probe_address(_RecordingAdapter(), "report_currency", "http://gateway.lan:3600")
