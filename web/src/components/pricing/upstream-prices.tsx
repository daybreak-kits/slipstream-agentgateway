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
import { QueryStaleNotice } from "@/components/models/query-stale-notice";
import { selectionColumn } from "@/components/table-selection";
import { BulkBar, BulkBarButton } from "@/components/ui/bulk-bar";
import { MODEL_SORTABLE_COLUMNS } from "@/lib/table-columns";
import type { TableColumn } from "@/lib/table-columns";
import { UNIT_HINT, priceMicro } from "@/components/pricing/money";
import {
  derivedPreview,
  draftInvalidReasons,
  draftOf,
  draftValid,
  draftsAfterRowPriceSaved,
  hasDirtyPriceDrafts,
  priceJsonSaveBlocker,
  type PriceTableDraft,
} from "@/components/pricing/upstream-prices-state";
import { readCostFields } from "@/lib/pricing/cost-fields";
import { validateCostField, validateMarkupField } from "@/lib/pricing/rules";
import { invalidatePricing, pricingKeys } from "@/components/pricing/queries";
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from "@/lib/page-size";
import { serverPaging, serverSortParam, type ServerSortState } from "@/lib/table-server";
import { controlPlane } from "@/lib/control-plane";
import { ApiError } from "@/lib/control-plane/errors";
import { fmtPriceAmount, fmtUnitPriceMicro } from "@/lib/format";
import { ACTION_ICONS } from "@/lib/icons";
import { repriceNote } from "@/lib/reprice";
import {
  draftsAfterPriceImport,
  draftsAfterPriceDocumentEdit,
  formatPriceDocument,
  normalizePriceImportErrors,
  parsePriceDocumentJson,
  carryForwardCachedPrices,
  priceDocumentHasChanges,
  priceDocumentForImport,
  priceDraftIsDirty,
  pricingWriteErrorKind,
  modelsAfterPriceDocument,
  type PriceDocument,
  type PriceDocumentIssue,
  type PriceImportErrorRow,
} from "@/lib/pricing/document";
import { usePermissions } from "@/lib/permissions";
import { SaveFeedback, refreshActiveQueriesOrThrow, useSaveFeedback } from "@/lib/save-feedback";
import { useDirtyGuard } from "@/lib/use-dirty-guard";
import type { UpstreamModel } from "@/types";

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

/** 倍率列只对通过共享规则的存量值排序；缺失/非法存量排最后，不参与合法性判定。 */
function markupSortValue(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === "" || validateMarkupField(trimmed).error !== null) return null;
  return Number(trimmed);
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
  const [drafts, setDrafts] = useState<Record<string, PriceTableDraft>>({});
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

  // D4：草稿存在不等于确有改动。按存储 micro/bp 与模型现值比较；翻页前留下的草稿用
  // 首次编辑时的基线（draft.base）判脏，不能在当前页找不到模型就当成无修改。
  const knownPriceModels = useMemo(() => {
    const seen = new Set<string>();
    const list: UpstreamModel[] = [];
    for (const model of [...models, ...jsonModels]) {
      if (seen.has(model.id)) continue;
      seen.add(model.id);
      list.push(model);
    }
    return list;
  }, [models, jsonModels]);
  const rowsDirty = hasDirtyPriceDrafts(knownPriceModels, drafts);
  // JSON 里未修正的非法文本尚未应用到表格，也算未保存修改（离页确认沿用同一个 guard）。
  const hasPendingJson = jsonTouched && jsonIssues.length > 0;
  // 合法 JSON 的真实改动（包括表格不直接编辑的缓存价）同样算未保存修改；仅查看时为 false。
  const jsonDocumentDirty =
    jsonDocument !== null && priceDocumentHasChanges(jsonDocument, jsonSourceModels);
  const pageDirty = rowsDirty || hasPendingJson || jsonDocumentDirty;
  const leaveGuard = useDirtyGuard(
    pageDirty,
    "离开将丢失未保存的价目修改；Enter 或「保存」可先落盘。",
  );

  const save = useMutation({
    mutationFn: ({ model, draft }: { model: UpstreamModel; draft: PriceTableDraft }) => {
      const reasons = draftInvalidReasons(draft);
      if (reasons.length > 0) {
        return Promise.reject(new Error("价目校验未通过：" + reasons.join("；")));
      }
      return controlPlane.models.updateUpstreamModel(model.id, {
        cost_input_per_1m: draft.input.trim() === "" ? null : draft.input.trim(),
        cost_output_per_1m: draft.output.trim() === "" ? null : draft.output.trim(),
        markup: draft.markup.trim(),
        ...(model.version !== undefined ? { version: model.version } : {}),
      });
    },
    onSuccess: async (row, variables) => {
      // F09：只丢弃仍等于本次提交快照的草稿；保存期间的新输入保留，基线推进到新服务端行。
      setDrafts((prev) =>
        draftsAfterRowPriceSaved(prev, variables.model.id, variables.draft, row),
      );
      // 模型行进价是派生值的单一真相源（ADR-020）：缓存价、公开模型派生价一并失效。
      await invalidatePricing(queryClient);
      // W10 票62：后端补算「待补价」历史请求的条数与补扣金额要写进成功提示。
      const note = repriceNote(row.reprice);
      toast.success("价目已保存", {
        description:
          variables.model.name +
          " 的新价格即时生效，新请求立即按新价计费" +
          (note === null
            ? "；已入账历史不重算"
            : "；该模型尚未定价的待补价事件按新价补算：" + note + "；已入账历史不重算"),
      });
    },
  });
  const rowSaveFeedback = useSaveFeedback(save);

  /** 行内保存失败带「重试」动作（规范 10.2）：重试同一行同一份草稿。 */
  const saveRow = (variables: { model: UpstreamModel; draft: PriceTableDraft }): void => {
    if (
      save.isPending ||
      importJson.isPending ||
      rowSaveFeedback.locked ||
      importSaveFeedback.locked
    )
      return;
    save.mutate(variables, {
      onError: (error: Error) => {
        // 结果不确定交给 SaveFeedback 的警告与核对门；不能报成失败或继续给“重试”。
        if (pricingWriteErrorKind(error) === "uncertain") return;
        toast.error("保存失败", {
          description: variables.model.name + "：" + error.message,
          action: { label: "重试", onClick: () => saveRow(variables) },
        });
      },
    });
  };

  // 保存 JSON 复用 POST /api/v1/prices/import（ADR-020）：后端先整批校验再单事务写库，
  // 任一行失败 422 且整批不生效；这里把 details.errors 逐行展示，不逐条 PATCH。
  const importJson = useMutation({
    mutationFn: (body: PriceDocument) => {
      // D4：只把真实改动行/字段交给后端；零改动不产生整批导入。
      const changes = priceDocumentForImport(body, jsonSourceModels);
      if (changes.upstream_models.length === 0) {
        return Promise.reject(new Error("没有可保存的价目改动"));
      }
      return controlPlane.prices.importPrices(changes);
    },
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
      // 立即把已落库的值并回本地全量快照，零残留脏标记（否则保存成功后仍显示可保存）。
      setJsonModels((prev) =>
        prev.length > 0 ? modelsAfterPriceDocument(prev, body) : prev,
      );
      setJsonIssues([]);
      setJsonText(JSON.stringify(body, null, 2));
      void invalidatePricing(queryClient);
    },
    onError: (error: Error) => {
      if (pricingWriteErrorKind(error) === "uncertain") {
        // 只由 SaveFeedback 展示可能已生效；旧的行错误不得同时出现或覆盖草稿。
        setImportError(null);
        setImportRowErrors(null);
        return;
      }
      if (error instanceof ApiError) {
        setImportError(error.message);
        setImportRowErrors(normalizePriceImportErrors(error));
      } else {
        setImportError(error.message);
        setImportRowErrors([]);
      }
    },
  });
  const importSaveFeedback = useSaveFeedback(importJson);
  const rowNeedsRecheck =
    rowSaveFeedback.phase === "uncertain" || rowSaveFeedback.phase === "inconsistent";
  const importNeedsRecheck =
    importSaveFeedback.phase === "uncertain" || importSaveFeedback.phase === "inconsistent";
  const priceWriteLocked = rowSaveFeedback.locked || importSaveFeedback.locked;

  /** 不确定结果先重读服务端现行价目；读取失败会抛出，由 SaveFeedback 保留锁定并就地报错。 */
  const verifyPriceWrites = async () => {
    await refreshActiveQueriesOrThrow(queryClient, Object.values(pricingKeys));
  };

  function setField(model: UpstreamModel, field: "input" | "output" | "markup", value: string) {
    setDrafts((prev) => {
      const existing = prev[model.id];
      return {
        ...prev,
        [model.id]: {
          ...(existing ?? draftOf(model)),
          // 保留首次编辑时的模型基线：离开当前页后若草稿又被改回等价现值，仍能正确判脏。
          base: existing?.base ?? model,
          [field]: value,
        },
      };
    });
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
    if (
      !priceDraftIsDirty(model, draft) ||
      !draftValid(draft) ||
      save.isPending ||
      importJson.isPending ||
      priceWriteLocked
    )
      return;
    event.preventDefault();
    saveRow({ model, draft });
  }

  /**
   * 应用 JSON 文本：合法则只把有真实差异的行回写为草稿（相同行不生成草稿，回到现值则
   * 删除旧草稿），非法则只展示问题、不覆盖已有草稿。
   */
  function applyJsonText(text: string, sourceOverride?: readonly UpstreamModel[]) {
    setJsonText(text);
    setJsonTouched(true);
    setImportError(null);
    setImportRowErrors(null);
    const source = sourceOverride ?? jsonSourceModels;
    const result = parsePriceDocumentJson(text, source);
    setJsonIssues(result.issues);
    setJsonDocument(result.document);
    if (result.document !== null) {
      const document = result.document;
      setDrafts((prev) => draftsAfterPriceDocumentEdit(prev, document, source));
    }
  }

  /** 用当前表格草稿重建 JSON 文本（表格是草稿真相源，JSON 只是同一份数据的另一种视图）。 */
  function reloadJsonFromTable(source = jsonSourceModels) {
    applyJsonText(formatPriceDocument(source, drafts), source);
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
          const generatedText = formatPriceDocument(source, drafts);
          const generated = parsePriceDocumentJson(generatedText, source).document;
          // 表格只编辑成本入/出与倍率；上次 JSON 里未保存的缓存价真实改动要带回新文档。
          const carried =
            generated === null
              ? null
              : carryForwardCachedPrices(generated, jsonDocument, jsonSourceModels);
          applyJsonText(
            carried !== null && carried !== generated
              ? JSON.stringify(carried, null, 2)
              : generatedText,
            source,
          );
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
      sortValue: (model) => markupSortValue(readCostFields(model).markup ?? ""),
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
        const dirty = priceDraftIsDirty(model, draft);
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
                  disabled={saving || priceWriteLocked}
                  title={priceWriteLocked ? "保存结果待核对，先刷新核对再决定是否撤销" : undefined}
                >
                  <ACTION_ICONS.undo className="h-3.5 w-3.5" /> 撤销
                </Button>
                <Button
                  size="sm"
                  onClick={() => saveRow({ model, draft })}
                  loading={saving}
                  loadingLabel="保存中…"
                  disabled={
                    !draftValid(draft) || save.isPending || importJson.isPending || priceWriteLocked
                  }
                  title={
                    invalidReasons.length > 0
                      ? invalidReasons.join("；")
                      : priceWriteLocked
                        ? "保存结果待核对，先刷新核对服务端价目，完成前不能再次保存"
                        : save.isPending || importJson.isPending
                          ? "另一笔价目保存还在提交，先等结果回来"
                          : undefined
                  }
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
        <BulkBarButton
          disabled={save.isPending || importJson.isPending || priceWriteLocked}
          onClick={() => setBatchOpen(true)}
        >
          <ACTION_ICONS.batchPrice className="h-3.5 w-3.5" /> 批量改价
        </BulkBarButton>
      </BulkBar>
    ) : null;

  // JSON 导入语义是「null / 空串 = 不改」，表达不了表格的「清空价格」；有这种待保存草稿时
  // 禁用 JSON 保存并提示切回表格。只有真实脏草稿/真实文档差异才会阻塞或放行（D4）。
  const jsonSaveBlocker = priceJsonSaveBlocker({
    issues: jsonIssues,
    document: jsonDocument,
    models: jsonSourceModels,
    drafts,
    rowsDirty,
  });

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
            USD/1M。保存后新请求立即按新价计费；该模型尚未定价的待补价事件会按新价补算，已入账历史不重算。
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

      {rowNeedsRecheck || importNeedsRecheck ? (
        <div className="space-y-1.5" data-slot="pricing-write-recheck">
          <p className="text-2sm text-warning-text">
            {importNeedsRecheck
              ? "整份价目 JSON 的保存"
              : "「" + (save.variables?.model.name ?? "该模型") + "」的保存"}
            结果未知，草稿仍保留。请先刷新核对服务端现行价目，完成前不能再次保存、批量改价或导入。
          </p>
          <SaveFeedback
            feedback={importNeedsRecheck ? importSaveFeedback : rowSaveFeedback}
            onReload={verifyPriceWrites}
          />
        </div>
      ) : null}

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
          {modelsQuery.isError && modelsQuery.data ? (
            <QueryStaleNotice error={modelsQuery.error} what="上游进价" onRetry={() => void modelsQuery.refetch()} />
          ) : null}
          <DataTable<UpstreamModel>
            filterCount={(searchText.trim() === "" ? 0 : 1) + (unpricedOnly ? 1 : 0)}
            columns={columns}
            data={models}
            rowHeight="two-line"
            loading={modelsQuery.isLoading}
            error={modelsQuery.data ? null : modelError}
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
                  saveBlocker={
                    priceWriteLocked
                      ? "保存结果待核对：先点上方「刷新核对」，完成前不能再次保存价目。"
                      : jsonSaveBlocker
                  }
                  onChange={(text) => applyJsonText(text)}
                  onSave={() => {
                    if (jsonDocument !== null && jsonSaveBlocker === null && !priceWriteLocked) {
                      importJson.mutate(jsonDocument);
                    }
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
