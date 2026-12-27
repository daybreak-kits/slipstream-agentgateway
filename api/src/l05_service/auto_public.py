"""Auto-expose every upstream model under <upstream>/<model>.

W9 decision: an upstream model is directly callable without a hand-authored
public model. The name is deterministic because upstream names are unique; the
row is marked auto_generated so the console can badge it and deletion can clean
it up without touching user-authored public models.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from typing import Literal

from sqlalchemy import or_, select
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


PublicState = Literal["public", "internal", "custom"]


def public_state(direct: PublicModelORM | None) -> PublicState:
    """直连别名的启用情况 → 上游模型行上的公开状态（W11 票 83）。

    custom 表示「没有可切换的直连别名」（没生成、被删、或被改成多成员组合），
    前端据此置灰，让操作员去公开模型页管理。
    """
    if direct is None:
        return "custom"
    return "public" if direct.enabled else "internal"


def direct_public_models(
    session: Session,
    upstreams: Mapping[str, UpstreamORM],
    models: Sequence[UpstreamModelORM],
) -> dict[str, PublicModelORM]:
    """一批上游模型 → 各自的直连公开模型（W11 票 83）。

    判定的唯一实现：auto_generated、名字等于 <上游>/<模型>、且恰好一个成员正好
    指向它。被删成员、被改成多成员组合、或被手建模型占用名字的行都不算直连别名
    （不返回）。一次查询取候选行与成员，列表页不逐行查库。
    """
    wanted = {
        auto_public_name(upstreams[model.upstream_id].name, model.name): model.id
        for model in models
        if model.upstream_id in upstreams
    }
    if not wanted:
        return {}
    candidates = list(
        session.scalars(
            select(PublicModelORM).where(
                PublicModelORM.name.in_(list(wanted)),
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
        row_members = members.get(row.id, [])
        model_id = wanted[row.name]
        if len(row_members) == 1 and row_members[0].upstream_model_id == model_id:
            found[model_id] = row
    return found


def direct_public_model(
    session: Session, upstream_model: UpstreamModelORM
) -> PublicModelORM | None:
    """一条上游模型的直连公开模型；没有可切换对象时返回 None。"""
    upstream = session.get(UpstreamORM, upstream_model.upstream_id)
    if upstream is None:
        return None
    return direct_public_models(session, {upstream.id: upstream}, [upstream_model]).get(
        upstream_model.id
    )


def ensure_auto_public_model(
    session: Session, upstream_model: UpstreamModelORM, *, actor: str = ""
) -> PublicModelORM:
    """Create (or reuse) the direct-call public model for one upstream model.

    Idempotent. If a hand-authored public model already has the deterministic
    name and already routes to this model, it is reused untouched; if the name is
    taken by an unrelated hand-authored row we fail loudly instead of silently
    hijacking it (the upstream/model name pair generates a predictable name, so a
    collision is a real namespace conflict).
    """
    upstream = session.get(UpstreamORM, upstream_model.upstream_id)
    if upstream is None:
        raise AppError(ErrorCode.NOT_FOUND, f"上游渠道不存在：{upstream_model.upstream_id}")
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
            created_at_ms=now_ms(),
        )
        session.add(public)
        session.flush()
    elif _target(session, public.id, upstream_model.id) is None:
        if not public.auto_generated:
            raise AppError(
                ErrorCode.CONFLICT,
                f"公开模型名称已被手建模型占用: {name}",
                details={"name": name, "public_model_id": public.id},
            )
    if _target(session, public.id, upstream_model.id) is None:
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
            # public model can legitimately occupy the deterministic name.
            # Creation paths still surface the conflict; startup only logs it.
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


def rename_for_upstream_model(
    session: Session,
    upstream_model: UpstreamModelORM,
    *,
    old_model_name: str,
) -> PublicModelORM | None:
    """Keep the direct-call name in sync when an upstream model is renamed.

    Only auto-generated rows are touched. A hand-authored row at the old name is
    left alone (it is an alias the operator chose), so the new direct-call name
    will be created lazily on the next ensure call.
    """
    if old_model_name == upstream_model.name:
        return None
    upstream = session.get(UpstreamORM, upstream_model.upstream_id)
    if upstream is None:
        return None
    old_name = auto_public_name(upstream.name, old_model_name)
    public = _find_by_name(session, old_name)
    if public is None or not public.auto_generated:
        return None
    new_name = auto_public_name(upstream.name, upstream_model.name)
    existing = _find_by_name(session, new_name)
    if existing is not None and existing.id != public.id:
        raise AppError(
            ErrorCode.CONFLICT,
            f"公开模型名称已被占用: {new_name}",
            details={"name": new_name, "public_model_id": existing.id},
        )
    public.name = new_name
    # 连带改名也是公开模型的可编辑字段写入：原子推进它的版本，旧页面保存
    # 会得到 409 而不是悄悄覆盖直连名称。
    bump(public)
    session.flush()
    return public


def hand_authored_references(
    session: Session, upstream_model_ids: Sequence[str]
) -> list[ModelTargetORM]:
    """Member rows still pointing at these upstream models via a hand-authored row.

    The auto-generated direct-call member is what remove_for_upstream_model prunes,
    so it must not block a delete; a member whose public model row is gone counts
    as hand-authored (conservative: a dangling reference still needs a human).
    Read-only; callers use the first row to phrase the 409.
    """
    ids = list(upstream_model_ids)
    if not ids:
        return []
    statement = (
        select(ModelTargetORM)
        .outerjoin(PublicModelORM, PublicModelORM.id == ModelTargetORM.public_model_id)
        .where(
            ModelTargetORM.upstream_model_id.in_(ids),
            or_(PublicModelORM.id.is_(None), PublicModelORM.auto_generated.is_(False)),
        )
        .order_by(ModelTargetORM.upstream_model_id, ModelTargetORM.public_model_id)
    )
    return list(session.scalars(statement).all())


def remove_for_upstream_model(session: Session, upstream_model_id: str) -> list[PublicModelORM]:
    """Drop the auto row/target when its upstream model disappears.

    Only rows with auto_generated=True are removed. A hand-authored public model
    that still points at the model is left alone (and the caller keeps its
    existing referenced-delete guard).
    """
    removed: list[PublicModelORM] = []
    targets = list(
        session.scalars(
            select(ModelTargetORM).where(ModelTargetORM.upstream_model_id == upstream_model_id)
        ).all()
    )
    for target in targets:
        public = session.get(PublicModelORM, target.public_model_id)
        if public is None or not public.auto_generated:
            continue
        session.delete(target)
        remaining = session.scalars(
            select(ModelTargetORM).where(
                ModelTargetORM.public_model_id == public.id,
                ModelTargetORM.id != target.id,
            )
        ).first()
        if remaining is None:
            session.delete(public)
            removed.append(public)
    session.flush()
    return removed


def sync_upstream_model_enabled(
    session: Session, upstream_model: UpstreamModelORM
) -> PublicModelORM | None:
    """让直连公开模型跟随上游模型的启用/关闭。

    只处理「这条自动行就是这个模型的直连名」：auto_generated、名字等于
    <上游>/<模型>、且只有一个成员正好指向它。手建公开模型、或被人工改过成员的
    自动行都不动。关闭时记下 disabled_by_upstream，启用时只恢复这一类——操作员
    手动关闭的自动行在往返之后仍然保持关闭。

    返回被改动的公开模型；无需改动时返回 None。
    """
    # 「是不是直连别名」只由 direct_public_models 判定：列表行上的公开状态与这里
    # 的连带更新必须是同一个答案（W11 票 83）。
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
