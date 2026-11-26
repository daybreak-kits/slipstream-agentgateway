"""One error shape at the HTTP boundary (W10 ticket 51, spec 99-102).

Every failure — an AppError, a routing 404, a field-level 422, an unhandled bug
and a unique-constraint clash — answers `{code, message, details, request_id}`.
This module pins the envelope itself; the version-conflict half of 409 lives in
test_version_conflicts.py.
"""

from __future__ import annotations

from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError

from l05_service.concurrency import unique_conflict, unique_field_from_error


def test_unmatched_api_path_is_json_404_with_request_id(client):
    # The session gate runs before routing: an anonymous call is 401 (authz_gate),
    # a logged-in call reaches the router and must answer the envelope 404.
    response = client.get("/api/v1/definitely-not-a-route")
    assert response.status_code == 404, response.text
    payload = response.json()
    assert set(payload) >= {"code", "message", "details", "request_id"}
    assert payload["code"] == "NOT_FOUND"
    assert payload["details"]["path"] == "/api/v1/definitely-not-a-route"
    assert payload["request_id"]
    assert response.headers["x-request-id"] == payload["request_id"]


def test_wrong_method_on_a_known_path_keeps_the_envelope(client):
    response = client.delete("/api/v1/settings")
    assert response.status_code == 405, response.text
    payload = response.json()
    assert payload["code"] == "VALIDATION_ERROR"
    assert payload["request_id"] == response.headers["x-request-id"]


def test_unhandled_exception_still_has_all_four_fields(client):
    from l06_api.deps import get_adapter

    def _boom() -> None:
        raise RuntimeError("boom: uncaught adapter bug")

    client.app.dependency_overrides[get_adapter] = _boom
    try:
        raw = TestClient(client.app, raise_server_exceptions=False)
        raw.cookies.set("slipstream_admin_session", client.cookies.get("slipstream_admin_session"))
        body = raw.get("/api/v1/logs/evt_x/payload")
    finally:
        client.app.dependency_overrides.pop(get_adapter, None)
    assert body.status_code == 500, body.text
    assert set(body.json()) == {"code", "message", "details", "request_id"}
    assert body.json()["details"] == {}


def test_422_details_are_field_reason_lines(client):
    response = client.post("/api/v1/users", json={})
    assert response.status_code == 422, response.text
    payload = response.json()
    assert payload["code"] == "VALIDATION_ERROR"
    errors = payload["details"]["errors"]
    assert isinstance(errors, list) and errors
    assert all(isinstance(line, str) for line in errors)
    assert any(line.startswith("name：") for line in errors), errors
    assert any("缺少必填项" in line for line in errors), errors
    assert all(line.count("：") >= 1 for line in errors)


def test_422_wrong_type_and_range_are_translated(client):
    bad_type = client.get("/api/v1/api-keys?page_size=abc")
    assert bad_type.status_code == 422, bad_type.text
    lines = bad_type.json()["details"]["errors"]
    assert any(line.startswith("page_size：") and "整数" in line for line in lines), lines

    bad_values = client.post(
        "/api/v1/users",
        json={"name": "字段校验", "status": "nope", "balance_micro": -5},
    )
    assert bad_values.status_code == 422, bad_values.text
    lines = bad_values.json()["details"]["errors"]
    assert any(line.startswith("status：") and "格式不对" in line for line in lines), lines
    assert any(line.startswith("balance_micro：") and "必须大于等于 0" in line for line in lines), (
        lines
    )


def test_422_custom_reason_keeps_the_chinese_explanation(client):
    """An upstream URL is checked in the service, not by pydantic: same envelope."""
    response = client.post(
        "/api/v1/upstreams",
        json={"base_url": "not-a-url", "api_style": "openai_chat", "api_key": "sk-x"},
    )
    assert response.status_code == 422, response.text
    payload = response.json()
    assert set(payload) >= {"code", "message", "details", "request_id"}
    assert payload["code"] == "VALIDATION_ERROR"
    assert "上游地址" in payload["message"]
    assert payload["request_id"] == response.headers["x-request-id"]


def test_422_caps_the_line_list(client):
    """60 bad rows must not echo 60 lines: 50 + one 另有 N 条 (甲-4)."""
    rows = [{"id": "umdl_test", "markup": "abc"} for _ in range(60)]
    response = client.post("/api/v1/prices/import", json={"upstream_models": rows})
    assert response.status_code == 422, response.text
    lines = response.json()["details"]["errors"]
    assert len(lines) == 51, len(lines)
    assert lines[-1].startswith("另有 "), lines[-1]


def test_name_clash_is_409_with_field_and_value(client):
    payload = {
        "base_url": "https://clash.example/v1",
        "api_style": "openai_chat",
        "api_key": "sk-c",
    }
    first = client.post("/api/v1/upstreams", json={**payload, "name": "重名渠道"})
    assert first.status_code == 201, first.text
    clash = client.post("/api/v1/upstreams", json={**payload, "name": "重名渠道"})
    assert clash.status_code == 409, clash.text
    body = clash.json()
    assert body["code"] == "CONFLICT"
    details = body["details"]
    assert details["field"] == "name"
    assert details["value"] == "重名渠道"
    assert "重名" in body["message"] and "重名渠道" in body["message"]
    assert body["request_id"]


def test_unique_violation_translates_for_sqlite_and_postgres():
    sqlite_exc = IntegrityError(
        "INSERT INTO public_models ...",
        {},
        Exception("UNIQUE constraint failed: public_models.name"),
    )
    assert unique_field_from_error(sqlite_exc) == ("public_models", "name")
    error = unique_conflict(sqlite_exc)
    assert error.status_code == 409
    assert "公开模型名称" in error.message

    class _Diag:
        table_name = "api_keys"
        column_name = "name"
        message_detail = "Key (name)=(主密钥) already exists."

    class _PgError(Exception):
        diag = _Diag()

    pg_exc = IntegrityError("INSERT ...", {}, _PgError())
    assert unique_field_from_error(pg_exc) == ("api_keys", "name")
    translated = unique_conflict(pg_exc)
    assert "连接密钥名称" in translated.message
    assert translated.details["value"] == "主密钥"
