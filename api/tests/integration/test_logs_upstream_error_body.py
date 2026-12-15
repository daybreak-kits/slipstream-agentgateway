"""票 175：附件通道放开后，失败请求的上游响应内容在列表与详情里可见。

默认配置（不存正文）下也成立：门槛是「有正文或有错误体」，不是「存了正文」。
"""

from __future__ import annotations

import json

from sqlalchemy import select

from l02_domain.models import UsageAttemptFact, UsageEvent
from l04_repo.orm import UsageEventPayloadORM
from l05_service.log_result import RESULT_UPSTREAM_ERROR
from l05_service.usage_ingest import ingest_usage_events

BODY = (
    '{"error": {"message": "invalid model: 上游拒绝了这次请求", "type": "invalid_request_error"}}'
)


def _event(
    event_id: str,
    *,
    status: int,
    body: str = "",
    has_payload: bool = False,
    attempt_facts: tuple[UsageAttemptFact, ...] = (),
) -> UsageEvent:
    attrs: dict = {"http.status": status}
    if body:
        attrs["upstream_error_body"] = body
    raw = {
        "id": event_id,
        "http_status": status,
        "has_payload": int(has_payload),
        "attributes_json": json.dumps(attrs, ensure_ascii=False),
    }
    return UsageEvent(
        event_id=event_id,
        started_at_ms=1_700_000_000_000,
        completed_at_ms=1_700_000_001_000,
        duration_ms=1000,
        http_status=status,
        requested_model="flagship",
        public_model="flagship",
        upstream_model="glm-5.3",
        has_payload=has_payload,
        raw_json=json.dumps(raw, ensure_ascii=False),
        upstream_error_body=body,
        attempt_facts=attempt_facts,
    )


def _seed(factory, events: list[UsageEvent]) -> None:
    with factory() as session:
        assert ingest_usage_events(session, events) == len(events)
        session.commit()


def _attachments(factory) -> dict[str, object]:
    with factory() as session:
        return {
            row.event_id: row.payload for row in session.scalars(select(UsageEventPayloadORM)).all()
        }


def test_the_attachment_gate_opens_for_an_error_body_without_payload(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    _seed(
        factory,
        [
            # 默认配置：基座网关不存正文（has_payload 为假），这次请求仍要留下错误体。
            _event("evt_400", status=400, body=BODY),
            # 成功请求既没有正文也没有错误体：附件表不该多一行。
            _event("evt_ok", status=200),
        ],
    )

    attachments = _attachments(factory)
    assert set(attachments) == {"evt_400"}
    stored = json.loads(attachments["evt_400"]["attributes_json"])
    assert stored["upstream_error_body"] == BODY

    items = {item["event_id"]: item for item in client.get("/api/v1/logs").json()["items"]}
    # has_payload 仍是基座网关的「存了正文」事实，不因为错误体被改写。
    assert items["evt_400"]["has_payload"] is False
    assert items["evt_400"]["upstream_error_body"] == BODY
    assert items["evt_ok"]["upstream_error_body"] == ""


def test_the_detail_drawer_gets_the_same_full_body(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    _seed(factory, [_event("evt_400", status=400, body=BODY)])

    detail = client.get("/api/v1/logs/evt_400").json()

    assert detail["upstream_error_body"] == BODY


def test_the_error_body_does_not_change_the_result_classification(client, engine_and_sessionmaker):
    _, factory = engine_and_sessionmaker
    refused = UsageAttemptFact(
        model="glm-5.3", status_code=502, target="ups_one#1", error="Connection refused"
    )
    _seed(
        factory,
        [
            _event("evt_502_body", status=502, body=BODY, attempt_facts=(refused,)),
            _event("evt_502_nobody", status=502, attempt_facts=(refused,)),
        ],
    )

    items = {item["event_id"]: item for item in client.get("/api/v1/logs").json()["items"]}

    # 归类只认状态码与错误原文：采到错误体不改变三类（票 175 边界）。
    assert items["evt_502_body"]["result_kind"] == RESULT_UPSTREAM_ERROR
    assert items["evt_502_body"]["result_kind"] == items["evt_502_nobody"]["result_kind"]


def test_a_row_with_the_payload_flag_keeps_its_attachment_without_a_body(
    client, engine_and_sessionmaker
):
    _, factory = engine_and_sessionmaker
    _seed(factory, [_event("evt_full", status=200, has_payload=True)])

    attachments = _attachments(factory)
    assert set(attachments) == {"evt_full"}
    detail = client.get("/api/v1/logs/evt_full").json()
    assert detail["upstream_error_body"] == ""
