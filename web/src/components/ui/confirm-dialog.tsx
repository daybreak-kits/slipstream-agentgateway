import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogBody,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  /** 确认按钮文案：必填，只写动词（如「删除」「重置密钥」「回滚」），不带「确认」前缀（规范 7.2）。 */
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void | Promise<void>;
  destructive?: boolean;
  /**
   * 强确认（规范 10.3）：影响面大的操作要求用户输入该短语（如「回滚」）才能提交。
   * 普通确认不传；传入时输入框带可见 label，输入不匹配前确认按钮保持禁用。
   */
  requireInput?: string;
  /**
   * 打开后的落焦点：cancel=取消，action=确认，input=强确认输入框。
   * 未显式指定时：强确认落输入框；其余一律先落「取消」，不再因非 destructive 默认到危险主操作。
   */
  initialFocus?: ConfirmInitialFocus;
}

export type ConfirmInitialFocus = "cancel" | "action" | "input";

/** ERR-01 / A11Y-03 的纯决策：强确认先聚焦输入；其余默认取消，显式值优先。 */
export function resolveConfirmInitialFocus(options: {
  destructive?: boolean;
  requireInput?: string;
  initialFocus?: ConfirmInitialFocus;
}): ConfirmInitialFocus {
  if (options.initialFocus) return options.initialFocus;
  if (options.requireInput !== undefined) return "input";
  return "cancel";
}

/**
 * AlertDialog 上的业务确认框：受控 open，危险动作复用 Button 的 danger 变体。
 * 动作按钮由 Radix 负责关闭，因此 onConfirm 只负责提交。
 *
 * 普通确认与强确认共用本组件：强确认多一个「输入对象名/短语」步骤（requireInput），
 * 不匹配时点击确认按钮不会关闭弹窗，避免误触执行不可逆操作。
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = "取消",
  onConfirm,
  destructive = false,
  requireInput,
  initialFocus,
}: ConfirmDialogProps) {
  const typedInputId = useId();
  const typedHintId = typedInputId + "-hint";
  const [typedValue, setTypedValue] = useState("");
  // 一次确认只发一次：连按 Enter/点击不会重复提交。
  const firedRef = useRef(false);
  useEffect(() => {
    if (open) firedRef.current = false;
    else setTypedValue("");
  }, [open]);

  const inputMatched = requireInput === undefined || typedValue.trim() === requireInput;

  const handleConfirm = () => {
    if (!inputMatched) return;
    if (firedRef.current) return;
    firedRef.current = true;
    void onConfirm();
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        className="max-w-md"
        initialFocus={resolveConfirmInitialFocus({ destructive, requireInput, initialFocus })}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description ? <AlertDialogDescription>{description}</AlertDialogDescription> : null}
        </AlertDialogHeader>
        {requireInput ? (
          <AlertDialogBody>
            <div className="space-y-1.5 text-left">
              <Label htmlFor={typedInputId} data-slot="confirm-dialog-require-label">
                输入「{requireInput}」以确认
              </Label>
              <Input
                id={typedInputId}
                data-slot="confirm-dialog-require-input"
                value={typedValue}
                onChange={(event) => setTypedValue(event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
              <p id={typedHintId} className="text-2xs text-faint">
                这是强确认：输入与「{requireInput}」一致后，「{confirmLabel}」按钮才可用。
              </p>
            </div>
          </AlertDialogBody>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel>{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction
            className={destructive ? buttonVariants({ variant: "danger" }) : undefined}
            onClick={handleConfirm}
            disabled={!inputMatched}
            // 禁用原因就写在输入框下方（规范 7.5「旁边或 title 写原因」）；title 兜住悬停场景。
            title={inputMatched ? undefined : "请先输入「" + requireInput + "」"}
            aria-describedby={inputMatched ? undefined : typedHintId}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
