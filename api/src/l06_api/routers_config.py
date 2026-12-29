"""Configuration rollout routes: apply, rollback, revision history."""

from __future__ import annotations

import difflib

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.crypto import sha256_hex
from l01_core.errors import AppError, ErrorCode
from l03_adapters.spi import current_config_text, normalize_config
from l03_adapters.yaml_dumps import strip_top_level_section
from l04_repo.orm import ConfigRevisionORM
from l05_service.auth import Principal
from l05_service.rollout import Rollout, TriggerKind, save_and_apply
from l06_api.deps import (
    DEFAULT_PAGE_SIZE,
    apply_queue_turn,
    get_adapter,
    page_params,
    require,
    session_of,
)
from l06_api.list_support import (
    ListEnvelope,
    contains_ci,
    envelope,
    exact_count,
    fetch_page,
    keyword_clause,
    order_by_stable,
    parse_sort,
)
from l06_api.schemas import (
    ApplyIn,
    ConfigDiffLineOut,
    ConfigDiffSideOut,
    ConfigDiffSummaryOut,
    ConfigRevisionDiffOut,
    ConfigRevisionOut,
    ConfigStatusOut,
)

router = APIRouter(prefix="/api/v1/config", tags=["config"])

REVISION_SORTS = {"created_at_ms": ConfigRevisionORM.created_at_ms}


def _body(row: ConfigRevisionORM) -> ConfigRevisionOut:
    return ConfigRevisionOut.model_validate(row)


@router.post(
    "/apply",
    response_model=ConfigRevisionOut,
    dependencies=[Depends(apply_queue_turn)],
)
def apply_config(
    payload: ApplyIn,
    session: Session = Depends(session_of),
    adapter=Depends(get_adapter),
    principal: Principal = Depends(require("config:write")),
) -> ConfigRevisionOut:
    """Manual retry: render, write, wait for the gateway, archive, commit.

    Ticket 56 routing saves do this automatically; this endpoint stays for a
    failed apply and never skips an unchanged render (manual means apply).
    """
    outcome = save_and_apply(
        session, adapter, principal.username, reason=payload.reason, trigger=TriggerKind.MANUAL
    )
    if outcome.revision is None:
        raise AppError(ErrorCode.APPLY_FAILED, outcome.detail or "没有可下发的公开模型，无法下发")
    return _body(outcome.revision)


@router.post(
    "/rollback/{revision_id}",
    response_model=ConfigRevisionOut,
    dependencies=[Depends(apply_queue_turn)],
)
def rollback(
    revision_id: str,
    session: Session = Depends(session_of),
    adapter=Depends(get_adapter),
    principal: Principal = Depends(require("config:write")),
) -> ConfigRevisionOut:
    row = Rollout(session, adapter).rollback(revision_id, principal.username)
    session.commit()
    return _body(row)


@router.get("/status", response_model=ConfigStatusOut)
def config_status(
    session: Session = Depends(session_of),
    adapter=Depends(get_adapter),
    _principal: Principal = Depends(require("config:read")),
) -> ConfigStatusOut:
    """What the data plane serves now: real file hash / drift detail (S5).

    The driver compares the file on disk with the last apply marker; the JSON
    mirrors DataPlaneStatus and attaches the active archived revision so the
    dashboard can explain the source of truth without a second request.
    """
    snapshot = Rollout(session, adapter).status()
    return ConfigStatusOut(
        config_hash=snapshot.data_plane.config_hash,
        process_version=snapshot.data_plane.process_version,
        listening=snapshot.data_plane.listening,
        detail=snapshot.data_plane.detail,
        active_revision=_body(snapshot.active_revision) if snapshot.active_revision else None,
    )


def _diff_lines(left: str, right: str) -> tuple[list[ConfigDiffLineOut], ConfigDiffSummaryOut]:
    """按行文字对比：相同/新增/删除，不做任何解释（ADR-037 第9条）。"""
    before = left.splitlines()
    after = right.splitlines()
    matcher = difflib.SequenceMatcher(None, before, after, autojunk=False)
    lines: list[ConfigDiffLineOut] = []
    same = added = removed = 0
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            for offset in range(i2 - i1):
                lines.append(
                    ConfigDiffLineOut(
                        op="same",
                        text=before[i1 + offset],
                        left_line=i1 + offset + 1,
                        right_line=j1 + offset + 1,
                    )
                )
            same += i2 - i1
            continue
        # "replace" is the same shape as delete+insert: left lines are gone,
        # right lines are new; "delete"/"insert" only fill one of the two lists.
        for index in range(i1, i2):
            lines.append(
                ConfigDiffLineOut(
                    op="removed", text=before[index], left_line=index + 1, right_line=None
                )
            )
        removed += i2 - i1
        for index in range(j1, j2):
            lines.append(
                ConfigDiffLineOut(
                    op="added", text=after[index], left_line=None, right_line=index + 1
                )
            )
        added += j2 - j1
    return lines, ConfigDiffSummaryOut(same=same, added=added, removed=removed)


def _diff_side(session: Session, adapter, reference: str) -> tuple[ConfigDiffSideOut, str]:
    """Resolve one side to its normalized text (票57).

    "current" is the configuration the data plane serves now: read from its
    config file through the driver's optional port, normalized, never from the
    database. Archived revisions must still keep their full content.

    Ticket 02: a retired top-level `mcp:` section is removed from both sides
    before diffing, so legacy cmd/args/env/host values are never echoed back to
    config:read callers and new diffs never present MCP as gateway config. The
    archived rows themselves are left untouched (historical archive scrub is
    not claimed complete by this ticket).
    """
    if reference == "current":
        text = current_config_text(adapter)
        if text is None:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                "取不到当前运行版本：基座网关的配置文件不可读",
                details={"side": "current"},
            )
        normalized = strip_top_level_section(normalize_config(adapter, text), "mcp")
        return (
            ConfigDiffSideOut(
                revision_id=None,
                current=True,
                artifact_hash=sha256_hex(normalized),
                operator="",
                created_at_ms=0,
            ),
            normalized,
        )
    row = session.get(ConfigRevisionORM, reference)
    if row is None:
        raise AppError(
            ErrorCode.NOT_FOUND, f"配置版本不存在：{reference}", details={"revision": reference}
        )
    if not row.has_full_content:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "该配置版本只保留了摘要（完整内容已按保留上限清理），不能参与对比",
            details={"revision": reference},
        )
    return (
        ConfigDiffSideOut(
            revision_id=row.id,
            current=False,
            artifact_hash=row.artifact_hash,
            operator=row.operator,
            created_at_ms=row.created_at_ms,
        ),
        strip_top_level_section(normalize_config(adapter, row.artifact), "mcp"),
    )


@router.get("/revisions/diff", response_model=ConfigRevisionDiffOut)
def diff_revisions(
    left: str,
    right: str,
    session: Session = Depends(session_of),
    adapter=Depends(get_adapter),
    _principal: Principal = Depends(require("config:read")),
) -> ConfigRevisionDiffOut:
    """文字对比两条配置版本，或一条版本与当前运行版本（票57）。

    Each side is a revision id or the literal "current". Only line-level
    same/added/removed output; a side whose full content was cleared by the
    retention cap answers 422 with the reason instead of pretending.
    """
    left_side, left_text = _diff_side(session, adapter, left)
    right_side, right_text = _diff_side(session, adapter, right)
    lines, summary = _diff_lines(left_text, right_text)
    return ConfigRevisionDiffOut(left=left_side, right=right_side, lines=lines, summary=summary)


@router.get("/revisions", response_model=ListEnvelope[ConfigRevisionOut])
def list_revisions(
    session: Session = Depends(session_of),
    _principal: Principal = Depends(require("config:read")),
    page_size: int = DEFAULT_PAGE_SIZE,
    offset: int = 0,
    q: str = "",
    sort: str = "",
    order: str = "",
    trigger: str = "",
    status: str = "",
    operator: str = "",
    from_ms: int = 0,
    to_ms: int = 0,
) -> ListEnvelope[ConfigRevisionOut]:
    """Configuration revisions: q over operator/reason, filters, stable server sort.

    Filters: trigger、status、operator、from_ms/to_ms（created_at_ms 时间窗）.
    Sort key: created_at_ms (default created_at_ms.desc, id tie-break). Total is
    exact (history is bounded by the retained revision count).
    """
    limit, off = page_params(page_size, offset)
    key, descending = parse_sort(
        sort,
        allowed=REVISION_SORTS,
        default="created_at_ms",
        order=order,
        default_descending=True,
    )
    statement = select(ConfigRevisionORM)
    clause = keyword_clause([ConfigRevisionORM.operator, ConfigRevisionORM.reason], q)
    if clause is not None:
        statement = statement.where(clause)
    if trigger:
        statement = statement.where(ConfigRevisionORM.trigger == trigger)
    if status:
        statement = statement.where(ConfigRevisionORM.status == status)
    if operator:
        statement = statement.where(contains_ci(ConfigRevisionORM.operator, operator))
    if from_ms > 0:
        statement = statement.where(ConfigRevisionORM.created_at_ms >= from_ms)
    if to_ms > 0:
        statement = statement.where(ConfigRevisionORM.created_at_ms <= to_ms)
    count = exact_count(session, statement)
    statement = order_by_stable(
        statement,
        column=REVISION_SORTS[key],
        descending=descending,
        tiebreak=ConfigRevisionORM.id,
    )
    rows, has_more = fetch_page(session, statement, limit=limit, offset=off)
    return ListEnvelope(
        **envelope(
            [_body(row) for row in rows],
            count=count,
            has_more=has_more,
            limit=limit,
            offset=off,
        )
    )
