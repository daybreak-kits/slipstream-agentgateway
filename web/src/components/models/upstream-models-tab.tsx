import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/notify";
import { queryOptions } from "@/lib/query-options";
import { useNavigate } from "react-router-dom";
import { announceSaveApplied, announceSaveFailed } from "@/lib/save-feedback";
import { BatchReceiptAlert, type ModelBatchReceipt } from "@/components/models/batch-receipt";
import {
  coolingUntil,
  isCooling,
  modelRowTone,
  modelStatusKind,
  periodicByRow,
  ruleSummary,
  useAvailabilityMutation,
  useAvailabilityRulesQuery,
  useBatchMutation,
} from "@/components/models/availability";
import {
  asModelTypeSource,
  isImageType,
  MODEL_TYPES,
  TYPE_SOURCE_LABELS,
} from "@/components/models/model-vocab";
import { ModelParamsCell } from "@/components/models/model-params-cell";
import { BatchPriceDialog } from "@/components/pricing/batch-price-dialog";
import { UpstreamModelDrawer } from "@/components/models/upstream-model-drawer";
import { UpstreamModelPriceSummary } from "@/components/models/upstream-model-price-summary";
import {
  publicStateRowPending,
  usePublicStateMutation,
  type PublicStateContext,
} from "@/components/models/public-state";
import { PublicStateBatchButtons, PublicStateCell } from "@/components/models/public-state-cell";
import { DataTable } from "@/components/data-table";
import { QueryStaleNotice } from "@/components/models/query-stale-notice";
import { selectionAfterToggleAll, selectionColumn } from "@/components/table-selection";
import { MODEL_SORTABLE_COLUMNS } from "@/lib/table-columns";
import type { TableColumn } from "@/lib/table-columns";
import { ActionButton } from "@/components/ui/action-button";
import { Badge } from "@/components/ui/badge";
import { BulkBar, BulkBarAction } from "@/components/ui/bulk-bar";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FilterSelect } from "@/components/ui/filter-select";
import { FilterControl } from "@/components/ui/filter-control";
import { FilterTags, filterEmptyDescription, type FilterTag } from "@/components/ui/filter-tags";
import { HoverInfo } from "@/components/ui/hover-info";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusIcon } from "@/components/ui/status-icon";
import { controlPlane } from "@/lib/control-plane";
import { pendingLabel, pendingTitle } from "@/lib/pending-action";
import { serverPaging, serverSortParam } from "@/lib/table-server";
import { useFilterCounts } from "@/lib/use-filter-counts";
import { useListFocusId } from "@/lib/list-focus";
import { useListUrlState } from "@/lib/use-list-url-state";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import { fmtInt, fmtMs } from "@/lib/format";
import { ACTION_ICONS } from "@/lib/icons";
import { usePermissions } from "@/lib/permissions";
import { SELECT_ALL_VALUE } from "@/lib/select-sentinels";
import type { UpstreamModel } from "@/types";

/** 周期冷却窗口语义增强（窗口期内启用=仅跳过当前窗口）待后端合入；本页文案按现行为描述。 */
/** 状态筛选（票 103：选项后带命中条数）；「全部状态」= 不按启停过滤。 */
const STATUS_OPTIONS = [
  { value: "all", label: "全部状态" },
  { value: "enabled", label: "启用" },
  { value: "disabled", label: "关闭" },
];
const STATUS_FILTER_VALUES: readonly string[] = STATUS_OPTIONS.map((option) => option.value);

const ENABLE_SEMANTICS_NOTE =
  "启用为本次启用：解除该行托管冷却；若周期规则正处于窗口期，本次启用仅跳过当前窗口，后续窗口照常冷却（GLOSSARY §3）。";

// ---------------------------------------------------------------- 上游模型 Tab

export interface UpstreamModelsTabProps {
  /** 页头「登记模型」的触发信号：数值递增即打开新建抽屉（票 93，页头按钮与 ?new=1 共用）。 */
  newRequest?: number;
}

export function UpstreamModelsTab({ newRequest }: UpstreamModelsTabProps) {
  const { can } = usePermissions();
  const canCost = can("billing:cost");
  const canWrite = can("upstream_models:write");
  // 票 83：公开状态的读写权限是 public_models:write，与上游模型启用权限互相独立。
  const canPublicState = can("public_models:write");
  const navigate = useNavigate();
  const qc = useQueryClient();
  const availability = useAvailabilityMutation("upstream");
  const batch = useBatchMutation("upstream");
  const publicState = usePublicStateMutation();
  const rulesQuery = useAvailabilityRulesQuery(can("availability:read"));
  // 周期规则按行索引（票 148）：列定义的依赖要稳定，不能每次渲染新建 Map。
  const periodicRules = useMemo(
    () => periodicByRow(rulesQuery.data, "upstream_model"),
    [rulesQuery.data],
  );

  const [selected, setSelected] = useState<Set<string>>(new Set());
  // 批量删除上游模型不可逆（ADR-053 / 规范 10.3）：先确认并写明影响条数。
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  // ERR-01 L2：批量启停/公开状态先确认；FB-05：部分失败保留页内回执与失败行勾选。
  const [pendingBatchAction, setPendingBatchAction] = useState<"enable" | "disable" | null>(null);
  const [batchReceipt, setBatchReceipt] = useState<ModelBatchReceipt | null>(null);
  const [deletingModel, setDeletingModel] = useState<UpstreamModel | null>(null);
  // 票 93（规范 6.7 / 13）：搜索、类型筛选、排序、页码、每页条数都进 URL；
  // 票 103 补状态筛选（选项带命中条数），默认「全部状态」= 不按启停过滤。
  const listState = useListUrlState({
    filterDefaults: { q: "", type: SELECT_ALL_VALUE, status: "all" },
    filterValues: { status: STATUS_FILTER_VALUES },
    pageSizeOptions: PAGE_SIZE_OPTIONS,
    sortableColumns: MODEL_SORTABLE_COLUMNS,
  });
  const search = listState.filters.q;
  const typeValue = listState.filters.type;
  const status = listState.filters.status;
  const { offset, pageSize, sort } = listState;
  /** 命令面板的定位参数（票 153）：地址带 ?focus=<id> 时把那一行标出来。 */
  const focusId = useListFocusId();
  const sortParam = serverSortParam(sort);
  // 状态命中数（票 103）：后端按状态分组、保留关键词与类型；与列表分开请求，不阻塞列表。
  const statusCounts = useFilterCounts({
    queryKey: ["upstream-models", "filter-counts", search, typeValue],
    load: () =>
      controlPlane.models.upstreamModelFilterCounts({
        ...(search.trim() === "" ? {} : { q: search.trim() }),
        ...(typeValue === SELECT_ALL_VALUE ? {} : { modelType: typeValue }),
      }),
  });
  // 服务端列表（票 53）：搜索/类型筛选/状态筛选/排序/翻页都进请求，页面只拿当前页。
  const q = useQuery({
    queryKey: ["upstream-models", search, typeValue, status, offset, pageSize, sortParam],
    placeholderData: keepPreviousData,
    ...queryOptions.poll("standard", "list"),
    queryFn: async () =>
      controlPlane.models.listUpstreamModels({
        pageSize,
        offset,
        ...(search.trim() === "" ? {} : { q: search.trim() }),
        ...(sortParam === undefined ? {} : { sort: sortParam }),
        filters: {
          ...(typeValue === SELECT_ALL_VALUE ? {} : { model_type: typeValue }),
          ...(status === "all" ? {} : { enabled: status === "enabled" }),
        },
      }),
  });
  const qUpstreams = useQuery({
    queryKey: ["upstreams"],
    queryFn: async () => (await controlPlane.upstreams.list()).items,
  });
  // 票 83：「公开状态」只看公开模型写权限——它与上游模型/渠道的启用互相独立，
  // 未启用只让切换置灰，不影响其它能力。
  // 两者都进列定义依赖：引用一稳，列定义才不会每 30 秒轮询重建一次。
  const upstreamEnabledById = useMemo(
    () => new Map((qUpstreams.data ?? []).map((row) => [row.id, row.enabled] as const)),
    [qUpstreams.data],
  );
  const publicStateContext = useMemo<PublicStateContext>(
    () => ({
      canWrite: canPublicState,
      upstreamEnabled: (upstreamId: string) => upstreamEnabledById.get(upstreamId) ?? false,
    }),
    [canPublicState, upstreamEnabledById],
  );
  const [drawer, setDrawer] = useState<{ open: boolean; initial: UpstreamModel | null }>({
    open: false,
    initial: null,
  });
  const [batchPrice, setBatchPrice] = useState(false);
  // 票 93：页头「登记模型」（含 ?new=1）通过递增 newRequest 请求打开抽屉；读到即消费，
  // 之后刷新/返回不再重复弹。
  const handledNewRequest = useRef(newRequest ?? 0);
  useEffect(() => {
    if (newRequest === undefined || newRequest === handledNewRequest.current) return;
    handledNewRequest.current = newRequest;
    setDrawer({ open: true, initial: null });
  }, [newRequest]);

  const rows = q.data?.items ?? [];
  const total = q.data?.total ?? 0;
  const totalCapped = q.data?.total_capped ?? false;

  const del = useMutation({
    mutationFn: (id: string) => controlPlane.models.removeUpstreamModel(id),
    onSuccess: () => {
      announceSaveApplied("上游模型已删除，已从列表移除；引用它的公开模型成员同步更新");
      void qc.invalidateQueries({ queryKey: ["upstream-models"] });
      void qc.invalidateQueries({ queryKey: ["public-models"] });
    },
    onError: (error) => announceSaveFailed(error),
  });

  // W4-H：工具条「同步 models.dev」——批量兑入端点（只填空键，手改不覆盖）。
  const syncModelsDev = useMutation({
    mutationFn: () => controlPlane.models.adoptAllModelsDev(),
    onSuccess: (result) => {
      const source = result.refreshed ? "已拉取 models.dev 快照" : "拉取失败，使用库内快照";
      if (result.filled_models > 0) {
        toast.success("已兑入 " + result.filled_models + " 个模型", {
          description:
            source +
            "；共填 " +
            result.filled_keys +
            " 个键，" +
            result.no_match +
            " 个未命中（手改值未覆盖）",
        });
      } else {
        toast.info("没有需要兑入的空键", {
          description:
            source + "；" + result.matched + " 个命中但无空键，" + result.no_match + " 个未命中",
        });
      }
      void qc.invalidateQueries({ queryKey: ["upstream-models"] });
      void qc.invalidateQueries({ queryKey: ["modelsdev-status"] });
    },
    onError: (e: Error) =>
      toast.error("同步 models.dev 失败", {
        description: e.message,
        action: { label: "重试", onClick: () => syncModelsDev.mutate() },
      }),
  });

  // W4-H：工具条常显「上次同步」——读库内快照摘要，不发网络请求；同步成功后刷新。
  const modelsDevStatus = useQuery({
    queryKey: ["modelsdev-status"],
    queryFn: () => controlPlane.models.modelsDevStatus(),
    ...queryOptions.detail(),
  });

  // 列定义挂在 useMemo 上（票 148）：DataTable 拿 columns 当依赖算可见列，
  // 每次渲染新建数组会连带整表列设置重算。依赖全是稳定的：权限、勾选、周期规则、
  // 公开状态上下文与行内动作（mutate 引用由 react-query 保证稳定）。
  const columns = useMemo<TableColumn<UpstreamModel>[]>(() => {
    const toggleRow = (id: string) => {
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    };
    const toggleAll = () => setSelected(selectionAfterToggleAll(rows, selected, (row) => row.id));
    const selectColumn = selectionColumn<UpstreamModel>({
      rows,
      selected,
      rowId: (row) => row.id,
      rowName: (row) => row.name,
      onToggleAll: toggleAll,
      onToggleRow: (row) => toggleRow(row.id),
    });

    return [
      ...(canWrite ? [selectColumn] : []),
      {
        key: "name",
        label: "模型 / 上游",
        sortable: true,
        // 标识列在最左但不冻结（维护者 2026-12-15 裁定取消左冻结）：横向滚动时随表格走。
        identifier: true,
        width: "13rem",
        cell: (row) => {
          const periodic = periodicRules.get(row.id);
          return (
            <div>
              {/* W7 t10：状态列删除后，状态由「行底色 + 操作文案 + 名字旁图标」表达；
                图标只在非正常状态出现（normal 不出图标也不留占位）。 */}
              <div className="flex min-w-0 items-center gap-1.5">
                <HoverInfo side="top" align="start" label={"模型 " + row.name} content={row.name}>
                  <span className="tnum min-w-0 max-w-56 truncate font-medium text-title">
                    {row.name}
                  </span>
                </HoverInfo>
                <StatusIcon
                  kind={modelStatusKind(row)}
                  cooldownUntilMs={coolingUntil(row)}
                  schedule={periodic ? ruleSummary(periodic) : undefined}
                />
              </div>
              <div className="text-2xs text-muted-foreground">{row.upstream_name ?? "-"}</div>
            </div>
          );
        },
      },
      {
        key: "type",
        label: "类型 / 来源",
        width: "9rem",
        cell: (row) => (
          <div className="space-y-1">
            <Badge tone="info">{row.model_type}</Badge>
            <div className="text-2xs text-muted-foreground">
              {TYPE_SOURCE_LABELS[asModelTypeSource(row.model_type_source)]}
            </div>
            {isImageType(row.model_type) ? (
              <div className="text-2xs text-warning-text">AG 不记词元，无法计费</div>
            ) : null}
          </div>
        ),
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
      ...(canCost
        ? [
            {
              key: "price",
              label: "价格（入 · 出 · 缓存）",
              width: "14rem",
              numeric: true,
              className: "whitespace-nowrap",
              cell: (row) => <UpstreamModelPriceSummary model={row} />,
            } as TableColumn<UpstreamModel>,
          ]
        : []),
      {
        key: "params",
        label: "参数",
        width: "12rem",
        // W7 t09：列里只留输入/输出上限；模态、能力、思考档位进悬浮详情。
        cell: (row) => <ModelParamsCell row={row} />,
      },
      {
        key: "targets",
        label: "被引用",
        width: "4.5rem",
        numeric: true,
        cell: (row) => <span className="text-2sm">{fmtInt(row.target_count ?? 0)}</span>,
      },
      ...(canWrite
        ? [
            {
              key: "actions",
              label: "操作",
              // 操作列 = 最后一列 + 尾部冻结（W5 D1）：sticky 由 lib/table-columns 同时上 th 与 td。
              sticky: "right",
              hideable: false,
              // 最多 5 个 dense 操作按钮（编辑/关闭|启用/解除/删除/周期），列宽按按钮数固定。
              cell: (row: UpstreamModel) => {
                // 票 138：删除没有确认框，提交中禁用并写明原因，避免连点发出两次写请求。
                const deleting = del.isPending && del.variables === row.id;
                const rowPending = availability.isPending && availability.variables?.id === row.id;
                const rowAction = rowPending ? availability.variables?.action : undefined;
                return (
                  <div className="flex gap-1">
                    <ActionButton
                      action="edit"
                      size="sm"
                      onClick={() => setDrawer({ open: true, initial: row })}
                    >
                      编辑
                    </ActionButton>
                    {row.enabled ? (
                      <ActionButton
                        action="disable"
                        size="sm"
                        disabled={availability.isPending}
                        loading={rowPending && rowAction === "disable"}
                        loadingLabel="关闭中…"
                        aria-label={rowPending && rowAction === "disable" ? "关闭中…" : undefined}
                        onClick={() =>
                          availability.mutate({
                            id: row.id,
                            action: "disable",
                            ...(row.version !== undefined ? { version: row.version } : {}),
                          })
                        }
                      >
                        关闭
                      </ActionButton>
                    ) : (
                      <ActionButton
                        action="enable"
                        size="sm"
                        disabled={availability.isPending}
                        loading={rowPending && rowAction === "enable"}
                        loadingLabel="启用中…"
                        aria-label={rowPending && rowAction === "enable" ? "启用中…" : undefined}
                        onClick={() =>
                          availability.mutate({
                            id: row.id,
                            action: "enable",
                            ...(row.version !== undefined ? { version: row.version } : {}),
                          })
                        }
                      >
                        启用
                      </ActionButton>
                    )}
                    {/* ADR-025 + ticket 02：冷却中行内只保留一个「解除」（不再同时出现「冷却」），
              单次规则删除；命中周期窗口时后端只跳过本窗口并保留周期规则。
              ticket 11：设置冷却收进编辑抽屉，行内只保留「解除」快捷入口。 */}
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
            } as TableColumn<UpstreamModel>,
          ]
        : []),
    ];
  }, [
    availability.isPending,
    availability.mutate,
    availability.variables,
    canCost,
    canWrite,
    del.isPending,
    del.mutate,
    del.variables,
    periodicRules,
    publicState.mutate,
    publicState.isPending,
    publicState.variables,
    publicStateContext,
    rows,
    selected,
  ]);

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
    const ids = Array.from(selected);
    const names = new Map(rows.map((row) => [row.id, row.name] as const));
    batch.mutate(
      { ids, action },
      {
        onSuccess: (result) => {
          setBatchReceipt(buildReceipt(BATCH_LABELS[action], names, result));
          const bad = new Set([
            ...result.failed.map((item) => item.id),
            ...result.missing,
          ]);
          // 有失败/缺失时只保留对应勾选可重试；全部成功才清空。
          setSelected(bad.size > 0 ? new Set(ids.filter((id) => bad.has(id))) : new Set());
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

  // 票 138：批量条在提交中禁用，并写明原因（规范 7.3 / 7.5）；正在跑的那一个用进行时文案。
  const runningBatch = batch.isPending ? batch.variables?.action : undefined;
  // W4-H：「同步 models.dev」是常驻工具条动作（不依赖勾选），与批量按钮并存。
  const toolbarEnd = canWrite ? (
    <>
      {selected.size > 0 ? (
        <BulkBar
          count={selected.size}
          disabled={batch.isPending}
          disabledReason={batch.isPending ? "批量操作提交中，完成后再改选择" : undefined}
          onClear={() => setSelected(new Set())}
        >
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
          {/* 票 83：批量公开/隐藏与启用互相独立，只对当前页选中的行生效（要按行状态判定）。 */}
          {canPublicState ? (
            <PublicStateBatchButtons
              rows={rows.filter((row) => selected.has(row.id))}
              context={publicStateContext}
              mutation={publicState}
              disabled={batch.isPending}
              onDone={(result) => {
                const publicNames = new Map(
                  rows.flatMap((row) =>
                    row.direct_public_model_id ? [[row.direct_public_model_id, row.name] as const] : [],
                  ),
                );
                const receipt = buildReceipt(
                  "批量公开状态",
                  publicNames,
                  result,
                );
                setBatchReceipt(receipt);
                const bad = new Set([
                  ...result.failed.map((item) => item.id),
                  ...result.missing,
                ]);
                setSelected(
                  bad.size > 0
                    ? new Set(
                        rows
                          .filter(
                            (row) =>
                              selected.has(row.id) &&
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
          {canCost ? (
            <Button variant="secondary" onClick={() => setBatchPrice(true)}>
              <ACTION_ICONS.batchPrice className="h-3.5 w-3.5" /> 批量改价
            </Button>
          ) : null}
          <BulkBarAction
            action="delete"
            disabled={batch.isPending}
            title={pendingTitle(batch.isPending)}
            onClick={() => setBatchDeleteOpen(true)}
          >
            {pendingLabel(runningBatch === "delete", "批量删除")}
          </BulkBarAction>
        </BulkBar>
      ) : null}
      <span className="text-2xs text-faint">
        {modelsDevStatus.data?.fetched_at_ms
          ? "上次同步 " + fmtMs(modelsDevStatus.data.fetched_at_ms)
          : "尚未同步 models.dev"}
        {modelsDevStatus.data?.models
          ? " · " + fmtInt(modelsDevStatus.data.models) + " 条快照"
          : ""}
        {" · 每天自动同步，新模型自动匹配本地快照"}
      </span>
      <Button
        variant="secondary"
        loading={syncModelsDev.isPending}
        loadingLabel="同步中…"
        disabled={!canCost || syncModelsDev.isPending}
        title={
          !canCost
            ? "同步 models.dev 会兑入进价，需要成本查看权限；当前账号只能查看快照。"
            : "拉取 models.dev 快照并为所有上游模型填空键（手改值不覆盖）"
        }
        aria-describedby={!canCost ? "sync-modelsdev-cost-reason" : undefined}
        onClick={() => {
          if (canCost) syncModelsDev.mutate();
        }}
      >
        <ACTION_ICONS.refresh className="h-3.5 w-3.5" />
        同步 models.dev
      </Button>
      {!canCost ? (
        <span id="sync-modelsdev-cost-reason" className="text-2xs text-faint">
          同步会兑入进价，需要成本查看权限；当前账号仅可查看快照。
        </span>
      ) : null}
    </>
  ) : null;

  // 规范 6.7：已选筛选以标签展示，可单个移除，也能一次清除全部。
  const activeTags: FilterTag[] = [];
  if (search.trim() !== "") {
    activeTags.push({
      key: "q",
      label: "搜索：" + search.trim(),
      onRemove: () => listState.setFilter("q", ""),
    });
  }
  if (typeValue !== SELECT_ALL_VALUE) {
    const typeLabel = MODEL_TYPES.find((item) => item.value === typeValue)?.label ?? typeValue;
    activeTags.push({
      key: "type",
      label: "类型：" + typeLabel,
      onRemove: () => listState.setFilter("type", SELECT_ALL_VALUE),
    });
  }
  if (status !== "all") {
    activeTags.push({
      key: "status",
      label: "状态：" + (STATUS_OPTIONS.find((option) => option.value === status)?.label ?? status),
      onRemove: () => listState.setFilter("status", "all"),
    });
  }

  // W11 票86 一屏布局：说明行固定，模型表吃剩余高度并在表体内部滚动（分页贴底）。
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <p className="shrink-0 text-2xs text-faint">
        关闭是人工长期措施，冷却到期自动恢复。
        {ENABLE_SEMANTICS_NOTE}
      </p>
      {!canCost ? (
        <p className="shrink-0 text-2xs text-faint">
          当前账号没有成本查看权限：进价与倍率列不展示，不能批量改价，也不能同步 models.dev 进价。
        </p>
      ) : null}
      {q.isError && q.data ? (
        <QueryStaleNotice error={q.error} what="上游模型" onRetry={() => void q.refetch()} />
      ) : null}
      {batchReceipt ? (
        <BatchReceiptAlert receipt={batchReceipt} onDismiss={() => setBatchReceipt(null)} />
      ) : null}
      <DataTable<UpstreamModel>
        filterCount={activeTags.length}
        fill
        // 容器自己留了 min-h-64 保底（票 86），表体不再叠一层 3 行下限（票 185 填满两档）。
        fillFloor={false}
        columns={columns}
        data={rows}
        rowHeight="two-line"
        loading={q.isPending}
        error={q.isError && !q.data ? (q.error as Error).message : null}
        onRetry={() => void q.refetch()}
        // W6 ticket 10：关闭行微灰（服务端分页下置尾交给后端排序）。
        rowTone={modelRowTone}
        focusRow={focusId ? (row) => row.id === focusId : undefined}
        storageKey="slipstream.cols.models.upstream"
        // 规范 6.7 列上限：默认露出含操作列 7 / 不含操作列 6；「被引用」是次要计数值，进列设置。
        defaultHidden={["targets"]}
        paging={serverPaging({
          offset,
          pageSize,
          total,
          totalCapped,
          sort,
          sortableColumns: [...MODEL_SORTABLE_COLUMNS],
          onSortChange: listState.setSort,
          search,
          onSearchChange: (value) => listState.setFilter("q", value),
          searchPlaceholder: "搜索模型名或上游",
          hasActiveFilters: activeTags.length > 0,
          onPageChange: listState.setPage,
          onPageSizeChange: listState.setPageSize,
          // 类型与状态筛选跟着搜索框排在工具条左侧（票 185 并入模型表的三件套）。
          toolbar: (
            <>
              <FilterControl width="sm">
                <Select
                  value={typeValue}
                  onValueChange={(value) => listState.setFilter("type", value)}
                >
                  <SelectTrigger aria-label="按类型筛选">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={SELECT_ALL_VALUE}>全部类型</SelectItem>
                    {MODEL_TYPES.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FilterControl>
              <FilterSelect
                value={status}
                onValueChange={(value) => listState.setFilter("status", value)}
                options={STATUS_OPTIONS}
                counts={statusCounts}
                countGroup="enabled"
                allValue="all"
                label="按模型状态筛选"
              />
            </>
          ),
          toolbarEnd,
        })}
        filterTags={<FilterTags tags={activeTags} onClearAll={listState.clearFilters} />}
        noMatch={{
          title: "没有匹配的模型",
          description: filterEmptyDescription(activeTags, "换个关键词，或清除筛选查看全部。"),
        }}
        emptyText="还没有登记上游模型"
        emptyDescription={
          (qUpstreams.data?.length ?? 0) === 0
            ? "上游模型登记在上游渠道下；还没有上游渠道，先去「上游渠道」新建一个，再回来登记模型。"
            : "把上游渠道提供的模型登记进来，才能配价、组成公开模型供调用。"
        }
        emptyAction={
          canWrite ? (
            (qUpstreams.data?.length ?? 0) === 0 ? (
              <Button variant="secondary" size="sm" onClick={() => navigate("/upstreams")}>
                去新建上游渠道
              </Button>
            ) : (
              <Button size="sm" onClick={() => setDrawer({ open: true, initial: null })}>
                登记模型
              </Button>
            )
          ) : undefined
        }
        onClearFilters={listState.clearFilters}
      />
      {drawer.open ? (
        <UpstreamModelDrawer
          initial={drawer.initial}
          upstreams={qUpstreams.data ?? []}
          canCost={canCost}
          onClose={() => setDrawer({ open: false, initial: null })}
        />
      ) : null}
      {batchPrice ? (
        <BatchPriceDialog
          ids={Array.from(selected)}
          versions={
            new Map(
              rows.flatMap((row) =>
                row.version === undefined ? [] : [[row.id, row.version] as const],
              ),
            )
          }
          onDone={() => setSelected(new Set())}
          onClose={() => setBatchPrice(false)}
        />
      ) : null}

      <ConfirmDialog
        open={pendingBatchAction !== null}
        onOpenChange={(open) => {
          if (!open) setPendingBatchAction(null);
        }}
        title={
          pendingBatchAction
            ? (pendingBatchAction === "enable" ? "批量启用 " : "批量关闭 ") + selected.size + " 个上游模型？"
            : ""
        }
        description={
          pendingBatchAction
            ? "将立即" +
              (pendingBatchAction === "enable" ? "启用" : "关闭") +
              "选中的 " +
              selected.size +
              " 个上游模型" +
              (pendingBatchAction === "enable"
                ? "：它们会重新参与路由并接收流量。"
                : "：相关路由不再选择它们，调用会受影响。") +
              "当前页所选对象：" +
              rows
                .filter((row) => selected.has(row.id))
                .map((row) => row.name)
                .join("、") +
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
          if (deletingModel !== null) del.mutate(deletingModel.id);
        }}
      />
      <ConfirmDialog
        open={batchDeleteOpen}
        onOpenChange={setBatchDeleteOpen}
        title={"删除选中的 " + selected.size + " 个上游模型？"}
        description={
          "将删除这 " +
          selected.size +
          " 个上游模型：仍被公开模型引用的会删不掉，整批都不会删除；删除后相关路由不再可用。此操作不可逆。"
        }
        confirmLabel="删除"
        destructive
        onConfirm={() => runBatch("delete")}
      />
    </div>
  );
}

// ---------------------------------------------------------------- 公开模型 Tab
