import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import { RevisionActions } from "@/components/config-revisions/revision-actions";
import { RevisionDiffPanel } from "@/components/config-revisions/diff-panel";
import { RevisionsToolbar } from "@/components/config-revisions/revisions-toolbar";
import { DataTable } from "@/components/data-table";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DetailList, DetailRow } from "@/components/ui/detail-row";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { StatusBadge } from "@/components/ui/status-badge";
import { typeaheadQuery } from "@/lib/async-options";
import {
  SUMMARY_ONLY_LABEL,
  revisionListFilters,
  revisionRollbackBlock,
  revisionTriggerDescription,
  revisionTriggerLabel,
  revisionTriggerTone,
  retryReason,
  rollbackAppliedDescription,
} from "@/lib/config-revisions/list";
import { diffCandidateRevisions } from "@/lib/config-revisions/diff";
import { controlPlane } from "@/lib/control-plane";
import { errorMessage } from "@/lib/control-plane/errors";
import type { ListEnvelope } from "@/lib/control-plane/types";
import { fmtMs } from "@/lib/format";
import { ACTION_ICONS } from "@/lib/icons";
import { toast } from "@/lib/notify";
import { usePermissions } from "@/lib/permissions";
import { serverPaging } from "@/lib/table-server";
import { useListUrlState } from "@/lib/use-list-url-state";
import { revisionStatusMeta } from "@/lib/revision-status";
import { SaveFeedback, refreshActiveQueriesOrThrow, useSaveFeedback } from "@/lib/save-feedback";
import { serverSortParam, type ServerSortState } from "@/lib/table-server";
import { type TableColumn, type TableRowTone } from "@/lib/table-columns";
import type { AsyncComboboxLoadArgs } from "@/components/ui/async-combobox";
import type { ConfigRevision } from "@/types";

/**
 * 配置版本（票 61 / 乙-5）：
 * - 列表默认只列人工下发的版本；开关打开后把自动调整与回滚记录一并列出（筛选走后端）。
 * - 详情可逐行对比：另一条记录，或磁盘上正在生效的「当前运行版本」。
 * - 回滚走保存反馈（等待 → 已生效 / 这次没有生效 + 中文原因）；只有摘要的行不给按钮。
 * - 失败的下发行标红，并给「重试」= 手动下发一次，同样走保存反馈。
 */

/**
 * 「当前运行版本」在下拉里的合成选项：磁盘上正在生效的配置没有版本行，
 * 后端用 "current" 表示，这里只借用 ConfigRevision 的形状接通下拉。
 */
const CURRENT_BASELINE: ConfigRevision = {
  id: "current",
  artifact_hash: "",
  adapter_id: "",
  operator: "",
  reason: "磁盘上正在生效的配置",
  trigger: "manual",
  status: "active",
  has_full_content: true,
  previous_revision_id: null,
  error_detail: "",
  validation_note: "",
  created_at_ms: 0,
};

async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("已复制" + label);
  } catch {
    toast.error("复制失败，请手动选中复制");
  }
}

function RevisionDetailDrawer({
  row,
  open,
  onOpenChange,
}: {
  row: ConfigRevision | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const canRollback = can("config:write");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [baseline, setBaseline] = useState("");
  const [refreshWarning, setRefreshWarning] = useState<string | null>(null);
  const meta = row ? revisionStatusMeta(row.status) : null;
  const failed = row?.status === "failed";
  const rollbackBlock = row ? revisionRollbackBlock(row) : null;
  const targetId = row?.id ?? "";

  // 回滚后重读修订列表与配置状态；F03：「刷新核对」必须等真实回读完成，读取失败向上抛保持锁定。
  const refreshRevisions = () =>
    refreshActiveQueriesOrThrow(queryClient, [["config-revisions"], ["config-status"]]);
  const rollback = useMutation({
    mutationFn: (revisionId: string) => controlPlane.config.rollback(revisionId),
    onSuccess: () => {
      // 回滚已成功：后台回读失败不能静默，列表/状态可能过期需显式提示，但保留已生效反馈。
      setRefreshWarning(null);
      void refreshRevisions()
        .then(() => setRefreshWarning(null))
        .catch((error) => setRefreshWarning(errorMessage(error)));
    },
  });
  const rollbackFeedback = useSaveFeedback(rollback, {
    idleButtonLabel: "回滚到此版本",
    describeApplied: (revision) => (row ? rollbackAppliedDescription(row, revision) : null),
  });

  // 最新反馈状态放 ref，切换版本时的清理 effect 只依赖 open/targetId，不因状态变化误触发。
  const rollbackLifecycleRef = useRef({
    pending: rollback.isPending,
    locked: rollbackFeedback.locked,
    reset: rollbackFeedback.reset,
  });
  rollbackLifecycleRef.current = {
    pending: rollback.isPending,
    locked: rollbackFeedback.locked,
    reset: rollbackFeedback.reset,
  };

  // 换一条版本或重新打开抽屉时清对比选择；进行中/待核对的回滚绝不能 reset 成可提交，
  // 已生效/明确失败则连同 hook 的 reloadError 一起清，避免旧锁污染下一次成功回滚。
  useEffect(() => {
    if (!open) return;
    setBaseline("");
    setRefreshWarning(null);
    const lifecycle = rollbackLifecycleRef.current;
    if (lifecycle.pending || lifecycle.locked) return;
    lifecycle.reset();
  }, [open, targetId]);

  const loadBaselines = useCallback(
    async ({
      query,
      offset,
      signal,
    }: AsyncComboboxLoadArgs): Promise<ListEnvelope<ConfigRevision>> => {
      const page = await controlPlane.config.revisions(
        { ...typeaheadQuery(query, offset), filters: {} },
        { signal },
      );
      const candidates = diffCandidateRevisions(page.items, targetId);
      const keyword = query.trim();
      const includeCurrent = keyword === "" || "当前运行版本".includes(keyword);
      return {
        items: includeCurrent ? [CURRENT_BASELINE, ...candidates] : candidates,
        total: page.total,
        total_capped: page.total_capped,
        next_offset: page.next_offset,
      };
    },
    [targetId],
  );

  const diffQuery = useQuery({
    queryKey: ["config-revisions", "diff", targetId, baseline],
    enabled: open && targetId !== "" && baseline !== "" && (row?.has_full_content ?? false),
    queryFn: () => controlPlane.config.diff(baseline, targetId),
  });

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" size="lg" className="w-full gap-0 p-0">
        <SheetHeader className="shrink-0 border-b border-border px-4 py-3 pr-14">
          <SheetTitle className="flex flex-wrap items-center gap-1.5 text-sm">
            <span className="tnum">版本 {row?.id ?? "-"}</span>
            {meta && <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>}
            {row && (
              <Badge tone={revisionTriggerTone(row.trigger)}>
                {revisionTriggerLabel(row.trigger)}
              </Badge>
            )}
          </SheetTitle>
          <SheetDescription className="text-2xs">
            {row ? fmtMs(row.created_at_ms) : "-"} · 回滚通常新增版本，不原地改历史
          </SheetDescription>
        </SheetHeader>
        <SheetBody className="min-h-0 flex-1 space-y-4 px-4 py-3">
          <section className="space-y-1.5">
            <p className="text-2xs font-medium text-title">变更摘要</p>
            <DetailList className="gap-y-1 text-2xs">
              <DetailRow label="操作人" dense divided={false} valueSize="xs">
                {row?.operator || "-"}
              </DetailRow>
              <DetailRow label="备注" dense divided={false} valueSize="xs">
                {row?.reason || "-"}
              </DetailRow>
              <DetailRow label="触发" dense divided={false} valueSize="xs">
                {revisionTriggerLabel(row?.trigger)}
                <span className="ml-1 text-faint">{revisionTriggerDescription(row?.trigger)}</span>
              </DetailRow>
              <DetailRow label="适配器" dense divided={false} valueSize="xs" valueClassName="font-mono">
                {row?.adapter_id || "-"}
              </DetailRow>
              <DetailRow
                label="上一版本"
                dense
                divided={false}
                valueSize="xs"
                valueClassName="tnum font-mono"
              >
                {row?.previous_revision_id ?? "-"}
              </DetailRow>
            </DetailList>
          </section>

          <section className="space-y-1.5">
            <p className="text-2xs font-medium text-title">Artifact 摘要</p>
            <div className="flex items-center gap-1.5">
              <code className="min-w-0 flex-1 truncate rounded border border-border bg-surface-2 px-2 py-1 font-mono text-2xs text-body">
                {row?.artifact_hash || "-"}
              </code>
              {row && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void copyText(row.artifact_hash, "Artifact 哈希")}
                >
                  <ACTION_ICONS.copy className="h-3.5 w-3.5" />
                  复制
                </Button>
              )}
            </div>
          </section>

          {row && (
            <RevisionDiffPanel
              row={row}
              baseline={baseline}
              onBaselineChange={setBaseline}
              loadCandidates={loadBaselines}
              diff={diffQuery.data}
              loading={diffQuery.isPending || diffQuery.isFetching}
              error={diffQuery.isError ? errorMessage(diffQuery.error) : null}
            />
          )}

          {(failed || (row?.error_detail ?? "") !== "" || (row?.validation_note ?? "") !== "") && (
            <section className="space-y-1.5">
              <p className="text-2xs font-medium text-title">失败详情</p>
              {failed && (row?.error_detail ?? "") !== "" ? (
                <pre className="overflow-x-auto rounded-md border border-danger bg-danger-soft p-2 font-mono text-2xs leading-5 text-danger-text">
                  {row?.error_detail}
                </pre>
              ) : (
                <p className="text-2xs text-faint">
                  {row?.error_detail || "该版本未记录失败详情。"}
                </p>
              )}
              {(row?.validation_note ?? "") !== "" && (
                <p className="text-2xs text-faint">校验备注：{row?.validation_note}</p>
              )}
            </section>
          )}

          {row && (
            <section className="space-y-1.5 border-t border-border pt-3">
              <p className="text-2xs font-medium text-title">回滚</p>
              {rollbackBlock !== null ? (
                <p className="text-2xs text-faint">{rollbackBlock}</p>
              ) : (
                <Button
                  variant="danger"
                  size="sm"
                  disabled={!canRollback || rollback.isPending || rollbackFeedback.locked}
                  title={
                    rollbackFeedback.verifying
                      ? "正在刷新核对最新版本与配置状态，完成前不能再次回滚；请稍候…"
                      : rollbackFeedback.locked
                        ? "上次回滚结果待核对：先点「刷新核对」，确认这次回滚有没有生效，完成前不能再次回滚"
                        : undefined
                  }
                  onClick={() => setConfirmOpen(true)}
                >
                  <ACTION_ICONS.undo className="h-3.5 w-3.5" /> {rollbackFeedback.buttonLabel}
                </Button>
              )}
              {!canRollback && <p className="text-2xs text-faint">回滚需要 config:write 权限。</p>}
              <p className="text-2xs text-faint">
                回滚会按这个版本的内容重新下发；内容有变化时生成新版本留档，不会原地改历史；内容未变时不新增版本。
              </p>
              <SaveFeedback feedback={rollbackFeedback} onReload={refreshRevisions} />
              {refreshWarning !== null && (
                <Alert variant="warning" data-slot="rollback-refresh-warning">
                  <AlertTitle>回滚已成功，但刷新列表/状态失败</AlertTitle>
                  <AlertDescription className="flex flex-wrap items-center gap-2">
                    <span>当前列表可能已过期：{refreshWarning}。请重试刷新后再操作。</span>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        void refreshRevisions()
                          .then(() => setRefreshWarning(null))
                          .catch((error) => setRefreshWarning(errorMessage(error)));
                      }}
                    >
                      重试刷新
                    </Button>
                  </AlertDescription>
                </Alert>
              )}
            </section>
          )}
        </SheetBody>
      </SheetContent>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        destructive
        title={"回滚到版本 " + (row?.id ?? "") + "？"}
        confirmLabel="回滚"
        requireInput="回滚"
        description={
          "回滚到该版本将把选中的旧配置重新下发：基座网关会重新加载该版本的渲染产物，覆盖当前生效配置；" +
          "回滚本身通常生成新版本留档，内容未变时不新增版本；需要时可按新版本号再回滚回来。请输入「回滚」二字确认。"
        }
        onConfirm={() => {
          if (row) {
            setConfirmOpen(false);
            rollback.mutate(row.id);
          }
        }}
      />
    </Sheet>
  );
}

/**
 * 配置版本（W10 票62）：原 /config-revisions 独立页并进网关策略的「配置版本」
 * 页签（/gateway-policies?tab=revisions）；回滚反馈（提交中/已生效/失败重试）
 * 都留在这个页签内完成。页级标题由网关策略页提供，这里不再重复 h1。
 */
export function ConfigRevisionsTab() {
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const canWrite = can("config:write");
  // IA-06：搜索/显示全部/排序/分页全部来自 URL，刷新、深链、切页签回来保持同一视图。
  const listState = useListUrlState({
    filterDefaults: { q: "", showAll: "0" },
    filterValues: { showAll: ["0", "1"] },
    pageSizeOptions: PAGE_SIZE_OPTIONS,
    sortableColumns: ["created_at_ms"],
  });
  const search = listState.filters.q;
  const showAll = listState.filters.showAll === "1";
  const offset = listState.offset;
  const pageSize = listState.pageSize;
  const DEFAULT_SORT: ServerSortState = { columnId: "created_at_ms", direction: "desc" };
  const sort = listState.sort ?? DEFAULT_SORT;
  const sortParam = serverSortParam(sort);
  const [retryConfirmRow, setRetryConfirmRow] = useState<ConfigRevision | null>(null);
  const [retryRefreshWarning, setRetryRefreshWarning] = useState<string | null>(null);
  const q = useQuery<ListEnvelope<ConfigRevision>>({
    queryKey: ["config-revisions", "server", search, offset, pageSize, sortParam, showAll],
    placeholderData: keepPreviousData,
    queryFn: async () =>
      controlPlane.config.revisions({
        pageSize,
        offset,
        filters: revisionListFilters(showAll),
        ...(search.trim() === "" ? {} : { q: search.trim() }),
        ...(sortParam === undefined ? {} : { sort: sortParam }),
      }),
  });
  const [detailRow, setDetailRow] = useState<ConfigRevision | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // F03：重试下发后的「刷新核对」等待真实回读；读取失败向上抛，保留 SaveFeedback 锁定与草稿。
  const refreshRevisions = () =>
    refreshActiveQueriesOrThrow(queryClient, [["config-revisions"], ["config-status"]]);
  // 失败行「重试」= 按当前保存的配置手动下发一次，和保存共用同一套反馈。
  const retry = useMutation({
    mutationFn: (row: ConfigRevision) => controlPlane.config.apply(retryReason(row)),
    onSuccess: () => {
      // 下发已成功：后台回读列表与状态；回读失败不把成功结果反写成失败，但必须显式标记列表可能过期。
      setRetryRefreshWarning(null);
      void refreshRevisions()
        .then(() => setRetryRefreshWarning(null))
        .catch((error) => setRetryRefreshWarning(errorMessage(error)));
    },
  });
  const retryFeedback = useSaveFeedback(retry, {
    idleButtonLabel: "重试",
    describeApplied: (result) => "已重新下发，生成版本 " + result.id + "；基座网关已确认生效",
  });

  const searchActive = search.trim() !== "";
  const listStaleError = q.isError && q.data !== undefined ? errorMessage(q.error) : null;
  const rowTone = (row: ConfigRevision): TableRowTone | undefined =>
    row.status === "failed" ? "danger" : undefined;

  const columns: TableColumn<ConfigRevision>[] = [
    {
      key: "id",
      label: "版本",
      // W6 ticket 10（user story 46）：版本列头身左对齐一致，只保留等宽数字。
      className: "tnum",
      sortable: true,
      sortValue: (row) => row.id,
      cell: (row) => <span className="tnum">{row.id}</span>,
    },
    {
      key: "trigger",
      label: "触发",
      sortable: true,
      sortValue: (row) => row.trigger,
      cell: (row) => (
        <Badge tone={revisionTriggerTone(row.trigger)}>{revisionTriggerLabel(row.trigger)}</Badge>
      ),
    },
    {
      key: "operator",
      label: "操作人",
      sortable: true,
      sortValue: (row) => row.operator,
      // 这一列原来没有自定义 cell：表格回退渲染 accessor 取到的值（操作人原样透出）。
      cell: (row) => row.operator,
    },
    {
      key: "status",
      label: "状态",
      sortable: true,
      sortValue: (row) => row.status,
      cell: (row) => {
        const meta = revisionStatusMeta(row.status);
        return <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>;
      },
    },
    {
      key: "created_at_ms",
      label: "时间",
      className: "text-right tnum",
      sortable: true,
      sortValue: (row) => row.created_at_ms,
      cell: (row) => <span className="tnum text-2xs">{fmtMs(row.created_at_ms)}</span>,
    },
    {
      key: "reason",
      label: "备注",
      sortable: true,
      sortValue: (row) => row.reason,
      cell: (row) => (
        <span className="block max-w-80 truncate text-2xs text-muted-foreground">
          {row.reason || "-"}
          {!row.has_full_content && (
            <span className={row.status === "failed" ? "ml-1 text-danger-text" : "ml-1 text-warning-text"}>
              {SUMMARY_ONLY_LABEL}
            </span>
          )}
        </span>
      ),
    },
    {
      key: "actions",
      label: "操作",
      sticky: "right",
      cell: (row) => (
        <RevisionActions
          row={row}
          canRetry={canWrite}
          retryPending={retry.isPending && retry.variables?.id === row.id}
          retryBusy={retry.isPending}
          retryLocked={retryFeedback.locked}
          retryLockedReason={
            retryFeedback.verifying
              ? "正在刷新核对最新版本与配置状态，完成前不能再次重试下发"
              : "上次下发结果待核对：先点上方「刷新核对」，确认服务端状态后再重试"
          }
          onOpen={(next) => {
            setDetailRow(next);
            setDrawerOpen(true);
          }}
          onRetry={(next) => {
            if (retry.isPending || retryFeedback.locked) return;
            setRetryConfirmRow(next);
          }}
        />
      ),
    },
  ];

  return (
    // 票 81 一屏布局：说明、筛选条与保存反馈固定在上方，版本表格（DataTable fill）
    // 吃满剩余高度、内部滚动、分页贴底；配置版本页签内容区不再整页滚动。
    <div className="flex h-full min-h-0 flex-col gap-4">
      <p className="shrink-0 text-2sm text-faint">
        配置发布不可变：每次变更通常新建版本；回滚通常生成新版本，内容未变时不新增，也不会原地修改历史。
      </p>
      <RevisionsToolbar
        className="shrink-0"
        showAll={showAll}
        onShowAllChange={(next) => listState.setFilter("showAll", next ? "1" : "0")}
      />
      <SaveFeedback
        className="shrink-0"
        feedback={retryFeedback}
        onReload={refreshRevisions}
      />
      {retryRefreshWarning !== null && (
        <Alert variant="warning" className="shrink-0" data-slot="retry-refresh-warning">
          <AlertTitle>重试下发已成功，但刷新列表/状态失败</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>当前列表可能已过期：{retryRefreshWarning}。请重试刷新，不要依据旧行重复下发。</span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void refreshRevisions()
                  .then(() => setRetryRefreshWarning(null))
                  .catch((error) => setRetryRefreshWarning(errorMessage(error)));
              }}
            >
              重试刷新
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {listStaleError !== null && (
        <Alert variant="warning" className="shrink-0" data-slot="revisions-stale-warning">
          <AlertTitle>刷新失败：当前显示的是上次成功读取的版本列表，可能已过期</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>{listStaleError}。请重试读取后再进行重试/回滚判断。</span>
            <Button
              variant="secondary"
              size="sm"
              loading={q.isFetching}
              loadingLabel="重试中…"
              onClick={() => void q.refetch()}
            >
              重试读取
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <DataTable
        fill
        // 票 185 回归：这张表在并表之前就是 h-10 档，保持不变（紧凑档是迁走表格的基线）。
        density="regular"
        columns={columns}
        data={q.data?.items ?? []}
        loading={q.isPending}
        error={q.isError && q.data === undefined ? (q.error as Error).message : null}
        onRetry={() => void q.refetch()}
        rowTone={rowTone}
        emptyText={
          searchActive ? "没有匹配的版本" : showAll ? "还没有配置版本" : "还没有人工下发的配置版本"
        }
        emptyDescription={
          searchActive
            ? "换个关键词，或者清除筛选看全部人工下发记录。"
            : showAll
              ? "保存配置后会自动下发并在这里留档。"
              : "保存配置后会自动下发并在这里留档；自动调整与回滚记录默认收起，可以打开上面的开关查看。"
        }
        emptyAction={
          searchActive ? (
            <Button variant="secondary" size="sm" onClick={() => listState.setFilter("q", "")}>
              清除筛选
            </Button>
          ) : showAll ? undefined : (
            <Button variant="secondary" size="sm" onClick={() => listState.setFilter("showAll", "1")}>
              显示全部记录
            </Button>
          )
        }
        storageKey="slipstream.cols.config-revisions"
        paging={serverPaging({
          offset,
          pageSize,
          total: q.data?.total ?? 0,
          totalCapped: q.data?.total_capped ?? false,
          onOffsetChange: (nextOffset) =>
            listState.setPage(Math.floor(nextOffset / listState.pageSize) + 1),
          onPageSizeChange: listState.setPageSize,
          sort,
          onSortChange: (next) => listState.setSort(next ?? DEFAULT_SORT),
          sortableColumns: ["created_at_ms"],
          search,
          onSearchChange: (value) => listState.setFilter("q", value),
          searchPlaceholder: "搜索版本 / 操作人 / 备注",
        })}
      />
      <RevisionDetailDrawer row={detailRow} open={drawerOpen} onOpenChange={setDrawerOpen} />
      <ConfirmDialog
        open={retryConfirmRow !== null}
        onOpenChange={(open) => {
          if (!open) setRetryConfirmRow(null);
        }}
        destructive
        title={"重新下发当前已保存的配置？（失败版本 " + (retryConfirmRow?.id ?? "") + "）"}
        confirmLabel="下发"
        requireInput="下发"
        description={
          <>
            <span className="block" data-slot="retry-confirm-impact">
              重试会把当前已保存的配置重新渲染并下发到基座网关，立即影响线上流量，并可能生成新的配置版本；不会回滚已生效的配置。请先确认当前配置仍符合预期。
            </span>
            <span className="mt-1 block">请输入「下发」二字确认。</span>
          </>
        }
        onConfirm={() => {
          const target = retryConfirmRow;
          if (!target || retry.isPending || retryFeedback.locked) return;
          setRetryConfirmRow(null);
          setRetryRefreshWarning(null);
          retry.mutate(target);
        }}
      />
    </div>
  );
}
