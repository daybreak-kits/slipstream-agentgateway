import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useState } from "react";
import { CopyKeyButton } from "@/components/keys/copy-key-button";
import { RenameKeyDialog } from "@/components/keys/rename-key-dialog";
import { DataTable } from "@/components/data-table";
import { ActionButton } from "@/components/ui/action-button";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AsyncCombobox, type AsyncComboboxLoadArgs } from "@/components/ui/async-combobox";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { fmtMs } from "@/lib/format";
import { ACTION_ICONS } from "@/lib/icons";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";
import { OneTimeSecretDialog } from "@/components/users/one-time-secret-dialog";
import { controlPlane } from "@/lib/control-plane";
import { usePermissions } from "@/lib/permissions";
import { typeaheadQuery } from "@/lib/async-options";
import { loadClientKeyLatest, reloadLatestRow } from "@/lib/control-plane/latest-row";
import {
  SAVE_PENDING_LABEL,
  SaveSlowHint,
  announceSaveApplied,
  announceSaveFailed,
} from "@/lib/save-feedback";
import { serverSortParam, type ServerSortState } from "@/lib/table-server";
import type { TableRowTone } from "@/lib/table-columns";
import type { ListEnvelope } from "@/lib/control-plane/types";
import type { ApiKey, UserTreeNode } from "@/types";
import { PageHeader } from "@/components/layout/page-header";

const KEYS_QUERY_KEY = ["api-keys"] as const;

/** 签发目标：服务端按关键词搜索用户（票 53；每页 25 条，可翻下一页）。 */
async function loadUsers({
  query,
  offset,
  signal,
}: AsyncComboboxLoadArgs): Promise<ListEnvelope<UserTreeNode>> {
  return controlPlane.users.list(typeaheadQuery(query, offset), { signal });
}

/** W6 ticket 11（user story 41/43）：关闭密钥行微灰；状态列只表达启停已删除（与操作列启停按钮重复）。 */
function keyRowTone(key: ApiKey): TableRowTone | undefined {
  return key.status === "active" ? undefined : "neutral";
}

/**
 * 连接密钥（ADR-023）：掩码常驻、明文只经审计化 reveal 取回；
 * 充值入口移到用户管理，每用户最多 50 把。启停可逆不弹确认，
 * 重置（rotate）与删除走危险操作确认。
 */
export function ClientKeysPage() {
  const queryClient = useQueryClient();
  const { can, me } = usePermissions();
  const canWrite = can("apikeys:write");
  /** B 方案：管理员/分销商（users:read）可在可见子树内代签；customer 固定为自己。 */
  const canPickUser = canWrite && can("users:read");

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZE_OPTIONS[0]);
  const [sort, setSort] = useState<ServerSortState | null>({
    columnId: "created_at_ms",
    direction: "desc",
  });
  const sortParam = serverSortParam(sort);
  const qKeys = useQuery({
    queryKey: [...KEYS_QUERY_KEY, "server", search, statusFilter, offset, pageSize, sortParam],
    placeholderData: keepPreviousData,
    queryFn: async () =>
      controlPlane.clientKeys.list({
        pageSize,
        offset,
        ...(search.trim() === "" ? {} : { q: search.trim() }),
        ...(sortParam === undefined ? {} : { sort: sortParam }),
        ...(statusFilter === "all" ? {} : { filters: { status: statusFilter } }),
      }),
  });

  const [renameTarget, setRenameTarget] = useState<ApiKey | null>(null);
  const [rotateTarget, setRotateTarget] = useState<ApiKey | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ApiKey | null>(null);
  /** rotate 返回的新明文：仅弹窗存活期可见，关闭即不再持有 */
  const [rotatedSecret, setRotatedSecret] = useState<string | null>(null);
  /** 签发（W6 流程 2 补口）：选用户 + 可选名称 → 明文一次性弹窗 */
  const [issueOpen, setIssueOpen] = useState(false);
  const [issuedSecret, setIssuedSecret] = useState<string | null>(null);
  const [issueUser, setIssueUser] = useState<{ id: string; name: string } | null>(null);
  const [issueName, setIssueName] = useState("");
  const [reloadingLatest, setReloadingLatest] = useState(false);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: KEYS_QUERY_KEY });
  };

  const issue = useMutation({
    mutationFn: (vars: { userId: string; name: string }) =>
      // 归属只看路径（甲-3：body 不再声明 user_id）。
      controlPlane.clientKeys.issue(vars.userId, {
        ...(vars.name.trim() ? { name: vars.name.trim() } : {}),
      }),
    onSuccess: (result) => {
      setIssueOpen(false);
      setIssueUser(null);
      setIssueName("");
      setIssuedSecret(result.key);
      invalidate();
    },
    onError: (error) => announceSaveFailed(error),
  });

  /** 签发目标：管理员/分销商取下拉选择；customer 固定为当前登录用户。 */
  const issueTargetId = canPickUser ? (issueUser?.id ?? "") : (me?.id ?? "");

  // Enter 提交 + 草稿守卫（D11 共享原语）。
  const issueSubmit = () => {
    if (!issueOpen || issue.isPending || !issueTargetId) return;
    issue.mutate({ userId: issueTargetId, name: issueName });
  };
  const issueGuard = useDialogDraftGuard({
    dirty: issueName.trim() !== "" || issueUser !== null,
    onClose: () => setIssueOpen(false),
    description: "新建密钥弹框里已填的名称与选择不会提交，关闭后将丢失。",
  });

  const setStatus = useMutation({
    mutationFn: (vars: { keyId: string; status: "active" | "disabled"; version?: number }) =>
      controlPlane.clientKeys.setStatus(vars.keyId, {
        status: vars.status,
        ...(vars.version !== undefined ? { version: vars.version } : {}),
      }),
    onSuccess: (key) => {
      announceSaveApplied(
        (key.status === "active" ? "密钥已启用" : "密钥已关闭") +
          "：" +
          (key.name ?? key.key_suffix),
      );
      invalidate();
    },
    onError: (error) => announceSaveFailed(error),
  });

  const rename = useMutation({
    mutationFn: (vars: { keyId: string; name: string; version?: number }) =>
      controlPlane.clientKeys.rename(vars.keyId, {
        name: vars.name,
        ...(vars.version !== undefined ? { version: vars.version } : {}),
      }),
    onSuccess: (key) => {
      announceSaveApplied("名称已更新" + (key.name ? "：" + key.name : ""));
      setRenameTarget(null);
      invalidate();
    },
    onError: (error) => announceSaveFailed(error),
  });

  const rotate = useMutation({
    mutationFn: (keyId: string) => controlPlane.clientKeys.rotate(keyId),
    onSuccess: (data) => {
      setRotateTarget(null);
      setRotatedSecret(data.key);
      announceSaveApplied("密钥已重置，旧密钥材料已失效");
      invalidate();
    },
    onError: (error) => {
      setRotateTarget(null);
      announceSaveFailed(error);
    },
  });

  const deleteKey = useMutation({
    mutationFn: (keyId: string) => controlPlane.clientKeys.remove(keyId),
    onSuccess: () => {
      announceSaveApplied("密钥已删除，使用它的客户端会收到 401");
      setDeleteTarget(null);
      invalidate();
    },
    onError: (error) => {
      setDeleteTarget(null);
      announceSaveFailed(error);
    },
  });

  const columns: ColumnDef<ApiKey, unknown>[] = [
    {
      accessorKey: "name",
      header: "名称",
      cell: (cell) => (
        <span className="font-medium text-title">{cell.row.original.name ?? "未命名密钥"}</span>
      ),
    },
    {
      accessorKey: "mask",
      header: "密钥",
      cell: (cell) => (
        <span className="inline-flex items-center gap-1">
          <span className="font-mono text-2xs tnum">{cell.row.original.mask}</span>
          {canWrite && <CopyKeyButton keyId={cell.row.original.id} />}
        </span>
      ),
    },
    {
      accessorKey: "last_used_at_ms",
      header: "最后使用",
      meta: { className: "text-right tnum" },
      cell: (cell) => {
        const usedAt = cell.row.original.last_used_at_ms;
        return <span className="tnum text-2xs">{usedAt ? fmtMs(usedAt) : "-"}</span>;
      },
    },
    {
      accessorKey: "created_at_ms",
      header: "创建时间",
      meta: { className: "text-right tnum" },
      cell: (cell) => (
        <span className="tnum text-2xs">{fmtMs(cell.row.original.created_at_ms)}</span>
      ),
    },
    {
      id: "actions",
      header: "操作",
      meta: { sticky: "right" },
      cell: (cell) => {
        if (!canWrite) return <span className="text-2xs text-faint">只读</span>;
        const key = cell.row.original;
        const active = key.status === "active";
        return (
          <div className="flex items-center gap-1.5">
            <ActionButton
              action={active ? "disable" : "enable"}
              size="dense"
              disabled={setStatus.isPending}
              onClick={() =>
                setStatus.mutate({
                  keyId: key.id,
                  status: active ? "disabled" : "active",
                  ...(key.version !== undefined ? { version: key.version } : {}),
                })
              }
            >
              {active ? "关闭" : "启用"}
            </ActionButton>
            <ActionButton action="rename" size="dense" onClick={() => setRenameTarget(key)}>
              重命名
            </ActionButton>
            <ActionButton action="resetKey" size="dense" onClick={() => setRotateTarget(key)}>
              重置
            </ActionButton>
            <ActionButton action="delete" size="dense" onClick={() => setDeleteTarget(key)}>
              删除
            </ActionButton>
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="连接密钥"
        description="密钥只显示掩码；复制明文会写入审计记录。每用户最多 50 把。余额不足时调用会返回 401，与密钥写错时的表现相同，充值后恢复。"
      />
      <SaveSlowHint
        pending={issue.isPending || setStatus.isPending || rotate.isPending || deleteKey.isPending}
      />
      <ConflictNotice
        error={setStatus.error ?? rename.error}
        reloading={reloadingLatest}
        onReload={() => {
          const keyId = renameTarget?.id ?? setStatus.variables?.keyId;
          if (!keyId) return;
          setReloadingLatest(true);
          void reloadLatestRow(
            () => loadClientKeyLatest(keyId),
            (latest) => {
              if (renameTarget?.id === keyId) setRenameTarget(latest);
              setStatus.reset();
              rename.reset();
              invalidate();
            },
          ).finally(() => setReloadingLatest(false));
        }}
      />

      <DataTable
        columns={columns}
        data={qKeys.data?.items ?? []}
        loading={qKeys.isPending}
        error={qKeys.isError ? (qKeys.error as Error).message : null}
        onRetry={() => void qKeys.refetch()}
        emptyText={
          search.trim() !== "" || statusFilter !== "all" ? "没有匹配的密钥" : "还没有连接密钥"
        }
        filterPlaceholder="筛选名称 / 掩码"
        storageKey="slipstream.cols.client-keys"
        rowTone={keyRowTone}
        paging={{
          mode: "server",
          offset,
          pageSize,
          total: qKeys.data?.total ?? 0,
          totalCapped: qKeys.data?.total_capped ?? false,
          onOffsetChange: setOffset,
          onPageSizeChange: (size) => {
            setPageSize(size);
            setOffset(0);
          },
          sort,
          onSortChange: (next) => {
            setSort(next);
            setOffset(0);
          },
          sortableColumns: ["last_used_at_ms", "created_at_ms"],
          search,
          onSearchChange: (value) => {
            setSearch(value);
            setOffset(0);
          },
          searchPlaceholder: "搜索名称 / 掩码",
          // 客户只有「新建密钥 + 列设置」两个动作：工具条右侧不留空位，让搜索框伸展（R02-010）。
          searchGrow: true,
          toolbarEnd: canWrite ? (
            <Button variant="primary" size="sm" onClick={() => setIssueOpen(true)}>
              <ACTION_ICONS.add className="h-3.5 w-3.5" /> 新建密钥
            </Button>
          ) : undefined,
          toolbar: (
            <Select
              value={statusFilter}
              onValueChange={(value) => {
                setStatusFilter(value);
                setOffset(0);
              }}
            >
              <SelectTrigger className="h-8 w-28" aria-label="密钥状态">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部状态</SelectItem>
                <SelectItem value="active">启用</SelectItem>
                <SelectItem value="disabled">已关闭</SelectItem>
              </SelectContent>
            </Select>
          ),
        }}
      />

      {issueGuard.confirmNode}
      <Dialog
        open={issueOpen}
        onOpenChange={(next) => {
          if (!next) issueGuard.requestClose();
        }}
      >
        <DialogContent className="max-w-md" onSubmit={issueSubmit} submitDisabled={issue.isPending}>
          <DialogHeader>
            <DialogTitle>新建连接密钥</DialogTitle>
            <DialogDescription>
              {canPickUser
                ? "为所选用户签发一把 sk- 连接密钥；明文只在创建后展示一次，请立即复制保存。"
                : "为自己签发一把 sk- 连接密钥；明文只在创建后展示一次，请立即复制保存。"}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {canPickUser ? (
              <div className="space-y-1.5">
                <label className="text-2sm text-title" htmlFor="issue-user">
                  用户
                </label>
                <AsyncCombobox<UserTreeNode>
                  value={issueUser?.id ?? ""}
                  onChange={(value) => {
                    if (value === "") setIssueUser(null);
                  }}
                  onSelectItem={(user) => setIssueUser({ id: user.id, name: user.name })}
                  load={loadUsers}
                  getValue={(user) => user.id}
                  getLabel={(user) => user.name}
                  getDescription={(user) => user.username || undefined}
                  placeholder={canPickUser ? "搜索并选择用户" : "选择用户"}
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
                value={issueName}
                onChange={(event) => setIssueName(event.target.value)}
                placeholder="默认 密钥 N"
                maxLength={255}
              />
            </div>
          </div>
          <SaveSlowHint pending={issue.isPending} />
          <DialogFooter>
            <Button variant="outline" onClick={issueGuard.requestClose} disabled={issue.isPending}>
              取消
            </Button>
            <Button
              onClick={() => issue.mutate({ userId: issueTargetId, name: issueName })}
              disabled={issue.isPending || !issueTargetId}
            >
              <ACTION_ICONS.issueKey className="h-3.5 w-3.5" />
              {issue.isPending ? SAVE_PENDING_LABEL : "签发密钥"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <OneTimeSecretDialog
        open={issuedSecret !== null}
        title="连接密钥已签发"
        description="此明文仅显示一次，关闭后不再展示；请立即复制保存。"
        secret={issuedSecret ?? ""}
        onClose={() => setIssuedSecret(null)}
      />

      <RenameKeyDialog
        open={renameTarget !== null}
        keyName={renameTarget?.name ?? null}
        pending={rename.isPending}
        onClose={() => setRenameTarget(null)}
        onSubmit={(name) => {
          if (renameTarget === null) return;
          rename.mutate({
            keyId: renameTarget.id,
            name,
            ...(renameTarget.version !== undefined ? { version: renameTarget.version } : {}),
          });
        }}
      />

      <ConfirmDialog
        open={rotateTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRotateTarget(null);
        }}
        title={"重置密钥「" + (rotateTarget?.name ?? rotateTarget?.key_suffix ?? "") + "」？"}
        description="重置会生成新密钥材料，旧密钥在本次下发后立即失效；新密钥明文仅展示一次，请先复制再关闭。"
        confirmLabel="重置密钥"
        destructive
        onConfirm={() => {
          if (rotateTarget === null) return;
          rotate.mutate(rotateTarget.id);
        }}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={"删除密钥「" + (deleteTarget?.name ?? deleteTarget?.key_suffix ?? "") + "」？"}
        description="删除后该密钥立即失效且不可恢复，使用它的客户端会收到 401。此操作不可撤销。"
        confirmLabel="删除密钥"
        destructive
        onConfirm={() => {
          if (deleteTarget === null) return;
          deleteKey.mutate(deleteTarget.id);
        }}
      />

      <OneTimeSecretDialog
        open={rotatedSecret !== null}
        title="新密钥已生成"
        description="此密钥仅显示一次，请立即复制保存；关闭后不再可见。"
        secret={rotatedSecret ?? ""}
        onClose={() => setRotatedSecret(null)}
      />
    </div>
  );
}
