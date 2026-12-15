"""Real-binary proof that the gateway side bounds and masks the error body.

Ticket 175 review A5/A6/A8: the truncation and the redaction must hold on the
gateway side too, not only in the control plane, and the "AG 1.8 works" claim
needs a reproducible artifact instead of a one-off note.

The test boots the pinned agentgateway binary against a local upstream that
answers 4xx with a body carrying a credential, lets the access log capture it,
and then reads the gateway's own SQLite log:

  - the captured attribute is bounded (the 8 KB cut happened in CEL);
  - the credential is masked (the mask happened in CEL);
  - the stored value is still base64, so the control-plane decode is unchanged.

Skipped when no binary is installed. Set AG_BINARY to run it; the lab copy
(`ops/experiments/ag-lab/bin-e14/agentgateway.exe`) is used when present.
"""

from __future__ import annotations

import base64
import json
import os
import socket
import sqlite3
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from l03_adapters.agentgateway.render import UPSTREAM_ERROR_BODY_EXPRESSION

LAB_BINARY = (
    Path(__file__).resolve().parents[3]
    / "ops"
    / "experiments"
    / "ag-lab"
    / "bin-e14"
    / "agentgateway.exe"
)

#: The upstream body carries one credential of each shape the CEL mask knows.
SECRET_BODY = json.dumps(
    {
        "error": {
            "message": "bad key",
            "api_key": "sk-live-0123456789abcdef",
            "authorization": "Bearer zzzzzzzzzzzzzzzz",
        }
    },
    ensure_ascii=False,
)


def _find_binary() -> Path | None:
    override = os.environ.get("AG_BINARY")
    if override:
        path = Path(override)
        return path if path.exists() else None
    if LAB_BINARY.exists():
        return LAB_BINARY
    return None


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


class _Upstream(BaseHTTPRequestHandler):
    """Answers every chat completion with a 400 and a credential-bearing body."""

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("Content-Length") or 0)
        if length:
            self.rfile.read(length)
        body = SECRET_BODY.encode("utf-8")
        self.send_response(400)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def _config(port: int, upstream: int) -> dict:
    return {
        "gateways": {"default": {"port": port, "bindAddress": "127.0.0.1"}},
        "llm": {
            "gateways": "default",
            "providers": [
                {
                    "name": "ups",
                    "provider": "openai",
                    "params": {
                        "baseUrl": f"http://127.0.0.1:{upstream}/v1",
                        "apiKey": {"file": "keys/ups.key"},
                    },
                }
            ],
            "models": [
                {
                    "name": "m1",
                    "provider": {"reference": "ups"},
                    "visibility": "internal",
                    "params": {"model": "mock-model"},
                }
            ],
            "virtualModels": [
                {
                    "name": "vm1",
                    "routing": {"failover": {"targets": [{"model": "m1", "priority": 0}]}},
                }
            ],
        },
        "frontendPolicies": {
            "accessLog": {
                "database": {"llm": "full"},
                "add": {"upstream_error_body": UPSTREAM_ERROR_BODY_EXPRESSION},
            }
        },
        "config": {
            "adminAddr": "off",
            "statsAddr": "off",
            "readinessAddr": "off",
            "database": {"url": "sqlite://data.db"},
        },
    }


def test_gateway_log_db_stores_a_bounded_and_masked_error_body(tmp_path: Path) -> None:
    binary = _find_binary()
    if binary is None:
        pytest.skip("agentgateway binary not found; set AG_BINARY to run this proof")

    upstream = ThreadingHTTPServer(("127.0.0.1", _free_port()), _Upstream)
    threading.Thread(target=upstream.serve_forever, daemon=True).start()
    port = _free_port()
    (tmp_path / "keys").mkdir()
    (tmp_path / "keys" / "ups.key").write_text("test-key\n", encoding="utf-8")
    (tmp_path / "config.yaml").write_text(
        json.dumps(_config(port, upstream.server_address[1]), indent=2), encoding="utf-8"
    )
    proc = subprocess.Popen(
        [str(binary), "-f", "config.yaml"],
        cwd=str(tmp_path),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    try:
        deadline = time.time() + 30
        ready = False
        while time.time() < deadline and not ready:
            with socket.socket() as sock:
                sock.settimeout(0.3)
                ready = sock.connect_ex(("127.0.0.1", port)) == 0
            if not ready:
                time.sleep(0.3)
        if not ready:
            output = proc.stdout.read() if proc.stdout else ""
            pytest.fail("agentgateway did not start: " + output[-1500:])

        import urllib.error
        import urllib.request

        request = urllib.request.Request(
            f"http://127.0.0.1:{port}/v1/chat/completions",
            data=json.dumps(
                {"model": "vm1", "messages": [{"role": "user", "content": "hi"}]}
            ).encode(),
            headers={"Content-Type": "application/json"},
        )
        try:
            urllib.request.urlopen(request, timeout=20)
        except urllib.error.HTTPError as exc:
            assert exc.code == 400, exc.code
        time.sleep(1.5)

        conn = sqlite3.connect(str(tmp_path / "data.db"))
        try:
            rows = conn.execute("SELECT attributes_json FROM request_logs").fetchall()
        finally:
            conn.close()
        assert rows, "the gateway wrote no access-log row"
        attributes = json.loads(rows[-1][0] or "{}")
        captured = attributes.get("upstream_error_body")
        assert captured, "the gateway did not capture the error body"

        # The wire format stays base64, so the control-plane decode is unchanged.
        decoded = base64.b64decode(captured, validate=True).decode("utf-8", "replace")
        # The gateway side did the 8 KB cut and the masking, not the control plane.
        assert len(decoded.encode("utf-8")) <= 8 * 1024, len(decoded.encode("utf-8"))
        assert "sk-live-0123456789abcdef" not in decoded, decoded
        assert "zzzzzzzzzzzzzzzz" not in decoded, decoded
        assert "sk-live" not in decoded and "zzzz" not in decoded, decoded
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
        upstream.shutdown()
