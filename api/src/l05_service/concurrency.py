"""Optimistic concurrency and unique-name translation (W10 ticket 51, spec 102/106).

Every editable row carries `version` + `updated_at_ms`; a save that carries the
version the page was opened with must match the stored one, otherwise the
request answers 409 with the latest version and its modification time so the UI
can say "someone else changed this" instead of overwriting. A missing version is
treated as "no precondition" (the console always sends one; direct API callers
stay compatible).

The second 409 is a name clash: a unique constraint rejects the row and the
message names the field and the value that is already taken, so the operator can
tell "被改了" from "重了" without reading a stack trace.

Machine writes (balance deduction, key test results, FX sync, job status) never
call :func:`bump`, so background work cannot make an open page conflict
(spec 106).
"""

from __future__ import annotations

from typing import Any

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.timeutil import now_ms

#: One wording for "the page you have is stale" (w10-w3-api-contract 甲-3).
CONFLICT_MESSAGE = "别人已经改过，这次没有生效"

#: Table -> the noun the console uses for that kind of row.
ENTITY_LABELS = {
    "upstreams": "上游",
    "upstream_models": "上游模型",
    "public_models": "公开模型",
    "model_targets": "模型成员",
    "availability_rules": "可用性规则",
    "users": "用户",
    "api_keys": "连接密钥",
    "admin_roles": "角色",
}

#: (table, column) -> the field's label in a duplicate-name message.
UNIQUE_FIELD_LABELS = {
    ("upstreams", "name"): "上游名称",
    ("upstream_models", "name"): "上游模型名称",
    ("upstream_models", "upstream_id,name"): "该上游下的模型名称",
    ("public_models", "name"): "公开模型名称",
    ("users", "username"): "用户名",
    ("users", "name"): "用户名称",
    ("api_keys", "name"): "连接密钥名称",
    ("api_keys", "key_hash"): "密钥内容",
    ("admin_roles", "key"): "角色标识",
    ("admin_roles", "name"): "角色名称",
    ("model_targets", "public_model_id,upstream_model_id"): "公开模型成员",
}


def _label_key(table: str, columns: str) -> tuple[str, str]:
    return (table, columns)


def entity_label(table: str) -> str:
    return ENTITY_LABELS.get(table, "记录")


def field_label(table: str, columns: str) -> str:
    return UNIQUE_FIELD_LABELS.get(_label_key(table, columns), f"{entity_label(table)}的 {columns}")


# --------------------------------------------------------------------- versions


def current_version(row: Any) -> int:
    return int(getattr(row, "version", 1) or 1)


def current_updated_at_ms(row: Any) -> int:
    return int(getattr(row, "updated_at_ms", 0) or 0)


def version_conflict(
    *,
    entity: str,
    entity_id: str,
    your_version: int | None,
    latest_version: int,
    updated_at_ms: int,
) -> AppError:
    """Build the 409 body: the latest version and its modification time."""
    return AppError(
        ErrorCode.CONFLICT,
        CONFLICT_MESSAGE,
        details={
            "entity": entity,
            "id": entity_id,
            "latest_version": latest_version,
            "updated_at_ms": updated_at_ms,
            "your_version": your_version,
        },
    )


def require_version(row: Any, version: int | None, *, entity: str) -> None:
    """Reject a stale save; a missing version means "no precondition"."""
    if version is None:
        return
    latest = current_version(row)
    if int(version) == latest:
        return
    raise version_conflict(
        entity=entity,
        entity_id=str(getattr(row, "id", "") or ""),
        your_version=int(version),
        latest_version=latest,
        updated_at_ms=current_updated_at_ms(row),
    )


def require_section_version(
    *,
    entity: str,
    version: int | None,
    latest_version: int,
    updated_at_ms: int,
    entity_id: str = "settings",
) -> None:
    """Same check for one section of the single settings row (four versions)."""
    if version is None:
        return
    if int(version) == int(latest_version):
        return
    raise version_conflict(
        entity=entity,
        entity_id=entity_id,
        your_version=int(version),
        latest_version=int(latest_version),
        updated_at_ms=int(updated_at_ms or 0),
    )


def bump(row: Any, *, stamp: int | None = None) -> int:
    """A human edit landed: version + 1 and a fresh modification time."""
    row.version = current_version(row) + 1
    row.updated_at_ms = now_ms() if stamp is None else stamp
    return row.version


def bump_public_model_of_members(
    session: Session, public_model_id: str, *, stamp: int | None = None
) -> None:
    """Members ride the public model's version (甲-3: 成员跟公开模型走)."""
    from l04_repo.orm import PublicModelORM  # local: keep module import light

    row = session.get(PublicModelORM, public_model_id)
    if row is not None:
        bump(row, stamp=stamp)


# ----------------------------------------------------------------------- unique


def unique_field_from_error(exc: IntegrityError) -> tuple[str, str] | None:
    """Extract (table, "col,col2") from a SQLite or PostgreSQL unique violation."""
    orig = exc.orig
    diag = getattr(orig, "diag", None)
    table = getattr(diag, "table_name", None) if diag is not None else None
    columns = getattr(diag, "column_name", None) if diag is not None else None
    if table and columns:
        return str(table), str(columns)
    text = str(orig)
    marker = "UNIQUE constraint failed:"
    if marker in text:
        fields = text.split(marker, 1)[1]
        pairs = [item.strip() for item in fields.replace("\n", " ").split(",") if item.strip()]
        table = pairs[0].split(".")[0] if pairs else ""
        columns = ",".join(pair.split(".")[-1] for pair in pairs)
        if table and columns:
            return table, columns
    return None


def unique_value_from_error(exc: IntegrityError) -> str:
    """The duplicated value when the driver reports it (PostgreSQL does)."""
    diag = getattr(exc.orig, "diag", None)
    detail = getattr(diag, "message_detail", None) if diag is not None else None
    if detail:
        # "Key (name)=(foo) already exists."
        marker = ")=("
        if marker in detail:
            return detail.split(marker, 1)[1].split(")", 1)[0].strip()
    return ""


def unique_conflict(exc: IntegrityError, *, entity: str = "") -> AppError:
    """Translate a unique violation into the 409 the console prints.

    Message names the field and the clashing value; details repeat them as
    fields so a client can highlight the input without parsing Chinese text.
    """
    parsed = unique_field_from_error(exc)
    if parsed is None:
        return AppError(
            ErrorCode.CONFLICT,
            "这次修改和已有的数据重名，没有生效",
            details={"entity": entity} if entity else {},
        )
    table, columns = parsed
    label = field_label(table, columns)
    value = unique_value_from_error(exc)
    where = entity or entity_label(table)
    if value:
        message = f"{label}重名：{value} 已被其他{where}使用"
    else:
        message = f"{label}已被其他{where}使用"
    return AppError(
        ErrorCode.CONFLICT,
        message,
        details={
            "field": columns.split(",")[-1],
            "value": value,
            "entity": where,
            "table": table,
        },
    )


def batch_delete_refused(kind: str, failed: list[dict], missing: list[str]) -> AppError:
    """The 409 of an all-or-nothing batch delete (ADR-027 修订注记).

    A batch delete is one operation: if any row cannot be deleted, or any id no
    longer exists, nothing is deleted. failed repeats each row's single-delete
    409 so the console can show the same per-row text; missing lists the stale
    ids. The message names only the first three failures to stay readable.
    """
    reasons: list[str] = []
    if failed:
        shown = "；".join(f"{item['name']}：{item['message']}" for item in failed[:3])
        if len(failed) > 3:
            shown += f"；等共 {len(failed)} 个"
        reasons.append(f"{len(failed)} 个删不掉（{shown}）")
    if missing:
        reasons.append(f"{len(missing)} 个已不存在")
    return AppError(
        ErrorCode.CONFLICT,
        f"批量删除{kind}没有执行，整批都没有删除：" + "；".join(reasons),
        details={"failed": failed, "missing": missing},
    )


def flush_or_conflict(session: Session, *, entity: str = "") -> None:
    """Commit-to-database helper: a unique violation becomes the 409 envelope."""
    try:
        session.flush()
    except IntegrityError as exc:
        session.rollback()
        raise unique_conflict(exc, entity=entity) from None
