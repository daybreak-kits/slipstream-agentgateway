import { useEffect, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { fmtSignedMicro, parseYuanToMicro } from "@/lib/format";
import { balanceDeltaPresentation } from "@/lib/balance-direction";
import { useFundsWriteKey } from "@/lib/funds-write";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";

import { BALANCE_ADJUST_ACTION_LABEL } from "./balance";

interface BalanceAdjustDialogProps {
  userName: string;
  /** 资金操作对象键（用户 id）；缺省回落到 userName。 */
  targetKey?: string;
  open: boolean;
  pending: boolean;
  /** 上一次提交结果不确定（超时/连接中断/响应丢失）：锁定确认按钮直到用户刷新核对。 */
  submitLocked?: boolean;
  errorText: string | null;
  onClose: () => void;
  onSubmit: (values: { deltaMicro: number; note: string; idempotencyKey: string }) => void;
}

/** 输入带符号金额（元），折成带符号 micro；非法输入回 null（$、¥ 前缀由 format 负责剥）。 */
function parseSignedYuanToMicro(input: string): number | null {
  const text = input.trim();
  if (text === "" || text === "-" || text === "+") return null;
  const negative = text.startsWith("-");
  const magnitude = negative ? text.slice(1) : text.replace(/^\+/, "");
  const micro = parseYuanToMicro(magnitude);
  if (micro === null) return null;
  return negative ? -micro : micro;
}

/**
 * 调账（POST /api/v1/users/{id}/balance/adjust）：delta 可正可负，写入账本；
 * 与充值（只进不出）分开，用于纠错/回收等场景。界面名统一「调账」（票 157）。
 */
export function BalanceAdjustDialog({
  userName,
  targetKey,
  open,
  pending,
  submitLocked = false,
  errorText,
  onClose,
  onSubmit,
}: BalanceAdjustDialogProps) {
  const [delta, setDelta] = useState("");
  const [note, setNote] = useState("");
  const [touched, setTouched] = useState(false);
  /** 每次打开算新的一轮：同一个金额重开弹框是另一笔调整，不能复用上一轮的键。 */
  const [round, setRound] = useState(0);
  // 票 140：扣减（负数）会把余额扣成负数，提交前先确认。
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDelta("");
    setNote("");
    setTouched(false);
    setRound((previous) => previous + 1);
  }, [open, userName]);

  const deltaMicro = parseSignedYuanToMicro(delta);
  // parseSignedYuanToMicro 对 0/空/非法文本都返回 null：非零校验与按钮禁用原因共用一份文案。
  const invalid = touched && deltaMicro === null;
  const invalidReason = "请输入有效的带符号金额（不为 0），最多 6 位小数";
  // 前端仅做方向提示：增加走成功绿+上行图标，扣减走危险红+下行图标；符号与文字同时可辨。
  const deltaDirection =
    deltaMicro !== null && deltaMicro !== 0 ? balanceDeltaPresentation(deltaMicro) : null;
  const DeltaDirectionIcon = deltaDirection?.Icon;

  // 填了金额/备注后 Esc/「取消」先确认放弃；结果不确定时关闭是刷新核对的恢复路径。
  const guard = useDialogDraftGuard({
    dirty: !submitLocked && (delta !== "" || note !== ""),
    onClose,
    description: "调账弹框里已填的金额与备注不会提交，关闭后将丢失。",
  });

  // 票 172 / w5-d2-f01：同一轮同一对象、金额与备注没变就复用同一个幂等键；
  // 内容或轮次一变就换新键。
  const idempotencyKey = useFundsWriteKey({
    operation: "adjust",
    round,
    target: targetKey ?? userName,
    amountMicro: deltaMicro,
    note,
  });
  const locked = pending || submitLocked;

  const submit = () => {
    setTouched(true);
    if (deltaMicro === null || deltaMicro === 0 || locked) return;
    if (deltaMicro < 0) {
      setConfirmOpen(true);
      return;
    }
    onSubmit({ deltaMicro, note: note.trim(), idempotencyKey });
  };

  return (
    <>
      <Dialog
        open={open}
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
            <DialogTitle>{BALANCE_ADJUST_ACTION_LABEL} · {userName}</DialogTitle>
            <DialogDescription>
              输入带符号金额：正数入账、负数扣减；扣减可把余额变为负数。
            </DialogDescription>
          </DialogHeader>

          <DialogBody>
            <div className="space-y-3">
              {errorText !== null && (
              <Alert variant={submitLocked ? "warning" : "danger"}>
                <span>{errorText}</span>
              </Alert>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="adjust-delta">调整金额（元，可正可负）</Label>
              <Input
                id="adjust-delta"
                value={delta}
                onChange={(event) => setDelta(event.target.value)}
                placeholder="例如 -50.00"
                inputMode="decimal"
                disabled={locked}
                autoComplete="off"
              />
              {invalid && (
                <p id="adjust-delta-error" className="text-2xs text-danger-text">
                  {invalidReason}
                </p>
              )}
              {deltaDirection !== null && DeltaDirectionIcon !== undefined && (
                <p
                  role="status"
                  className={"flex items-center gap-1 text-2xs " + deltaDirection.colorClass}
                  data-balance-direction={deltaDirection.direction}
                >
                  <DeltaDirectionIcon
                    aria-hidden="true"
                    className="h-3.5 w-3.5 shrink-0"
                    data-balance-direction-icon={deltaDirection.direction}
                  />
                  <span>
                    {deltaDirection.label}：
                    <span className="tnum">{fmtSignedMicro(deltaMicro ?? 0, "USD")}</span>
                  </span>
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="adjust-note">备注</Label>
              <Textarea
                id="adjust-note"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="例如：线下对账纠错"
                disabled={locked}
                maxLength={200}
              />
            </div>
          </div>
          </DialogBody>

          <DialogFooter className="items-center sm:justify-between">
            {submitLocked ? (
              <p
                id="adjust-submit-lock"
                className="text-2xs leading-snug text-warning-text sm:max-w-[60%]"
              >
                上次提交结果不确定：先关闭窗口刷新核对余额与流水，重新打开后可提交新的一笔。
              </p>
            ) : (
              <span />
            )}
            <span className="flex items-center gap-2">
              <Button variant="secondary" onClick={guard.requestClose} disabled={pending}>
                取消
              </Button>
              <Button
                onClick={submit}
                disabled={locked || deltaMicro === null || deltaMicro === 0}
                aria-describedby={
                  submitLocked
                    ? "adjust-submit-lock"
                    : invalid
                      ? "adjust-delta-error"
                      : undefined
                }
                title={
                  submitLocked
                    ? "上次提交结果不确定：先关闭窗口刷新核对余额与流水，重新打开后再提交"
                    : pending
                      ? "正在提交调账，等待服务端确认"
                      : deltaMicro === null && touched
                        ? invalidReason
                        : undefined
                }
              >
                {pending ? "提交中…" : "确认调整"}
              </Button>
            </span>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="扣减余额？"
        description="这笔调整是扣减（负数），会立即记入余额流水。余额流水只追加、不改写；写错只能再记一条反向调整冲正。"
        confirmLabel="记账"
        destructive
        onConfirm={() => {
          if (deltaMicro === null || deltaMicro === 0 || locked) return;
          onSubmit({ deltaMicro, note: note.trim(), idempotencyKey });
        }}
      />
      {guard.confirmNode}
    </>
  );
}
