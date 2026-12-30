import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { CopyKeyButton } from "@/components/keys/copy-key-button";
import { IssueKeyDialog } from "@/components/keys/issue-key-dialog";
import { IssuedKeyDialog } from "@/components/keys/issued-key-dialog";
import { RenameKeyDialog } from "@/components/keys/rename-key-dialog";
import { DataTable } from "@/components/data-table";
import { StaleDataNotice } from "@/components/admin/stale-data-notice";
import { ActionButton } from "@/components/ui/action-button";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import { FilterSelect } from "@/components/ui/filter-select";
import { FilterTags, filterEmptyDescription, type FilterTag } from "@/components/ui/filter-tags";
import { HoverInfo } from "@/components/ui/hover-info";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import { fmtMs } from "@/lib/format";
import { useIdempotencyKey } from "@/lib/idempotency-key";
import { pendingLabel, pendingTitle } from "@/lib/pending-action";
import { ACTION_ICONS } from "@/lib/icons";
import { OneTimeSecretDialog } from "@/components/users/one-time-secret-dialog";
import { controlPlane } from "@/lib/control-plane";
import { useOpenNewFromQuery } from "@/lib/use-open-new-from-query";
import { usePermissions } from "@/lib/permissions";
import { loadClientKeyLatest, reloadLatestRow } from "@/lib/control-plane/latest-row";
import { SaveSlowHint, announceSaveApplied, announceSaveFailed } from "@/lib/save-feedback";
import { serverPaging, serverSortParam } from "@/lib/table-server";
import { type TableColumn, type TableRowTone } from "@/lib/table-columns";
import { useFilterCounts } from "@/lib/use-filter-counts";
import { useListFocusId } from "@/lib/list-focus";
import { useListUrlState } from "@/lib/use-list-url-state";
import type { ApiKey } from "@/types";
import { PageHeader } from "@/components/layout/page-header";

const KEYS_QUERY_KEY = ["api-keys"] as const;

/** 密钥状态筛选的选项（票 103：选项后带命中条数）。 */
const STATUS_OPTIONS = [
  { value: "all", label: "全部状态" },
  { value: "active", label: "启用" },
  { value: "disabled", label: "已关闭" },
];

/** W6 ticket 11（user story 41/43）：关闭密钥行微灰；状态列只表达启停已删除（与操作列启停按钮重复）。 */
function keyRowTone(key: ApiKey): TableRowTone | undefined {
  return key.status === "active" ? undefined : "neutral";
}

/**
 * 连接密钥（ADR-023）：掩码常驻、明文只经审计化 reveal 取回；
 * 充值入口移到用户管理，每用户最多 50 把。启停可逆不弹确认；重置（rotate）
 * 会作废旧密钥材料，属于不可逆操作，先弹普通确认并写明影响（ADR-053 / 规范 10.3）。
 */
export function ClientKeysPage() {
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const canWrite = can("apikeys:write");
  /** 命令面板的定位参数（票 153）：地址带 ?focus=<id> 时把那一行标出来。 */
  const focusId = useListFocusId();

  // 票 93（规范 6.7 / 13）：搜索、状态筛选、排序、页码、每页条数都进 URL。
  const listState = useListUrlState({
    filterDefaults: { q: "", status: "all" },
    filterValues: { status: ["all", "active", "disabled"] },
    pageSizeOptions: PAGE_SIZE_OPTIONS,
    sortableColumns: ["name", "last_used_at_ms", "created_at_ms"],
  });
  const search = listState.filters.q;
  const statusFilter = listState.filters.status;
  const { offset, pageSize, sort } = listState;
  const sortParam = serverSortParam(sort);
  // 状态命中数（票 103）：后端按状态分组、保留关键词；和列表分开请求，不阻塞列表。
  const statusCounts = useFilterCounts({
    queryKey: [...KEYS_QUERY_KEY, "filter-counts", search],
    load: () =>
      controlPlane.clientKeys.filterCounts({
        ...(search.trim() === "" ? {} : { q: search.trim() }),
      }),
  });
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
  /** 重置密钥的确认目标（ADR-053：重置属于不可逆操作，先确认再提交）。 */
  const [resetTarget, setResetTarget] = useState<ApiKey | null>(null);
  /** 票 172：每次打开重置确认算一轮，同一轮的重试共用一个幂等键，重开则换新键。 */
  const [resetRound, setResetRound] = useState(0);
  const resetKey = useIdempotencyKey(resetRound + "|" + (resetTarget?.id ?? ""));
  /** rotate 返回的新明文：仅弹窗存活期可见，关闭即不再持有 */
  const [rotatedSecret, setRotatedSecret] = useState<string | null>(null);
  /** 签发（W6 流程 2 补口）：弹窗与一次性明文都在共享组件里，本页只开关。 */
  const [issueOpen, setIssueOpen] = useState(false);
  const [issuedSecret, setIssuedSecret] = useState<string | null>(null);
  const [reloadingLatest, setReloadingLatest] = useState(false);

  // 票 93（规范 8.2 / 13）：页面认识 ?new=1，进页读一次后从地址去掉；刷新/返回不再弹，无权限忽略。
  const openIssue = useCallback(() => {
    if (canWrite) setIssueOpen(true);
  }, [canWrite]);
  useOpenNewFromQuery(openIssue);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: KEYS_QUERY_KEY });
  };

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
    mutationFn: (vars: { keyId: string; idempotencyKey: string }) =>
      controlPlane.clientKeys.rotate(vars.keyId, vars.idempotencyKey),
    onSuccess: (data) => {
      setRotatedSecret(data.key);
      announceSaveApplied("密钥已重置，旧密钥材料已失效；新密钥已弹出，请当场复制");
      invalidate();
    },
    onError: (error) => announceSaveFailed(error),
  });

  const deleteKey = useMutation({
    mutationFn: (keyId: string) => controlPlane.clientKeys.remove(keyId),
    onSuccess: () => {
      announceSaveApplied("密钥已删除，已从列表移除；使用它的客户端会收到 401");
      invalidate();
    },
    onError: (error) => announceSaveFailed(error),
  });

  const columns: TableColumn<ApiKey>[] = [
    {
      key: "name",
      label: "名称",
      // 标识列在最左但不冻结（维护者 2026-12-15 裁定取消左冻结）：横向滚动时随表格走，
      // 窄屏另有列宽上限与省略（identifier 的上限机制）。
      width: "9rem",
      identifier: true,
      sortable: true,
      sortValue: (row) => row.name,
      cell: (row) => {
        const name = row.name ?? "未命名密钥";
        // 窄屏这一列会被上限截断，全文走 hover-info 看全。
        return (
          <HoverInfo side="top" align="start" label={"密钥名称 " + name} content={name}>
            <span className="font-medium text-title">{name}</span>
          </HoverInfo>
        );
      },
    },
    {
      key: "mask",
      label: "密钥",
      sortable: true,
      sortValue: (row) => row.mask,
      cell: (row) => (
        <span className="inline-flex items-center gap-1">
          <span className="font-mono text-2xs tnum">{row.mask}</span>
          {canWrite && <CopyKeyButton keyId={row.id} />}
        </span>
      ),
    },
    {
      key: "last_used_at_ms",
      label: "最后使用",
      className: "text-right tnum",
      sortable: true,
      sortValue: (row) => row.last_used_at_ms,
      cell: (row) => {
        const usedAt = row.last_used_at_ms;
        return <span className="tnum text-2xs">{usedAt ? fmtMs(usedAt) : "-"}</span>;
      },
    },
    {
      key: "created_at_ms",
      label: "创建时间",
      className: "text-right tnum",
      sortable: true,
      sortValue: (row) => row.created_at_ms,
      cell: (row) => <span className="tnum text-2xs">{fmtMs(row.created_at_ms)}</span>,
    },
    {
      key: "actions",
      label: "操作",
      sticky: "right",
      cell: (row) => {
        if (!canWrite) return <span className="text-2xs text-faint">只读</span>;
        const key = row;
        const active = key.status === "active";
        // 票 138：删除没有确认框（规范 10.3 单条删除口径），提交中必须禁用，否则连点发两次写请求。
        const deleting = deleteKey.isPending && deleteKey.variables === key.id;
        return (
          <div className="flex items-center gap-1.5">
            <ActionButton
              action={active ? "disable" : "enable"}
              size="sm"
              disabled={setStatus.isPending}
              title={pendingTitle(setStatus.isPending)}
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
            <ActionButton action="rename" size="sm" onClick={() => setRenameTarget(key)}>
              改名
            </ActionButton>
            <ActionButton
              action="resetKey"
              size="sm"
              onClick={() => {
                setResetRound((previous) => previous + 1);
                setResetTarget(key);
              }}
            >
              重置
            </ActionButton>
            <ActionButton
              action="delete"
              size="sm"
              disabled={deleting}
              title={pendingTitle(deleting)}
              onClick={() => deleteKey.mutate(key.id)}
            >
              {pendingLabel(deleting, "删除")}
            </ActionButton>
          </div>
        );
      },
    },
  ];

  // 规范 6.7：已选筛选以标签展示，可单个移除，也能一次清除全部。
  const activeTags: FilterTag[] = [];
  if (search.trim() !== "") {
    activeTags.push({
      key: "q",
      label: "搜索：" + search.trim(),
      onRemove: () => listState.setFilter("q", ""),
    });
  }
  if (statusFilter !== "all") {
    const statusLabel =
      statusFilter === "active" ? "启用" : statusFilter === "disabled" ? "已关闭" : statusFilter;
    activeTags.push({
      key: "status",
      label: "状态：" + statusLabel,
      onRemove: () => listState.setFilter("status", "all"),
    });
  }

  return (
    // 票 81 一屏布局：页头与保存反馈固定，表格（DataTable fill）吃满剩余高度、
    // 内部滚动、分页贴底；页面整体不滚。
    <div className="flex h-full min-h-0 flex-col gap-4">
      <PageHeader
        className="shrink-0"
        title="密钥管理"
        actions={
          canWrite ? (
            <Button size="sm" onClick={() => setIssueOpen(true)}>
              <ACTION_ICONS.add className="h-3.5 w-3.5" /> 新建密钥
            </Button>
          ) : undefined
        }
      />
      <SaveSlowHint
        className="shrink-0"
        pending={setStatus.isPending || rotate.isPending || deleteKey.isPending}
      />
      {/* 冲突提示只在真的有错时占位（ConflictNotice 自己会返回 null），避免空盒子白吃一段 gap。 */}
      {setStatus.error ?? rename.error ? (
        <div className="shrink-0">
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
        </div>
      ) : null}

      {qKeys.isError && qKeys.data !== undefined ? (
        <StaleDataNotice
          what="连接密钥列表"
          onRetry={() => void qKeys.refetch()}
          retrying={qKeys.isFetching}
        />
      ) : null}

      <DataTable
        filterCount={activeTags.length}
        fill
        // 票 185 回归：这张表在并表之前就是 h-10 档，保持不变（紧凑档是迁走表格的基线）。
        density="regular"
        columns={columns}
        data={qKeys.data?.items ?? []}
        focusRow={focusId ? (row) => row.id === focusId : undefined}
        loading={qKeys.isPending}
        error={qKeys.isError && qKeys.data === undefined ? (qKeys.error as Error).message : null}
        onRetry={() => void qKeys.refetch()}
        emptyText="还没有连接密钥"
        emptyDescription="连接密钥给客户端调用网关用；新建后只显示一次明文，请当场保存。"
        emptyAction={
          canWrite ? (
            <Button variant="secondary" size="sm" onClick={() => setIssueOpen(true)}>
              新建密钥
            </Button>
          ) : undefined
        }
        noMatch={{
          title: "没有匹配的密钥",
          description: filterEmptyDescription(
            activeTags,
            "换个名称或掩码，或者清除筛选看全部密钥。",
          ),
        }}
        onClearFilters={listState.clearFilters}
        filterTags={<FilterTags tags={activeTags} onClearAll={listState.clearFilters} />}
        storageKey="slipstream.cols.client-keys"
        rowTone={keyRowTone}
        paging={serverPaging({
          offset,
          pageSize,
          total: qKeys.data?.total ?? 0,
          totalCapped: qKeys.data?.total_capped ?? false,
          onPageChange: listState.setPage,
          onPageSizeChange: listState.setPageSize,
          sort,
          onSortChange: listState.setSort,
          sortableColumns: ["name", "last_used_at_ms", "created_at_ms"],
          search,
          onSearchChange: (value) => listState.setFilter("q", value),
          searchPlaceholder: "搜索名称 / 掩码",
          // 客户只有「新建密钥 + 列设置」两个动作：工具条右侧不留空位，让搜索框伸展（R02-010）。
          searchGrow: true,
          // 有无筛选只传一个判定：空态文案与清除出口由 DataTable 统一分派（票 193）。
          hasActiveFilters: activeTags.length > 0,
          toolbar: (
            <FilterSelect
              value={statusFilter}
              onValueChange={(value) => listState.setFilter("status", value)}
              options={STATUS_OPTIONS}
              counts={statusCounts}
              countGroup="status"
              allValue="all"
              label="密钥状态"
            />
          ),
        })}
      />

      <IssueKeyDialog
        open={issueOpen}
        onClose={() => setIssueOpen(false)}
        onIssued={(secret) => {
          setIssueOpen(false);
          setIssuedSecret(secret);
        }}
      />

      <IssuedKeyDialog
        open={issuedSecret !== null}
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
        open={resetTarget !== null}
        onOpenChange={(open) => {
          if (!open) setResetTarget(null);
        }}
        title={"重置「" + (resetTarget?.name ?? "未命名密钥") + "」的密钥？"}
        description="将重置 1 把密钥的密钥材料：旧材料立即失效，使用它的客户端会收到 401；新密钥只显示一次，关闭后不再可见。此操作不可逆。"
        confirmLabel="重置密钥"
        destructive
        onConfirm={() => {
          if (resetTarget !== null) {
            rotate.mutate({ keyId: resetTarget.id, idempotencyKey: resetKey });
          }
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
