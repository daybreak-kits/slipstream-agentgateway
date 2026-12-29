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

from sqlalchemy import inspect as sa_inspect
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, object_session
from sqlalchemy.orm.attributes import set_committed_value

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
    "mcp_services": "MCP 服务草稿",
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
    ("mcp_services", "name"): "MCP 服务名称",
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
    """Memory-only fast check for callers that have not written yet.

    This is NOT the write guard: a save must call :func:`claim_version` in the
    same transaction before mutating / flushing business columns. Kept as a
    readable precondition helper for call sites/tests that only need the stale
    check.
    """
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
    """Memory-only fast check for one settings section.

    A section writer must still call :func:`claim_section_version` before its
    first write/flush; this helper alone never makes a save atomic.
    """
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


def _row_key(row: Any) -> tuple[Any, Any, Any]:
    """(table, single primary-key column, its Python attribute name)."""
    mapper = sa_inspect(row).mapper
    table = mapper.local_table
    pk_columns = list(table.primary_key.columns)
    if len(pk_columns) != 1:
        raise RuntimeError(f"versioned row {table.name} must have a single primary key")
    pk_col = pk_columns[0]
    attr_name = mapper.get_property_by_column(pk_col).key
    return table, pk_col, attr_name


def claim_version(
    session: Session,
    row: Any,
    version: int | None,
    *,
    entity: str,
    stamp: int | None = None,
) -> int:
    """Atomically claim one row version before its business columns are flushed.

    With a client version this is a real compare-and-swap on the database:
    ``UPDATE ... SET version = expected + 1, updated_at_ms = now
    WHERE pk = :id AND version = :expected``. rowcount 0 rolls this transaction
    back, re-reads the latest stored version/timestamp and raises the existing
    409 ``version_conflict``. Without a client version the legacy
    "no precondition" API stays writable, but the increment is still one
    atomic ``version = version + 1`` statement (never a lost local +1).

    The statement runs inside ``no_autoflush``: dirty business fields staged
    before this call are not allowed to leak out through an earlier ORM flush.
    After success the ORM identity-map values are updated with
    ``set_committed_value`` (already persisted by the CAS statement), so the
    later normal flush writes only the caller's real business changes and never
    overwrites version/updated_at with stale values.
    """
    expected = current_version(row)
    if version is not None and int(version) != expected:
        raise version_conflict(
            entity=entity,
            entity_id=str(getattr(row, "id", "") or ""),
            your_version=int(version),
            latest_version=expected,
            updated_at_ms=current_updated_at_ms(row),
        )
    table, pk_col, pk_attr = _row_key(row)
    pk_value = getattr(row, pk_attr)
    stamp_ms = now_ms() if stamp is None else int(stamp)
    if version is None:
        statement = (
            update(table)
            .where(pk_col == pk_value)
            .values(version=table.c.version + 1, updated_at_ms=stamp_ms)
            .returning(table.c.version)
        )
        with session.no_autoflush:
            new_value = session.execute(statement).scalar_one_or_none()
        if new_value is None:
            raise AppError(ErrorCode.NOT_FOUND, f"{entity}不存在")
        set_committed_value(row, "version", int(new_value))
        set_committed_value(row, "updated_at_ms", stamp_ms)
        return int(new_value)

    expected = int(version)
    statement = (
        update(table)
        .where(pk_col == pk_value, table.c.version == expected)
        .values(version=expected + 1, updated_at_ms=stamp_ms)
    )
    with session.no_autoflush:
        rowcount = session.execute(statement).rowcount
    if rowcount == 1:
        set_committed_value(row, "version", expected + 1)
        set_committed_value(row, "updated_at_ms", stamp_ms)
        return expected + 1

    # Someone committed a newer row after this Session read it. Drop every
    # business change staged in this transaction, then read the winner's
    # version/timestamp for the existing 409 details.
    session.rollback()
    with session.no_autoflush:
        latest = session.execute(
            select(table.c.version, table.c.updated_at_ms).where(pk_col == pk_value)
        ).first()
    if latest is None:
        raise AppError(ErrorCode.NOT_FOUND, f"{entity}不存在")
    raise version_conflict(
        entity=entity,
        entity_id=str(pk_value),
        your_version=expected,
        latest_version=int(latest[0] or 1),
        updated_at_ms=int(latest[1] or 0),
    )


def bump(row: Any, *, stamp: int | None = None) -> int:
    """Implicit (version-less) manual save: atomic version + 1.

    Callers that accepted a client ``version`` must use :func:`claim_version`
    with that version instead. This form keeps batch/legacy writes compatible
    while still incrementing in the database rather than in a local ORM copy.
    """
    session = object_session(row)
    if session is None:
        raise RuntimeError("bump() needs a row attached to a Session")
    table, _pk_col, _pk_attr = _row_key(row)
    return claim_version(
        session,
        row,
        None,
        entity=entity_label(table.name),
        stamp=stamp,
    )


def claim_section_version(
    session: Session,
    row: Any,
    *,
    column: str,
    version: int | None,
    entity: str,
    entity_id: str = "settings",
    stamp: int | None = None,
) -> int:
    """Atomic CAS for one version column of the single settings row.

    Each live section (ops/policy/guardrail; legacy MCP retired ticket 02)
    compares and increments only its own column; a concurrent edit of another
    section neither changes this
    column nor blocks the save with a false conflict (the database still
    serializes two writes to the one physical row briefly). Missing version
    keeps the legacy writable behaviour with an atomic section increment.
    """
    latest = int(getattr(row, column) or 0)
    if version is not None and int(version) != latest:
        raise version_conflict(
            entity=entity,
            entity_id=entity_id,
            your_version=int(version),
            latest_version=latest,
            updated_at_ms=current_updated_at_ms(row),
        )
    mapper = sa_inspect(row).mapper
    table = mapper.local_table
    pk_cols = list(table.primary_key.columns)
    if len(pk_cols) != 1 or column not in table.c:
        raise RuntimeError(f"settings row has no section column {column}")
    pk_col = pk_cols[0]
    pk_attr = mapper.get_property_by_column(pk_col).key
    pk_value = getattr(row, pk_attr)
    version_col = table.c[column]
    stamp_ms = now_ms() if stamp is None else int(stamp)
    if version is None:
        statement = (
            update(table)
            .where(pk_col == pk_value)
            .values({version_col: version_col + 1, table.c.updated_at_ms: stamp_ms})
            .returning(version_col)
        )
        with session.no_autoflush:
            new_value = session.execute(statement).scalar_one_or_none()
        if new_value is None:
            raise AppError(ErrorCode.NOT_FOUND, f"{entity}不存在")
        set_committed_value(row, column, int(new_value))
        set_committed_value(row, "updated_at_ms", stamp_ms)
        return int(new_value)

    expected = int(version)
    statement = (
        update(table)
        .where(pk_col == pk_value, version_col == latest)
        .values({version_col: expected + 1, table.c.updated_at_ms: stamp_ms})
    )
    with session.no_autoflush:
        rowcount = session.execute(statement).rowcount
    if rowcount == 1:
        set_committed_value(row, column, expected + 1)
        set_committed_value(row, "updated_at_ms", stamp_ms)
        return expected + 1

    session.rollback()
    with session.no_autoflush:
        fresh = session.execute(
            select(version_col, table.c.updated_at_ms).where(pk_col == pk_value)
        ).first()
    if fresh is None:
        raise AppError(ErrorCode.NOT_FOUND, f"{entity}不存在")
    raise version_conflict(
        entity=entity,
        entity_id=entity_id,
        your_version=expected,
        latest_version=int(fresh[0] or 0),
        updated_at_ms=int(fresh[1] or 0),
    )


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
