import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { controlPlane } from "@/lib/control-plane";
import { toast } from "@/lib/notify";

import {
  PASSWORD_MIN_LENGTH,
  validatePasswordChange,
  type PasswordChangeInput,
  type PasswordChangeMode,
} from "./password-change";

interface ChangePasswordDialogProps {
  open: boolean;
  /** self = 验证旧密码的自助改密；descendant = 有 users:update 者给严格后代设置新密码。 */
  mode: PasswordChangeMode;
  /** 后代模式的被改密用户 id；self 模式不传。 */
  userId?: string;
  /** 弹窗标题/提示里的用户显示名。 */
  userName: string;
  onClose: () => void;
}

/**
 * 改密唯一入口（ADR-019 修订）：
 * - self：旧密码 + 新密码 + 确认，调 POST /api/v1/auth/change-password；
 * - descendant：新密码 + 确认，调 PUT /api/v1/users/{id}/password，后端只接受严格后代。
 * 不再生成一次性随机密码，也不展示后端生成的密码。
 */
export function ChangePasswordDialog({
  open,
  mode,
  userId,
  userName,
  onClose,
}: ChangePasswordDialogProps) {
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setOldPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setFormError(null);
  }, [open, mode, userId]);

  const save = useMutation({
    mutationFn: async (values: PasswordChangeInput): Promise<{ revoked_sessions: number }> => {
      if (values.mode === "self") {
        const result = await controlPlane.settings.changePassword({
          old_password: values.oldPassword,
          new_password: values.newPassword,
        });
        return { revoked_sessions: result.revoked_sessions };
      }
      if (userId === undefined) {
        throw new Error("缺少目标用户，无法设置新密码");
      }
      await controlPlane.users.setPassword(userId, { password: values.newPassword });
      return { revoked_sessions: 0 };
    },
    onSuccess: (result) => {
      const revoked = result.revoked_sessions;
      if (mode === "self") {
        toast.success("密码已修改", {
          description:
            revoked > 0 ? "已吊销其他 " + revoked + " 个会话，当前会话保留" : "当前会话保留",
        });
      } else {
        toast.success("新密码已设置", {
          description: "「" + userName + "」的已有会话已全部注销，请通知本人使用新密码登录。",
        });
      }
      onClose();
    },
    onError: (error) => setFormError(error.message),
  });

  const close = () => {
    if (save.isPending) return;
    setFormError(null);
    onClose();
  };

  const submit = () => {
    const error = validatePasswordChange({
      mode,
      oldPassword,
      newPassword,
      confirmPassword,
    });
    if (error !== null) {
      setFormError(error);
      return;
    }
    setFormError(null);
    save.mutate({ mode, oldPassword, newPassword, confirmPassword });
  };

  const filled =
    (mode === "descendant" || oldPassword !== "") && newPassword !== "" && confirmPassword !== "";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent className="max-w-md" onSubmit={submit} submitDisabled={save.isPending}>
        <DialogHeader>
          <DialogTitle>{mode === "self" ? "修改密码" : "设置新密码"}</DialogTitle>
          <DialogDescription>
            {mode === "self"
              ? "验证旧密码后设置新密码（至少 " +
                PASSWORD_MIN_LENGTH +
                " 位）；保存后其他已登录会话全部吊销，当前会话保留。"
              : "为「" +
                userName +
                "」设置新密码（至少 " +
                PASSWORD_MIN_LENGTH +
                " 位），不需要旧密码；保存后该账号的已有会话全部注销。"}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {formError !== null && (
            <Alert variant="destructive">
              <span>{formError}</span>
            </Alert>
          )}

          {mode === "self" && (
            <div className="space-y-1.5">
              <Label htmlFor="change-password-old">旧密码</Label>
              <Input
                id="change-password-old"
                type="password"
                autoComplete="current-password"
                value={oldPassword}
                onChange={(event) => {
                  setOldPassword(event.target.value);
                  if (formError !== null) setFormError(null);
                }}
                disabled={save.isPending}
              />
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="change-password-new">新密码</Label>
            <Input
              id="change-password-new"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(event) => {
                setNewPassword(event.target.value);
                if (formError !== null) setFormError(null);
              }}
              disabled={save.isPending}
            />
            <p className="text-2xs text-faint">
              至少 {PASSWORD_MIN_LENGTH} 位；建议混合大小写、数字与符号。
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="change-password-confirm">确认新密码</Label>
            <Input
              id="change-password-confirm"
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => {
                setConfirmPassword(event.target.value);
                if (formError !== null) setFormError(null);
              }}
              disabled={save.isPending}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={close} disabled={save.isPending}>
            取消
          </Button>
          <Button variant="primary" onClick={submit} disabled={!filled || save.isPending}>
            {save.isPending ? "保存中…" : "保存新密码"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
