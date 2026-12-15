"""票 184 guards: one entry per concern.

Ticket 107 left three duplicates behind and this ticket collapsed each of them:
the upstream lookup existed verbatim in both the route layer and the service
layer, two routes wrote `AuditLogORM` rows inline instead of going through
`l05_service.audit.write_audit`, and the daily job module shared its file name
with the notice store it feeds. Each assertion names one finding so a regression
reports itself instead of hiding inside a generic layer guard.
"""

from __future__ import annotations

import ast
from pathlib import Path

SRC = Path(__file__).resolve().parents[2] / "src"
API = SRC / "l06_api"

UPSTREAM_NOT_FOUND = "上游渠道不存在"


def _trees() -> list[tuple[Path, ast.Module]]:
    return [
        (path, ast.parse(path.read_text(encoding="utf-8"))) for path in sorted(API.glob("*.py"))
    ]


def test_upstream_lookup_has_one_definition():
    """The route layer must call the service helper, not carry its own copy."""
    offenders = [
        path.name
        for path, tree in _trees()
        for node in ast.walk(tree)
        if isinstance(node, ast.Constant)
        and isinstance(node.value, str)
        and UPSTREAM_NOT_FOUND in node.value
    ]
    assert offenders == []


def test_audit_rows_have_one_writer():
    """Only `l05_service.audit.write_audit` may construct an audit row."""
    offenders = [
        f"{path.name}:{node.lineno}"
        for path, tree in _trees()
        for node in ast.walk(tree)
        if isinstance(node, ast.Call)
        and (isinstance(node.func, ast.Name) and node.func.id == "AuditLogORM")
    ]
    assert offenders == []


def test_daily_status_job_module_name_is_disambiguated():
    """The job module no longer shadows the notice store, and says where it lives."""
    jobs = SRC / "l07_jobs"
    assert not (jobs / "status_notice.py").exists()
    job_module = jobs / "status_check.py"
    assert job_module.exists()
    assert "l05_service.status_notice" in job_module.read_text(encoding="utf-8")


def test_unknown_upstream_still_reports_the_shared_message(client):
    """External behaviour is unchanged: 404 with the same message as before."""
    response = client.get("/api/v1/upstreams/up_missing")
    assert response.status_code == 404
    assert UPSTREAM_NOT_FOUND in response.json()["message"]
