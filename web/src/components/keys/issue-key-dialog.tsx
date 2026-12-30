import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { AsyncCombobox, type AsyncComboboxLoadArgs } from "@/components/ui/async-combobox";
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
import { controlPlane } from "@/lib/control-plane";
import { ONBOARDING_QUERY_KEY } from "@/lib/control-plane/operations/onboarding";
import { typeaheadQuery } from "@/lib/async-options";
import { ACTION_ICONS } from "@/lib/icons";
import { usePermissions } from "@/lib/permissions";
import { SAVE_PENDING_LABEL, SaveSlowHint, announceSaveFailed } from "@/lib/save-feedback";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";
import type { ListEnvelope } from "@/lib/control-plane/types";
import type { UserTreeNode } from "@/types";

/** 密钥列表查询键：签发成功后失效，列表与清单立刻刷新。 */
export const API_KEYS_QUERY_KEY = ["api-keys"] as const;

/** 签发目标：服务端按关键词搜索用户（票 53；每页 25 条，可翻下一页）。 */
async function loadUsers({
  query,
  offset,
  signal,
}: AsyncComboboxLoadArgs): Promise<ListEnvelope<UserTreeNode>> {
  return controlPlane.users.list(typeaheadQuery(query, offset), { signal });
}

/**
 * 新建连接密钥弹窗（W10 票 64 乙-2）：快速上手与连接密钥页共用同一个弹窗，
 * 「在本页打开」不再各写一套表单。签发成功后把明文交给调用方，由它弹一次性展示。
 */
export function IssueKeyDialog({
  open,
  onClose,
  onIssued,
}: {
  open: boolean;
  onClose: () => void;
  /** 签发成功：明文只在这一回调里出现一次，调用方弹「仅显示一次」的弹窗。 */
  onIssued: (secret: string) => void;
}) {
  const queryClient = useQueryClient();
  const { can, me } = usePermissions();
  /** B 方案：管理员/分销商（users:read）可在可见子树内代签；customer 固定为自己。 */
  const canPickUser = can("apikeys:write") && can("users:read");
  const [user, setUser] = useState<{ id: string; name: string } | null>(null);
  const [name, setName] = useState("");

  const targetId = canPickUser ? (user?.id ?? "") : (me?.id ?? "");

  const issue = useMutation({
    mutationFn: (vars: { userId: string; name: string }) =>
      // 归属只看路径（甲-3：body 不再声明 user_id）。
      controlPlane.clientKeys.issue(vars.userId, {
        ...(vars.name.trim() ? { name: vars.name.trim() } : {}),
      }),
    onSuccess: (result) => {
      setName("");
      setUser(null);
      void queryClient.invalidateQueries({ queryKey: API_KEYS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ONBOARDING_QUERY_KEY });
      onIssued(result.key);
    },
    onError: (error) => announceSaveFailed(error),
  });

  // Enter 提交 + 草稿守卫（D11 共享原语）。
  const submit = () => {
    if (!open || issue.isPending || !targetId) return;
    issue.mutate({ userId: targetId, name });
  };
  const guard = useDialogDraftGuard({
    dirty: name.trim() !== "" || user !== null,
    onClose,
    description: "新建密钥弹框里已填的名称与选择不会提交，关闭后将丢失。",
  });

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) guard.requestClose();
        }}
      >
        <DialogContent className="max-w-md" onSubmit={submit} submitDisabled={issue.isPending}>
          <DialogHeader>
            <DialogTitle>新建连接密钥</DialogTitle>
            <DialogDescription>
              {canPickUser
                ? "为所选用户签发一把 sk- 连接密钥；明文只在创建后展示一次，请立即复制保存。"
                : "为自己签发一把 sk- 连接密钥；明文只在创建后展示一次，请立即复制保存。"}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <div className="space-y-3">
              {canPickUser ? (
                <div className="space-y-1.5">
                  <label className="text-2sm text-title" htmlFor="issue-user">
                    用户
                  </label>
                  <AsyncCombobox<UserTreeNode>
                    value={user?.id ?? ""}
                    onChange={(value) => {
                      if (value === "") setUser(null);
                    }}
                    onSelectItem={(item) => setUser({ id: item.id, name: item.name })}
                    load={loadUsers}
                    getValue={(item) => item.id}
                    getLabel={(item) => item.name}
                    getDescription={(item) => item.username || undefined}
                    placeholder="搜索并选择用户"
                    ariaLabel="用户"
                    searchPlaceholder="搜索用户名或登录名"
                    emptyText="没有匹配的用户"
                  />
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label className="text-2sm text-title" htmlFor="issue-user-fixed">
                    归属用户
                  </label>
                  <div
                    id="issue-user-fixed"
                    className="rounded-md border border-border bg-surface-2 px-3 py-2 text-2sm text-title"
                  >
                    {me?.name || me?.username || "当前用户"}（自己）
                  </div>
                </div>
              )}
              <div className="space-y-1.5">
                <label className="text-2sm text-title" htmlFor="issue-name">
                  名称（可选）
                </label>
                <Input
                  id="issue-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="默认 密钥 N"
                  maxLength={255}
                />
              </div>
            </div>
            <SaveSlowHint pending={issue.isPending} />
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={guard.requestClose} disabled={issue.isPending}>
              取消
            </Button>
            <Button
              onClick={submit}
              loading={issue.isPending}
              loadingLabel={SAVE_PENDING_LABEL}
              disabled={!targetId}
            >
              <ACTION_ICONS.issueKey className="h-3.5 w-3.5" />
              签发密钥
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.confirmNode}
    </>
  );
}
