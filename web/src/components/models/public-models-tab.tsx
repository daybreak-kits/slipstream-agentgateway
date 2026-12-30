import { useCallback, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { toast } from "@/lib/notify";
import { queryOptions } from "@/lib/query-options";
import { useNavigate } from "react-router-dom";
import { announceSaveApplied, announceSaveFailed } from "@/lib/save-feedback";
import {
  coolingUntil,
  modelRowTone,
  modelStatusKind,
  useAvailabilityMutation,
  useBatchMutation,
} from "@/components/models/availability";
import { memberChipLabel } from "@/components/models/member-chip";
import { asRoutingMode, ROUTING_LABELS } from "@/components/models/model-vocab";
import {
  autoGroupExpanded,
  autoGroupTitle,
  autoGroupVisible,
  loadAutoGroupPages,
  publicModelsListQuery,
} from "@/components/models/public-models-group";
import { usePublicPrices } from "@/components/pricing/queries";
import { DataTable } from "@/components/data-table";
import { QueryStaleNotice } from "@/components/models/query-stale-notice";
import { BatchReceiptAlert, type ModelBatchReceipt } from "@/components/models/batch-receipt";
import { selectionAfterToggleAll, selectionColumn } from "@/components/table-selection";
import type { TableColumn } from "@/lib/table-columns";
import { ActionButton } from "@/components/ui/action-button";
import { Badge } from "@/components/ui/badge";
import { BulkBar, BulkBarAction } from "@/components/ui/bulk-bar";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FilterSelect } from "@/components/ui/filter-select";
import { FilterTags, currentFilterSentence, filterEmptyDescription, type FilterTag } from "@/components/ui/filter-tags";
import { HoverInfo } from "@/components/ui/hover-info";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusIcon } from "@/components/ui/status-icon";
import { controlPlane } from "@/lib/control-plane";
import { pendingLabel, pendingTitle } from "@/lib/pending-action";
import { serverPaging, serverSortParam } from "@/lib/table-server";
import { useFilterCounts } from "@/lib/use-filter-counts";
import { useListFocusId } from "@/lib/list-focus";
import { useListUrlState } from "@/lib/use-list-url-state";
import { MAX_PAGE_SIZE } from "@/lib/page-size";
import { fmtInt, fmtPriceAmount } from "@/lib/format";
import { ACTION_ICONS } from "@/lib/icons";
import { usePermissions } from "@/lib/permissions";
import { MODEL_SORTABLE_COLUMNS, rowToneClass } from "@/lib/table-columns";
import { cn } from "@/lib/utils";
import type { PublicModel, PublicModelPrice } from "@/types";

/** 自动组每页条数：取分页档位上限（后端只接受 25/50/100/200）。 */
const AUTO_PAGE_SIZE = MAX_PAGE_SIZE;

/** 状态筛选（票 103：选项后带命中条数）；「全部」保持原有「不按状态过滤」的行为。 */
const STATUS_OPTIONS = [
  { value: "all", label: "全部状态" },
  { value: "enabled", label: "启用" },
  { value: "disabled", label: "关闭" },
];
const STATUS_FILTER_VALUES: readonly string[] = STATUS_OPTIONS.map((option) => option.value);

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("已复制");
  } catch {
    toast.error("复制失败", {
      description: "浏览器拒绝了剪贴板访问",
      action: { label: "重试", onClick: () => void copyText(text) },
    });
  }
}

export function PublicModelsTab() {
  const { can } = usePermissions();
  const canWrite = can("public_models:write");
  // 列表里价格与成员列仍需上游模型读权限；只有新建入口不再依赖它（F31）。
  const canReadUpstreamModels = can("upstream_models:read");
  // F31：无 targets 创建只需 public_models:write；读上游模型不再是新建入口前提。
  const canCreate = canWrite;
  const navigate = useNavigate();
  const qc = useQueryClient();
  // 票 93（规范 6.7 / 13）：搜索、排序、页码、每页条数都进 URL，刷新/分享可复现。
  const listState = useListUrlState({
    filterDefaults: { q: "", status: "all" },
    filterValues: { status: STATUS_FILTER_VALUES },
    pageSizeOptions: PAGE_SIZE_OPTIONS,
    sortableColumns: MODEL_SORTABLE_COLUMNS,
  });
  const search = listState.filters.q;
  const status = listState.filters.status;
  /** 状态筛选同时作用于手工组与自动组（后端 enabled 参数，不在前端本地过滤）。 */
  const enabledFilter = status === "all" ? undefined : status === "enabled";
  const { offset, pageSize, sort } = listState;
  /** 命令面板的定位参数（票 153）：地址带 ?focus=<id> 时把那一行标出来。 */
  const focusId = useListFocusId();
  // 自动注册组默认折叠；搜索时由 autoGroupExpanded 强制展开，不受这个开关影响。
  const [autoExpandedByUser, setAutoExpandedByUser] = useState(false);
  const sortParam = serverSortParam(sort);
  // 服务端列表（票 53）：搜索/排序/翻页走请求，返回当前页与总数。
  // W11 票82：主表只放手工编排的公开模型（auto_generated=false），自动注册行收进下面的折叠组。
  // 状态命中数（票 103）：后端按状态分组、保留关键词；与列表分开请求，不阻塞列表。
  const statusCounts = useFilterCounts({
    queryKey: ["public-models", "filter-counts", search],
    load: () =>
      controlPlane.models.publicModelFilterCounts({
        ...(search.trim() === "" ? {} : { q: search.trim() }),
      }),
  });
  const q = useQuery({
    queryKey: ["public-models", "manual", search, status, offset, pageSize, sortParam],
    placeholderData: keepPreviousData,
    ...queryOptions.poll("standard", "list"),
    queryFn: async () =>
      controlPlane.models.listPublicModels(
        publicModelsListQuery({
          pageSize,
          offset,
          search,
          ...(sortParam === undefined ? {} : { sort: sortParam }),
          autoGenerated: false,
          enabled: enabledFilter,
        }),
      ),
  });
  const rows = q.data?.items ?? [];
  // 自动注册组：按档取数、每次「加载更多」再扩一档（票82 验收：展开后可见全部自动行）；
  // 缺省（全部状态）不按 enabled 过滤——被关闭的自动行也留在组里，才能在这里重新启用
  // （票82 用户故事 25）；显式选了状态才把同一个 enabled 条件交给后端（票 103）。
  // 档数跟着当前搜索/排序/状态走：条件一变就回到第一档，不需要 effect 手动重置。
  const autoQueryKey = search + "\u0000" + (sortParam ?? "") + "\u0000" + status;
  const [autoPaging, setAutoPaging] = useState<{ key: string; pages: number }>({
    key: autoQueryKey,
    pages: 1,
  });
  const autoPages = autoPaging.key === autoQueryKey ? autoPaging.pages : 1;
  const autoSearching = search.trim() !== "";
  const autoExpanded = autoGroupExpanded(search, autoExpandedByUser);
  const autoListQuery = (offset: number) =>
    publicModelsListQuery({
      pageSize: AUTO_PAGE_SIZE,
      offset,
      search,
      ...(sortParam === undefined ? {} : { sort: sortParam }),
      autoGenerated: true,
      enabled: enabledFilter,
    });
  const qAuto = useQuery({
    // 展开与否决定取几行：折叠只取首页（total 供组标题计数），展开才取其余档位，
    // 所以它也进 key——否则展开后拿到的仍是折叠时那一条缓存。
    queryKey: ["public-models", "auto", search, status, sortParam, autoPages, autoExpanded],
    ...queryOptions.poll("standard", "list"),
    // page_size 只接受 25/50/100/200（deps.page_params 会拒绝其它档位），
    // 「加载更多」只能靠 offset 逐页累加，不能把 page_size 乘大；
    // 各档位互不依赖，全部并发发出（票 148，见 loadAutoGroupPages）。
    queryFn: () =>
      loadAutoGroupPages(
        autoPages,
        AUTO_PAGE_SIZE,
        (offset) => controlPlane.models.listPublicModels(autoListQuery(offset)),
        autoExpanded,
      ),
  });
  const autoRows = qAuto.data?.items ?? [];
  const autoCount = qAuto.data?.total ?? 0;
  // RED-03：首次加载/失败时 total 尚未知，不能按 0 把整组藏掉（错误与重试将不可达）；刷新失败则保留旧行并标过期。
  const showAutoGroup = autoGroupVisible(autoCount) || qAuto.isPending || qAuto.isError;
  const autoGroupHeading = qAuto.isPending
    ? "自动注册（加载中…）"
    : qAuto.isError && !qAuto.data
      ? "自动注册（读取失败）"
      : autoGroupTitle(autoCount);
  // 公开模型售价按公开模型读权限开放（与 /api/v1/prices/public-models 同键）；
  // 票 53 后端补口：只按当前页 id 取价，不再整包拉全量。
  const qPrices = usePublicPrices(
    can("public_models:read"),
    rows.map((row) => row.id),
  );
  const priceByPublic = useMemo(() => {
    const map = new Map<string, PublicModelPrice>();
    for (const price of qPrices.data ?? []) map.set(price.public_model_id, price);
    return map;
  }, [qPrices.data]);
  const availability = useAvailabilityMutation("public");
  const batch = useBatchMutation("public");

  const [selected, setSelected] = useState<Set<string>>(new Set());
  // 批量删除公开模型不可逆（ADR-053 / 规范 10.3）：先确认并写明影响条数。
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  // ERR-01 L2：批量启停先确认；FB-05：部分失败保留页内回执与失败行勾选。
  const [pendingBatchAction, setPendingBatchAction] = useState<"enable" | "disable" | null>(null);
  const [batchReceipt, setBatchReceipt] = useState<ModelBatchReceipt | null>(null);
  const [deletingModel, setDeletingModel] = useState<PublicModel | null>(null);

  const total = q.data?.total ?? 0;
  const totalCapped = q.data?.total_capped ?? false;
  // 票82 遗留 1：搜索只命中自动注册组时，主表确实没有手工模型匹配，但「没有匹配的模型」
  // 是绝对化文案，会和下方组里的命中自相矛盾。这种时候主表空态改说「命中在下方组里」；
  // 主表与自动组都没命中时不传覆盖，原文案逐字不变。
  const autoOnlyMatch = autoSearching && rows.length === 0 && autoRows.length > 0;

  const del = useMutation({
    mutationFn: (id: string) => controlPlane.models.removePublicModel(id),
    onSuccess: () => {
      announceSaveApplied("公开模型已删除，已从列表和基座网关移除");
      void qc.invalidateQueries({ queryKey: ["public-models"] });
    },
    onError: (error) => announceSaveFailed(error),
  });

  const openEditor = useCallback(
    (row: PublicModel) => navigate("/models/public/" + row.id),
    [navigate],
  );

  // 行内动作（主表操作列与自动注册组共用一份）：复制公开名 + 编辑 + 关闭/启用 + 删除。
  // ADR-025：编辑+成员合并为整页编辑器入口；启停按钮的颜色/图标/文字已经表达状态（票82 不加徽章）。
  const publicModelActions = useCallback(
    (row: PublicModel) => {
      // 票 138：删除没有确认框，提交中禁用并写明原因，避免连点发出两次写请求。
      const deleting = del.isPending && del.variables === row.id;
      const rowPending = availability.isPending && availability.variables?.id === row.id;
      const rowAction = rowPending ? availability.variables?.action : undefined;
      return (
        <div className="flex gap-1">
          <ActionButton
            action="copy"
            size="sm"
            aria-label={"复制公开名 " + row.name}
            title="复制公开名"
            onClick={() => void copyText(row.name)}
          >
            复制
          </ActionButton>
          <ActionButton action="edit" size="sm" onClick={() => openEditor(row)}>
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
    [availability.isPending, availability.mutate, availability.variables, del.isPending, del.mutate, del.variables, openEditor],
  );

  const columns = useMemo<TableColumn<PublicModel>[]>(() => {
    const toggleRow = (id: string) => {
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    };
    const toggleAll = () =>
      setSelected(selectionAfterToggleAll(rows, selected, (row) => row.id));
    const selectColumn = selectionColumn<PublicModel>({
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
        label: "公开模型",
        sortable: true,
        // 标识列在最左但不冻结（维护者 2026-12-15 裁定取消左冻结）：横向滚动时随表格走。
        identifier: true,
        width: "13rem",
        cell: (row) => (
          <div className="min-w-0">
            {/* W7 t10：与上游模型同一口径——关闭的公开模型在名字旁出状态图标。 */}
            <div className="flex min-w-0 items-center gap-1.5">
              <HoverInfo side="top" align="start" label={"模型 " + row.name} content={row.name}>
                <span className="tnum min-w-0 max-w-56 truncate font-medium text-title">
                  {row.name}
                </span>
              </HoverInfo>
              <StatusIcon kind={modelStatusKind(row)} cooldownUntilMs={coolingUntil(row)} />
            </div>
            <div className="truncate text-2xs text-faint" title={row.note || undefined}>
              {row.note || "-"}
            </div>
          </div>
        ),
      },
      {
        key: "routing",
        label: "策略",
        // W8 票06：列里只留徽章；长解释进统一悬浮详情（hover/键盘/触屏三路可读），
        // 不再用第二行说明撑高表格行。
        cell: (row) => {
          const routing = ROUTING_LABELS[asRoutingMode(row.routing_mode)];
          return (
            <HoverInfo
              side="top"
              align="start"
              label={"策略说明：" + routing.label}
              content={
                <div className="space-y-1">
                  <div className="font-medium">{routing.label}</div>
                  <div>{routing.desc}</div>
                </div>
              }
            >
              <Badge tone="primary">{routing.label}</Badge>
            </HoverInfo>
          );
        },
      },
      {
        key: "price",
        label: "售价（入 / 出）",
        width: "11rem",
        numeric: true,
        className: "whitespace-nowrap",
        // W10 票44：售价来自公开模型派生价（public_models:read），不暴露成本/毛利。
        cell: (row) => {
          const price = priceByPublic.get(row.id);
          if (!price || !price.available) return <span className="text-faint">-</span>;
          return (
            <div className="space-y-0.5 text-2sm">
              <div>
                <span className="mr-1.5 text-2xs text-faint">入</span>
                {fmtPriceAmount(price.price_input_per_1m, price.currency)}
              </div>
              <div>
                <span className="mr-1.5 text-2xs text-faint">出</span>
                {fmtPriceAmount(price.price_output_per_1m, price.currency)}
              </div>
            </div>
          );
        },
      },
      ...(canReadUpstreamModels
        ? [
            {
              key: "members",
              label: "成员",
              numeric: true,
              // 只显示计数；点击图标查看成员明细，避免长模型名把列撑开。
              cell: (row) => {
                const targets = row.targets ?? [];
                // 票 53：成员数用后端返回的 target_count，不用当前页 targets 的长度兜底。
                const count = row.target_count ?? 0;
                return (
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 px-1.5"
                        aria-label={"查看 " + row.name + " 的成员"}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <ACTION_ICONS.members className="h-3.5 w-3.5" aria-hidden="true" />
                        <span className="tnum">{fmtInt(count)}</span>
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent
                      align="end"
                      className="w-80"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <div className="mb-2 text-2sm font-medium text-title">成员 · {count}</div>
                      {targets.length === 0 ? (
                        <p className="text-2xs text-faint">暂无成员</p>
                      ) : (
                        <ul className="space-y-1.5">
                          {targets.map((target) => (
                            <li
                              key={target.id}
                              className="flex items-baseline justify-between gap-3 text-2sm"
                            >
                              {/* 票82：成员名按「上游名/模型名」显示（后端 ModelTargetOut 已分两段给出），
                                长名截断后悬停看全；不按名字猜上游。 */}
                              <span
                                className="min-w-0 truncate text-body"
                                title={memberChipLabel(
                                  target.upstream_name,
                                  target.upstream_model_name || target.upstream_model_id,
                                )}
                              >
                                {memberChipLabel(
                                  target.upstream_name,
                                  target.upstream_model_name || target.upstream_model_id,
                                )}
                              </span>
                              <span className="shrink-0 text-2xs text-faint">
                                优先级 <span className="tnum">{target.priority}</span>
                                {target.weight ? (
                                  <>
                                    {" "}
                                    · 权重 <span className="tnum">{target.weight}</span>
                                  </>
                                ) : null}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </PopoverContent>
                  </Popover>
                );
              },
            } as TableColumn<PublicModel>,
          ]
        : []),
      ...(canWrite
        ? [
            {
              key: "actions",
              label: "操作",
              // 操作列 = 最后一列 + 尾部冻结（W5 D1）：sticky 由 lib/table-columns 同时上 th 与 td。
              sticky: "right",
              hideable: false,
              // 复制公开名（图标+短词）+ 编辑/关闭|启用/删除，与自动注册组的行内动作共用一份实现。
              cell: (row: PublicModel) => publicModelActions(row),
            } as TableColumn<PublicModel>,
          ]
        : []),
    ];
  }, [
    canReadUpstreamModels,
    canWrite,
    priceByPublic,
    publicModelActions,
    rows,
    selected,
  ]);

  const BATCH_LABELS = { enable: "批量启用", disable: "批量关闭", delete: "批量删除" } as const;
  const executeBatch = (action: "enable" | "disable" | "delete") => {
    const ids = Array.from(selected);
    const names = new Map(rows.map((row) => [row.id, row.name] as const));
    batch.mutate(
      { ids, action },
      {
        onSuccess: (result) => {
          setBatchReceipt({
            label: BATCH_LABELS[action],
            changed: result.changed.map((id) => ({ id, name: names.get(id) ?? id })),
            missing: result.missing.map((id) => ({ id, name: names.get(id) ?? id })),
            failed: result.failed.map((item) => ({
              id: item.id,
              name: names.get(item.id) ?? item.id,
              message: item.message,
            })),
          });
          const bad = new Set([...result.failed.map((item) => item.id), ...result.missing]);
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
  const toolbarEnd =
    canWrite && selected.size > 0 ? (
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
        <BulkBarAction
          action="delete"
          disabled={batch.isPending}
          title={pendingTitle(batch.isPending)}
          onClick={() => setBatchDeleteOpen(true)}
        >
          {pendingLabel(runningBatch === "delete", "批量删除")}
        </BulkBarAction>
      </BulkBar>
    ) : null;

  // 规范 6.7：已选筛选以标签展示、可单个移除，也能一次清除全部。
  const activeTags: FilterTag[] = [];
  if (search.trim() !== "") {
    activeTags.push({
      key: "q",
      label: "搜索：" + search.trim(),
      onRemove: () => listState.setFilter("q", ""),
    });
  }
  if (status !== "all") {
    activeTags.push({
      key: "status",
      label: "状态：" + (STATUS_OPTIONS.find((option) => option.value === status)?.label ?? status),
      onRemove: () => listState.setFilter("status", "all"),
    });
  }

  // W11 票86 一屏布局：主表吃剩余高度并内部滚动，自动注册组固定在主表下方；
  // 组展开后组内列表自己 max-h-72 内部滚动、空间不足时让主表压缩，页面不产生整体滚动。
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <p className="shrink-0 text-2xs text-faint">
        公开模型是运营对外发放的别名：策略 + 成员（priority / weight）+
        启停。可用性措施（冷却/周期）只作用于上游模型（ADR-025），行内「编辑」进入整页编辑器合并维护成员。
      </p>
      {/* 主表保底 16rem：组展开把剩余高度吃掉时，主表仍留得下筛选行 + 约三行表体 + 分页；
          组内列表随之变矮并自己滚（页面不产生整体滚动）。 */}
      <div className="flex min-h-64 flex-1 flex-col">
        {q.isError && q.data ? (
          <QueryStaleNotice error={q.error} what="公开模型" onRetry={() => void q.refetch()} />
        ) : null}
        {batchReceipt ? (
          <BatchReceiptAlert receipt={batchReceipt} onDismiss={() => setBatchReceipt(null)} />
        ) : null}
        <DataTable<PublicModel>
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
          // W6 ticket 10：公开模型只有启停（ADR-025），关闭行微灰。
          rowTone={modelRowTone}
          focusRow={focusId ? (row) => row.id === focusId : undefined}
          storageKey="slipstream.cols.models.public"
          filterTags={<FilterTags tags={activeTags} onClearAll={listState.clearFilters} />}
          emptyText={showAutoGroup ? "还没有手工新建的公开模型" : "还没有公开模型"}
          emptyDescription={
            showAutoGroup
              ? "自动注册的直连别名在下方「自动注册」组里；手工公开模型是对外发放的别名，由上游模型组成并配价。"
              : "公开模型是对外发放的别名，由上游模型组成并配价；先在「模型管理 › 上游模型」页签登记模型，再新建公开模型。"
          }
          emptyAction={
            canCreate ? (
              <Button variant="secondary" size="sm" onClick={() => navigate("/models/public/new")}>
                新建公开模型
              </Button>
            ) : undefined
          }
          noMatch={
            autoOnlyMatch
              ? {
                  title: "主表没有匹配的公开模型",
                  description:
                    "命中的是自动注册行，结果在下方「自动注册」组里。" +
                    currentFilterSentence(activeTags),
                }
              : {
                  title: "没有匹配的模型",
                  // 规范 6.7 / 11.3：筛选后为空要原样列出当前条件，并给清除筛选的出口。
                  description: filterEmptyDescription(
                    activeTags,
                    "换个关键词，或清除筛选查看全部。",
                  ),
                }
          }
          onClearFilters={listState.clearFilters}
          onRowClick={canWrite ? openEditor : undefined}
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
            searchPlaceholder: "搜索公开名或备注",
            hasActiveFilters: activeTags.length > 0,
            onPageChange: listState.setPage,
            onPageSizeChange: listState.setPageSize,
            // 状态筛选跟着搜索框排在工具条左侧（票 185 并入模型表的筛选插槽）。
            toolbar: (
              <FilterSelect
                value={status}
                onValueChange={(value) => listState.setFilter("status", value)}
                options={STATUS_OPTIONS}
                counts={statusCounts}
                countGroup="enabled"
                allValue="all"
                label="按模型状态筛选"
              />
            ),
            toolbarEnd,
          })}
        />
      </div>
      {/* W11 票82：自动注册行收成一个默认折叠的组——手工编排的模型在前，自动行在组里；
          搜索时强制展开并命中，被关闭的自动行也留在组里。关闭态由行色 + 状态图标表达，
          不加徽章、不改「关闭/启用」按钮文案（用户明确按钮颜色/图标/文字已经说明状态）。 */}
      {showAutoGroup ? (
        <section
          data-slot="auto-models-group"
          aria-label="自动注册的公开模型"
          // min-h-0 让组在高度不足时可以被压缩（组内列表随之变矮并自己滚），
          // shrink-0 的页头留在顶部；max-h 由组内列表的 max-h-72 决定。
          className="flex min-h-0 flex-col rounded-lg border border-border bg-surface"
        >
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2 py-1.5">
            <Button
              variant="ghost"
              size="sm"
              data-slot="auto-models-toggle"
              aria-expanded={autoExpanded}
              // 搜索时已经强制展开，折叠开关无意义：直接禁用，避免「点了没反应」的错觉。
              disabled={autoSearching}
              title={
                autoSearching
                  ? "搜索时自动展开"
                  : autoExpanded
                    ? "收起自动注册行"
                    : "展开自动注册行"
              }
              onClick={() => setAutoExpandedByUser((prev) => !prev)}
            >
              <ChevronDown
                className={cn("h-3.5 w-3.5 transition-transform", autoExpanded && "rotate-180")}
                aria-hidden="true"
              />
              <span className="tnum">{autoGroupHeading}</span>
            </Button>
            <span className="text-2xs text-faint">
              {autoSearching ? "搜索命中已展开" : "上游模型自动生成的直连别名，默认收起"}
            </span>
          </div>
          {autoExpanded ? (
            <div className="flex min-h-0 flex-col border-t border-border">
              {qAuto.isError && qAuto.data ? (
                <div className="px-2 pt-2">
                  <QueryStaleNotice
                    error={qAuto.error}
                    what="自动注册行"
                    onRetry={() => void qAuto.refetch()}
                  />
                </div>
              ) : null}
              {qAuto.isError && !qAuto.data ? (
                <div className="flex items-center justify-between gap-3 px-3 py-2 text-2sm">
                  <span className="text-danger-text">
                    自动注册行加载失败：{(qAuto.error as Error).message}
                  </span>
                  <Button variant="secondary" size="sm" onClick={() => void qAuto.refetch()}>
                    重试
                  </Button>
                </div>
              ) : qAuto.isPending ? (
                <ul className="space-y-1 p-2" aria-hidden="true">
                  {[0, 1, 2].map((index) => (
                    <li key={index}>
                      <Skeleton className="h-6 w-full" />
                    </li>
                  ))}
                </ul>
              ) : autoRows.length === 0 ? (
                <p className="px-3 py-2 text-2sm text-faint">没有匹配的自动注册行。</p>
              ) : (
                <ul data-slot="auto-models-list" className="max-h-72 min-h-0 overflow-y-auto py-1">
                  {autoRows.map((row) => (
                    <li key={row.id} data-slot="auto-model-row" data-model-id={row.id}>
                      <div
                        className={cn(
                          "flex items-center gap-2 px-3 py-1.5",
                          rowToneClass(modelRowTone(row)),
                          canWrite && "cursor-pointer hover:bg-surface-2",
                        )}
                        onClick={canWrite ? () => openEditor(row) : undefined}
                      >
                        <span
                          className="min-w-0 flex-1 truncate font-mono text-2sm text-body"
                          title={row.name}
                        >
                          {row.name}
                        </span>
                        <StatusIcon
                          kind={modelStatusKind(row)}
                          cooldownUntilMs={coolingUntil(row)}
                        />
                        {/* 组内动作与主表共用一份；点按钮不进编辑器。 */}
                        {canWrite ? (
                          <div className="shrink-0" onClick={(event) => event.stopPropagation()}>
                            {publicModelActions(row)}
                          </div>
                        ) : null}
                      </div>
                    </li>
                  ))}
                  {autoCount > autoRows.length ? (
                    <li className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-2xs text-faint">
                      <span>
                        已显示 {fmtInt(autoRows.length)} / 共 {fmtInt(autoCount)} 条自动注册行
                      </span>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={qAuto.isFetching}
                        onClick={() => setAutoPaging({ key: autoQueryKey, pages: autoPages + 1 })}
                      >
                        加载更多
                      </Button>
                    </li>
                  ) : null}
                </ul>
              )}
            </div>
          ) : null}
        </section>
      ) : null}

      <ConfirmDialog
        open={pendingBatchAction !== null}
        onOpenChange={(open) => {
          if (!open) setPendingBatchAction(null);
        }}
        title={
          pendingBatchAction
            ? (pendingBatchAction === "enable" ? "批量启用 " : "批量关闭 ") + selected.size + " 个公开模型？"
            : ""
        }
        description={
          pendingBatchAction
            ? "将立即" +
              (pendingBatchAction === "enable" ? "启用" : "关闭") +
              "选中的 " +
              selected.size +
              " 个公开模型" +
              (pendingBatchAction === "enable"
                ? "：对外调用恢复可用，相关路由重新接收流量。"
                : "：对外调用立即不可用，相关路由会受影响。") +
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
        title={"删除公开模型 " + (deletingModel?.name ?? "") + "？"}
        description="将从列表和基座网关移除该公开模型：调用这个公开名的路由会立即失效；自动生成的直连别名删除后对应上游模型不再对外公开。此操作不可逆。"
        confirmLabel="删除"
        destructive
        onConfirm={() => {
          if (deletingModel !== null) del.mutate(deletingModel.id);
        }}
      />
      <ConfirmDialog
        open={batchDeleteOpen}
        onOpenChange={setBatchDeleteOpen}
        title={"删除选中的 " + selected.size + " 个公开模型？"}
        description={
          "将从列表和基座网关移除这 " +
          selected.size +
          " 个公开模型：调用这些公开名的路由会立即失效。此操作不可逆。"
        }
        confirmLabel="删除"
        destructive
        onConfirm={() => runBatch("delete")}
      />
    </div>
  );
}
