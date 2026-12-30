import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LockKeyhole } from "lucide-react";
import {
  coolingUntil,
  isCooling,
  modelRowTone,
  modelStatusKind,
  useAvailabilityMutation,
  useBatchMutation,
} from "@/components/models/availability";
import { UpstreamModelDrawer } from "@/components/models/upstream-model-drawer";
import { UpstreamModelPriceSummary } from "@/components/models/upstream-model-price-summary";
import {
  publicStateRowPending,
  usePublicStateMutation,
  type PublicStateContext,
} from "@/components/models/public-state";
import { PublicStateBatchButtons, PublicStateCell } from "@/components/models/public-state-cell";
import { ModelParamsCell } from "@/components/models/model-params-cell";
import { DataTable } from "@/components/data-table";
import { QueryStaleNotice } from "@/components/models/query-stale-notice";
import { BatchReceiptAlert, type ModelBatchReceipt } from "@/components/models/batch-receipt";
import { selectionAfterToggleAll, selectionColumn } from "@/components/table-selection";
import { ActionButton } from "@/components/ui/action-button";
import { Badge } from "@/components/ui/badge";
import { BulkBar, BulkBarAction } from "@/components/ui/bulk-bar";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Empty } from "@/components/ui/empty";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import { StatusIcon } from "@/components/ui/status-icon";
import { ResultCell } from "@/components/ui/table";
import { controlPlane } from "@/lib/control-plane";
import { queryOptions } from "@/lib/query-options";
import { fmtInt } from "@/lib/format";
import { ACTION_ICONS } from "@/lib/icons";
import { pendingLabel, pendingTitle } from "@/lib/pending-action";
import { usePermissions } from "@/lib/permissions";
import { announceSaveApplied, announceSaveFailed } from "@/lib/save-feedback";
import { formatDateTime, useTimezone } from "@/lib/time";
import { batchDeleteDescription, batchDeleteTitle, modelsPanelBatch } from "./models-batch";
import {
  probeSummary,
  isClosedProbeRow,
  probeSkippedCount,
  probeSkippedNames,
  splitProbeTargets,
  type ModelProbeController,
  type ProbeOutcome,
} from "./model-probe";
import type { TableColumn } from "@/lib/table-columns";
import { serverPaging, serverSortParam } from "@/lib/table-server";
import { useListUrlState } from "@/lib/use-list-url-state";
import type { ModelTestResultItem } from "@/lib/control-plane/operations/upstreams";
import { ModelProbeBadge, ModelProbeProgress } from "./model-probe-view";
import { type UpstreamRow } from "./shared";
import type { UpstreamModel } from "@/types";

/** 票 133：后端允许的排序列（api/src/l06_api/routers_models.py 的 UPSTREAM_MODEL_SORTS）。
 *  服务端模式下本地排序不可用，未列出的列不显示排序箭头。 */
const SERVER_SORTABLE = ["name"];

/** Tab2 路由与模型：本上游登记的上游模型表 + 会话内模型探测（W5 ticket 07）。
 *
 *  「模型拉取」（GET /models，探测导入）与「模型探测」（POST models/probe，最小 chat）
 *  是两个独立动作；探测逐模型串行、可中止，已关闭的模型不参与（票 205），结果只在本页会话内展示、不落库。 */
/** 日志回读结果 → 本页徽章的展示形状（只取徽章需要的字段，不硬造探测行）。 */
function persistedToProbeItem(item: ModelTestResultItem): ProbeOutcome {
  return {
    ok: item.ok,
    status: item.status,
    latency_ms: item.latency_ms,
    error_type: item.ok ? "" : item.status >= 400 ? "http" : "connection",
    message: item.error,
  };
}

export function UpstreamModelsPanel({
  upstream,
  probe,
  onFetchModels,
}: {
  upstream: UpstreamRow;
  probe: ModelProbeController;
  onFetchModels: () => void;
}) {
  const qc = useQueryClient();
  const { can } = usePermissions();
  const canWrite = can("upstream_models:write");
  // 拉取模型走 discover-models / import-models，后端要求渠道维护权限（upstreams:write）。
  const canFetchModels = can("upstreams:write");
  // 票 83：公开状态的读写权限是 public_models:write，与上游模型启用权限互相独立。
  const canPublicState = can("public_models:write");
  // 票 134：勾选列同时服务两类批量，任一权限可写就显形；批量条里的按钮各按自己的键显形。
  const batchPerms = modelsPanelBatch(canWrite, canPublicState);
  const canCost = can("billing:cost");
  // 票 133（规范 6.7 / 13）：搜索、排序、页码与每页条数都进 URL，刷新与分享后还原同一视图；
  // 列表口径与模型管理页上游模型页签一致（服务端分页，页面只拿当前页）。
  const listState = useListUrlState({
    filterDefaults: { q: "" },
    pageSizeOptions: PAGE_SIZE_OPTIONS,
    sortableColumns: SERVER_SORTABLE,
  });
  const search = listState.filters.q;
  const { offset, pageSize, sort } = listState;
  const sortParam = serverSortParam(sort);
  const q = useQuery({
    queryKey: ["upstream-models", upstream.id, search, offset, pageSize, sortParam],
    placeholderData: keepPreviousData,
    queryFn: () =>
      controlPlane.models.listUpstreamModels({
        pageSize,
        offset,
        ...(search.trim() === "" ? {} : { q: search.trim() }),
        ...(sortParam === undefined ? {} : { sort: sortParam }),
        // 票 133：上游过滤交给后端（后端已支持 upstream_id），不再取回全部再客户端过滤。
        filters: { upstream_id: upstream.id },
      }),
  });
  const { mode: timezone } = useTimezone();
  const resultsQ = useQuery({
    queryKey: ["model-test-results", upstream.id],
    queryFn: () => controlPlane.upstreams.listModelTestResults(upstream.id),
    ...queryOptions.poll("slow", "list"),
  });
  const [drawer, setDrawer] = useState<{ open: boolean; initial: UpstreamModel | null }>({
    open: false,
    initial: null,
  });
  // ticket 11 / W11 票85：启停与解除冷却统一走 availability（window_skip 提示、列表与
  // availability-rules 刷新都在 useAvailabilityMutation 里）；冷却设置仍只在抽屉里。
  const availability = useAvailabilityMutation("upstream");
  // 票 83：公开状态列与批量切换（复用公开模型批量接口），与模型启用互相独立。
  const publicState = usePublicStateMutation();
  const publicStateContext: PublicStateContext = {
    canWrite: canPublicState,
    upstreamEnabled: (upstreamId) => (upstreamId === upstream.id ? upstream.enabled : false),
  };
  // 票 134：批量启用/关闭/删除走上游模型批量端点（后端已有，无需改动）。
  const batch = useBatchMutation("upstream");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // 批量删除不可逆（ADR-053 / 规范 10.3）：先确认并写明条数与「整批不删」。
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [pendingBatchAction, setPendingBatchAction] = useState<"enable" | "disable" | null>(null);
  const [batchReceipt, setBatchReceipt] = useState<ModelBatchReceipt | null>(null);
  const [deletingModel, setDeletingModel] = useState<UpstreamModel | null>(null);

  // 稳定引用：TanStack Table 行模型 memo 依赖 data 引用（见 DataTable 注释）。
  // 票 133：rows 就是后端返回的当前页，不再本地按 upstream_id 过滤（过滤已交给请求）。
  const rows = useMemo(() => q.data?.items ?? [], [q.data]);
  // 票 133：分页条与表头总数取后端 total，不再用已取回的行数。
  const total = q.data?.total ?? 0;
  const selectedRows = rows.filter((row) => selected.has(row.id));
  const toggleRow = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleAll = () => setSelected(selectionAfterToggleAll(rows, selected, (row) => row.id));
  const summary = probeSummary(probe.session);
  const probePlan = useMemo(() => splitProbeTargets(rows), [rows]);
  const skippedCount = probeSkippedCount(probe.session.skipped);
  const skippedNames = probeSkippedNames(probe.session.skipped);
  const finished = !probe.session.running && (probe.session.total > 0 || skippedCount > 0);
  const persistedByModel = useMemo(
    () => new Map((resultsQ.data?.items ?? []).map((item) => [item.model_id, item] as const)),
    [resultsQ.data],
  );
  // 运行结束后回读一次日志，刷新后仍能看到最近一次测试结果。
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !probe.session.running) {
      void qc.invalidateQueries({ queryKey: ["model-test-results", upstream.id] });
    }
    wasRunning.current = probe.session.running;
  }, [probe.session.running, qc, upstream.id]);

  const del = useMutation({
    mutationFn: (model: UpstreamModel) => controlPlane.models.removeUpstreamModel(model.id),
    onSuccess: () => {
      announceSaveApplied("模型已删除，已从列表移除");
      void qc.invalidateQueries({ queryKey: ["upstream-models"] });
      void qc.invalidateQueries({ queryKey: ["upstream", upstream.id] });
    },
    onError: (error) => announceSaveFailed(error),
  });

  const selectColumn = selectionColumn<UpstreamModel>({
    rows,
    selected,
    rowId: (row) => row.id,
    rowName: (row) => row.name,
    onToggleAll: toggleAll,
    onToggleRow: (row) => toggleRow(row.id),
  });

  // 票 134：批量只作用当前页的选中项（票 133 的服务端分页），翻页后不跨页带入。
  const selectedIds = selectedRows.map((row) => row.id);
  const BATCH_LABELS = { enable: "批量启用", disable: "批量关闭", delete: "批量删除" } as const;
  const buildReceipt = (
    label: string,
    names: Map<string, string>,
    result: {
      changed: string[];
      missing: string[];
      failed: Array<{ id: string; message: string }>;
    },
  ): ModelBatchReceipt => ({
    label,
    changed: result.changed.map((id) => ({ id, name: names.get(id) ?? id })),
    missing: result.missing.map((id) => ({ id, name: names.get(id) ?? id })),
    failed: result.failed.map((item) => ({
      id: item.id,
      name: names.get(item.id) ?? item.id,
      message: item.message,
    })),
  });
  const executeBatch = (action: "enable" | "disable" | "delete") => {
    const ids = selectedIds;
    const names = new Map(rows.map((row) => [row.id, row.name] as const));
    batch.mutate(
      { ids, action },
      {
        onSuccess: (result) => {
          setBatchReceipt(buildReceipt(BATCH_LABELS[action], names, result));
          const bad = new Set([...result.failed.map((item) => item.id), ...result.missing]);
          setSelected(bad.size > 0 ? new Set(ids.filter((id) => bad.has(id))) : new Set());
          // 上游详情的模型计数/引用数跟着变。
          void qc.invalidateQueries({ queryKey: ["upstream", upstream.id] });
        },
      },
    );
  };
  const runBatch = (action: "enable" | "disable" | "delete") => {
    if (action === "delete") {
      executeBatch("delete");
      return;
    }
    // ERR-01 L2：批量启停先确认对象/数量/后果，确认后才真正下发。
    setPendingBatchAction(action);
  };

  // 票 138：提交中禁用并写明原因（规范 7.3 / 7.5）；正在跑的那一个用进行时文案。
  const runningBatch = batch.isPending ? batch.variables?.action : undefined;

  const columns: TableColumn<UpstreamModel>[] = [
    ...(batchPerms.showSelection ? [selectColumn] : []),
    {
      key: "name",
      label: "上游模型",
      // W7 t10：与模型管理页同一口径——非正常状态的名字旁出状态图标（normal 不出图标）。
      sortable: true,
      sortValue: (row) => row.name,
      cell: (row) => (
        <span className="inline-flex items-center gap-1.5">
          <span className="tnum font-medium text-title">{row.name}</span>
          <StatusIcon kind={modelStatusKind(row)} cooldownUntilMs={coolingUntil(row)} />
        </span>
      ),
    },
    {
      key: "model_type",
      label: "类型",
      // W8 t03：table-fixed 下由列定义写死宽度，内容（型号长短）不再改变列宽。
      width: "8rem",
      sortable: true,
      sortValue: (row) => row.model_type,
      cell: (row) => <Badge tone="info">{row.model_type}</Badge>,
    },
    {
      key: "public",
      label: "公开状态",
      width: "11rem",
      // 票 83：公开 = 有启用的直连别名（对外可直调）；切换复用公开模型批量接口。
      cell: (row) => (
        <PublicStateCell
          row={row}
          context={publicStateContext}
          pending={publicStateRowPending(row, publicState)}
          busy={publicState.isPending}
          onToggle={(request) => publicState.mutate({ ...request, scope: "row" })}
        />
      ),
    },
    {
      key: "params",
      label: "参数",
      width: "12rem",
      // W7 t09：与模型管理页同一口径——列里只留输入/输出上限，其余进悬浮详情。
      cell: (row) => <ModelParamsCell row={row} />,
    },
    ...(canCost
      ? [
          {
            key: "price",
            label: "进价（入 · 出 · 缓存）",
            numeric: true,
            width: "14rem",
            cell: (row: UpstreamModel) => <UpstreamModelPriceSummary model={row} />,
          } as TableColumn<UpstreamModel>,
        ]
      : []),
    {
      key: "probe",
      label: "测试结果",
      width: "11rem",
      // W8 t03：三态共用固定两行槽位（运行中/无结果/有结果），结果出现时行高与列宽不变。
      cell: (row) => {
        if (probe.session.running && probe.session.currentModelId === row.id) {
          return <ResultCell primary={<Badge tone="info">测试中…</Badge>} />;
        }
        const sessionItem = probe.session.results[row.id];
        const persistedItem = persistedByModel.get(row.id);
        const item =
          sessionItem ?? (persistedItem ? persistedToProbeItem(persistedItem) : undefined);
        if (!item) return <ResultCell primary={<span className="text-faint">未测试</span>} />;
        const title = sessionItem
          ? "本次会话测试结果"
          : persistedItem
            ? "最近一次 " +
              formatDateTime(persistedItem.started_at_ms, timezone) +
              " · 输入 " +
              fmtInt(persistedItem.input_tokens) +
              " / 输出 " +
              fmtInt(persistedItem.output_tokens) +
              " tokens"
            : undefined;
        return (
          <span title={title}>
            <ModelProbeBadge item={item} />
          </span>
        );
      },
    },
    {
      key: "actions",
      label: "操作",
      // W9：auto 布局操作列按内容 max-content 收缩（按钮组真实宽度）。
      sticky: "right",
      cell: (row) => {
        if (!canWrite) return null;
        // 票 138：删除没有确认框，提交中禁用并写明原因，避免连点发出两次写请求。
        const deleting = del.isPending && del.variables?.id === row.id;
        const rowPending = availability.isPending && availability.variables?.id === row.id;
        const rowAction = rowPending ? availability.variables?.action : undefined;
        // 票 205：已关闭模型不参与探测；原因必须用可见文字写明（禁用按钮的原生 title 不弹出）。
        const closed = isClosedProbeRow(row);
        const closedReasonId = "probe-closed-reason-" + row.id;
        return (
          <div className="flex gap-1">
            <ActionButton
              action="testConnection"
              size="sm"
              disabled={probe.running || closed}
              title={
                closed
                  ? "已关闭的模型不参与测试"
                  : "对该模型发一次最小 chat，结果写入使用日志，刷新后仍显示最近一次"
              }
              aria-describedby={closed ? closedReasonId : undefined}
              onClick={() => {
                if (closed) return;
                probe.run([{ id: row.id, name: row.name }]);
              }}
            >
              测试
            </ActionButton>
            {closed ? (
              <span
                id={closedReasonId}
                className="self-center whitespace-nowrap text-2xs text-faint"
              >
                已关闭，不测试
              </span>
            ) : null}
            <ActionButton
              action="edit"
              size="sm"
              onClick={() => setDrawer({ open: true, initial: row })}
            >
              编辑
            </ActionButton>
            <ActionButton
              action={row.enabled ? "disable" : "enable"}
              size="sm"
              disabled={availability.isPending}
              loading={rowPending && (rowAction === "disable" || rowAction === "enable")}
              loadingLabel={row.enabled ? "关闭中…" : "启用中…"}
              aria-label={rowPending ? (row.enabled ? "关闭中…" : "启用中…") : undefined}
              onClick={() =>
                availability.mutate({
                  id: row.id,
                  action: row.enabled ? "disable" : "enable",
                  ...(row.version !== undefined ? { version: row.version } : {}),
                })
              }
            >
              {row.enabled ? "关闭" : "启用"}
            </ActionButton>
            {isCooling(row) ? (
              <ActionButton
                action="releaseCooldown"
                size="sm"
                disabled={availability.isPending}
                loading={rowPending && rowAction === "release"}
                loadingLabel="解除中…"
                aria-label={rowPending && rowAction === "release" ? "解除中…" : undefined}
                onClick={() =>
                  availability.mutate({
                    id: row.id,
                    action: "release",
                    ...(row.version !== undefined ? { version: row.version } : {}),
                  })
                }
              >
                解除
              </ActionButton>
            ) : null}
            <ActionButton
              action="delete"
              size="sm"
              disabled={deleting || availability.isPending}
              title={pendingTitle(deleting)}
              onClick={() => setDeletingModel(row)}
            >
              {pendingLabel(deleting, "删除")}
            </ActionButton>
          </div>
        );
      },
    },
  ];

  // 票 135（规范 6.2 判定顺序第 5 条）：这一页只有一张主表，面板吃满页签内容区的高度，
  // 只让表体滚；根节点自己不滚，也不给表格套第二层滚动。
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-2xs text-faint">
          已接入 <span className="tnum">{total}</span> 个模型；公开模型通过成员引用这里的行。
          模型测试逐模型经基座网关发最小 chat，结果写入使用日志；刷新后仍显示最近一次测试结果。
        </p>
        {!canCost ? (
          <p className="text-2xs text-faint">
            当前账号没有成本查看权限：后端不返回进价与倍率字段，本表不展示进价列。
          </p>
        ) : null}
        {canWrite || canFetchModels ? (
          <div className="flex flex-wrap items-center gap-2">
            {canWrite ? (
              <Button size="sm" onClick={() => setDrawer({ open: true, initial: null })}>
                <ACTION_ICONS.add className="h-3.5 w-3.5" /> 添加模型
              </Button>
            ) : null}
            {canFetchModels ? (
              <ActionButton
                action="fetchModels"
                variant="secondary"
                size="sm"
                onClick={onFetchModels}
              >
                拉取模型
              </ActionButton>
            ) : null}
            {canWrite ? (
              <ActionButton
                action="testConnection"
                variant="secondary"
                size="sm"
                disabled={probe.running || rows.length === 0}
                title={
                  rows.length === 0
                    ? "先拉取或添加模型"
                    : probePlan.skipped.length > 0
                      ? "串行测试本页启用中的模型，已关闭的模型会跳过"
                      : "串行测试本页启用中的模型"
                }
                onClick={() =>
                  probe.run(probePlan.targets, { skipped: probePlan.skipped, reset: true })
                }
              >
                测试本页
              </ActionButton>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface-2/40 px-3 py-2">
        <span className="text-2xs text-faint">
          测试请求使用操作人自己的第一把有效连接密钥，结果写入使用日志。
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {probe.running ? (
            <ModelProbeProgress session={probe.session} onCancel={probe.cancel} />
          ) : null}
          {finished ? (
            <>
              <span className="text-2xs text-body">
                本次会话：成功 <span className="tnum text-success-text">{summary.ok}</span> · 失败{" "}
                <span className="tnum text-danger-text">{summary.failed}</span> · 共{" "}
                <span className="tnum">{Object.keys(probe.session.results).length}</span>
                {probe.session.cancelled ? "（已取消）" : ""}
              </span>
              {skippedCount > 0 ? (
                <span className="text-2xs text-faint">
                  {"已跳过 " + skippedCount + " 个已关闭模型：" + skippedNames.join("、")}
                </span>
              ) : null}
              <Button variant="ghost" size="sm" onClick={probe.clear}>
                清空结果
              </Button>
            </>
          ) : null}
          {probe.session.error !== "" ? (
            <span className="text-2xs text-danger-text">{probe.session.error}</span>
          ) : null}
        </div>
      </div>

      {q.isError && q.data ? (
        <QueryStaleNotice error={q.error} what="路由与模型" onRetry={() => void q.refetch()} />
      ) : null}
      {resultsQ.isError ? (
        <QueryStaleNotice
          error={resultsQ.error}
          what={resultsQ.data ? "持久化测试结果" : "不可用：持久化测试结果读取失败，仅本次会话结果有效"}
          onRetry={() => void resultsQ.refetch()}
        />
      ) : null}
      {batchReceipt ? (
        <BatchReceiptAlert receipt={batchReceipt} onDismiss={() => setBatchReceipt(null)} />
      ) : null}
      <DataTable
        fill
        // 票 185 回归：这张表在并表之前就是 h-10 档，保持不变（紧凑档是迁走表格的基线）。
        density="regular"
        columns={columns}
        data={rows}
        rowHeight="two-line"
        loading={q.isPending}
        error={q.isError && !q.data ? (q.error as Error).message : null}
        onRetry={() => void q.refetch()}
        emptyText="还没有登记模型；先点「拉取模型」探测导入，或手动添加"
        // 票 133：服务端分页——翻页、换档位、搜索、排序都回写 URL 并发新请求，表格只画当前页。
        paging={serverPaging({
          offset,
          pageSize,
          total,
          sort,
          sortableColumns: SERVER_SORTABLE,
          onSortChange: listState.setSort,
          search,
          onSearchChange: (value) => listState.setFilter("q", value),
          searchPlaceholder: "搜索模型名",
          onPageChange: listState.setPage,
          onPageSizeChange: listState.setPageSize,
          // 票 134 / 规范 7.7：批量条挂在工具条行尾，只在有选中行且有一类批量权限时出现。
          toolbarEnd:
            batchPerms.showSelection && selectedRows.length > 0 ? (
              <BulkBar
                count={selectedRows.length}
                unit="个"
                currentPage
                disabled={batch.isPending}
                disabledReason={batch.isPending ? "批量操作提交中，完成后再改选择" : undefined}
                onClear={() => setSelected(new Set())}
              >
                {batchPerms.upstreamActions ? (
                  <>
                    <BulkBarAction
                      action="enable"
                      variant="secondary"
                      disabled={batch.isPending}
                      title={pendingTitle(batch.isPending)}
                      onClick={() => runBatch("enable")}
                    >
                      {pendingLabel(runningBatch === "enable", "批量启用")}
                    </BulkBarAction>
                    <BulkBarAction
                      action="disable"
                      variant="secondary"
                      disabled={batch.isPending}
                      title={pendingTitle(batch.isPending)}
                      onClick={() => runBatch("disable")}
                    >
                      {pendingLabel(runningBatch === "disable", "批量关闭")}
                    </BulkBarAction>
                    <BulkBarAction
                      action="delete"
                      disabled={batch.isPending}
                      title={pendingTitle(batch.isPending)}
                      onClick={() => setBatchDeleteOpen(true)}
                    >
                      {pendingLabel(runningBatch === "delete", "批量删除")}
                    </BulkBarAction>
                  </>
                ) : null}
                {batchPerms.publicState ? (
                  <PublicStateBatchButtons
                    rows={selectedRows}
                    context={publicStateContext}
                    mutation={publicState}
                    disabled={batch.isPending || availability.isPending}
                    onDone={(result) => {
                      const publicNames = new Map(
                        rows.flatMap((row) =>
                          row.direct_public_model_id
                            ? [[row.direct_public_model_id, row.name] as const]
                            : [],
                        ),
                      );
                      setBatchReceipt(buildReceipt("批量公开状态", publicNames, result));
                      const bad = new Set([
                        ...result.failed.map((item) => item.id),
                        ...result.missing,
                      ]);
                      setSelected(
                        bad.size > 0
                          ? new Set(
                              selectedRows
                                .filter(
                                  (row) =>
                                    row.direct_public_model_id !== null &&
                                    row.direct_public_model_id !== undefined &&
                                    bad.has(row.direct_public_model_id),
                                )
                                .map((row) => row.id),
                            )
                          : new Set(),
                      );
                    }}
                  />
                ) : null}
              </BulkBar>
            ) : undefined,
        })}
        storageKey="slipstream.cols.upstream-models"
        // W6 ticket 11：与模型管理两表同一套行语义——关闭行微灰、冷却行微黄；
        // 状态列只表达启停已删除（启停按钮在操作列），冷却态经行色与「解除」按钮呈现。
        // 票 133：置尾改由后端默认排序负责（无显式排序时关闭行排在最后），客户端 closedLast 不再适用。
        rowTone={modelRowTone}
      />
      <ConfirmDialog
        open={pendingBatchAction !== null}
        onOpenChange={(open) => {
          if (!open) setPendingBatchAction(null);
        }}
        title={
          pendingBatchAction
            ? (pendingBatchAction === "enable" ? "批量启用 " : "批量关闭 ") + selectedRows.length + " 个上游模型？"
            : ""
        }
        description={
          pendingBatchAction
            ? "将立即" +
              (pendingBatchAction === "enable" ? "启用" : "关闭") +
              "选中的 " +
              selectedRows.length +
              " 个上游模型：" +
              (pendingBatchAction === "enable"
                ? "它们会重新参与路由并接收流量。"
                : "相关路由不再选择它们，调用会受影响。") +
              "对象：" +
              selectedRows.map((row) => row.name).join("、") +
              "。批量修改立即生效，提交后请按回执核对。"
            : undefined
        }
        confirmLabel={pendingBatchAction === "enable" ? "启用" : "关闭"}
        destructive={pendingBatchAction === "disable"}
        initialFocus="cancel"
        onConfirm={() => {
          if (pendingBatchAction === null) return;
          const action = pendingBatchAction;
          setPendingBatchAction(null);
          executeBatch(action);
        }}
      />
      <ConfirmDialog
        open={deletingModel !== null}
        onOpenChange={(open) => {
          if (!open) setDeletingModel(null);
        }}
        title={"删除上游模型 " + (deletingModel?.name ?? "") + "？"}
        description="将删除该上游模型，相关路由不再可用；仍被公开模型引用的会拒绝删除；自动生成的直连成员随之清理。此操作不可逆。"
        confirmLabel="删除"
        destructive
        onConfirm={() => {
          if (deletingModel !== null) del.mutate(deletingModel);
        }}
      />
      {/* 票 134：批量删除走确认框，写明条数与「任一条不可删则整批不删」（规范 10.3）。 */}
      <ConfirmDialog
        open={batchDeleteOpen}
        onOpenChange={setBatchDeleteOpen}
        title={batchDeleteTitle(selectedRows.length)}
        description={batchDeleteDescription(selectedRows.length)}
        confirmLabel="删除"
        destructive
        onConfirm={() => runBatch("delete")}
      />
      {drawer.open ? (
        <UpstreamModelDrawer
          initial={drawer.initial}
          upstreams={[upstream]}
          canCost={canCost}
          onClose={() => setDrawer({ open: false, initial: null })}
          onSaved={() => {
            void qc.invalidateQueries({ queryKey: ["upstreams"] });
            void qc.invalidateQueries({ queryKey: ["upstream", upstream.id] });
          }}
        />
      ) : null}
    </div>
  );
}

/** 未保存草稿占位：路由与模型 / 请求与响应两个 Tab 在新建时不可用。 */
export function LockedTabNotice({ subject }: { subject: string }) {
  return (
    <Empty
      icon={LockKeyhole}
      title={"先保存上游渠道，再配置" + subject}
      description="路由与模型、改写规则都挂在已保存的上游上。"
    />
  );
}
