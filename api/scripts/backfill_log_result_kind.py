"""回填网关用量事件的结果分类（W13 票 101 / ADR-053）。

分类规则只有一处（`l05_service.log_result`）：入库时已经算好，这个脚本只补历史行。
按 `(started_at_ms, event_id)` 升序分批（默认每批 5000 条），把 `request_attempts`
里该关联键的尝试事实并上请求自己的状态码与报错原文，重算 `result_kind`。

两个口径（票 101 回执第 5 条）：

- **默认只补空值**：只写 `result_kind` 为空的行；已分类的行保留原值，只计数、不覆盖。
  尝试链有保留期（`l05_service.attempts.cleanup_expired_attempts`），用量事件活得比
  它久：重跑默认口径不会把靠尝试链判出来的分类算回空串。
- **`--all` 显式全量重算**：每一行都重算并覆盖，供升级基座网关之后修错用；代价是
  尝试链已被清理的行会退回不归类。

每批一个事务：某批失败就以非零退出码停下，重跑时没做完的部分接着做，已经做完的部分
不会再变（第二遍默认口径输出「更新 0 条」就是幂等的证据）。

结束时打印四类各多少条（按回填后的库）、本次保留了多少已分类行，以及「没有命中任何
样例、靠兜底归到上游错误」的报错原文分布（只统计这一遍真正重算的行）。升级基座网关
以后用 `--all` 重跑一次，看这个分布就知道要不要补样例。

从 api 目录跑（脚本自己把 src 加进 sys.path，不需要 PYTHONPATH）：

    python scripts/backfill_log_result_kind.py                # 只补空值
    python scripts/backfill_log_result_kind.py --all          # 全量重算
    python scripts/backfill_log_result_kind.py --database-url sqlite:///./.data_store/slipstream.db
"""

from __future__ import annotations

import argparse
import sys
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from sqlalchemy import and_, or_, select  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from l01_core.settings import get_settings  # noqa: E402
from l04_repo.base import make_engine, make_sessionmaker  # noqa: E402
from l04_repo.orm import GatewayUsageEventORM  # noqa: E402
from l05_service.log_result import RESULT_KINDS, classify_log_result  # noqa: E402
from l05_service.usage_ingest import attempt_facts_by_key  # noqa: E402

#: 一批 5000 条：一条 IN (...) 语句取整批的尝试链，一个事务写完。
BATCH_SIZE = 5000

#: 空串是「不归类」，与三个分类一起凑成四类。
ALL_KINDS = ("", *RESULT_KINDS)


@dataclass(slots=True)
class BackfillReport:
    """一次回填的结果：更新了几行、四类各多少条、兜底原文的分布。"""

    scanned: int = 0
    updated: int = 0
    #: 默认口径下原样保留的已分类行（不重算、不覆盖，只计进四类统计）。
    preserved: int = 0
    counts: dict[str, int] = field(default_factory=lambda: {kind: 0 for kind in ALL_KINDS})
    #: 「对不上任何样例、靠第 2 步兜底归到上游错误」的原文 -> 行数。
    unmatched: dict[str, int] = field(default_factory=dict)


def _next_batch_statement(batch_size: int, cursor: tuple[int, str] | None):
    """One keyset page in (started_at_ms, event_id) order.

    Keyset paging, not OFFSET: the batch writes result_kind on the rows it just
    read, and re-running the script must never skip or repeat a row because of
    rows shifting underneath it.
    """
    statement = (
        select(GatewayUsageEventORM)
        .order_by(GatewayUsageEventORM.started_at_ms, GatewayUsageEventORM.event_id)
        .limit(batch_size)
    )
    if cursor is not None:
        started_at_ms, event_id = cursor
        statement = statement.where(
            or_(
                GatewayUsageEventORM.started_at_ms > started_at_ms,
                and_(
                    GatewayUsageEventORM.started_at_ms == started_at_ms,
                    GatewayUsageEventORM.event_id > event_id,
                ),
            )
        )
    return statement


def backfill(
    session: Session, *, batch_size: int = BATCH_SIZE, recalculate_all: bool = False
) -> BackfillReport:
    """Fill empty result_kind values; commits once per batch.

    Default (ticket 101 receipt, item 5): only rows whose result_kind is empty are
    written — a classified row keeps its stored value and is counted as preserved.
    That protects classifications derived from the request_attempts chain, which
    has a retention period shorter than the event table: recomputing those rows
    later would silently roll them back to "unclassified".

    recalculate_all=True (`--all`) rewrites every row, which is what repairs
    classes after a gateway upgrade changed the error wording — at the documented
    cost that rows whose attempt chain expired fall back to "unclassified".

    The classification inputs are exactly the ones ingestion uses (the request's
    own http_status/error plus the request_attempts chain of its correlation
    key), so a run changes nothing unless the row was empty or facts arrived.
    """
    report = BackfillReport()
    unmatched: Counter[str] = Counter()
    cursor: tuple[int, str] | None = None
    while True:
        rows = session.scalars(_next_batch_statement(batch_size, cursor)).all()
        if not rows:
            break
        # The next page starts after the last row READ, captured before the
        # commit expires the instances.
        cursor = (int(rows[-1].started_at_ms or 0), rows[-1].event_id)
        facts = attempt_facts_by_key(session, (row.correlation_key for row in rows))
        for row in rows:
            report.scanned += 1
            stored = row.result_kind or ""
            # Default caliber: classified rows are facts already on record, so they
            # are neither recomputed nor overwritten (item 5 of the ticket 101
            # receipt). Counting the stored value keeps the printed four-class
            # totals describing the table after the run.
            if stored and not recalculate_all:
                report.preserved += 1
                report.counts[stored] = report.counts.get(stored, 0) + 1
                continue
            result = classify_log_result(
                http_status=int(row.http_status or 0),
                error=row.error or "",
                attempts=facts.get(row.correlation_key or "", ()),
            )
            report.counts[result.kind] = report.counts.get(result.kind, 0) + 1
            if result.unmatched_error:
                unmatched[result.unmatched_error] += 1
            if stored != result.kind:
                row.result_kind = result.kind
                report.updated += 1
        session.commit()
        if len(rows) < batch_size:
            break
    report.unmatched = dict(unmatched.most_common())
    return report


def _print_report(report: BackfillReport, database_url: str) -> None:
    print(f"库：{database_url}")
    print(
        f"扫描 {report.scanned} 条，更新 {report.updated} 条，"
        f"保留已分类 {report.preserved} 条；分类统计："
    )
    for kind in ALL_KINDS:
        print(f"  {report.counts.get(kind, 0):>6}  {kind or '(不归类)'}")
    if not report.unmatched:
        print("对不上样例、靠兜底归到上游错误的原文：无")
        return
    print("对不上样例、靠兜底归到上游错误的原文（升级基座网关后看这里）：")
    for text, count in report.unmatched.items():
        print(f"  {count:>6}  {text}")


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="回填网关用量事件的结果分类（ADR-053）")
    parser.add_argument(
        "--database-url",
        default="",
        help="用户平台数据库；缺省用系统参数里的 database_url",
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=BATCH_SIZE,
        help=f"每批条数（默认 {BATCH_SIZE}）",
    )
    parser.add_argument(
        "--all",
        dest="recalculate_all",
        action="store_true",
        help="全量重算：连已分类的行也重算覆盖（默认只补空值，不覆盖已分类行）",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    database_url = args.database_url or get_settings().database_url
    try:
        engine = make_engine(database_url)
        try:
            session = make_sessionmaker(engine)()
            try:
                report = backfill(
                    session,
                    batch_size=args.batch_size,
                    recalculate_all=args.recalculate_all,
                )
            finally:
                session.close()
        finally:
            engine.dispose()
    except Exception as exc:  # 脚本的契约是停下并非零退出，不是抛栈
        print(f"回填失败：{exc}", file=sys.stderr)
        return 1
    _print_report(report, database_url)
    return 0


if __name__ == "__main__":
    sys.exit(main())
