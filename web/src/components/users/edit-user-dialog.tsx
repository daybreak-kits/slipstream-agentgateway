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
import { ConflictNotice } from "@/components/ui/conflict-notice";
import { DirtyField, DirtySaveButton, DirtySummary } from "@/components/ui/dirty-field";
import { RequiredFieldsNote, RequiredMark } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ACTION_ICONS } from "@/lib/icons";
import { SAVE_PENDING_LABEL } from "@/lib/save-feedback";
import { SELECT_NONE_VALUE } from "@/lib/select-sentinels";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";
import { useDirtyFields } from "@/lib/use-dirty-fields";
import type { UserTreeNode } from "@/types";

export interface EditUserValues {
  name: string;
  role: string;
  parentUserId: string | null;
  status: "active" | "disabled";
}

interface EditUserDialogProps {
  user: UserTreeNode | null;
  open: boolean;
  pending: boolean;
  errorText: string | null;
  /** 票 51：409 的版本/重名冲突（由 ConflictNotice 展示）。 */
  conflictError?: unknown;
  onReload?: () => void;
  reloading?: boolean;
  roles: Array<{ key: string; name: string }>;
  parents: Array<{ id: string; name: string; depth: number }>;
  /** 层级根（通常是初始管理用户）：后端拒绝关闭，前端给提示 */
  rootIds: readonly string[];
  onClose: () => void;
  onSubmit: (values: EditUserValues) => void;
}

/** 编辑用户：用户名称/角色/上级/状态；登录帐户不可改（ADR-019），只读展示。 */
export function EditUserDialog({
  user,
  open,
  pending,
  errorText,
  conflictError,
  onReload,
  reloading = false,
  roles,
  parents,
  rootIds,
  onClose,
  onSubmit,
}: EditUserDialogProps) {
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [parentId, setParentId] = useState<string>(SELECT_NONE_VALUE);
  const [status, setStatus] = useState<"active" | "disabled">("active");
  const [nameTouched, setNameTouched] = useState(false);

  const isOpen = open && user !== null;
  useEffect(() => {
    if (!isOpen || user === null) return;
    setName(user.name);
    setRole(user.role);
    setParentId(user.parent_user_id ?? SELECT_NONE_VALUE);
    setStatus(user.status === "disabled" ? "disabled" : "active");
    setNameTouched(false);
  }, [isOpen, user]);

  // 角色列表异步到达（或当前角色已不在可选列表）时兜底
  useEffect(() => {
    if (!isOpen) return;
    if (role === "" || !roles.some((item) => item.key === role)) {
      setRole(roles[0]?.key ?? "customer");
    }
  }, [isOpen, roles, role]);

  // baseline = 打开时的快照；role 与打开 effect 用同一兜底值，避免「角色已不在可选列表」
  // 被误判为脏（effect 会把 role 自动改成 roles[0]）。
  const baselineRole =
    user !== null && roles.some((item) => item.key === user.role)
      ? user.role
      : (roles[0]?.key ?? user?.role ?? "");
  const baseline =
    isOpen && user !== null
      ? {
          name: user.name,
          role: baselineRole,
          parentId: user.parent_user_id ?? SELECT_NONE_VALUE,
          status: user.status === "disabled" ? ("disabled" as const) : ("active" as const),
        }
      : null;
  const { dirtyCount, isDirty, isDirtyField } = useDirtyFields(baseline, {
    name,
    role,
    parentId,
    status,
  });

  const resetField = (field: "name" | "role" | "parentId" | "status") => {
    if (!baseline) return;
    if (field === "name") setName(baseline.name);
    else if (field === "role") setRole(baseline.role);
    else if (field === "parentId") setParentId(baseline.parentId);
    else setStatus(baseline.status);
  };

  const resetAll = () => {
    if (!baseline) return;
    setName(baseline.name);
    setRole(baseline.role);
    setParentId(baseline.parentId);
    setStatus(baseline.status);
  };

  const isRoot = user !== null && rootIds.includes(user.id);

  // 有未保存改动时，Esc/「取消」先确认放弃（D11 共享草稿守卫）。
  const guard = useDialogDraftGuard({
    dirty: isDirty,
    onClose,
    description: "编辑用户弹框里的修改不会保存，关闭后将丢失。",
  });

  // 用户名称必填：清空后点保存过去会静默落回原名（看起来像没生效），改为就地报错并拦下提交。
  const nameInvalid = nameTouched && name.trim().length === 0;

  const submit = () => {
    if (user === null) return;
    if (name.trim().length === 0) {
      setNameTouched(true);
      return;
    }
    onSubmit({
      name: name.trim(),
      role,
      parentUserId: parentId === SELECT_NONE_VALUE ? null : parentId,
      status,
    });
  };

  return (
    <>
      <Dialog
        open={isOpen}
        onOpenChange={(next) => {
          if (!next) guard.requestClose();
        }}
      >
        <DialogContent className="max-w-md" onSubmit={submit} submitDisabled={pending}>
          <DialogHeader>
            <DialogTitle>编辑用户</DialogTitle>
            <DialogDescription>
              {user?.name ?? ""}（{user?.username ?? ""}），登录帐户不可修改，改动立即生效。
            </DialogDescription>
          </DialogHeader>

          <DialogBody>
            <div className="space-y-3">
              <ConflictNotice error={conflictError} onReload={onReload} reloading={reloading} />
              {errorText !== null && (
                <Alert variant="danger">
                  <span>{errorText}</span>
                </Alert>
              )}

              {/* 表单顶部必填说明（规范 12）：四个字段都必填，星号见各标签。 */}
              <RequiredFieldsNote />

              <DirtyField
                dirty={isDirtyField("name")}
                onReset={() => resetField("name")}
                resetLabel="撤销用户名称"
              >
                <div className="space-y-1.5">
                  <Label htmlFor="edit-user-name">
                    用户名称
                    <RequiredMark />
                  </Label>
                  <Input
                    id="edit-user-name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    maxLength={255}
                    disabled={pending}
                    autoComplete="off"
                    aria-invalid={nameInvalid ? true : undefined}
                    aria-describedby={nameInvalid ? "edit-user-name-error" : undefined}
                  />
                  {nameInvalid && (
                    <p id="edit-user-name-error" className="text-2xs text-danger-text" role="alert">
                      用户名称不能为空：它是用户列表与计费归属里的显示名，填写后才能保存。
                    </p>
                  )}
                </div>
              </DirtyField>

              <DirtyField
                dirty={isDirtyField("role")}
                onReset={() => resetField("role")}
                resetLabel="撤销角色"
              >
                <div className="space-y-1.5">
                  <Label htmlFor="edit-user-role">
                    角色
                    <RequiredMark />
                  </Label>
                  <Select value={role} onValueChange={setRole}>
                    <SelectTrigger id="edit-user-role" className="w-full">
                      <SelectValue placeholder="选择角色" />
                    </SelectTrigger>
                    <SelectContent>
                      {roles.map((item) => (
                        <SelectItem key={item.key} value={item.key}>
                          {item.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </DirtyField>

              <DirtyField
                dirty={isDirtyField("parentId")}
                onReset={() => resetField("parentId")}
                resetLabel="撤销上级用户"
              >
                <div className="space-y-1.5">
                  <Label htmlFor="edit-user-parent">
                    上级用户
                    <RequiredMark />
                  </Label>
                  <Select value={parentId} onValueChange={setParentId}>
                    <SelectTrigger id="edit-user-parent" className="w-full">
                      <SelectValue placeholder="选择上级" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={SELECT_NONE_VALUE}>挂到根层级</SelectItem>
                      {parents
                        .filter((item) => item.id !== user?.id)
                        .map((item) => (
                          <SelectItem key={item.id} value={item.id}>
                            {"　".repeat(item.depth) + (item.depth > 0 ? "└ " : "") + item.name}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              </DirtyField>

              <DirtyField
                dirty={isDirtyField("status")}
                onReset={() => resetField("status")}
                resetLabel="撤销状态"
              >
                <div className="space-y-1.5">
                  <Label htmlFor="edit-user-status">
                    状态
                    <RequiredMark />
                  </Label>
                  <Select
                    value={status}
                    onValueChange={(next) => setStatus(next === "disabled" ? "disabled" : "active")}
                  >
                    <SelectTrigger id="edit-user-status" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="active">
                        <span className="inline-flex items-center gap-1.5">
                          <ACTION_ICONS.enable
                            aria-hidden="true"
                            className="h-3.5 w-3.5 text-success-text"
                          />
                          启用
                        </span>
                      </SelectItem>
                      <SelectItem value="disabled" disabled={isRoot}>
                        <span className="inline-flex items-center gap-1.5">
                          <ACTION_ICONS.disable
                            aria-hidden="true"
                            className="h-3.5 w-3.5 text-warning-text"
                          />
                          关闭
                        </span>
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </DirtyField>
            </div>
          </DialogBody>

          <DialogFooter className="flex-row flex-wrap items-center justify-between gap-2 border-t border-border sm:justify-between">
            <DirtySummary count={dirtyCount} onResetAll={resetAll} saving={pending} />
            <div className="flex items-center gap-1.5">
              <Button variant="secondary" onClick={guard.requestClose} disabled={pending}>
                取消
              </Button>
              <DirtySaveButton
                size="md"
                dirty={isDirty}
                pending={pending}
                savingLabel={SAVE_PENDING_LABEL}
                disabled={name.trim().length === 0}
                title={name.trim().length === 0 ? "先填写用户名称" : undefined}
                onClick={submit}
              >
                保存
              </DirtySaveButton>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.confirmNode}
    </>
  );
}
