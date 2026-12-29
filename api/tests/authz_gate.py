#!/usr/bin/env python3
"""Authorization gate: every /api/ operation without a session must answer 401.

W10 ticket 49 (甲-6). The gate builds the real FastAPI app on a throwaway SQLite
file, reads the published operation inventory (app.openapi()["paths"]), and sends
one credential-free request to every operation under /api/. The only credential-free
paths the contract allows are login, logout, health and the login notice (票 150：
登录页在拿到会话前要判断是否仍在用默认口令，只能读一个布尔). Ticket 06 adds one
internal service-credential path that bypasses the cookie gate but must still answer
401 without its own runtime credential.

The gate also proves it can fail. After the real inventory passes it registers a
new /api/ probe operation, exempts it from the session middleware the same way a
forgotten auth check would, and requires the gate to flag that operation. A green
run therefore means "the inventory was checked AND a bypassed operation is
detectable", not just "no failures were printed".

Run from the repository root:

    python api/tests/authz_gate.py

Exit codes: 0 pass, 1 gate failure (including the negative control), 2 setup.
"""

from __future__ import annotations

import os
import re
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any

# Windows 管道默认按区域编码（cp936）输出，CI 与跨平台读日志都会乱码；统一 UTF-8。
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")

REPO_ROOT = Path(__file__).resolve().parents[2]
API_SRC = REPO_ROOT / "api" / "src"
if str(API_SRC) not in sys.path:
    sys.path.insert(0, str(API_SRC))

#: Exact paths that must keep working without a session (contract 甲-1/甲-6).
WHITELIST = frozenset(
    {
        "/api/v1/auth/login",
        "/api/v1/auth/logout",
        "/api/v1/auth/login-notice",
        "/api/v1/health",
    }
)

#: Internal service-credential paths (ticket 06): bypass the cookie gate but must
#: still reject anonymous callers with 401 through their own authentication.
SERVICE_AUTH_WHITELIST = frozenset(
    {
        "/api/v1/mcp/runtime/use-authorizations",
    }
)

#: Operations that appear in the OpenAPI path item; "parameters" and friends are not.
HTTP_METHODS = frozenset({"get", "post", "put", "patch", "delete"})

#: Synthetic operation used by the negative control only.
PROBE_PATH = "/api/v1/__authz_gate_probe__"
PROBE_METHOD = "GET"

_PATH_PARAM = re.compile(r"\{[^}]+\}")


def _prepare_environment() -> str:
    """Point settings at throwaway paths before the app is imported or built."""
    run_dir = tempfile.mkdtemp(prefix="slipstream-authz-gate-")
    os.environ["SLIPSTREAM_SECRET_KEY"] = "authz-gate-secret"
    os.environ["SLIPSTREAM_AG_BINARY"] = ""
    os.environ["SLIPSTREAM_AG_CONFIG_DIR"] = run_dir
    os.environ["SLIPSTREAM_STATE_DIR"] = run_dir
    return run_dir


def _build_app() -> tuple[Any, Any, str]:
    """Build the real app on a throwaway SQLite file; never touch a live database."""
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from l04_repo.base import init_db
    from l06_api.app import create_app

    fd, db_path = tempfile.mkstemp(prefix="slipstream-authz-gate-", suffix=".sqlite")
    os.close(fd)
    engine = create_engine("sqlite:///" + db_path, future=True)
    init_db(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False, future=True)
    return create_app(session_factory=factory, init_tables=False), engine, db_path


def _operations(spec: dict[str, Any]) -> list[tuple[str, str]]:
    """(METHOD, path) for every published operation under /api/, in stable order."""
    order = {"get": 0, "post": 1, "put": 2, "patch": 3, "delete": 4}
    found: list[tuple[int, str, str]] = []
    for path, item in spec.get("paths", {}).items():
        if not path.startswith("/api/"):
            continue
        for method in item:
            lowered = method.lower()
            if lowered in HTTP_METHODS:
                found.append((order[lowered], path, method.upper()))
    found.sort()
    return [(method, path) for _, path, method in found]


def _concrete(path: str) -> str:
    """Replace every path parameter with a harmless literal so the route matches."""
    return _PATH_PARAM.sub("authz-gate-probe", path)


def _inventory_failures(spec: dict[str, Any]) -> list[str]:
    """Static checks: whitelist entries exist and middleware exemptions match it."""
    from l06_api.auth_middleware import EXEMPT_PATHS, SERVICE_AUTH_PATHS

    failures: list[str] = []
    if EXEMPT_PATHS != WHITELIST:
        failures.append(
            "登录中间件的免登录路径与契约不一致："
            + "、".join(sorted(EXEMPT_PATHS))
            + "（应为 "
            + "、".join(sorted(WHITELIST))
            + "）"
        )
    if SERVICE_AUTH_PATHS != SERVICE_AUTH_WHITELIST:
        failures.append(
            "内部服务凭据路径与契约不一致："
            + "、".join(sorted(SERVICE_AUTH_PATHS))
            + "（应为 "
            + "、".join(sorted(SERVICE_AUTH_WHITELIST))
            + "）"
        )
    paths = spec.get("paths", {})
    for path in sorted(WHITELIST | SERVICE_AUTH_WHITELIST):
        if path not in paths:
            failures.append("白名单路径没有对应的接口操作：" + path)
    if not _operations(spec):
        failures.append("接口清单里没有任何 /api/ 操作，闸没有可检查的对象")
    return failures


def _send_unauthenticated(
    client: Any, operations: list[tuple[str, str]]
) -> tuple[int, list[tuple[str, str, int]]]:
    """Send one cookie-free request per protected operation; collect non-401s."""
    checked = 0
    failures: list[tuple[str, str, int]] = []
    for method, path in operations:
        if path in WHITELIST:
            continue
        response = client.request(method, _concrete(path))
        checked += 1
        if response.status_code != 401:
            failures.append((method, path, response.status_code))
    return checked, failures


def _report(label: str, failures: list[str]) -> None:
    print("[" + label + "] 失败 " + str(len(failures)) + " 项：")
    for failure in failures:
        print("  ✗ " + failure)


def _negative_control(app: Any, client: Any, spec: dict[str, Any]) -> list[str]:
    """Inject an operation that skips the session check; the gate must flag it."""
    import l06_api.auth_middleware as auth_middleware

    def _probe() -> dict[str, bool]:
        return {"ok": True}

    app.add_api_route(PROBE_PATH, _probe, methods=[PROBE_METHOD])
    app.openapi_schema = None
    mutated = app.openapi()
    original_exempt = auth_middleware.EXEMPT_PATHS
    auth_middleware.EXEMPT_PATHS = frozenset(set(original_exempt) | {PROBE_PATH})
    try:
        _, mutant_failures = _send_unauthenticated(client, _operations(mutated))
    finally:
        auth_middleware.EXEMPT_PATHS = original_exempt
    caught = any(
        method == PROBE_METHOD and path == PROBE_PATH for method, path, _status in mutant_failures
    )
    if caught:
        return []
    return ["自证失败：故意给 " + PROBE_METHOD + " " + PROBE_PATH + " 去掉登录检查后，闸仍然通过了"]


def main() -> int:
    run_dir = _prepare_environment()
    engine = None
    db_path = ""
    client = None
    try:
        app, engine, db_path = _build_app()
        from fastapi.testclient import TestClient

        client = TestClient(app, raise_server_exceptions=True)
        spec = app.openapi()
        operations = _operations(spec)
        checked, request_failures = _send_unauthenticated(client, operations)
        inventory_failures = _inventory_failures(spec)

        if inventory_failures:
            _report("authz-gate", inventory_failures)
        if request_failures:
            _report(
                "authz-gate",
                [
                    method + " " + path + " → " + str(status) + "（应为 401）"
                    for method, path, status in request_failures
                ],
            )
        if inventory_failures or request_failures:
            return 1

        print(
            "[authz-gate] "
            + str(checked)
            + " 个受保护操作、"
            + str(len(operations) - checked)
            + " 条白名单；不带登录的请求全部 401"
        )

        control_failures = _negative_control(app, client, spec)
        if control_failures:
            _report("authz-gate", control_failures)
            return 1
        print("[authz-gate] 自证：注入一个免登录接口后，闸按预期失败（" + PROBE_PATH + "）")
        return 0
    finally:
        if client is not None:
            client.close()
        if engine is not None:
            engine.dispose()
        if db_path:
            try:
                os.unlink(db_path)
            except OSError:
                pass
        shutil.rmtree(run_dir, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
