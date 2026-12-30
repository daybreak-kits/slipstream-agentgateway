import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { fmtMoney, fmtMs, fmtSignedMicro } from "@/lib/format";
import { balanceDeltaPresentation } from "@/lib/balance-direction";
import {
  KIND_LABEL,
  LEDGER_KINDS,
  ledgerKindLabel,
  ledgerKindTone,
} from "@/components/governance/ledger-meta";
import type { LedgerEntryOut } from "@/generated/contract";
import { Badge } from "@/components/ui/badge";
import { StaleDataNotice } from "@/components/admin/stale-data-notice";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { DEFAULT_PAGE_SIZE } from "@/lib/page-size";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Pagination } from "@/components/ui/pagination";
import { Table, TableWrap, TD, TH, THead, TR } from "@/components/ui/table";
import { controlPlane } from "@/lib/control-plane";
import { SELECT_ALL_VALUE } from "@/lib/select-sentinels";
import { hasMoreFromNextOffset } from "@/lib/table-server";

interface LedgerDrawerProps {
  userId: string | null;
  userName: string;
  onClose: () => void;
}

/**
 * 余额流水抽屉（ADR-023：流水入口在用户管理）；账本类型/文案复用 governance/ledger-meta。
 *
 * 只读查看：既有的 kind=refund 流水按「历史退款（只读）」展示，可筛选查看但不提供任何
 * 新建通道。新的余额增减统一由用户列表的通用「调账」（正负均可、billing:credit）
 * 写入 kind=adjust，与充值、消费共用同一本账与同一套日志。
 */
export function LedgerDrawer({ userId, userName, onClose }: LedgerDrawerProps) {
  const [kind, setKind] = useState<string>(SELECT_ALL_VALUE);
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const ledger = useQuery({
    queryKey: ["user-ledger", userId, kind, offset, pageSize],
    queryFn: async () =>
      controlPlane.users.ledger(userId ?? "", {
        pageSize,
        offset,
        ...(kind === SELECT_ALL_VALUE ? {} : { filters: { kind } }),
      }),
    enabled: userId !== null,
    placeholderData: keepPreviousData,
  });

  const entries = ledger.data?.items ?? [];
  const total = ledger.data?.total ?? 0;
  const totalCapped = ledger.data?.total_capped ?? false;

  return (
    <Sheet
      open={userId !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <SheetContent size="xl" className="min-h-0 gap-3 p-6" showCloseButton={false}>
        <SheetHeader className="shrink-0 p-0 pr-8">
          <SheetTitle>余额流水 · {userName}</SheetTitle>
          <SheetDescription>
            预付余额的全部入账/扣减记录（历史退款仅只读展示）；按服务端分页，最近在前。
          </SheetDescription>
        </SheetHeader>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Select
            value={kind}
            onValueChange={(value) => {
              setKind(value);
              setOffset(0);
            }}
          >
            <SelectTrigger className="w-40">
              <SelectValue placeholder="全部类型" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={SELECT_ALL_VALUE}>全部类型</SelectItem>
              {LEDGER_KINDS.map((item) => (
                <SelectItem key={item} value={item}>
                  {KIND_LABEL[item]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-2xs text-faint">
            共{" "}
            <span className="tnum">
              {total}
              {totalCapped ? "+" : ""}
            </span>{" "}
            条
          </span>
          <div className="ml-auto flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void ledger.refetch()}
              disabled={ledger.isFetching}
            >
              {ledger.isFetching ? "刷新中…" : "刷新"}
            </Button>
          </div>
          <Button variant="secondary" size="sm" onClick={onClose}>
            关闭
          </Button>
        </div>

        {ledger.isError && ledger.data !== undefined ? (
          <StaleDataNotice
            what="余额流水"
            onRetry={() => void ledger.refetch()}
            retrying={ledger.isFetching}
          />
        ) : null}

        {ledger.isError && ledger.data === undefined ? (
          <p className="min-h-0 flex-1 overflow-y-auto text-2xs text-danger-text">
            账本读取失败：{(ledger.error as Error).message}（可点「刷新」重试）
          </p>
        ) : ledger.isPending ? (
          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto">
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} className="h-7 w-full" />
            ))}
          </div>
        ) : entries.length === 0 ? (
          <Empty
            className="min-h-0 flex-1 overflow-y-auto"
            text={kind === SELECT_ALL_VALUE ? "该用户还没有账本记录" : "该类型下没有记录"}
          />
        ) : (
          <TableWrap className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border">
            <Table>
              <THead>
                <TR>
                  <TH>时间</TH>
                  <TH>类型</TH>
                  <TH className="text-right">变动</TH>
                  <TH className="text-right">变动后余额</TH>
                  <TH>备注</TH>
                  <TH>操作人</TH>
                </TR>
              </THead>
              <tbody>
                {entries.map((entry: LedgerEntryOut) => {
                  const delta = balanceDeltaPresentation(entry.delta_micro);
                  const DirectionIcon = delta.Icon;
                  return (
                    <TR key={entry.id}>
                      <TD className="tnum whitespace-nowrap text-2xs">
                        {fmtMs(entry.created_at_ms)}
                      </TD>
                      <TD>
                        <Badge tone={ledgerKindTone(entry.kind)}>
                          {ledgerKindLabel(entry.kind)}
                        </Badge>
                      </TD>
                      <TD
                        className={"tnum whitespace-nowrap text-right " + delta.colorClass}
                        data-balance-direction={delta.direction}
                        title={delta.label}
                      >
                        <span className="inline-flex items-center justify-end gap-1">
                          <DirectionIcon
                            aria-hidden="true"
                            className="h-3.5 w-3.5 shrink-0"
                            data-balance-direction-icon={delta.direction}
                          />
                          <span>{fmtSignedMicro(entry.delta_micro, entry.currency)}</span>
                        </span>
                      </TD>
                      <TD className="tnum whitespace-nowrap text-right">
                        {fmtMoney(entry.balance_after_micro, entry.currency)}
                      </TD>
                      <TD className="text-2xs text-body">{entry.note || "-"}</TD>
                      <TD className="text-2xs text-faint">{entry.created_by || "-"}</TD>
                    </TR>
                  );
                })}
              </tbody>
            </Table>
          </TableWrap>
        )}

        <Pagination
          className="shrink-0"
          page={Math.floor(offset / pageSize) + 1}
          pageSize={pageSize}
          total={total}
          totalCapped={totalCapped}
          hasMore={hasMoreFromNextOffset(ledger.data)}
          onPageChange={(page) => setOffset((page - 1) * pageSize)}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setOffset(0);
          }}
        />
      </SheetContent>
    </Sheet>
  );
}
