import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { fmtMoney, fmtMs, fmtSignedMicro, parseYuanToMicro } from "@/lib/format";
import { usePermissions } from "@/lib/permissions";
import { isUncertainWriteError } from "@/lib/control-plane/errors";
import { submitRefund, useFundsWriteKey } from "@/lib/funds-write";
import {
  announceSaveApplied,
  announceSaveFailed,
  saveFailureReason,
} from "@/lib/save-feedback";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";
import {
  KIND_LABEL,
  LEDGER_KINDS,
  ledgerKindLabel,
  ledgerKindTone,
} from "@/components/governance/ledger-meta";
import type { LedgerEntryOut } from "@/generated/contract";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DEFAULT_PAGE_SIZE } from "@/lib/page-size";
import { Textarea } from "@/components/ui/textarea";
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

interface LedgerDrawerProps {
  userId: string | null;
  userName: string;
  onClose: () => void;
}

/** 账本抽屉里的退款：正金额退回一笔花费，写入 kind=refund 流水（票 63 甲-6）。 */
export function RefundDialog({
  userId,
  userName,
  round,
  onClose,
}: {
  userId: string;
  userName: string;
  /** 每次重新打开算新一轮：核对后重开是新的一笔退款，不复用上一轮的幂等键。 */
  round: number;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [touched, setTouched] = useState(false);
  const amountMicro = parseYuanToMicro(amount);
  // 审计 D2/F01：同一份退款（同轮、同用户、同金额、同备注）生成并复用同一个幂等键；
  // 内容变化或核对后重新打开（新一轮）换新键，键随第三次参数交给 users.refund。
  const idempotencyKey = useFundsWriteKey({
    operation: "refund",
    round,
    target: userId,
    amountMicro,
    note,
  });
  const refund = useMutation({
    mutationFn: (vars: { amountMicro: number; note: string; idempotencyKey: string }) =>
      submitRefund(controlPlane.users, { userId, ...vars }),
    onSuccess: (result) => {
      announceSaveApplied(
        "退款已入账，变动后余额 " + fmtMoney(result.balance_after_micro, "USD"),
      );
      void qc.invalidateQueries({ queryKey: ["user-ledger", userId] });
      void qc.invalidateQueries({ queryKey: ["admin-users-list"] });
      void qc.invalidateQueries({ queryKey: ["admin-user-tree"] });
      onClose();
    },
    onError: (error) => announceSaveFailed(error),
  });
  // 退款是资金写：超时、连接中断或 2xx 响应丢失都代表结果不确定，不能写「没有生效」，
  // 也不能原地立即重提；必须刷新核对后再决定（票 141 / 审计 D2/F01）。
  const uncertain = isUncertainWriteError(refund.error);
  const locked = refund.isPending || uncertain;
  const closeAndRefresh = () => {
    if (refund.error !== null) {
      refund.reset();
      void qc.invalidateQueries({ queryKey: ["user-ledger", userId] });
      void qc.invalidateQueries({ queryKey: ["admin-users-list"] });
      void qc.invalidateQueries({ queryKey: ["admin-user-tree"] });
    }
    onClose();
  };
  const guard = useDialogDraftGuard({
    // 结果不确定时关闭是恢复路径（刷新核对），不再用「放弃草稿」拦一次。
    dirty: !uncertain && (amount !== "" || note !== ""),
    onClose: closeAndRefresh,
    description: "退款弹窗里已填的金额与备注不会提交，关闭后将丢失。",
  });

  const submit = () => {
    setTouched(true);
    if (amountMicro === null || locked) return;
    refund.mutate({ amountMicro, note: note.trim(), idempotencyKey });
  };

  return (
    <>
      <Dialog
        open
        onOpenChange={(next) => {
          if (!next) guard.requestClose();
        }}
      >
        <DialogContent
          className="max-w-md"
          onSubmit={submit}
          submitDisabled={locked}
        >
          <DialogHeader>
            <DialogTitle>退款 · {userName}</DialogTitle>
            <DialogDescription>
              按正金额退回一笔花费，写入退款流水；退款后余额立即增加。
            </DialogDescription>
          </DialogHeader>

          <DialogBody>
            <div className="space-y-3">
              {refund.error !== null && (
                <Alert variant={uncertain ? "warning" : "danger"}>
                  <div className="col-start-2 flex flex-col items-start gap-2">
                    <span>{saveFailureReason(refund.error)}</span>
                    {uncertain && (
                      <Button variant="secondary" onClick={closeAndRefresh}>
                        刷新核对并关闭
                      </Button>
                    )}
                  </div>
                </Alert>
              )}

            <div className="space-y-1.5">
              <Label htmlFor="refund-amount">退款金额（元）</Label>
              <Input
                id="refund-amount"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                placeholder="例如 50.00"
                inputMode="decimal"
                disabled={locked}
                autoComplete="off"
              />
              {touched && amountMicro === null && (
                <p className="text-2xs text-danger-text">请输入大于 0 的金额，最多 6 位小数</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="refund-note">备注</Label>
              <Textarea
                id="refund-note"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="例如：调用失败退还"
                disabled={locked}
                maxLength={200}
              />
            </div>
          </div>
          </DialogBody>

          <DialogFooter className="items-center sm:justify-between">
            {uncertain ? (
              <p
                id="refund-submit-lock"
                className="text-2xs leading-snug text-warning-text sm:max-w-[60%]"
              >
                上次提交结果不确定：先点「刷新核对并关闭」核对余额与流水；重新打开退款弹窗后再发起新的一笔。
              </p>
            ) : (
              <span />
            )}
            <span className="flex items-center gap-2">
              <Button variant="secondary" onClick={guard.requestClose} disabled={refund.isPending}>
                取消
              </Button>
              <Button
                onClick={submit}
                disabled={locked || amountMicro === null}
                aria-describedby={uncertain ? "refund-submit-lock" : undefined}
                title={
                  uncertain
                    ? "上次提交结果不确定：先刷新核对余额与流水，重新打开退款弹窗后再提交"
                    : refund.isPending
                      ? "正在提交退款，等待服务端确认"
                      : undefined
                }
              >
                {refund.isPending ? "退款中…" : "确认退款"}
              </Button>
            </span>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.confirmNode}
    </>
  );
}

/** 余额流水抽屉（ADR-023：流水入口在用户管理）；账本类型/文案复用 governance/ledger-meta。 */
export function LedgerDrawer({ userId, userName, onClose }: LedgerDrawerProps) {
  const { can } = usePermissions();
  // 审计 A01 / ADR-070：退款是余额写入，只认授信权限 billing:credit。
  const canRefund = can("billing:credit");
  const [kind, setKind] = useState<string>(SELECT_ALL_VALUE);
  const [refundOpen, setRefundOpen] = useState(false);
  // 每次点「退款」打开都算新一轮：核对后重开是新的一笔，生成新幂等键（w5-d2-f01）。
  const [refundRound, setRefundRound] = useState(0);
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
        if (!next) {
          setRefundOpen(false);
          onClose();
        }
      }}
    >
      <SheetContent size="xl" className="min-h-0 gap-3 p-6" showCloseButton={false}>
        <SheetHeader className="shrink-0 p-0 pr-8">
          <SheetTitle>余额流水 · {userName}</SheetTitle>
          <SheetDescription>预付余额的全部入账/扣减记录；按服务端分页，最近在前。</SheetDescription>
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
            {canRefund ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setRefundRound((previous) => previous + 1);
                  setRefundOpen(true);
                }}
              >
                退款
              </Button>
            ) : null}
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

        {ledger.isError ? (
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
                {entries.map((entry: LedgerEntryOut) => (
                  <TR key={entry.id}>
                    <TD className="tnum whitespace-nowrap text-2xs">
                      {fmtMs(entry.created_at_ms)}
                    </TD>
                    <TD>
                      <Badge tone={ledgerKindTone(entry.kind)}>{ledgerKindLabel(entry.kind)}</Badge>
                    </TD>
                    <TD
                      className={
                        "tnum whitespace-nowrap text-right " +
                        (entry.delta_micro > 0 ? "text-success-text" : "text-title")
                      }
                    >
                      {fmtSignedMicro(entry.delta_micro, entry.currency)}
                    </TD>
                    <TD className="tnum whitespace-nowrap text-right">
                      {fmtMoney(entry.balance_after_micro, entry.currency)}
                    </TD>
                    <TD className="text-2xs text-body">{entry.note || "-"}</TD>
                    <TD className="text-2xs text-faint">{entry.created_by || "-"}</TD>
                  </TR>
                ))}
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
          onPageChange={(page) => setOffset((page - 1) * pageSize)}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setOffset(0);
          }}
        />
      </SheetContent>
      {refundOpen && userId !== null ? (
        <RefundDialog
          userId={userId}
          userName={userName}
          round={refundRound}
          onClose={() => setRefundOpen(false)}
        />
      ) : null}
    </Sheet>
  );
}
