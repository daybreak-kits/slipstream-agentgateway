"""W10 ticket 49: the authz gate must flag an operation that skips the session check."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient

GATE_PATH = Path(__file__).resolve().parents[3] / "ops" / "checks" / "authz_gate.py"


def _load_gate() -> Any:
    spec = importlib.util.spec_from_file_location("_authz_gate", GATE_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_gate_flags_operation_without_login() -> None:
    gate = _load_gate()
    app = FastAPI()

    @app.get("/api/v1/__authz_gate_unit_probe__")
    def probe() -> dict[str, bool]:
        return {"ok": True}

    with TestClient(app) as client:
        checked, failures = gate._send_unauthenticated(
            client, [("GET", "/api/v1/__authz_gate_unit_probe__")]
        )

    assert checked == 1
    assert failures == [("GET", "/api/v1/__authz_gate_unit_probe__", 200)]
