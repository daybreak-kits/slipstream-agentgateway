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
import { parseYuanToMicro } from "@/lib/format";
import { useIdempotencyKey } from "@/lib/idempotency-key";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";

import { BALANCE_ADJUST_ACTION_LABEL } from "./balance";

interface BalanceAdjustDialogProps {
  userName: string;
  open: boolean;
  pending: boolean;
  /** 上一次提交超时：结果不确定，锁定确认按钮直到用户刷新核对（票 141）。 */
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
  const invalid = touched && deltaMicro === null;

  // 填了金额/备注后 Esc/「取消」先确认放弃。
  const guard = useDialogDraftGuard({
    dirty: delta !== "" || note !== "",
    onClose,
    description: "调账弹框里已填的金额与备注不会提交，关闭后将丢失。",
  });

  // 票 172：金额与备注没变就复用同一个幂等键（重试不会记两笔），一变就换新键。
  const idempotencyKey = useIdempotencyKey(round + "|" + deltaMicro + "|" + note.trim());

  const submit = () => {
    setTouched(true);
    if (deltaMicro === null || deltaMicro === 0) return;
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
          submitDisabled={pending || submitLocked}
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
                disabled={pending}
                autoComplete="off"
              />
              {invalid && (
                <p className="text-2xs text-danger-text">
                  请输入有效的带符号金额（不为 0），最多 6 位小数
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
                disabled={pending}
                maxLength={200}
              />
            </div>
          </div>
          </DialogBody>

          <DialogFooter>
            <Button variant="secondary" onClick={guard.requestClose} disabled={pending}>
              取消
            </Button>
            <Button
              onClick={submit}
              disabled={pending || deltaMicro === null || deltaMicro === 0 || submitLocked}
              title={
                submitLocked
                  ? "上次提交超时：先关闭窗口刷新列表，核对余额与流水后再决定是否重试"
                  : undefined
              }
            >
              {pending ? "提交中…" : "确认调整"}
            </Button>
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
          if (deltaMicro === null || deltaMicro === 0) return;
          onSubmit({ deltaMicro, note: note.trim(), idempotencyKey });
        }}
      />
      {guard.confirmNode}
    </>
  );
}
