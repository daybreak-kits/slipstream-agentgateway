"""CRUD-only repositories and the typed settings/jobs accessors."""

from __future__ import annotations

import json
from typing import Any, Generic, TypeVar

from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.timeutil import now_ms
from l04_repo.orm import (
    AdminRoleORM,
    AdminSessionORM,
    ApiKeyORM,
    AuditLogORM,
    AvailabilityRuleORM,
    Base,
    ConfigRevisionORM,
    GatewayUsageEventORM,
    JobORM,
    LedgerEntryORM,
    ModelTargetORM,
    PublicModelORM,
    RequestAttemptORM,
    SettingsORM,
    UpstreamModelORM,
    UpstreamORM,
    UsageEventPayloadORM,
    UserORM,
)

T = TypeVar("T", bound=Base)

#: The settings table holds exactly one row whose primary key is fixed at 1.
SETTINGS_ID = 1

#: Job names in the single jobs table (replaces the old key/value markers).
JOB_USAGE_PULL = "usage_pull"
JOB_RECONCILE = "reconcile"
JOB_LOG_CLEANUP = "log_cleanup"
JOB_MODELS_DEV_SYNC = "models_dev_sync"
JOB_DAILY_STATUS_CHECK = "daily_status_check"
JOB_FX_SYNC = "fx_sync"
#: W6 ticket 70: pending usage cleanup for deleted configuration rows.
JOB_USAGE_CLEANUP = "usage_cleanup"


class CrudRepository(Generic[T]):
    """Thin create/read/update/delete wrapper over one ORM class."""

    def __init__(self, orm_class: type[T]) -> None:
        self._orm_class = orm_class

    def get(self, session: Session, entity_id: str) -> T | None:
        return session.get(self._orm_class, entity_id)

    def list_all(self, session: Session, *, limit: int = 200, offset: int = 0) -> list[T]:
        stmt = select(self._orm_class).limit(limit).offset(offset)
        return list(session.scalars(stmt).all())

    def add(self, session: Session, obj: T) -> T:
        session.add(obj)
        session.flush()
        return obj

    def delete(self, session: Session, obj: T) -> None:
        session.delete(obj)
        session.flush()

    def set_fields(self, obj: T, fields: dict[str, Any]) -> T:
        """Apply a whitelist-checked field dict; callers own validation."""
        for key, value in fields.items():
            setattr(obj, key, value)
        return obj

    def count(self, session: Session) -> int:
        return len(list(session.scalars(select(self._orm_class)).all()))


def ensure_settings_row(session: Session) -> SettingsORM:
    """The single settings row; insert defaults on a fresh database."""
    row = session.get(SettingsORM, SETTINGS_ID)
    if row is None:
        row = SettingsORM(id=SETTINGS_ID, updated_at_ms=now_ms())
        session.add(row)
        session.flush()
    return row


def get_settings_row(session: Session) -> SettingsORM:
    """Read the settings row (creating it when missing keeps reads total)."""
    return ensure_settings_row(session)


def get_job(session: Session, job: str, *, create: bool = True) -> JobORM:
    """One job row; create=True inserts an empty row on first use."""
    row = session.get(JobORM, job)
    if row is None:
        if not create:
            raise LookupError(f"后台任务行不存在: {job}")
        row = JobORM(job=job, updated_at_ms=now_ms())
        session.add(row)
        session.flush()
    return row


def job_state(session: Session, job: str) -> dict[str, Any]:
    """Decoded state_json for one job ({} when absent or malformed)."""
    row = get_job(session, job)
    if not row.state_json:
        return {}
    try:
        value = json.loads(row.state_json)
    except (TypeError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def put_job_state(session: Session, job: str, state: dict[str, Any], *, stamp: int = 0) -> JobORM:
    """Replace one job's state_json and touch updated_at_ms."""
    row = get_job(session, job)
    row.state_json = json.dumps(state, ensure_ascii=False)
    row.updated_at_ms = stamp or now_ms()
    session.flush()
    return row


UPSTREAM_REPO: CrudRepository[UpstreamORM] = CrudRepository(UpstreamORM)
UPSTREAM_MODEL_REPO: CrudRepository[UpstreamModelORM] = CrudRepository(UpstreamModelORM)
PUBLIC_MODEL_REPO: CrudRepository[PublicModelORM] = CrudRepository(PublicModelORM)
MODEL_TARGET_REPO: CrudRepository[ModelTargetORM] = CrudRepository(ModelTargetORM)
USER_REPO: CrudRepository[UserORM] = CrudRepository(UserORM)
API_KEY_REPO: CrudRepository[ApiKeyORM] = CrudRepository(ApiKeyORM)
AVAILABILITY_REPO: CrudRepository[AvailabilityRuleORM] = CrudRepository(AvailabilityRuleORM)
USAGE_EVENT_REPO: CrudRepository[GatewayUsageEventORM] = CrudRepository(GatewayUsageEventORM)
PAYLOAD_REPO: CrudRepository[UsageEventPayloadORM] = CrudRepository(UsageEventPayloadORM)
ATTEMPT_REPO: CrudRepository[RequestAttemptORM] = CrudRepository(RequestAttemptORM)
LEDGER_REPO: CrudRepository[LedgerEntryORM] = CrudRepository(LedgerEntryORM)
REVISION_REPO: CrudRepository[ConfigRevisionORM] = CrudRepository(ConfigRevisionORM)
ROLE_REPO: CrudRepository[AdminRoleORM] = CrudRepository(AdminRoleORM)
SESSION_REPO: CrudRepository[AdminSessionORM] = CrudRepository(AdminSessionORM)
AUDIT_REPO: CrudRepository[AuditLogORM] = CrudRepository(AuditLogORM)
SETTINGS_REPO: CrudRepository[SettingsORM] = CrudRepository(SettingsORM)
JOB_REPO: CrudRepository[JobORM] = CrudRepository(JobORM)
