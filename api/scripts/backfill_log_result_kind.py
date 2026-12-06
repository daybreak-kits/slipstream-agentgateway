"""回填网关用量事件的结果分类（W13 票 101 / ADR-053）。

分类规则只有一处（`l05_service.log_result`）：入库时已经算好，这个脚本只补历史行。
按 `(started_at_ms, event_id)` 升序分批（默认每批 5000 条），把 `request_attempts`
里该关联键的尝试事实并上请求自己的状态码与报错原文，重算 `result_kind`，只写不
一样的行。每批一个事务：某批失败就以非零退出码停下，重跑时没做完的部分接着做，
已经做完的部分不会再变（第二遍输出「更新 0 条」就是幂等的证据）。

结束时打印四类各多少条，以及「没有命中任何样例、靠兜底归到上游错误」的报错原文
分布。升级基座网关以后重跑一次，看这个分布就知道要不要补样例。

从 api 目录跑（脚本自己把 src 加进 sys.path，不需要 PYTHONPATH）：

    python scripts/backfill_log_result_kind.py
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


def backfill(session: Session, *, batch_size: int = BATCH_SIZE) -> BackfillReport:
    """Recompute result_kind for every event row; commits once per batch.

    The classification inputs are exactly the ones ingestion uses (the request's
    own http_status/error plus the request_attempts chain of its correlation
    key), so a second run changes nothing unless new attempt facts arrived.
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
            result = classify_log_result(
                http_status=int(row.http_status or 0),
                error=row.error or "",
                attempts=facts.get(row.correlation_key or "", ()),
            )
            report.scanned += 1
            report.counts[result.kind] = report.counts.get(result.kind, 0) + 1
            if result.unmatched_error:
                unmatched[result.unmatched_error] += 1
            if (row.result_kind or "") != result.kind:
                row.result_kind = result.kind
                report.updated += 1
        session.commit()
        if len(rows) < batch_size:
            break
    report.unmatched = dict(unmatched.most_common())
    return report


def _print_report(report: BackfillReport, database_url: str) -> None:
    print(f"库：{database_url}")
    print(f"扫描 {report.scanned} 条，更新 {report.updated} 条；分类统计：")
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
        help="控制面数据库；缺省用系统参数里的 database_url",
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=BATCH_SIZE,
        help=f"每批条数（默认 {BATCH_SIZE}）",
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
                report = backfill(session, batch_size=args.batch_size)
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
