"""W10 ticket 37: the OTLP receiver requires the shared bearer token.

Empty token keeps the historical minimum surface: loopback callers only. The
Starlette test client reports client.host "testclient", which is why loopback
detection accepts that sentinel too (and why these tests pass explicit client
addresses where the remote case matters).
"""

from __future__ import annotations

from fastapi.testclient import TestClient

from l03_adapters.agentgateway.telemetry import (
    TRACE_PATH,
    TelemetryConfigError,
    TelemetryReceiver,
    create_telemetry_app,
    is_loopback_host,
)

_PROTOBUF = {"content-type": "application/x-protobuf"}


def _recording_sink():
    calls: list = []

    def sink(attempts) -> None:
        calls.append(attempts)

    return sink, calls


def _post(app, *, authorization: str | None = None, client=("127.0.0.1", 50000)):
    headers = dict(_PROTOBUF)
    if authorization is not None:
        headers["authorization"] = authorization
    return TestClient(app, client=client).post(TRACE_PATH, content=b"\x00", headers=headers)


def test_wrong_token_is_rejected_with_401_and_not_processed():
    sink, calls = _recording_sink()
    app = create_telemetry_app(sink, token="shared-secret")
    response = _post(app, authorization="Bearer wrong-secret")
    assert response.status_code == 401
    assert calls == []


def test_missing_token_is_rejected_with_401():
    sink, calls = _recording_sink()
    app = create_telemetry_app(sink, token="shared-secret")
    assert _post(app).status_code == 401
    assert calls == []


def test_correct_token_reaches_the_decoder():
    sink, _calls = _recording_sink()
    app = create_telemetry_app(sink, token="shared-secret")
    # OTLP/JSON is rejected before decoding, but only after the token passed.
    response = TestClient(app, client=("127.0.0.1", 50000)).post(
        TRACE_PATH,
        json={"resourceSpans": []},
        headers={"authorization": "Bearer shared-secret"},
    )
    assert response.status_code == 415


def test_empty_token_accepts_loopback_callers_only():
    sink, _calls = _recording_sink()
    app = create_telemetry_app(sink, token="")
    loopback = _post(app)
    assert loopback.status_code != 401
    # The pytest test client itself must keep working (client.host == "testclient").
    default_client = TestClient(app).post(TRACE_PATH, content=b"\x00", headers=_PROTOBUF)
    assert default_client.status_code != 401
    remote = _post(app, client=("203.0.113.9", 50000))
    assert remote.status_code == 401


def test_loopback_detection_covers_ipv4_ipv6_and_names():
    assert is_loopback_host("127.0.0.1")
    assert is_loopback_host("127.0.0.53")
    assert is_loopback_host("::1")
    assert is_loopback_host("localhost")
    assert is_loopback_host("testclient")
    assert not is_loopback_host("0.0.0.0")
    assert not is_loopback_host("203.0.113.9")
    assert not is_loopback_host("app")


def test_receiver_refuses_non_loopback_without_token():
    sink, _calls = _recording_sink()
    receiver = TelemetryReceiver(sink, host="0.0.0.0", port=4318, token="")
    try:
        receiver.start()
    except TelemetryConfigError as exc:
        assert "令牌" in str(exc)
        assert "SLIPSTREAM_AG_TRACE_TOKEN" in str(exc)
    else:  # pragma: no cover - the refusal is the contract
        raise AssertionError("非回环绑定在没有令牌时必须拒绝启动")
