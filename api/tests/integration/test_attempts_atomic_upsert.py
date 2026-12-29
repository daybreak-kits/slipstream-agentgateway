"""同批重复导出的尝试事实按唯一键合并，不得撞主键回滚整批。"""

from __future__ import annotations

from l02_domain.models import RequestAttempt
from l04_repo.orm import RequestAttemptORM
from l05_service.attempts import record_attempts


def test_duplicate_attempt_keys_in_one_export_are_merged_not_reinserted(engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    with factory() as session:
        written = record_attempts(
            session,
            [
                RequestAttempt(
                    correlation_key="trace:same-export",
                    attempt_no=1,
                    upstream_ref="ups_resolved",
                    model="glm-5.3",
                    status_code=200,
                    outcome="success",
                    started_at_ms=1_800_000_000_000,
                    duration_ms=80,
                ),
                RequestAttempt(
                    correlation_key="trace:same-export",
                    attempt_no=1,
                    upstream_ref="/v1/chat/completions",
                    status_code=429,
                    error_type="upstream",
                    error_message="rate limited",
                    outcome="error",
                    started_at_ms=1_800_000_000_010,
                    duration_ms=120,
                ),
            ],
        )
        session.commit()
    assert written == 2
    with factory() as session:
        rows = session.query(RequestAttemptORM).filter_by(correlation_key="trace:same-export").all()
        assert len(rows) == 1
        row = rows[0]
        assert row.status_code == 429 and row.error_message == "rate limited"
        assert row.model == "glm-5.3", "较空的后续导出不得擦掉已有模型"
        assert row.upstream_ref == "ups_resolved", "后续原始路径不得覆盖已解析的上游"
        assert row.outcome == "error" and row.duration_ms == 120
