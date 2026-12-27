"""Auto-expose every upstream model under <upstream>/<model>.

W9 decision: an upstream model is directly callable without a hand-authored
public model. The canonical name is derived from the current names, but A14
makes ownership stable: `public_models.auto_source_upstream_model_id` points at
the upstream model this direct alias belongs to. Names are only the public URL;
they are never used to decide which model owns or may receive a target.

`auto_source_upstream_model_id` is non-null only while the row is a
server-managed direct alias: auto_generated, canonical current name and exactly
one member pointing at the owner. Manual renames/member edits detach ownership
(NULL = custom) so auto sync never mutates operator-authored rows.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from l01_core.errors import AppError, ErrorCode
from l01_core.ids import new_id
from l01_core.timeutil import now_ms
from l04_repo.orm import ModelTargetORM, PublicModelORM, UpstreamModelORM, UpstreamORM
from l05_service.concurrency import bump

logger = logging.getLogger(__name__)


def auto_public_name(upstream_name: str, model_name: str) -> str:
    return f"{upstream_name}/{model_name}"


def _find_by_name(session: Session, name: str) -> PublicModelORM | None:
    return session.scalars(select(PublicModelORM).where(PublicModelORM.name == name)).first()


def _target(
    session: Session, public_model_id: str, upstream_model_id: str
) -> ModelTargetORM | None:
    return session.scalars(
        select(ModelTargetORM).where(
            ModelTargetORM.public_model_id == public_model_id,
            ModelTargetORM.upstream_model_id == upstream_model_id,
        )
    ).first()


def _members_for(session: Session, public_model_id: str) -> list[ModelTargetORM]:
    return list(
        session.scalars(
            select(ModelTargetORM).where(ModelTargetORM.public_model_id == public_model_id)
        ).all()
    )


PublicState = Literal["public", "internal", "custom"]


def public_state(direct: PublicModelORM | None) -> PublicState:
    """直连别名的启用情况 → 上游模型行上的公开状态（W11 票 83）。

    custom 表示「没有可切换的直连别名」（没生成、被删、或被改成多成员组合），
    前端据此置灰，让操作员去公开模型页管理。
    """
    if direct is None:
        return "custom"
    return "public" if direct.enabled else "internal"


def _is_managed_direct_alias(
    public: PublicModelORM,
    model: UpstreamModelORM,
    upstream: UpstreamORM,
    members: Sequence[ModelTargetORM],
) -> bool:
    """The single definition of a still server-managed direct-call alias."""
    return (
        bool(public.auto_generated)
        and public.auto_source_upstream_model_id == model.id
        and upstream.id == model.upstream_id
        and public.name == auto_public_name(upstream.name, model.name)
        and len(members) == 1
        and members[0].upstream_model_id == model.id
    )


def direct_public_models(
    session: Session,
    upstreams: Mapping[str, UpstreamORM],
    models: Sequence[UpstreamModelORM],
) -> dict[str, PublicModelORM]:
    """一批上游模型 → 各自的受管直连公开模型（W11 票 83 / A14）。

    判定的唯一实现：auto_source_upstream_model_id 指向该模型、auto_generated、
    名字等于当前 <上游>/<模型>、且恰好一个成员正好指向它。手建行、被改成
    custom 的旧自动行、或同名但属于别的模型的自动行都不算直连别名。
    一次查询取候选行与成员，列表页不逐行查库；身份只认归属键，不按名字认领。
    """
    models_by_id = {model.id: model for model in models if model.upstream_id in upstreams}
    if not models_by_id:
        return {}
    candidates = list(
        session.scalars(
            select(PublicModelORM).where(
                PublicModelORM.auto_source_upstream_model_id.in_(list(models_by_id)),
                PublicModelORM.auto_generated.is_(True),
            )
        ).all()
    )
    if not candidates:
        return {}
    members: dict[str, list[ModelTargetORM]] = {}
    for target in session.scalars(
        select(ModelTargetORM).where(
            ModelTargetORM.public_model_id.in_([row.id for row in candidates])
        )
    ).all():
        members.setdefault(target.public_model_id, []).append(target)
    found: dict[str, PublicModelORM] = {}
    for row in candidates:
        model = models_by_id.get(row.auto_source_upstream_model_id or "")
        if model is None:
            continue
        row_members = members.get(row.id, [])
        if _is_managed_direct_alias(row, model, upstreams[model.upstream_id], row_members):
            found[model.id] = row
    return found


def direct_public_model(
    session: Session, upstream_model: UpstreamModelORM
) -> PublicModelORM | None:
    """一条上游模型的受管直连公开模型；没有可切换对象时返回 None。"""
    upstream = session.get(UpstreamORM, upstream_model.upstream_id)
    if upstream is None:
        return None
    return direct_public_models(session, {upstream.id: upstream}, [upstream_model]).get(
        upstream_model.id
    )


def _managed_alias_for_model(
    session: Session,
    upstream_model: UpstreamModelORM,
    *,
    upstream: UpstreamORM | None = None,
    upstream_name: str | None = None,
    model_name: str | None = None,
) -> PublicModelORM | None:
    """Locate this model's managed alias by stable owner, optionally under old names.

    The name overrides let rename hooks identify the row as it was before the
    pending rename while still matching only this model's ownership key.
    """
    upstream = upstream or session.get(UpstreamORM, upstream_model.upstream_id)
    if upstream is None or upstream.id != upstream_model.upstream_id:
        return None
    expected_name = auto_public_name(
        upstream.name if upstream_name is None else upstream_name,
        upstream_model.name if model_name is None else model_name,
    )
    rows = session.scalars(
        select(PublicModelORM).where(
            PublicModelORM.auto_source_upstream_model_id == upstream_model.id
        )
    ).all()
    for row in rows:
        if not row.auto_generated or row.name != expected_name:
            continue
        members = _members_for(session, row.id)
        if len(members) == 1 and members[0].upstream_model_id == upstream_model.id:
            return row
    return None


def ensure_auto_public_model(
    session: Session, upstream_model: UpstreamModelORM, *, actor: str = ""
) -> PublicModelORM:
    """Create (or reuse) the direct-call public model for one upstream model.

    Idempotent. Ownership is looked up by auto_source_upstream_model_id first.
    A hand-authored row at the deterministic name that already routes to this
    model is reused untouched. Any other auto row at that name — including one
    owned by a different upstream model or a detached/custom old auto row — is
    never extended with this model's target: it either already has the target
    (returned untouched) or raises CONFLICT. A manual row without the target
    keeps the historical loud namespace conflict.
    """
    upstream = session.get(UpstreamORM, upstream_model.upstream_id)
    if upstream is None:
        raise AppError(ErrorCode.NOT_FOUND, f"上游渠道不存在：{upstream_model.upstream_id}")
    managed = _managed_alias_for_model(session, upstream_model, upstream=upstream)
    if managed is not None:
        return managed
    name = auto_public_name(upstream.name, upstream_model.name)
    public = _find_by_name(session, name)
    if public is None:
        public = PublicModelORM(
            id=new_id("pmdl"),
            name=name,
            routing_mode="failover",
            enabled=True,
            note="自动注册：上游 / 模型直接调用名",
            auto_generated=True,
            auto_source_upstream_model_id=upstream_model.id,
            created_at_ms=now_ms(),
        )
        session.add(public)
        session.flush()
    else:
        if public.auto_generated and public.auto_source_upstream_model_id not in (
            None,
            upstream_model.id,
        ):
            raise AppError(
                ErrorCode.CONFLICT,
                f"公开模型名称已被其他上游模型的自动别名占用: {name}",
                details={"name": name, "public_model_id": public.id},
            )
        if _target(session, public.id, upstream_model.id) is not None:
            # Manual rows already routing here, or custom rows that already
            # contain this model, are returned untouched (no mutation/claim).
            return public
        if not public.auto_generated:
            raise AppError(
                ErrorCode.CONFLICT,
                f"公开模型名称已被手建模型占用: {name}",
                details={"name": name, "public_model_id": public.id},
            )
        # Unowned legacy/custom auto row or an owned row whose member list was
        # hand-edited: never append a target to an alias we no longer manage.
        raise AppError(
            ErrorCode.CONFLICT,
            f"公开模型名称已被其他自动公开模型占用: {name}",
            details={"name": name, "public_model_id": public.id},
        )
    session.add(
        ModelTargetORM(
            id=new_id("mtgt"),
            public_model_id=public.id,
            upstream_model_id=upstream_model.id,
            priority=0,
            weight=0,
            enabled=True,
            created_at_ms=now_ms(),
        )
    )
    session.flush()
    return public


def ensure_for_upstream(
    session: Session, upstream_id: str, *, actor: str = ""
) -> list[PublicModelORM]:
    models = list(
        session.scalars(
            select(UpstreamModelORM).where(UpstreamModelORM.upstream_id == upstream_id)
        ).all()
    )
    return [ensure_auto_public_model(session, model, actor=actor) for model in models]


def ensure_all(session: Session, *, actor: str = "") -> int:
    """Backfill helper: every existing upstream model gets its direct-call row."""
    created = 0
    for model in session.scalars(select(UpstreamModelORM)).all():
        upstream = session.get(UpstreamORM, model.upstream_id)
        if upstream is None:
            # Orphan rows can exist in fixtures/legacy data; the FK is logical,
            # not enforced, so backfill skips them instead of aborting startup.
            continue
        public = _find_by_name(
            session,
            auto_public_name(upstream.name, model.name),
        )
        try:
            ensure_auto_public_model(session, model, actor=actor)
        except AppError as exc:
            # Backfill must not take the control plane down: a hand-authored
            # public model (or a custom/foreign auto row) can legitimately occupy
            # the deterministic name. Creation paths still surface the conflict;
            # startup only logs it.
            logger.warning(
                "auto public model skipped for %s/%s: %s",
                upstream.name,
                model.name,
                exc.message,
            )
            continue
        if public is None:
            created += 1
    return created


def _assert_name_available(session: Session, name: str, *, owner: PublicModelORM) -> None:
    existing = _find_by_name(session, name)
    if existing is not None and existing.id != owner.id:
        raise AppError(
            ErrorCode.CONFLICT,
            f"公开模型名称已被占用: {name}",
            details={"name": name, "public_model_id": existing.id},
        )


def rename_for_upstream_model(
    session: Session,
    upstream_model: UpstreamModelORM,
    *,
    old_model_name: str,
) -> PublicModelORM | None:
    """Keep one model's managed direct-call name in sync with a model rename.

    Only the row owned by this model via auto_source_upstream_model_id is
    migrated; a detached/custom row, a renamed auto row or a hand-authored row
    at the old name is left alone. The row keeps its id, target and ownership.
    """
    if old_model_name == upstream_model.name:
        return None
    upstream = session.get(UpstreamORM, upstream_model.upstream_id)
    if upstream is None:
        return None
    public = _managed_alias_for_model(
        session,
        upstream_model,
        upstream=upstream,
        model_name=old_model_name,
    )
    if public is None:
        return None
    new_name = auto_public_name(upstream.name, upstream_model.name)
    _assert_name_available(session, new_name, owner=public)
    public.name = new_name
    # 连带改名也是公开模型的可编辑字段写入：原子推进它的版本，旧页面保存
    # 会得到 409 而不是悄悄覆盖直连名称。
    bump(public)
    session.flush()
    return public


def rename_for_upstream(
    session: Session, upstream: UpstreamORM, *, old_upstream_name: str
) -> list[PublicModelORM]:
    """Migrate every managed direct alias of an upstream in one transaction.

    Alias URLs follow the current canonical <upstream>/<model> name (audit G3):
    an explicit upstream rename moves old URL to new URL for the same row/id
    and target, and the old URL no longer routes. Custom/manual rows are never
    renamed. All destination names are checked before any row is mutated, so a
    conflict rejects the upstream rename and leaves all aliases untouched when
    the caller rolls back the transaction.
    """
    if old_upstream_name == upstream.name:
        return []
    models = list(
        session.scalars(
            select(UpstreamModelORM).where(UpstreamModelORM.upstream_id == upstream.id)
        ).all()
    )
    planned: list[tuple[PublicModelORM, str]] = []
    planned_names: set[str] = set()
    for model in models:
        public = _managed_alias_for_model(
            session,
            model,
            upstream=upstream,
            upstream_name=old_upstream_name,
        )
        if public is None:
            continue
        new_name = auto_public_name(upstream.name, model.name)
        _assert_name_available(session, new_name, owner=public)
        if new_name in planned_names:
            conflict = _find_by_name(session, new_name)
            raise AppError(
                ErrorCode.CONFLICT,
                f"公开模型名称已被占用: {new_name}",
                details={
                    "name": new_name,
                    "public_model_id": conflict.id if conflict is not None else public.id,
                },
            )
        planned_names.add(new_name)
        planned.append((public, new_name))
    for public, new_name in planned:
        public.name = new_name
        # 连带改名推进公开模型版本，旧页面保存得到 409。
        bump(public)
    session.flush()
    return [public for public, _ in planned]


def release_if_customized(session: Session, public: PublicModelORM) -> bool:
    """Detach ownership after a manual edit made this auto row custom.

    Called after public-model PATCH writes name/members. If the row is no longer
    a pure managed direct alias (renamed, multi-member, member replaced away),
    clear auto_source_upstream_model_id so later renames/deletes/ensure treat it
    as an operator-managed row. Not calling this on escaped/legacy rows is safe:
    every sync path re-checks _is_managed_direct_alias dynamically as well.
    """
    source_id = public.auto_source_upstream_model_id
    if source_id is None:
        return False
    source = session.get(UpstreamModelORM, source_id)
    upstream = session.get(UpstreamORM, source.upstream_id) if source is not None else None
    members = _members_for(session, public.id)
    if (
        source is not None
        and upstream is not None
        and _is_managed_direct_alias(public, source, upstream, members)
    ):
        return False
    public.auto_source_upstream_model_id = None
    session.flush()
    return True


def hand_authored_references(
    session: Session, upstream_model_ids: Sequence[str]
) -> list[ModelTargetORM]:
    """Member rows that still reference these models outside a managed alias.

    Only the still-managed direct-call target owned by an upstream model is
    pruned by remove_for_upstream_model. Manual rows, detached/custom old auto
    rows (including multi-member combinations), renamed auto rows and dangling
    references all count as operator-managed and block deletion. Read-only;
    callers use the first row to phrase the 409.
    """
    ids = list(dict.fromkeys(upstream_model_ids))
    if not ids:
        return []
    models = list(
        session.scalars(select(UpstreamModelORM).where(UpstreamModelORM.id.in_(ids))).all()
    )
    upstream_ids = {model.upstream_id for model in models}
    upstreams = {
        row.id: row
        for row in session.scalars(
            select(UpstreamORM).where(UpstreamORM.id.in_(upstream_ids))
        ).all()
    }
    owned = {
        (public.id, model_id)
        for model_id, public in direct_public_models(session, upstreams, models).items()
    }
    targets = list(
        session.scalars(
            select(ModelTargetORM)
            .where(ModelTargetORM.upstream_model_id.in_(ids))
            .order_by(ModelTargetORM.upstream_model_id, ModelTargetORM.public_model_id)
        ).all()
    )
    return [
        target
        for target in targets
        if (target.public_model_id, target.upstream_model_id) not in owned
    ]


def remove_for_upstream_model(session: Session, upstream_model_id: str) -> list[PublicModelORM]:
    """Drop the managed auto row/target when its upstream model disappears.

    Only the still-managed direct alias found through the stable ownership key
    is removed. Hand-authored rows and detached/custom old auto rows are left
    alone (and hand_authored_references keeps the existing referenced-delete
    guard for them)."""
    upstream_model = session.get(UpstreamModelORM, upstream_model_id)
    if upstream_model is None:
        return []
    public = direct_public_model(session, upstream_model)
    if public is None:
        return []
    for target in _members_for(session, public.id):
        session.delete(target)
    session.delete(public)
    session.flush()
    return [public]


def sync_upstream_model_enabled(
    session: Session, upstream_model: UpstreamModelORM
) -> PublicModelORM | None:
    """让受管直连公开模型跟随上游模型的启用/关闭（W11 票 83 / A14）。

    「是不是直连别名」只由 direct_public_models 判定：stable source owner、
    auto_generated、当前规范名且只有一个成员指向它。手建公开模型、被人工改
    成 custom 的旧自动行都不动。关闭时记下 disabled_by_upstream，启用时只恢复
    这一类——操作员手动关闭的受管自动行在往返之后仍然保持关闭，但 ownership
    不变（仍是 internal 直连，而非 custom）。

    返回被改动的公开模型；无需改动时返回 None。
    """
    public = direct_public_model(session, upstream_model)
    if public is None:
        return None
    if upstream_model.enabled:
        if not public.disabled_by_upstream:
            return None
        public.enabled = True
        public.disabled_by_upstream = False
    else:
        if not public.enabled:
            # 已经关着（多半是操作员自己关的）：保留他的选择，不记连带标记。
            return None
        public.enabled = False
        public.disabled_by_upstream = True
    # 连带启停同样推进公开模型版本（先原子占用，再让上面的普通 flush 落字段）。
    bump(public)
    session.flush()
    return public
