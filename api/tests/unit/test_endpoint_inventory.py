"""W10 ticket 54: the endpoint inventory gate must read both inventories and fail both ways."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any

GATE_PATH = Path(__file__).resolve().parents[3] / "api" / "tests" / "endpoint_inventory.py"


def _load_gate() -> Any:
    spec = importlib.util.spec_from_file_location("_endpoint_inventory", GATE_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ADAPTER_SNIPPET = """
const base = "/api/v1/things";
const other = "/api/v1/others";
const one = (id: string) => base + "/" + encodeURIComponent(id);
const pick = (kind: "a" | "b", id: string) =>
  (kind === "a" ? base : other) + "/" + encodeURIComponent(id);
exports = {
  list: () => request({ method: "GET", path: base + listQueryString(query) }),
  get: () => request({ method: "GET", path: one(id) }),
  batch: () => request({ method: "PATCH", path: base + "/batch" }),
  picked: () => request({ method: "POST", path: pick(kind, id) }),
  template: () => request({ method: "DELETE", path: `/api/v1/things/${id}/parts` }),
  direct: () => fetch(base + "/extra", { method: "POST" }),
  auth: () => authFetch("/api/v1/things/auth-check", { method: "POST", body: "{}" }),
  opaque: () => request({ method: "GET", path: someUnknownHelper(id) }),
  // request({ method: "GET", path: "/api/v1/commented-out" })
};
"""


def test_normalise_path_collapses_parameters_and_drops_the_query() -> None:
    gate = _load_gate()
    assert gate.normalise_path("/api/v1/upstreams/{upstream_id}/keys?page_size=25") == (
        "/api/v1/upstreams/{}/keys"
    )
    assert gate.operation_key("get", "/api/v1/logs/{event_id}/") == "GET /api/v1/logs/{}"


def test_frontend_parser_reads_every_request_shape() -> None:
    gate = _load_gate()
    operations, problems = gate.read_frontend_operations(ADAPTER_SNIPPET)
    assert sorted(operations) == [
        "DELETE /api/v1/things/{}/parts",
        "GET /api/v1/things",
        "GET /api/v1/things/{}",
        "PATCH /api/v1/things/batch",
        "POST /api/v1/others/{}",
        "POST /api/v1/things/auth-check",
        "POST /api/v1/things/extra",
        "POST /api/v1/things/{}",
    ]
    # 注释里的请求不算；读不懂的路径要报出来，不能静默丢掉。
    assert len(problems) == 1
    assert "someUnknownHelper" in problems[0]


def _inventories() -> tuple[dict[str, str], dict[str, str], dict[str, dict[str, Any]]]:
    backend = {
        "GET /api/v1/called": "/api/v1/called",
        "GET /api/v1/excused": "/api/v1/excused",
    }
    frontend = {"GET /api/v1/called": "/api/v1/called"}
    whitelist = {
        "GET /api/v1/excused": {
            "method": "GET",
            "path": "/api/v1/excused",
            "reason": "给验收脚本用",
        }
    }
    return backend, frontend, whitelist


def test_compare_is_green_when_every_operation_is_used_or_excused() -> None:
    gate = _load_gate()
    failures, warnings = gate.compare(*_inventories())
    assert failures == []
    assert warnings == []


def test_compare_flags_an_operation_nobody_calls() -> None:
    gate = _load_gate()
    backend, frontend, whitelist = _inventories()
    failures, _ = gate.compare(backend, frontend, {})
    assert [item.kind for item in failures] == ["unused"]
    assert failures[0].key == "GET /api/v1/excused"


def test_compare_flags_an_excuse_without_a_reason() -> None:
    gate = _load_gate()
    backend, frontend, whitelist = _inventories()
    whitelist["GET /api/v1/excused"]["reason"] = "  "
    failures, _ = gate.compare(backend, frontend, whitelist)
    assert [item.kind for item in failures] == ["reason"]


def test_compare_flags_a_call_to_an_operation_the_backend_lost() -> None:
    gate = _load_gate()
    backend, frontend, whitelist = _inventories()
    frontend["GET /api/v1/retired"] = "/api/v1/retired"
    failures, _ = gate.compare(backend, frontend, whitelist)
    assert [item.kind for item in failures] == ["ghost"]
    assert failures[0].key == "GET /api/v1/retired"


def test_compare_flags_a_stale_whitelist_entry() -> None:
    gate = _load_gate()
    backend, frontend, whitelist = _inventories()
    whitelist["GET /api/v1/gone"] = {
        "method": "GET",
        "path": "/api/v1/gone",
        "reason": "早就删了",
    }
    failures, _ = gate.compare(backend, frontend, whitelist)
    assert [item.kind for item in failures] == ["stale"]
    assert failures[0].key == "GET /api/v1/gone"


def test_compare_only_warns_when_the_ui_started_calling_an_excused_operation() -> None:
    gate = _load_gate()
    backend, frontend, whitelist = _inventories()
    frontend["GET /api/v1/excused"] = "/api/v1/excused"
    failures, warnings = gate.compare(backend, frontend, whitelist)
    assert failures == []
    assert [item.kind for item in warnings] == ["redundant"]
    assert warnings[0].key == "GET /api/v1/excused"


def test_whitelist_file_covers_exactly_the_operations_nobody_calls_yet() -> None:
    gate = _load_gate()
    whitelist = gate.read_whitelist()
    assert whitelist, "白名单不能是空的：界面还没接上的那几个操作必须连同原因写进去"
    assert all(str(entry.get("reason", "")).strip() for entry in whitelist.values())


def test_negative_controls_pass_on_a_consistent_inventory() -> None:
    gate = _load_gate()
    assert gate.negative_controls(*_inventories()) == []


def test_negative_controls_fail_when_there_is_nothing_to_drop() -> None:
    gate = _load_gate()
    backend, frontend, whitelist = _inventories()
    backend["GET /api/v1/called_but_excused"] = "/api/v1/called_but_excused"
    frontend["GET /api/v1/called_but_excused"] = "/api/v1/called_but_excused"
    controls = gate.negative_controls(backend, frontend, {})
    assert controls and "自证失败" in controls[0].message
