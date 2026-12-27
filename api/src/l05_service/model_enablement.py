"""One write path for 启用/关闭 on model rows (W11 ticket 85 ①).

Three entry points used to mutate ``row.enabled`` themselves: the single
upstream-model PATCH, the model batch endpoint, and the public-model整页 save.
They disagreed on the side effects — the batch released the row cooldown while the
single PATCH kept it, only two of the three bumped the row version (a stale client
could therefore still pass optimistic locking after a batch write), and the
window-skip hint of a 启用 inside a periodic window was dropped by the batch
replace path. Everything now goes through :func:`set_model_enabled`.

Ruling (2026-12-05): 关闭 does not touch cooldown measures. ``closed`` already
wins over ``cooling`` when the availability snapshot is evaluated, and 启用
releases the cooldown anyway (``enable_model_availability``), so deleting rules on
the way into closed was an invisible side effect only the batch path had.

Public models have no cooldown concept (ADR-025): their enable/disable only clears
the upstream-cascade marker, releases nothing and still bumps the version.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from l04_repo.orm import PublicModelORM, UpstreamModelORM
from l05_service import auto_public
from l05_service.availability import (
    SCOPE_PUBLIC_MODEL,
    SCOPE_UPSTREAM_MODEL,
    enable_model_availability,
)
from l05_service.concurrency import claim_version

ModelRow = UpstreamModelORM | PublicModelORM


def model_scope(row: ModelRow) -> str:
    """Availability scope of one model row (upstream model vs public model)."""
    return SCOPE_UPSTREAM_MODEL if isinstance(row, UpstreamModelORM) else SCOPE_PUBLIC_MODEL


def set_model_enabled(
    session: Session,
    row: ModelRow,
    enabled: bool,
    *,
    now_ms: int | None = None,
    bump_version: bool = True,
) -> dict[str, Any] | None:
    """启用/关闭 one model row: the single write path for every entry point.

    Returns the window-skip hint of :func:`enable_model_availability` when the row
    was enabled inside one of its own periodic windows (GLOSSARY §3), else None.
    Bumps the row version exactly once, so the caller must not bump again for the
    same save — that is what keeps optimistic locking honest across the single,
    batch and整页 public-model paths.
    """
    # 先占用版本（SQLite/PG 条件/原子 UPDATE），再改业务列；后面的连带更新
    # 会 flush，不能等末尾才本地 bump。由已 claim_version 的整页保存调用时
    # bump_version=False，保证同一次保存只推进一次版本。
    if bump_version:
        claim_version(
            session,
            row,
            None,
            entity="上游模型" if isinstance(row, UpstreamModelORM) else "公开模型",
        )
    row.enabled = enabled
    if isinstance(row, UpstreamModelORM):
        # 直连公开模型跟着上游模型开关：关闭后公开模型仍显示启用、下发时却因为成员
        # 不可路由被静默丢掉（W11 票 83/84）。
        auto_public.sync_upstream_model_enabled(session, row)
    else:
        # 操作员显式开关过这一行，连带关系就结束了：之后上游模型的开关不再改它。
        row.disabled_by_upstream = False
    window_skip: dict[str, Any] | None = None
    if enabled:
        # 启用=解除关闭 + 解除托管冷却；周期窗口内仅跳过当前窗口（GLOSSARY §3）。
        window_skip = enable_model_availability(
            session, scope=model_scope(row), scope_id=row.id, now_ms=now_ms
        )
    return window_skip
