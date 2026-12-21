"""Minimal OpenAI-compatible upstreams for the real-gateway contract gate.

Each lane is one independent HTTP server on 127.0.0.1 inside 3800-3999. What a
model answers with is scripted per upstream model name, so the test owns the
status code, the reported (answer) model name and the token usage. Every request
is recorded: that is what lets the gate prove the attempt chain matches the real
upstream calls one to one.

No real network, no credentials: the platform writes its own key file and the
mock never checks it.
"""

from __future__ import annotations

import json
import threading
from collections.abc import Mapping
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import urlsplit

DEFAULT_INPUT_TOKENS = 11
DEFAULT_OUTPUT_TOKENS = 7
#: Number of SSE chunks before the terminal chunk that carries usage.
STREAM_CHUNKS = 3


@dataclass(frozen=True, slots=True)
class Behaviour:
    """What one upstream model answers with (defaults: a 200 completion)."""

    status: int = 200
    reported_model: str = ""
    input_tokens: int = DEFAULT_INPUT_TOKENS
    output_tokens: int = DEFAULT_OUTPUT_TOKENS


@dataclass(frozen=True, slots=True)
class UpstreamCall:
    """One request that really reached a mock upstream.

    票 214：回显夹具补记请求体（``body``）——注入的运行时用例与票 219 的边界
    用例都要断言上游收到的请求体结构（messages 形态、标记、数组保留），只记
    路径/模型/流式/通道四项会让用例退化成只断言状态码。
    """

    lane: str
    model: str
    stream: bool
    path: str
    body: dict[str, Any] = field(default_factory=dict)


def _usage(behaviour: Behaviour) -> dict[str, int]:
    return {
        "prompt_tokens": behaviour.input_tokens,
        "completion_tokens": behaviour.output_tokens,
        "total_tokens": behaviour.input_tokens + behaviour.output_tokens,
    }


class _QuietServer(ThreadingHTTPServer):
    """A mock server that never prints: a straggler handler thread must not hold
    the interpreter's stderr lock while pytest finalizes."""

    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request: object, client_address: object) -> None:
        return


class MockUpstreams:
    """Two (or more) mock lanes; each lane is its own port on loopback."""

    def __init__(
        self,
        lanes: Mapping[str, int],
        behaviours: Mapping[str, Behaviour],
    ) -> None:
        self._behaviours = dict(behaviours)
        self._calls: list[UpstreamCall] = []
        self._lock = threading.Lock()
        self._servers: list[ThreadingHTTPServer] = []
        self._threads: list[threading.Thread] = []
        for lane, port in lanes.items():
            server = _QuietServer(("127.0.0.1", port), self._handler(lane))
            self._servers.append(server)
            thread = threading.Thread(
                target=server.serve_forever,
                kwargs={"poll_interval": 0.01},
                name="mock-upstream-" + lane,
                daemon=True,
            )
            self._threads.append(thread)
            thread.start()

    @property
    def calls(self) -> tuple[UpstreamCall, ...]:
        with self._lock:
            return tuple(self._calls)

    def calls_for(self, lane: str) -> tuple[UpstreamCall, ...]:
        return tuple(call for call in self.calls if call.lane == lane)

    def close(self) -> None:
        for server in self._servers:
            server.shutdown()
            server.server_close()
        for thread in self._threads:
            thread.join(timeout=5.0)
        self._servers.clear()
        self._threads.clear()

    def _record(self, call: UpstreamCall) -> None:
        with self._lock:
            self._calls.append(call)

    def _handler(self, lane: str) -> type[BaseHTTPRequestHandler]:
        owner = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def do_POST(self) -> None:  # noqa: N802
                try:
                    self._handle_post()
                except OSError:
                    self.close_connection = True

            def _handle_post(self) -> None:
                parsed = urlsplit(self.path)
                body = self._read_json()
                model = str(body.get("model") or "")
                stream = bool(body.get("stream"))
                # 票 214：先记录再分发，非 chat 路径（如 /v1/responses）也有回显证据。
                owner._record(
                    UpstreamCall(lane=lane, model=model, stream=stream, path=parsed.path, body=body)
                )
                if not parsed.path.rstrip("/").endswith("/chat/completions"):
                    self._json(404, {"error": {"message": "unknown path " + parsed.path}})
                    return
                behaviour = owner._behaviours.get(model)
                if behaviour is None:
                    self._json(404, {"error": {"message": "unknown model " + model}})
                    return
                if behaviour.status != 200:
                    self._json(
                        behaviour.status,
                        {
                            "error": {
                                "message": "mock upstream " + str(behaviour.status),
                                "type": "mock_error",
                                "code": behaviour.status,
                            }
                        },
                    )
                    return
                reported = behaviour.reported_model or model
                if stream:
                    self._stream(reported, behaviour)
                else:
                    self._json(200, self._completion(reported, behaviour))

            def _read_json(self) -> dict[str, Any]:
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b"{}"
                try:
                    parsed = json.loads(raw)
                except ValueError:
                    return {}
                return parsed if isinstance(parsed, dict) else {}

            def _json(self, status: int, payload: dict[str, Any]) -> None:
                body = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _completion(self, reported: str, behaviour: Behaviour) -> dict[str, Any]:
                return {
                    "id": "chatcmpl-mock",
                    "object": "chat.completion",
                    "model": reported,
                    "choices": [
                        {
                            "index": 0,
                            "message": {"role": "assistant", "content": "pong"},
                            "finish_reason": "stop",
                        }
                    ],
                    "usage": _usage(behaviour),
                }

            def _stream(self, reported: str, behaviour: Behaviour) -> None:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Connection", "close")
                self.end_headers()
                self.close_connection = True
                try:
                    for index in range(STREAM_CHUNKS):
                        chunk = {
                            "id": "chatcmpl-mock",
                            "object": "chat.completion.chunk",
                            "model": reported,
                            "choices": [
                                {
                                    "index": 0,
                                    "delta": {"content": "c" + str(index)},
                                    "finish_reason": None,
                                }
                            ],
                        }
                        self.wfile.write(("data: " + json.dumps(chunk) + "\n\n").encode())
                        self.wfile.flush()
                    final = {
                        "id": "chatcmpl-mock",
                        "object": "chat.completion.chunk",
                        "model": reported,
                        "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                        "usage": _usage(behaviour),
                    }
                    self.wfile.write(("data: " + json.dumps(final) + "\n\n").encode())
                    self.wfile.write(b"data: [DONE]\n\n")
                    self.wfile.flush()
                except OSError:
                    return

        return Handler
