import { useEffect, useState } from "react";

import { Alert } from "@/components/ui/alert";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SUSPEND_THRESHOLD_MICRO } from "@/generated/contract";
import { currencySymbol, fmtMoney, parseYuanToMicro } from "@/lib/format";
import { useFundsWriteKey } from "@/lib/funds-write";
import { SAVE_PENDING_LABEL, SaveSlowHint } from "@/lib/save-feedback";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";

const QUICK_AMOUNTS = ["100", "500", "1000", "5000"];

interface TopupDialogProps {
  userName: string;
  /** 资金操作对象键：单用户传 id，批量传选中 ids 的集合键；缺省回落到 userName。 */
  targetKey?: string;
  open: boolean;
  pending: boolean;
  /** 上一次提交结果不确定（超时/连接中断/响应丢失）：锁定确认按钮直到用户刷新核对（票 141 / w5-d2-f01）。 */
  submitLocked?: boolean;
  errorText: string | null;
  onClose: () => void;
  onSubmit: (values: { amountMicro: number; note: string; idempotencyKey: string }) => void;
}

/** 充值（ADR-023：充值入口在用户管理）：金额按元输入，提交折成 micro，写入账本。 */
export function TopupDialog({
  userName,
  targetKey,
  open,
  pending,
  submitLocked = false,
  errorText,
  onClose,
  onSubmit,
}: TopupDialogProps) {
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  /** 每次打开算新的一轮：同一个金额重开弹框是另一笔充值，不能复用上一轮的键。 */
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!open) return;
    setAmount("");
    setNote("");
    setRound((previous) => previous + 1);
  }, [open, userName]);

  const amountMicro = parseYuanToMicro(amount);
  const amountBlank = amount.trim() === "";
  // 票 69：按钮可以禁用，但原因必须写在按钮旁边，不能只靠「灰着」。
  const amountProblem =
    amountMicro !== null
      ? null
      : amountBlank
        ? "先填写充值金额，确认按钮才可用。"
        : "「" +
          amount.trim().slice(0, 20) +
          "」不是有效金额：请输入大于 0 的数字，最多 6 位小数，可带 ¥ / $ / CNY / USD。";

  // 填了金额/备注后 Esc/「取消」先确认放弃；结果不确定时关闭是「刷新核对」的恢复路径，不再拦。
  const guard = useDialogDraftGuard({
    dirty: !submitLocked && (amount !== "" || note !== ""),
    onClose,
    description: "充值弹框里已填的金额与备注不会提交，关闭后将丢失。",
  });

  // 票 172 / w5-d2-f01：同一轮同一对象、金额与备注没变就复用同一个幂等键，
  // 重试不会记两笔；内容一变或重新打开（新一轮）就换新键。
  const idempotencyKey = useFundsWriteKey({
    operation: "topup",
    round,
    target: targetKey ?? userName,
    amountMicro,
    note,
  });
  const locked = pending || submitLocked;

  const submit = () => {
    if (amountMicro === null || locked) return;
    onSubmit({ amountMicro, note: note.trim(), idempotencyKey });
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
          submitDisabled={pending || submitLocked}
        >
          <DialogHeader>
            <DialogTitle>充值 · {userName}</DialogTitle>
            <DialogDescription>
              充值会写入账本并下发基座网关；余额不足时调用返回 401，与密钥写错时的表现相同，充值回到{" "}
              {fmtMoney(SUSPEND_THRESHOLD_MICRO, "USD")} 以上后恢复。
            </DialogDescription>
          </DialogHeader>

          <DialogBody>
            <div className="space-y-3">
              {errorText !== null && (
                <Alert variant={submitLocked ? "warning" : "danger"}>
                  <span>{errorText}</span>
                </Alert>
              )}
              <SaveSlowHint pending={pending} />

              <div className="space-y-1.5">
                <Label htmlFor="topup-amount">充值金额（元）</Label>
                <Input
                  id="topup-amount"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  placeholder="例如 100.00"
                  inputMode="decimal"
                  disabled={locked}
                  autoComplete="off"
                  aria-invalid={amountProblem !== null}
                  aria-describedby={amountProblem !== null ? "topup-amount-problem" : undefined}
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  {QUICK_AMOUNTS.map((value) => (
                    <Button
                      key={value}
                      variant="secondary"
                      size="sm"
                      className="tnum"
                      disabled={locked}
                      onClick={() => setAmount(value)}
                    >
                      {currencySymbol("USD")}
                      {value}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="topup-note">备注</Label>
                <Textarea
                  id="topup-note"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="例如：11 月预充值 / 项目 A 专项额度"
                  disabled={locked}
                  maxLength={200}
                />
              </div>
            </div>
          </DialogBody>

          <DialogFooter className="items-center sm:justify-between">
            {submitLocked ? (
              <p
                id="topup-submit-lock"
                className="text-2xs leading-snug text-warning-text sm:max-w-[60%]"
              >
                上次提交结果不确定：先关闭窗口刷新核对余额与流水，重新打开后可提交新的一笔。
              </p>
            ) : amountProblem !== null ? (
              <p
                id="topup-amount-problem"
                className="text-2xs leading-snug text-danger-text sm:max-w-[60%]"
              >
                {amountProblem}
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
                loading={pending}
                loadingLabel={SAVE_PENDING_LABEL}
                disabled={pending || locked || amountMicro === null}
                aria-describedby={submitLocked ? "topup-submit-lock" : undefined}
                title={
                  submitLocked
                    ? "上次提交结果不确定：先关闭窗口刷新核对余额与流水，重新打开后再提交"
                    : pending
                      ? "正在提交充值，等待服务端确认"
                      : undefined
                }
              >
                确认充值
              </Button>
            </span>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.confirmNode}
    </>
  );
}
