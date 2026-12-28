import { useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { toast } from "@/lib/notify";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { BatchPriceDialog } from "@/components/pricing/batch-price-dialog";
import { PriceJsonView } from "@/components/pricing/price-json-view";
import { DataTable } from "@/components/data-table";
import { selectionColumn } from "@/components/table-selection";
import { BulkBar, BulkBarButton } from "@/components/ui/bulk-bar";
import { MODEL_SORTABLE_COLUMNS } from "@/lib/table-columns";
import type { TableColumn } from "@/lib/table-columns";
import { UNIT_HINT, deriveSpendMicro, priceMicro } from "@/components/pricing/money";
import { readCostFields } from "@/lib/pricing/cost-fields";
import { validateCostField, validateMarkupField } from "@/lib/pricing/rules";
import { invalidatePricing } from "@/components/pricing/queries";
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from "@/lib/page-size";
import { serverPaging, serverSortParam, type ServerSortState } from "@/lib/table-server";
import { controlPlane } from "@/lib/control-plane";
import { ApiError } from "@/lib/control-plane/errors";
import { fmtPriceAmount, fmtUnitPriceMicro } from "@/lib/format";
import { ACTION_ICONS } from "@/lib/icons";
import { repriceNote } from "@/lib/reprice";
import {
  draftsAfterPriceImport,
  draftsFromPriceDocument,
  formatPriceDocument,
  normalizePriceImportErrors,
  parsePriceDocumentJson,
  priceDocumentHasChanges,
  type PriceDocument,
  type PriceDocumentIssue,
  type PriceImportErrorRow,
} from "@/lib/pricing/document";
import { usePermissions } from "@/lib/permissions";
import { useDirtyGuard } from "@/lib/use-dirty-guard";
import type { UpstreamModel } from "@/types";

/** 行内编辑草稿：空串表示「未配置」，保存时折算为 null 清空。 */
interface Draft {
  input: string;
  output: string;
  markup: string;
}

/** 票 53：JSON 视图/导入要覆盖全部上游模型，按 200 一页循环取完。 */
async function listAllPricedModels(): Promise<UpstreamModel[]> {
  const pageSize = MAX_PAGE_SIZE;
  const items: UpstreamModel[] = [];
  let offset = 0;
  for (;;) {
    const page = await controlPlane.models.listUpstreamModels({ pageSize, offset });
    items.push(...page.items);
    if (page.next_offset === null || page.items.length === 0) return items;
    offset = page.next_offset;
  }
}

function draftOf(model: UpstreamModel): Draft {
  const cost = readCostFields(model);
  return {
    input: cost.cost_input_per_1m ?? "",
    output: cost.cost_output_per_1m ?? "",
    markup: cost.markup ?? "1.0000",
  };
}

function numeric(text: string): number | null {
  if (text.trim() === "") return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 与后端 pricing.validate_cost / validate_markup（ADR-086 R10）同口径的字段错误。 */
function draftErrors(draft: Draft): {
  input: string | null;
  output: string | null;
  markup: string | null;
} {
  return {
    input: validateCostField(draft.input, "入价").error,
    output: validateCostField(draft.output, "出价").error,
    // 行内保存始终提交 markup（空串会被后端拒绝），因此空倍率在这里也必须拦截。
    markup:
      draft.markup.trim() === ""
        ? "markup 不能为空：请填写 0.00005 至 100 的倍率"
        : validateMarkupField(draft.markup).error,
  };
}

function draftValid(draft: Draft): boolean {
  const errors = draftErrors(draft);
  return errors.input === null && errors.output === null && errors.markup === null;
}

function draftInvalidReasons(draft: Draft): string[] {
  const errors = draftErrors(draft);
  return [errors.input, errors.output, errors.markup].filter(
    (reason): reason is string => reason !== null,
  );
}

/** 无效草稿不显示派生预览，避免把被拒绝的值展示成确定售价。 */
function derivedPreview(cost: string, markup: string): number | null {
  return validateCostField(cost, "成本").error === null &&
    validateMarkupField(markup).error === null
    ? deriveSpendMicro(cost, markup)
    : null;
}

function isDirty(model: UpstreamModel, draft: Draft): boolean {
  const cost = readCostFields(model);
  return (
    draft.input !== (cost.cost_input_per_1m ?? "") ||
    draft.output !== (cost.cost_output_per_1m ?? "") ||
    draft.markup !== (cost.markup ?? "1.0000")
  );
}

export function UpstreamPricesSection() {
  const queryClient = useQueryClient();
  const { can, isPending: permissionsPending } = usePermissions();
  const canReadModels = can("upstream_models:read");
  const canCost = can("billing:cost");
  const canEdit = canCost && can("upstream_models:write");

  const [searchText, setSearchText] = useState("");
  const [unpricedOnly, setUnpricedOnly] = useState(false);
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [sort, setSort] = useState<ServerSortState | null>({
    columnId: "name",
    direction: "asc",
  });
  const sortParam = serverSortParam(sort);
  // 票 53：上游进价表改为服务端分页；搜索/未配价筛选/排序都进请求。
  const modelsQuery = useQuery({
    queryKey: ["upstream-models", "pricing", searchText, unpricedOnly, offset, pageSize, sortParam],
    enabled: !permissionsPending && canReadModels,
    placeholderData: keepPreviousData,
    queryFn: async () =>
      controlPlane.models.listUpstreamModels({
        pageSize,
        offset,
        ...(searchText.trim() === "" ? {} : { q: searchText.trim() }),
        ...(sortParam === undefined ? {} : { sort: sortParam }),
        filters: unpricedOnly ? { priced: false } : {},
      }),
  });
  const models = modelsQuery.data?.items ?? [];
  const total = modelsQuery.data?.total ?? 0;
  const totalCapped = modelsQuery.data?.total_capped ?? false;
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batchOpen, setBatchOpen] = useState(false);

  // W8 ticket 07：同一份价目既有表格视图也有页内 JSON 视图。jsonText 承载「由表格生成」与
  // 用户手改；合法 JSON 立即回写 drafts，非法文本只留 issues、不覆盖已加载草稿（与改写规则
  // 编辑器的视图切换同一模式）。保存复用整批导入端点，任一行失败整批不落库。
  const [view, setView] = useState<"table" | "json">("table");
  const [jsonText, setJsonText] = useState("");
  const [jsonIssues, setJsonIssues] = useState<PriceDocumentIssue[]>([]);
  const [jsonDocument, setJsonDocument] = useState<PriceDocument | null>(null);
  const [jsonTouched, setJsonTouched] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importRowErrors, setImportRowErrors] = useState<PriceImportErrorRow[] | null>(null);
  // JSON 视图的全量行（不再用当前页拼 JSON）；进入 JSON 时按 200 一页重新拉一遍。
  const [jsonModels, setJsonModels] = useState<UpstreamModel[]>([]);
  const jsonSourceModels = jsonModels.length > 0 ? jsonModels : models;

  // W4-G：有未保存的价目草稿就算页面 dirty（草稿可能来自已翻走的页，按存在即算保守处理）。
  const rowsDirty = Object.keys(drafts).length > 0;
  // JSON 里未修正的非法文本尚未应用到表格，也算未保存修改（离页确认沿用同一个 guard）。
  const hasPendingJson = jsonTouched && jsonIssues.length > 0;
  const pageDirty = rowsDirty || hasPendingJson;
  const leaveGuard = useDirtyGuard(
    pageDirty,
    "离开将丢失未保存的价目修改；Enter 或「保存」可先落盘。",
  );

  const save = useMutation({
    mutationFn: ({ model, draft }: { model: UpstreamModel; draft: Draft }) =>
      controlPlane.models.updateUpstreamModel(model.id, {
        cost_input_per_1m: draft.input.trim() === "" ? null : draft.input.trim(),
        cost_output_per_1m: draft.output.trim() === "" ? null : draft.output.trim(),
        markup: draft.markup.trim(),
        ...(model.version !== undefined ? { version: model.version } : {}),
      }),
    onSuccess: async (row, variables) => {
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[variables.model.id];
        return next;
      });
      // 模型行进价是派生值的单一真相源（ADR-020）：缓存价、公开模型派生价一并失效。
      await invalidatePricing(queryClient);
      // W10 票62：后端补算「待补价」历史请求的条数与补扣金额要写进成功提示。
      const note = repriceNote(row.reprice);
      toast.success("价目已保存", {
        description:
          variables.model.name +
          " 的新价格即时生效，新请求按新价计费" +
          (note === null ? "" : "；" + note),
      });
    },
  });

  /** 行内保存失败带「重试」动作（规范 10.2）：重试同一行同一份草稿。 */
  const saveRow = (variables: { model: UpstreamModel; draft: Draft }): void => {
    save.mutate(variables, {
      onError: (error: Error) =>
        toast.error("保存失败", {
          description: variables.model.name + "：" + error.message,
          action: { label: "重试", onClick: () => saveRow(variables) },
        }),
    });
  };

  // 保存 JSON 复用 POST /api/v1/prices/import（ADR-020）：后端先整批校验再单事务写库，
  // 任一行失败 422 且整批不生效；这里把 details.errors 逐行展示，不逐条 PATCH。
  const importJson = useMutation({
    mutationFn: (body: PriceDocument) => controlPlane.prices.importPrices(body),
    onSuccess: (result, body) => {
      const note = repriceNote(result.reprice);
      toast.success("价目 JSON 已保存", {
        description:
          "已更新 " +
          result.changed +
          " 项" +
          (result.skipped ? "；跳过 " + result.skipped + " 项（无字段变更）" : "") +
          (note === null ? "" : "；" + note),
      });
      // 只丢弃文档已覆盖的行草稿：JSON 未映射的表格草稿保留，避免保存后静默丢稿（W8 复审 B3）。
      setDrafts((prev) => draftsAfterPriceImport(body, jsonSourceModels, prev));
      setImportError(null);
      setImportRowErrors(null);
      setJsonDocument(body);
      setJsonIssues([]);
      setJsonText(JSON.stringify(body, null, 2));
      void invalidatePricing(queryClient);
    },
    onError: (error: Error) => {
      if (error instanceof ApiError) {
        setImportError(error.message);
        setImportRowErrors(normalizePriceImportErrors(error));
      } else {
        setImportError(error.message);
        setImportRowErrors([]);
      }
    },
  });

  function setField(model: UpstreamModel, field: keyof Draft, value: string) {
    setDrafts((prev) => ({
      ...prev,
      [model.id]: { ...(prev[model.id] ?? draftOf(model)), [field]: value },
    }));
  }

  function resetDraft(modelId: string) {
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[modelId];
      return next;
    });
  }

  /** Enter 直接保存当前行（表格内嵌编辑惯例），未改动或非法时不动。 */
  function onEnter(event: { key: string; preventDefault: () => void }, model: UpstreamModel) {
    if (event.key !== "Enter") return;
    const draft = drafts[model.id] ?? draftOf(model);
    if (!isDirty(model, draft) || !draftValid(draft) || save.isPending) return;
    event.preventDefault();
    saveRow({ model, draft });
  }

  /** 应用 JSON 文本：合法则回写表格草稿（切换保留未保存 edits），非法则只展示问题。 */
  function applyJsonText(text: string) {
    setJsonText(text);
    setJsonTouched(true);
    setImportError(null);
    setImportRowErrors(null);
    const source = jsonSourceModels;
    const result = parsePriceDocumentJson(text, source);
    setJsonIssues(result.issues);
    setJsonDocument(result.document);
    if (result.document !== null) {
      setDrafts((prev) => ({
        ...prev,
        ...draftsFromPriceDocument(result.document!, source, prev),
      }));
    }
  }

  /** 用当前表格草稿重建 JSON 文本（表格是草稿真相源，JSON 只是同一份数据的另一种视图）。 */
  function reloadJsonFromTable(source = jsonSourceModels) {
    applyJsonText(formatPriceDocument(source, drafts));
  }

  async function changeView(next: "table" | "json") {
    if (next === view) return;
    // 模型还没加载出来时没有可编辑的价目行，不进入 JSON 视图（避免生成空文件报错）。
    if (next === "json" && models.length === 0) return;
    if (next === "json") {
      // 服务端分页后表格只有当前页；JSON 视图先按页循环拉全量，导出/导入都覆盖全部模型。
      try {
        const source = await listAllPricedModels();
        setJsonModels(source);
        if (!jsonTouched || jsonIssues.length === 0) {
          applyJsonText(formatPriceDocument(source, drafts));
        }
      } catch (error) {
        toast.error("加载全部价目失败", {
          description: error instanceof Error ? error.message : String(error),
        });
        return;
      }
    }
    // 存在未修正的非法文本时保留文本与错误，避免切换视图丢掉手改（与 transforms 编辑器一致）。
    setView(next);
  }

  /** 操作列常驻「编辑」入口：定位并聚焦该行入价输入框（JSX 里 id=price-input-<model.id>）。 */
  function focusPriceInput(modelId: string) {
    const input = document.getElementById("price-input-" + modelId);
    if (!(input instanceof HTMLInputElement)) return;
    input.scrollIntoView({ block: "center", behavior: "smooth" });
    input.focus({ preventScroll: true });
    input.select();
  }

  function toggleRow(model: UpstreamModel, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(model.id);
      else next.delete(model.id);
      return next;
    });
  }

  function toggleAll() {
    // 只对当前页勾选，批量操作不跨页。
    setSelected((prev) => {
      if (models.length > 0 && models.every((model) => prev.has(model.id))) {
        const next = new Set(prev);
        for (const model of models) next.delete(model.id);
        return next;
      }
      const next = new Set(prev);
      for (const model of models) next.add(model.id);
      return next;
    });
  }

  function priceHeader(label: string) {
    return (
      <span className="flex flex-col leading-tight">
        <span>{label}</span>
        <span className="font-normal text-faint">{UNIT_HINT}</span>
      </span>
    );
  }

  const columns: TableColumn<UpstreamModel>[] = [
    selectionColumn<UpstreamModel>({
      rows: models,
      selected,
      rowId: (model) => model.id,
      rowName: (model) => model.name,
      onToggleAll: toggleAll,
      onToggleRow: (model, checked) => toggleRow(model, checked),
      // 批量只作用当前页的筛选结果。
      headerLabel: "全选当前筛选结果",
      // 价目表是固定布局，表头沿用 w-9 的窄档。
      headerClassName: "w-9",
    }),
    {
      key: "model",
      label: "模型",
      sortable: true,
      sortKey: "name",
      sortValue: (model) => model.name,
      cell: (model) => (
        <div className="flex items-center gap-2 whitespace-nowrap">
          <span className="font-medium text-title">{model.name}</span>
          <StatusBadge tone={model.enabled ? "success" : "neutral"}>
            {model.enabled ? "启用" : "关闭"}
          </StatusBadge>
        </div>
      ),
    },
    {
      key: "upstream",
      label: "所属上游",
      hideable: true,
      width: "8rem",
      sortable: false,
      sortValue: (model) => model.upstream_name ?? "",
      cell: (model) => <span className="text-body">{model.upstream_name ?? "-"}</span>,
    },
    {
      key: "type",
      label: "类型",
      hideable: true,
      width: "6rem",
      cell: (model) => <Badge tone="neutral">{model.model_type}</Badge>,
    },
    {
      key: "input",
      label: "入价",
      header: priceHeader("入价"),
      width: "8.5rem",
      sortable: false,
      sortValue: (model) => priceMicro(readCostFields(model).cost_input_per_1m),
      numeric: true,
      cell: (model) => {
        const draft = drafts[model.id] ?? draftOf(model);
        if (!canEdit) {
          return (
            <span className="tnum text-body">
              {fmtPriceAmount(readCostFields(model).cost_input_per_1m)}
            </span>
          );
        }
        const error = validateCostField(draft.input, "入价").error;
        const errorId = "price-input-error-" + model.id;
        return (
          <div className="flex flex-col items-end gap-0.5">
            <Input
              id={"price-input-" + model.id}
              value={draft.input}
              onChange={(event) => setField(model, "input", event.target.value)}
              onKeyDown={(event) => onEnter(event, model)}
              inputMode="decimal"
              aria-label={model.name + " 入价成本单价"}
              aria-invalid={error !== null || undefined}
              aria-describedby={error !== null ? errorId : undefined}
              placeholder="未配价"
              className="h-7 w-28 text-right tabular-nums"
            />
            {error !== null ? (
              <span
                id={errorId}
                role="alert"
                className="max-w-40 text-right text-2xs text-danger-text"
              >
                {error}
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      key: "output",
      label: "出价",
      header: priceHeader("出价"),
      width: "8.5rem",
      sortable: false,
      sortValue: (model) => priceMicro(readCostFields(model).cost_output_per_1m),
      numeric: true,
      cell: (model) => {
        const draft = drafts[model.id] ?? draftOf(model);
        if (!canEdit) {
          return (
            <span className="tnum text-body">
              {fmtPriceAmount(readCostFields(model).cost_output_per_1m)}
            </span>
          );
        }
        const error = validateCostField(draft.output, "出价").error;
        const errorId = "price-output-error-" + model.id;
        return (
          <div className="flex flex-col items-end gap-0.5">
            <Input
              value={draft.output}
              onChange={(event) => setField(model, "output", event.target.value)}
              onKeyDown={(event) => onEnter(event, model)}
              inputMode="decimal"
              aria-label={model.name + " 出价成本单价"}
              aria-invalid={error !== null || undefined}
              aria-describedby={error !== null ? errorId : undefined}
              placeholder="未配价"
              className="h-7 w-28 text-right tabular-nums"
            />
            {error !== null ? (
              <span
                id={errorId}
                role="alert"
                className="max-w-40 text-right text-2xs text-danger-text"
              >
                {error}
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      key: "markup",
      label: "倍率",
      width: "7rem",
      sortable: false,
      sortValue: (model) => numeric(readCostFields(model).markup ?? ""),
      numeric: true,
      cell: (model) => {
        const draft = drafts[model.id] ?? draftOf(model);
        if (!canEdit) {
          return <span className="tnum text-body">{readCostFields(model).markup ?? "-"}</span>;
        }
        const error = validateMarkupField(draft.markup).error;
        const errorId = "price-markup-error-" + model.id;
        return (
          <div className="flex flex-col items-end gap-0.5">
            <Input
              value={draft.markup}
              onChange={(event) => setField(model, "markup", event.target.value)}
              onKeyDown={(event) => onEnter(event, model)}
              inputMode="decimal"
              aria-label={model.name + " 倍率"}
              aria-invalid={error !== null || undefined}
              aria-describedby={error !== null ? errorId : undefined}
              className="h-7 w-20 text-right tabular-nums"
            />
            {error !== null ? (
              <span
                id={errorId}
                role="alert"
                className="max-w-40 text-right text-2xs text-danger-text"
              >
                {error}
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      key: "derived",
      label: "派生售价（入·出）",
      sortable: false,
      width: "10rem",
      header: (
        <span className="flex flex-col leading-tight">
          <span>派生售价（入·出）</span>
          <span className="font-normal text-faint">{UNIT_HINT}</span>
        </span>
      ),
      sortValue: (model) => {
        const cost = readCostFields(model);
        return derivedPreview(cost.cost_input_per_1m ?? "", cost.markup ?? "");
      },
      numeric: true,
      cell: (model) => {
        const draft = drafts[model.id] ?? draftOf(model);
        const derivedInput = derivedPreview(draft.input, draft.markup);
        const derivedOutput = derivedPreview(draft.output, draft.markup);
        return (
          <div className="space-y-0.5 tabular-nums">
            <div>
              <span className="mr-1.5 text-2xs text-faint">入</span>
              <span className={derivedInput === null ? "text-faint" : "text-title"}>
                {fmtUnitPriceMicro(derivedInput)}
              </span>
            </div>
            <div>
              <span className="mr-1.5 text-2xs text-faint">出</span>
              <span className={derivedOutput === null ? "text-faint" : "text-title"}>
                {fmtUnitPriceMicro(derivedOutput)}
              </span>
            </div>
          </div>
        );
      },
    },
    {
      key: "actions",
      label: "操作",
      hideable: false,
      align: "right",
      sticky: "right",
      // W9：auto 布局操作列按内容 max-content 收缩，行内状态切换不再挤动其它列。
      cell: (model) => {
        if (!canEdit) return <span className="text-2xs text-faint">只读</span>;
        const draft = drafts[model.id] ?? draftOf(model);
        const dirty = isDirty(model, draft);
        const saving = save.isPending && save.variables?.model.id === model.id;
        const invalidReasons = draftInvalidReasons(draft);
        return (
          <div className="flex items-center justify-end gap-1">
            {/* W8 ticket 07：编辑入口常驻（不再用「-」占位），点击定位到该行入价输入框。 */}
            <Button
              size="sm"
              variant="ghost"
              aria-label={"编辑 " + model.name + " 的价目"}
              title="定位到该行入价输入框"
              onClick={() => focusPriceInput(model.id)}
            >
              <ACTION_ICONS.edit className="h-3.5 w-3.5" />
            </Button>
            {dirty ? (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => resetDraft(model.id)}
                  disabled={saving}
                >
                  <ACTION_ICONS.undo className="h-3.5 w-3.5" /> 撤销
                </Button>
                <Button
                  size="sm"
                  onClick={() => saveRow({ model, draft })}
                  loading={saving}
                  loadingLabel="保存中…"
                  disabled={!draftValid(draft)}
                  title={invalidReasons.length > 0 ? invalidReasons.join("；") : undefined}
                >
                  <ACTION_ICONS.save className="h-3.5 w-3.5" /> 保存
                </Button>
              </>
            ) : null}
          </div>
        );
      },
    },
  ];

  const batchBar =
    canEdit && selected.size > 0 ? (
      <BulkBar count={selected.size}>
        <BulkBarButton disabled={save.isPending} onClick={() => setBatchOpen(true)}>
          <ACTION_ICONS.batchPrice className="h-3.5 w-3.5" /> 批量改价
        </BulkBarButton>
      </BulkBar>
    ) : null;

  // JSON 导入语义是「null / 空串 = 不改」，表达不了表格的「清空价格」；有这种待保存草稿时
  // 禁用 JSON 保存并提示切回表格，避免清空意图被静默丢掉。
  const pendingClears = useMemo(
    () =>
      jsonSourceModels.filter((model) => {
        const draft = drafts[model.id];
        if (draft === undefined) return false;
        const cost = readCostFields(model);
        return (
          (draft.input.trim() === "" && (cost.cost_input_per_1m ?? "") !== "") ||
          (draft.output.trim() === "" && (cost.cost_output_per_1m ?? "") !== "")
        );
      }).length,
    [jsonSourceModels, drafts],
  );
  const invalidDraftRows = useMemo(
    () =>
      jsonSourceModels.filter((model) => {
        const draft = drafts[model.id];
        return draft !== undefined && !draftValid(draft);
      }).length,
    [jsonSourceModels, drafts],
  );
  const jsonSaveBlocker =
    jsonIssues.length > 0
      ? "先修正 JSON 校验未通过的问题"
      : jsonDocument === null
        ? "JSON 尚未通过校验"
        : pendingClears > 0
          ? "表格视图有 " + pendingClears + " 行待清空价格；JSON 导入不能清空价格，请先切回表格保存"
          : invalidDraftRows > 0
            ? "表格视图有 " + invalidDraftRows + " 行非法草稿；请先切回表格修正或撤销"
            : !rowsDirty &&
                !hasPendingJson &&
                !(jsonDocument !== null && priceDocumentHasChanges(jsonDocument, jsonSourceModels))
              ? "没有未保存的修改"
              : null;

  const viewToggle =
    canEdit && models.length > 0 ? (
      <ToggleGroup
        type="single"
        variant="secondary"
        value={view}
        onValueChange={(next) => changeView(next === "json" ? "json" : "table")}
        aria-label="价目视图"
      >
        <ToggleGroupItem value="table" aria-label="表格视图">
          表格
        </ToggleGroupItem>
        <ToggleGroupItem value="json" aria-label="JSON 视图">
          <ACTION_ICONS.rawJson className="h-3.5 w-3.5" /> JSON
        </ToggleGroupItem>
      </ToggleGroup>
    ) : null;

  const modelError =
    modelsQuery.error instanceof Error
      ? modelsQuery.error.message
      : modelsQuery.error
        ? "上游进价加载失败"
        : null;

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-title">上游进价</h2>
          <p className="mt-1 text-2xs text-faint">
            模型行成本与倍率是计费的现行权威（ADR-020）：花费 = 成本 × 倍率；倍率范围 0.00005 至
            100（按 0.0001 四舍五入到基点），成本上限 92233720368.547758
            USD/1M。保存后新请求按新价计费，历史账目不重算。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canReadModels ? (
            <Badge tone="neutral">
              上游模型 {total}
              {totalCapped ? "+" : ""}
            </Badge>
          ) : null}
          {canCost && unpricedOnly ? <Badge tone="warning">只看未配价</Badge> : null}
          <span className="text-2xs text-faint">单位：{UNIT_HINT}</span>
        </div>
      </div>

      <ConflictNotice
        error={save.error}
        reloading={modelsQuery.isFetching}
        onReload={() => {
          save.reset();
          void modelsQuery.refetch();
        }}
      />

      {!canReadModels ? (
        <p className="rounded-lg border border-border bg-surface px-3 py-2.5 text-2sm text-faint">
          当前账号没有上游进价查看权限，看不到上游进价账。
        </p>
      ) : !canCost ? (
        <p className="rounded-lg border border-border bg-surface px-3 py-2.5 text-2sm text-faint">
          当前账号没有成本查看权限：后端不会返回成本与倍率字段，本段只读；公开模型售价仍可在下方查看。
        </p>
      ) : (
        <>
          {view === "table" && hasPendingJson ? (
            <Alert variant="warning">
              <AlertTitle>JSON 视图还有 {jsonIssues.length} 处未应用的问题</AlertTitle>
              <AlertDescription>
                切回 JSON 修正后才能保存 JSON；表格行内保存不受影响。
              </AlertDescription>
            </Alert>
          ) : null}
          <DataTable<UpstreamModel>
            filterCount={(searchText.trim() === "" ? 0 : 1) + (unpricedOnly ? 1 : 0)}
            columns={columns}
            data={models}
            rowHeight="two-line"
            loading={modelsQuery.isLoading}
            error={modelError}
            onRetry={() => void modelsQuery.refetch()}
            // 票 185：价目表并入通用数据表，页面键仍是 slipstream.cols.pricing.<段>，
            // 页面键 slipstream.cols.pricing.<段>，列显隐只读新键（无旧格式兼容层）。
            storageKey="slipstream.cols.pricing.upstream"
            // 票 174：纵向滚动归页面容器（pricing-tab 是唯一滚动容器），表体不自滚。
            scroll="page"
            emptyText={unpricedOnly ? "所有上游模型都已配价" : "还没有上游模型"}
            emptyDescription={
              unpricedOnly
                ? "当前没有缺价的模型；关掉「只看未配价」可以查看全部价目。"
                : "上游模型登记后才能配上游价；先去「模型管理 › 上游模型」登记，再回来配价。"
            }
            emptyAction={
              unpricedOnly ? (
                <Button variant="secondary" size="sm" onClick={() => setUnpricedOnly(false)}>
                  查看全部价目
                </Button>
              ) : (
                <Button variant="secondary" size="sm" asChild>
                  <Link to="/models?tab=upstream">去登记模型</Link>
                </Button>
              )
            }
            noMatch={{ title: "没有匹配的行" }}
            onClearFilters={() => {
              setSearchText("");
              setUnpricedOnly(false);
              setOffset(0);
              setSelected(new Set());
            }}
            viewToggle={viewToggle}
            bodyView={
              view === "json" ? (
                <PriceJsonView
                  text={jsonText}
                  issues={jsonIssues}
                  serverMessage={importError}
                  serverRows={importRowErrors}
                  rowCount={jsonDocument?.upstream_models.length ?? 0}
                  saving={importJson.isPending}
                  saveBlocker={jsonSaveBlocker}
                  onChange={(text) => applyJsonText(text)}
                  onSave={() => {
                    if (jsonDocument !== null) importJson.mutate(jsonDocument);
                  }}
                  onReload={() => reloadJsonFromTable()}
                />
              ) : undefined
            }
            paging={serverPaging({
              offset,
              pageSize,
              total,
              totalCapped,
              sort,
              sortableColumns: [...MODEL_SORTABLE_COLUMNS],
              onSortChange: (next) => {
                setSort(next);
                setOffset(0);
              },
              search: searchText,
              onSearchChange: (value) => {
                setSearchText(value);
                setOffset(0);
              },
              searchPlaceholder: "搜索模型名或上游",
              hasActiveFilters: searchText.trim() !== "" || unpricedOnly,
              onOffsetChange: setOffset,
              onPageSizeChange: (size) => {
                setPageSize(size);
                setOffset(0);
              },
              // JSON 视图下工具条左侧换成整份文件的说明（票 185 并入的表体插槽口径）。
              toolbar:
                view === "json" ? (
                  <p className="text-2xs text-faint">
                    JSON 视图：直接编辑整份价目文件，保存走整批导入（任一行有误则整批不生效）。
                  </p>
                ) : (
                  <label className="flex h-8 items-center gap-2 text-2sm text-body">
                    <Switch
                      checked={unpricedOnly}
                      onCheckedChange={(checked) => {
                        setUnpricedOnly(checked);
                        setOffset(0);
                      }}
                      aria-label="只看未配价"
                    />
                    只看未配价
                  </label>
                ),
              toolbarEnd: batchBar,
            })}
          />
        </>
      )}

      {batchOpen && selected.size > 0 ? (
        <BatchPriceDialog
          ids={[...selected]}
          versions={
            new Map(
              models.flatMap((model) =>
                model.version === undefined ? [] : [[model.id, model.version] as const],
              ),
            )
          }
          onClose={() => setBatchOpen(false)}
          onDone={() => setSelected(new Set())}
        />
      ) : null}
      {leaveGuard}
    </section>
  );
}
