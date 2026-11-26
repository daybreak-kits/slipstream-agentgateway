import { useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/notify";
import { useMatch, useNavigate } from "react-router-dom";

import {
  SAVE_PENDING_LABEL,
  SaveSlowHint,
  announceSaveApplied,
  announceSaveFailed,
  announceSavePartial,
} from "@/lib/save-feedback";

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
import { Field } from "@/components/models/field";
import {
  type MemberDraft,
  nextPriority,
  targetsPayload,
  validateMembers,
} from "@/components/models/member-drafts";
import { MemberEditor } from "@/components/models/member-editor";
import {
  isImageType,
  MODEL_TYPES,
  ROUTING_LABELS,
  TYPE_SOURCE_LABELS,
} from "@/components/models/model-vocab";
import { ModelParamsCell } from "@/components/models/model-params-cell";
import { PublicModelEditor } from "@/components/models/public-model-editor";
import { usePublicPrices } from "@/components/pricing/queries";
import { UpstreamModelDrawer } from "@/components/models/upstream-model-drawer";
import { PageHeader } from "@/components/layout/page-header";
import { ModelsTable, type ModelColumn } from "@/components/models/table";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ActionButton } from "@/components/ui/action-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { HoverInfo } from "@/components/ui/hover-info";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { StatusIcon } from "@/components/ui/status-icon";
import { Tabs } from "@/components/ui/tabs";
import { controlPlane } from "@/lib/control-plane";
import { typeaheadQuery } from "@/lib/async-options";
import { serverSortParam, type ServerSortState } from "@/lib/table-server";
import type { AsyncComboboxLoadArgs } from "@/components/ui/async-combobox";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";

import { fmtInt, fmtMarkup, fmtMs, fmtPriceAmount, fmtPricePerM } from "@/lib/format";
import { ACTION_ICONS } from "@/lib/icons";
import { PricingTab } from "@/components/pricing/pricing-tab";
import { usePermissions } from "@/lib/permissions";
import { usePageTab } from "@/lib/use-page-tab";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";
import { SELECT_ALL_VALUE } from "@/lib/select-sentinels";
import type { PublicModel, PublicModelPrice, RoutingMode, UpstreamModel } from "@/types";

/** 周期冷却窗口语义增强（窗口期内启用=仅跳过当前窗口）待后端合入；本页文案按现行为描述。 */
const ENABLE_SEMANTICS_NOTE =
  "启用为本次启用：解除该行托管冷却；若周期规则正处于窗口期，本次启用仅跳过当前窗口，后续窗口照常冷却（GLOSSARY §3）。";

/** 成员候选：服务端搜索上游模型（票 53；每页 25 条，可翻下一页）。 */
async function loadUpstreamModelCandidates({ query, offset, signal }: AsyncComboboxLoadArgs) {
  return controlPlane.models.listUpstreamModels(typeaheadQuery(query, offset), { signal });
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("已复制");
  } catch {
    toast.error("复制失败", { description: "浏览器拒绝了剪贴板访问" });
  }
}

// ---------------------------------------------------------------- 批量改价

/** 批量改价：入 / 出 / 倍率留空 = 不修改；前端逐条 PATCH 现有
 * PATCH /api/v1/upstream-models/{id}（该端点接受这三个字段，未提供的字段保持不变）。 */
function BatchPriceDialog({
  ids,
  versions,
  onDone,
  onClose,
}: {
  ids: string[];
  /** 当前页行版本（跨页选中的历史行没有版本，按无条件写处理）。 */
  versions: ReadonlyMap<string, number>;
  onDone: () => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [markup, setMarkup] = useState("");
  const numeric = (raw: string): number | null => {
    const text = raw.trim();
    if (text === "") return null;
    const n = Number(text);
    return Number.isFinite(n) ? n : Number.NaN;
  };
  const inNum = numeric(input);
  const outNum = numeric(output);
  const markupNum = numeric(markup);
  const invalid =
    Number.isNaN(inNum) ||
    (inNum !== null && inNum < 0) ||
    Number.isNaN(outNum) ||
    (outNum !== null && outNum < 0) ||
    Number.isNaN(markupNum) ||
    (markupNum !== null && (markupNum <= 0 || markupNum > 100));
  const nothingFilled = input.trim() === "" && output.trim() === "" && markup.trim() === "";

  // W4-G 弹窗草稿守卫（D11 统一实现）：填了内容后 Esc/遮罩/取消先确认「放弃修改？」。
  const guard = useDialogDraftGuard({
    dirty: !nothingFilled,
    onClose,
    description: "弹窗内已填的批量价目不会写入任何模型，关闭后将丢失。",
  });

  const apply = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = {};
      if (input.trim() !== "") body.cost_input_per_1m = input.trim();
      if (output.trim() !== "") body.cost_output_per_1m = output.trim();
      if (markup.trim() !== "") body.markup = markup.trim();
      const results = await Promise.allSettled(
        ids.map((id) => {
          const version = versions.get(id);
          return controlPlane.models.updateUpstreamModel(id, {
            ...body,
            ...(version !== undefined ? { version } : {}),
          } as never);
        }),
      );
      const failed = results.filter((r) => r.status === "rejected").length;
      const firstError = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
      return { total: results.length, failed, firstError: firstError?.reason as Error | undefined };
    },
    onSuccess: ({ total, failed, firstError }) => {
      if (failed === 0) announceSaveApplied("批量改价完成，已变更 " + total + " 个");
      else {
        announceSavePartial(
          "已变更 " +
            (total - failed) +
            " 个；" +
            failed +
            " 个没有生效" +
            (firstError ? "：" + firstError.message : ""),
        );
      }
      void qc.invalidateQueries({ queryKey: ["upstream-models"] });
      onDone();
      onClose();
    },
    onError: (error) => announceSaveFailed(error),
  });

  return (
    <>
      <Dialog
        open
        onOpenChange={(v) => {
          if (!v) guard.requestClose();
        }}
      >
        <DialogContent
          className="max-w-md"
          onSubmit={() => apply.mutate()}
          submitDisabled={invalid || nothingFilled || apply.isPending}
        >
          <DialogHeader>
            <DialogTitle>批量改价 · {ids.length} 个上游模型</DialogTitle>
          </DialogHeader>
          <p className="text-2xs text-faint">
            逐条写入模型行进价（现行权威，ADR-020）；留空的字段保持每行原值不变。缓存价在价目页维护，不在本弹窗。
          </p>
          <div className="grid grid-cols-3 gap-2">
            <Field
              label="输入成本 / 1M"
              hint={
                Number.isNaN(inNum) || (inNum !== null && inNum < 0)
                  ? "必须是非负数字"
                  : "元，留空不动"
              }
            >
              <Input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="留空不动"
                className="tnum"
              />
            </Field>
            <Field
              label="输出成本 / 1M"
              hint={
                Number.isNaN(outNum) || (outNum !== null && outNum < 0)
                  ? "必须是非负数字"
                  : "元，留空不动"
              }
            >
              <Input
                value={output}
                onChange={(e) => setOutput(e.target.value)}
                placeholder="留空不动"
                className="tnum"
              />
            </Field>
            <Field
              label="倍率"
              hint={
                markupNum !== null && (markupNum <= 0 || markupNum > 100)
                  ? "必须是 (0, 100]"
                  : "留空不动"
              }
            >
              <Input
                value={markup}
                onChange={(e) => setMarkup(e.target.value)}
                placeholder="留空不动"
                className="tnum"
              />
            </Field>
          </div>
          <SaveSlowHint pending={apply.isPending} />
          <DialogFooter>
            <Button variant="outline" onClick={guard.requestClose}>
              取消
            </Button>
            <Button
              disabled={invalid || nothingFilled || apply.isPending}
              onClick={() => apply.mutate()}
            >
              {apply.isPending ? SAVE_PENDING_LABEL : "应用到所选 " + ids.length + " 个"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.confirmNode}
    </>
  );
}

// ---------------------------------------------------------------- 上游模型 Tab

function UpstreamTab() {
  const { can } = usePermissions();
  const canCost = can("billing:cost");
  const canWrite = can("upstream_models:write");
  const qc = useQueryClient();
  const availability = useAvailabilityMutation("upstream");
  const batch = useBatchMutation("upstream");
  const rulesQuery = useAvailabilityRulesQuery(can("availability:read"));
  const periodicRules = periodicByRow(rulesQuery.data, "upstream_model");

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [typeValue, setTypeValue] = useState<string>(SELECT_ALL_VALUE);
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZE_OPTIONS[0]);
  const [sort, setSort] = useState<ServerSortState | null>({
    columnId: "created_at_ms",
    direction: "asc",
  });
  const sortParam = serverSortParam(sort);
  // 服务端列表（票 53）：搜索/类型筛选/排序/翻页都进请求，页面只拿当前页。
  const q = useQuery({
    queryKey: ["upstream-models", search, typeValue, offset, pageSize, sortParam],
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
    queryFn: async () =>
      controlPlane.models.listUpstreamModels({
        pageSize,
        offset,
        ...(search.trim() === "" ? {} : { q: search.trim() }),
        ...(sortParam === undefined ? {} : { sort: sortParam }),
        filters: typeValue === SELECT_ALL_VALUE ? {} : { model_type: typeValue },
      }),
  });
  const qUpstreams = useQuery({
    queryKey: ["upstreams"],
    queryFn: async () => (await controlPlane.upstreams.list()).items,
  });
  const [drawer, setDrawer] = useState<{ open: boolean; initial: UpstreamModel | null }>({
    open: false,
    initial: null,
  });
  const [deleting, setDeleting] = useState<UpstreamModel | null>(null);
  const [batchDelete, setBatchDelete] = useState(false);
  const [batchPrice, setBatchPrice] = useState(false);

  const rows = q.data?.items ?? [];
  const total = q.data?.total ?? 0;
  const totalCapped = q.data?.total_capped ?? false;

  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));
  const someSelected = selected.size > 0 && !allSelected;
  const toggleRow = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(rows.map((row) => row.id)));
  const clearFilters = () => {
    setSearch("");
    setTypeValue(SELECT_ALL_VALUE);
    setOffset(0);
  };

  const del = useMutation({
    mutationFn: (id: string) => controlPlane.models.removeUpstreamModel(id),
    onSuccess: () => {
      announceSaveApplied("上游模型已删除");
      void qc.invalidateQueries({ queryKey: ["upstream-models"] });
      void qc.invalidateQueries({ queryKey: ["public-models"] });
      setDeleting(null);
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
    onError: (e: Error) => toast.error("同步 models.dev 失败", { description: e.message }),
  });

  // W4-H：工具条常显「上次同步」——读库内快照摘要，不发网络请求；同步成功后刷新。
  const modelsDevStatus = useQuery({
    queryKey: ["modelsdev-status"],
    queryFn: () => controlPlane.models.modelsDevStatus(),
    staleTime: 60_000,
  });

  // 价格单元格（W4-C）：进价 2 位小数（<0.01 升 4 位）；入出均未配置显示灰字「未设置」（同参数列「未配置」写法）。
  const priceCell = (row: UpstreamModel) => {
    const unpriced =
      (row.cost_input_per_1m ?? "").trim() === "" && (row.cost_output_per_1m ?? "").trim() === "";
    return (
      <div className="space-y-0.5 text-2sm tnum">
        {unpriced ? (
          <div className="text-faint">未设置</div>
        ) : (
          <div
            className="whitespace-nowrap"
            title={
              "入 " +
              fmtPricePerM(row.cost_input_per_1m) +
              " / 出 " +
              fmtPricePerM(row.cost_output_per_1m)
            }
          >
            {fmtPricePerM(row.cost_input_per_1m)} / {fmtPricePerM(row.cost_output_per_1m)}
          </div>
        )}
        <div className="whitespace-nowrap text-2xs text-faint">
          倍率 {fmtMarkup(row.markup)} · 缓存 {fmtPricePerM(row.cache_read_per_1m)}
        </div>
      </div>
    );
  };

  const selectColumn: ModelColumn<UpstreamModel> = {
    key: "select",
    label: "选择",
    hideable: false,
    // W8 t03：固定布局下改由 width 声明列宽（w-10 在 table-fixed 下不生效）。
    width: "2.5rem",
    header: (
      <Checkbox
        checked={allSelected ? true : someSelected ? "indeterminate" : false}
        onCheckedChange={() => toggleAll()}
        aria-label="全选当前列表"
      />
    ),
    cell: (row) => (
      <Checkbox
        checked={selected.has(row.id)}
        onCheckedChange={() => toggleRow(row.id)}
        aria-label={"选择 " + row.name}
      />
    ),
  };

  const columns: ModelColumn<UpstreamModel>[] = [
    ...(canWrite ? [selectColumn] : []),
    {
      key: "name",
      label: "模型 / 上游",
      sortable: true,
      cell: (row) => {
        const periodic = periodicRules.get(row.id);
        return (
          <div>
            {/* W7 t10：状态列删除后，状态由「行底色 + 操作文案 + 名字旁图标」表达；
                图标只在非正常状态出现（normal 不出图标也不留占位）。 */}
            <div className="flex min-w-0 items-center gap-1.5">
              <span
                className="tnum min-w-0 max-w-56 truncate font-medium text-title"
                title={row.name}
              >
                {row.name}
              </span>
              <StatusIcon kind={modelStatusKind(row)} cooldownUntilMs={coolingUntil(row)} />
            </div>
            <div className="text-2xs text-faint">{row.upstream_name ?? "-"}</div>
            {/* 周期规则摘要随状态列一起搬到这里：它不是启停的重复信息，删列不能连带丢掉。 */}
            {periodic ? (
              <div className="text-2xs text-faint">周期：{ruleSummary(periodic)}</div>
            ) : null}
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
          <div className="text-2xs text-faint">
            {TYPE_SOURCE_LABELS[row.model_type_source ?? "default"]}
          </div>
          {isImageType(row.model_type) ? (
            <div className="text-2xs text-warning-text">AG 不记词元，无法计费</div>
          ) : null}
        </div>
      ),
    },
    ...(canCost
      ? [
          {
            key: "price",
            label: "价格（入 / 出）",
            width: "11rem",
            numeric: true,
            className: "whitespace-nowrap",
            cell: priceCell,
          } as ModelColumn<UpstreamModel>,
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
            cell: (row: UpstreamModel) => (
              <div className="flex gap-1">
                <ActionButton
                  action="edit"
                  size="dense"
                  onClick={() => setDrawer({ open: true, initial: row })}
                >
                  编辑
                </ActionButton>
                {row.enabled ? (
                  <ActionButton
                    action="disable"
                    size="dense"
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
                    size="dense"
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
                    size="dense"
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
                  size="dense"
                  disabled={(row.target_count ?? 0) > 0}
                  title={
                    (row.target_count ?? 0) > 0 ? "被公开模型引用，先移除成员再删除" : undefined
                  }
                  onClick={() => setDeleting(row)}
                >
                  删除
                </ActionButton>
              </div>
            ),
          } as ModelColumn<UpstreamModel>,
        ]
      : []),
  ];

  const runBatch = (action: "enable" | "disable" | "delete") => {
    batch.mutate({ ids: Array.from(selected), action });
    setSelected(new Set());
    setBatchDelete(false);
  };

  // W4-H：「同步 models.dev」是常驻工具条动作（不依赖勾选），与批量按钮并存。
  const toolbarEnd = canWrite ? (
    <>
      {selected.size > 0 ? (
        <>
          <span className="text-2xs text-faint">
            已选 <span className="tnum font-medium text-title">{selected.size}</span>
          </span>
          <ActionButton
            action="enable"
            variant="outline"
            disabled={batch.isPending}
            onClick={() => runBatch("enable")}
          >
            批量启用
          </ActionButton>
          <ActionButton
            action="disable"
            variant="outline"
            disabled={batch.isPending}
            onClick={() => runBatch("disable")}
          >
            批量关闭
          </ActionButton>
          {canCost ? (
            <Button variant="outline" size="sm" onClick={() => setBatchPrice(true)}>
              <ACTION_ICONS.batchPrice className="h-3.5 w-3.5" /> 批量改价
            </Button>
          ) : null}
          <ActionButton
            action="delete"
            disabled={batch.isPending}
            onClick={() => setBatchDelete(true)}
          >
            批量删除
          </ActionButton>
          <Button
            variant="ghost"
            size="sm"
            disabled={batch.isPending}
            onClick={() => setSelected(new Set())}
          >
            <ACTION_ICONS.clear className="h-3.5 w-3.5" /> 清除选择
          </Button>
        </>
      ) : null}
      <span className="text-2xs text-faint">
        {modelsDevStatus.data?.fetched_at_ms
          ? "上次同步 " + fmtMs(modelsDevStatus.data.fetched_at_ms)
          : "尚未同步 models.dev"}
        {modelsDevStatus.data?.models
          ? " · " + fmtInt(modelsDevStatus.data.models) + " 条快照"
          : ""}
      </span>
      <Button
        variant="outline"
        size="sm"
        disabled={syncModelsDev.isPending}
        title="拉取 models.dev 快照并为所有上游模型填空键（手改值不覆盖）"
        onClick={() => syncModelsDev.mutate()}
      >
        <ACTION_ICONS.refresh className="h-3.5 w-3.5" />
        {syncModelsDev.isPending ? "同步中…" : "同步 models.dev"}
      </Button>
    </>
  ) : null;

  return (
    <div className="space-y-3">
      <p className="text-2xs text-faint">
        关闭是人工长期措施，冷却到期自动恢复。
        {ENABLE_SEMANTICS_NOTE}
      </p>
      <ModelsTable<UpstreamModel>
        columns={columns}
        rows={rows}
        rowHeight="two-line"
        totalCount={total}
        loading={q.isPending}
        error={q.isError ? (q.error as Error).message : null}
        onRetry={() => void q.refetch()}
        // W6 ticket 10：关闭行微灰（服务端分页下置尾交给后端排序）。
        rowTone={modelRowTone}
        storageKey="slipstream.cols.models"
        tabKey="upstream"
        searchText={search}
        onSearchChange={setSearch}
        searchPlaceholder="搜索模型名、上游或类型"
        typeFilter={{
          value: typeValue,
          onChange: (value) => {
            setTypeValue(value);
            setOffset(0);
          },
          options: MODEL_TYPES,
        }}
        server={{
          offset,
          pageSize,
          total,
          totalCapped,
          sort,
          sortableColumns: ["name", "created_at_ms", "updated_at_ms"],
          onSortChange: (next) => {
            setSort(next);
            setOffset(0);
          },
          search,
          onSearchChange: (value) => {
            setSearch(value);
            setOffset(0);
          },
          searchPlaceholder: "搜索模型名或上游",
          hasActiveFilters: search.trim() !== "" || typeValue !== SELECT_ALL_VALUE,
          onOffsetChange: setOffset,
          onPageSizeChange: (size) => {
            setPageSize(size);
            setOffset(0);
          },
        }}
        toolbarEnd={toolbarEnd}
        emptyText="还没有登记上游模型"
        emptyAction={
          canWrite ? (
            <Button
              size="sm"
              disabled={(qUpstreams.data?.length ?? 0) === 0}
              onClick={() => setDrawer({ open: true, initial: null })}
            >
              登记模型
            </Button>
          ) : undefined
        }
        onClearFilters={clearFilters}
      />
      {drawer.open ? (
        <UpstreamModelDrawer
          initial={drawer.initial}
          upstreams={qUpstreams.data ?? []}
          canCost={canCost}
          onClose={() => setDrawer({ open: false, initial: null })}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={"删除上游模型 " + (deleting?.name ?? "") + "？"}
        description="被公开模型引用的模型不能删除；历史计费流水保留。此操作不可逆。"
        confirmLabel="确认删除"
        destructive
        onConfirm={() => {
          if (deleting !== null) del.mutate(deleting.id);
        }}
      />
      {batchDelete ? (
        <BatchDeleteDialog
          count={selected.size}
          subject="上游模型"
          pending={batch.isPending}
          onConfirm={() => runBatch("delete")}
          onClose={() => setBatchDelete(false)}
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
    </div>
  );
}

/** 批量删除红色确认；超过 10 条需手动输入「删除」二字（DESIGN-AUDIT §4 三档确认）。 */
function BatchDeleteDialog({
  count,
  subject,
  pending,
  onConfirm,
  onClose,
}: {
  count: number;
  subject: string;
  pending: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState("");
  const needTyping = count > 10;
  const ready = !needTyping || typed.trim() === "删除";
  return (
    <AlertDialog
      open
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            批量删除 {count} 个{subject}？
          </AlertDialogTitle>
          <AlertDialogDescription>
            此操作不可逆：
            {subject === "上游模型"
              ? "被公开模型引用的条目会逐条删除失败，其余仍会执行"
              : "成员引用关系级联删除"}
            ；历史计费流水保留。
            {needTyping ? "数量超过 10 条，请输入「删除」二字确认。" : ""}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {needTyping ? (
          <Input
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            placeholder="输入「删除」以确认"
            aria-label="输入删除以确认"
            autoFocus
          />
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            className="bg-danger text-white hover:bg-danger/90"
            disabled={!ready || pending}
            onClick={(event) => {
              event.preventDefault();
              onConfirm();
            }}
          >
            {pending ? "删除中…" : "确认删除"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ---------------------------------------------------------------- 公开模型 Tab

/** 新建公开模型弹窗（简化版，W4-C）：编辑走整页编辑器 /models/public/:id，这里只管创建。 */
function PublicModelCreateDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({
    name: "",
    routing_mode: "failover" as RoutingMode,
    note: "",
    enabled: true,
  });
  const [members, setMembers] = useState<MemberDraft[]>([]);
  // W4-G 弹窗草稿守卫（D11 统一实现）：填了名称/备注/成员或改了默认项后，Esc/遮罩/取消先确认「放弃修改？」。
  const dirty =
    form.name !== "" ||
    form.note !== "" ||
    !form.enabled ||
    form.routing_mode !== "failover" ||
    members.length > 0;
  const guard = useDialogDraftGuard({
    dirty,
    onClose,
    description: "弹窗内已填的公开模型草稿（名称、策略、成员）不会写入，关闭后将丢失。",
  });
  // 票 53：相似建议改为服务端按名称搜索，只取第一页前 6 条，不再依赖全量上游模型。
  const needle = form.name.trim();
  const suggestionsQuery = useQuery({
    queryKey: ["upstream-models", "suggest", needle],
    enabled: needle.length > 0,
    staleTime: 15_000,
    queryFn: async ({ signal }) =>
      (
        await controlPlane.models.listUpstreamModels(
          { q: needle, pageSize: PAGE_SIZE_OPTIONS[0] },
          { signal },
        )
      ).items.slice(0, 6),
  });
  const suggestions = suggestionsQuery.data ?? [];
  const errors = validateMembers(members, form.routing_mode);
  const save = useMutation({
    mutationFn: () =>
      controlPlane.models.createPublicModel({
        name: form.name.trim(),
        routing_mode: form.routing_mode,
        note: form.note.trim(),
        enabled: form.enabled,
        targets: targetsPayload(members),
      }),
    onSuccess: () => {
      announceSaveApplied("公开模型已创建，已下发");
      void qc.invalidateQueries({ queryKey: ["public-models"] });
      onClose();
    },
    onError: (error) => announceSaveFailed(error),
  });
  const toggleMember = (modelId: string, checked: boolean) => {
    if (checked) {
      if (members.some((member) => member.upstream_model_id === modelId)) return;
      setMembers([
        ...members,
        {
          upstream_model_id: modelId,
          priority: String(nextPriority(members)),
          weight: "",
          when: "",
        },
      ]);
      return;
    }
    setMembers(members.filter((member) => member.upstream_model_id !== modelId));
  };
  return (
    <>
      <Dialog
        open
        onOpenChange={(v) => {
          if (!v) guard.requestClose();
        }}
      >
        <DialogContent
          className="max-w-2xl"
          onSubmit={() => save.mutate()}
          submitDisabled={save.isPending || form.name.trim() === "" || errors.length > 0}
        >
          <DialogHeader>
            <DialogTitle>新建公开模型</DialogTitle>
          </DialogHeader>
          <div className="max-h-[70vh] space-y-3 overflow-auto pr-1">
            <Field label="名称" hint="用户请求时使用的模型名">
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="如 glm-5.3"
              />
            </Field>
            {suggestions.length > 0 ? (
              <div className="rounded-md border border-border bg-surface-2 p-2">
                <div className="mb-1 text-2xs text-faint">
                  匹配的上游模型（服务端搜索，勾选即成为成员）
                </div>
                <div className="space-y-1">
                  {suggestions.map((model) => (
                    <label key={model.id} className="flex items-center gap-2 text-2sm text-body">
                      <Checkbox
                        checked={members.some((member) => member.upstream_model_id === model.id)}
                        onCheckedChange={(checked) => toggleMember(model.id, checked === true)}
                      />
                      <span className="font-mono">{model.name}</span>
                      <span className="text-2xs text-faint">{model.upstream_name ?? ""}</span>
                    </label>
                  ))}
                </div>
              </div>
            ) : null}
            <Field
              label="策略"
              hint="strategy 与 priority/weight 的渲染语义一致；旧系统 priority 已翻转为数值小优先"
            >
              <RadioGroup
                value={form.routing_mode}
                onValueChange={(v) => setForm({ ...form, routing_mode: v as RoutingMode })}
                className="gap-2"
              >
                {(Object.keys(ROUTING_LABELS) as RoutingMode[]).map((mode) => (
                  <label
                    key={mode}
                    className="flex items-start gap-2 rounded-md border border-border p-2 text-2sm"
                  >
                    <RadioGroupItem value={mode} className="mt-0.5" />
                    <span>
                      <span className="font-medium text-body">{ROUTING_LABELS[mode].label}</span>
                      <span className="block text-2xs text-faint">{ROUTING_LABELS[mode].desc}</span>
                    </span>
                  </label>
                ))}
              </RadioGroup>
            </Field>
            <Field label="成员编排">
              <MemberEditor
                members={members}
                mode={form.routing_mode}
                onChange={setMembers}
                load={loadUpstreamModelCandidates}
              />
            </Field>
            {errors.length > 0 ? (
              <p className="text-2xs text-danger-text">{errors.join("；")}</p>
            ) : null}
            <Field label="备注">
              <Input
                value={form.note}
                onChange={(e) => setForm({ ...form, note: e.target.value })}
                placeholder="选填"
              />
            </Field>
            <label className="flex items-center gap-2 text-2sm text-body">
              <Checkbox
                checked={form.enabled}
                onCheckedChange={(checked) => setForm({ ...form, enabled: checked === true })}
              />
              启用
            </label>
          </div>
          <SaveSlowHint pending={save.isPending} />
          <DialogFooter>
            <Button variant="outline" onClick={guard.requestClose}>
              取消
            </Button>
            <Button
              disabled={save.isPending || form.name.trim() === "" || errors.length > 0}
              onClick={() => save.mutate()}
            >
              {save.isPending ? SAVE_PENDING_LABEL : "保存"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.confirmNode}
    </>
  );
}

function PublicTab() {
  const { can } = usePermissions();
  const canWrite = can("public_models:write");
  const canReadUpstreamModels = can("upstream_models:read");
  // 新建公开模型要挑成员，必须能读上游模型清单；客户/只读角色不出现该入口。
  const canCreate = canWrite && canReadUpstreamModels;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZE_OPTIONS[0]);
  const [sort, setSort] = useState<ServerSortState | null>({
    columnId: "created_at_ms",
    direction: "asc",
  });
  const sortParam = serverSortParam(sort);
  // 服务端列表（票 53）：搜索/排序/翻页走请求，返回当前页与总数。
  const q = useQuery({
    queryKey: ["public-models", search, offset, pageSize, sortParam],
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
    queryFn: async () =>
      controlPlane.models.listPublicModels({
        pageSize,
        offset,
        ...(search.trim() === "" ? {} : { q: search.trim() }),
        ...(sortParam === undefined ? {} : { sort: sortParam }),
      }),
  });
  const rows = q.data?.items ?? [];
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
  const [createOpen, setCreateOpen] = useState(false);
  const [deleting, setDeleting] = useState<PublicModel | null>(null);
  const [batchDelete, setBatchDelete] = useState(false);

  const total = q.data?.total ?? 0;
  const totalCapped = q.data?.total_capped ?? false;

  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));
  const someSelected = selected.size > 0 && !allSelected;
  const toggleRow = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(rows.map((row) => row.id)));

  const del = useMutation({
    mutationFn: (id: string) => controlPlane.models.removePublicModel(id),
    onSuccess: () => {
      announceSaveApplied("公开模型已删除，已从数据面移除");
      void qc.invalidateQueries({ queryKey: ["public-models"] });
      setDeleting(null);
    },
    onError: (error) => announceSaveFailed(error),
  });

  const openEditor = (row: PublicModel) => navigate("/models/public/" + row.id);

  const selectColumn: ModelColumn<PublicModel> = {
    key: "select",
    label: "选择",
    hideable: false,
    width: "2.5rem",
    header: (
      <Checkbox
        checked={allSelected ? true : someSelected ? "indeterminate" : false}
        onCheckedChange={() => toggleAll()}
        aria-label="全选当前列表"
      />
    ),
    cell: (row) => (
      <Checkbox
        checked={selected.has(row.id)}
        onCheckedChange={() => toggleRow(row.id)}
        aria-label={"选择 " + row.name}
      />
    ),
  };

  const columns: ModelColumn<PublicModel>[] = [
    ...(canWrite ? [selectColumn] : []),
    {
      key: "name",
      label: "公开模型",
      sortable: true,
      cell: (row) => (
        <div className="min-w-0">
          {/* W7 t10：与上游模型同一口径——关闭的公开模型在名字旁出状态图标。 */}
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className="tnum min-w-0 max-w-56 truncate font-medium text-title"
              title={row.name}
            >
              {row.name}
            </span>
            {row.auto_generated ? (
              <Badge tone="neutral" className="shrink-0">
                自动
              </Badge>
            ) : null}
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
        const routing = ROUTING_LABELS[row.routing_mode];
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
                            <span
                              className="min-w-0 truncate text-body"
                              title={target.upstream_model_name || target.upstream_model_id}
                            >
                              {target.upstream_model_name || target.upstream_model_id}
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
          } as ModelColumn<PublicModel>,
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
            // 复制公开名（图标按钮）+ 编辑/关闭|启用/删除，列宽按按钮数固定。
            cell: (row: PublicModel) => (
              <div className="flex gap-1">
                <Button
                  variant="ghost"
                  size="dense"
                  className="h-7 w-7 px-0"
                  aria-label={"复制公开名 " + row.name}
                  title="复制公开名"
                  onClick={() => void copyText(row.name)}
                >
                  <ACTION_ICONS.copy className="h-3.5 w-3.5" />
                </Button>
                {/* ADR-025：编辑+成员合并为整页编辑器入口；新建仍走简化弹窗。 */}
                <ActionButton action="edit" size="dense" onClick={() => openEditor(row)}>
                  编辑
                </ActionButton>
                {row.enabled ? (
                  <ActionButton
                    action="disable"
                    size="dense"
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
                    size="dense"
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
                <ActionButton action="delete" size="dense" onClick={() => setDeleting(row)}>
                  删除
                </ActionButton>
              </div>
            ),
          } as ModelColumn<PublicModel>,
        ]
      : []),
  ];

  const runBatch = (action: "enable" | "disable" | "delete") => {
    batch.mutate({ ids: Array.from(selected), action });
    setSelected(new Set());
    setBatchDelete(false);
  };

  const toolbarEnd = canWrite ? (
    <>
      {selected.size > 0 ? (
        <>
          <span className="text-2xs text-faint">
            已选 <span className="tnum font-medium text-title">{selected.size}</span>
          </span>
          <ActionButton
            action="enable"
            variant="outline"
            disabled={batch.isPending}
            onClick={() => runBatch("enable")}
          >
            批量启用
          </ActionButton>
          <ActionButton
            action="disable"
            variant="outline"
            disabled={batch.isPending}
            onClick={() => runBatch("disable")}
          >
            批量关闭
          </ActionButton>
          <ActionButton
            action="delete"
            disabled={batch.isPending}
            onClick={() => setBatchDelete(true)}
          >
            批量删除
          </ActionButton>
          <Button
            variant="ghost"
            size="sm"
            disabled={batch.isPending}
            onClick={() => setSelected(new Set())}
          >
            <ACTION_ICONS.clear className="h-3.5 w-3.5" /> 清除选择
          </Button>
        </>
      ) : null}
      {canCreate ? (
        <Button size="sm" onClick={() => setCreateOpen(true)}>
          <ACTION_ICONS.add className="h-3.5 w-3.5" /> 新建公开模型
        </Button>
      ) : null}
    </>
  ) : null;

  return (
    <div className="space-y-3">
      <p className="text-2xs text-faint">
        公开模型是运营对外发放的别名：策略 + 成员（priority / weight）+
        启停。可用性措施（冷却/周期）只作用于上游模型（ADR-025），行内「编辑」进入整页编辑器合并维护成员。
      </p>
      <ModelsTable<PublicModel>
        columns={columns}
        rows={rows}
        rowHeight="two-line"
        totalCount={total}
        loading={q.isPending}
        error={q.isError ? (q.error as Error).message : null}
        onRetry={() => void q.refetch()}
        // W6 ticket 10：公开模型只有启停（ADR-025），关闭行微灰。
        rowTone={modelRowTone}
        storageKey="slipstream.cols.models"
        tabKey="public"
        searchText={search}
        onSearchChange={setSearch}
        searchPlaceholder="搜索公开名或备注"
        toolbarEnd={toolbarEnd}
        emptyText="还没有公开模型"
        onClearFilters={() => {
          setSearch("");
          setOffset(0);
        }}
        onRowClick={canWrite ? openEditor : undefined}
        server={{
          offset,
          pageSize,
          total,
          totalCapped,
          sort,
          sortableColumns: ["name", "created_at_ms", "updated_at_ms"],
          onSortChange: (next) => {
            setSort(next);
            setOffset(0);
          },
          search,
          onSearchChange: (value) => {
            setSearch(value);
            setOffset(0);
          },
          searchPlaceholder: "搜索公开名或备注",
          hasActiveFilters: search.trim() !== "",
          onOffsetChange: setOffset,
          onPageSizeChange: (size) => {
            setPageSize(size);
            setOffset(0);
          },
        }}
      />
      {createOpen && canCreate ? (
        <PublicModelCreateDialog onClose={() => setCreateOpen(false)} />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={"删除公开模型 " + (deleting?.name ?? "") + "？"}
        description="成员关系会级联删除；历史计费流水保留。此操作不可逆。"
        confirmLabel="确认删除"
        destructive
        onConfirm={() => {
          if (deleting !== null) del.mutate(deleting.id);
        }}
      />
      {batchDelete ? (
        <BatchDeleteDialog
          count={selected.size}
          subject="公开模型"
          pending={batch.isPending}
          onConfirm={() => runBatch("delete")}
          onClose={() => setBatchDelete(false)}
        />
      ) : null}
    </div>
  );
}

export function ModelsPage() {
  // W4-C：/models/public/:id 也挂在本页面模块（PAGE_MODULES 按文件懒加载），按路径分流到整页编辑器。
  const editorMatch = useMatch("/models/public/:id");
  // W10 票62：三个页签（上游模型 / 公开模型 / 价目）写进地址，可直接跳到某一页签；
  // 页签按权限显隐，客户只有公开模型，越权深链回落到第一个可见页签。
  const { tabs, active, setTab } = usePageTab("/models");
  if (editorMatch) return <PublicModelEditor id={editorMatch.params.id ?? ""} />;
  return (
    <div className="space-y-4">
      <PageHeader
        title="模型管理"
        description="上游模型是技术记录；公开模型是对外别名，通过成员引用上游模型；价目挂在同一批上游模型行上。"
      />
      <Tabs
        value={active}
        onValueChange={setTab}
        items={tabs.map((tab) => ({
          key: tab.key,
          label: tab.label,
          content:
            tab.key === "pricing" ? (
              <PricingTab />
            ) : tab.key === "public" ? (
              <PublicTab />
            ) : (
              <UpstreamTab />
            ),
        }))}
      />
    </div>
  );
}
