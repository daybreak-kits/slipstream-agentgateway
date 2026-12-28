/**
 * 上游价目表格/JSON 双视图的纯状态判定（D4 / ADR-020）：只有与模型现值存在真实存储差异
 * 的草稿才算脏；空白、科学计数、尾零等按存储 micro/bp 归一后等价，不算修改。
 */
import { deriveSpendMicro } from "@/components/pricing/money";
import { readCostFields } from "@/lib/pricing/cost-fields";
import {
  priceDocumentHasChanges,
  priceDraftIsDirty,
  type PriceDocument,
  type PriceDocumentIssue,
  type PriceDocumentModel,
  type PriceDraftValues,
} from "@/lib/pricing/document";
import {
  validateCostField,
  validateMarkupField,
  validateRequiredMarkupField,
} from "@/lib/pricing/rules";

export interface PriceTableDraft extends PriceDraftValues {
  /** 首次编辑时的模型快照：翻页/筛选后当前页没有该模型，仍能按真实差异判断脏。 */
  base?: PriceDocumentModel;
}

export interface PriceDraftErrors {
  input: string | null;
  output: string | null;
  markup: string | null;
}

export function draftOf(model: PriceDocumentModel): PriceDraftValues {
  const cost = readCostFields(model);
  return {
    input: cost.cost_input_per_1m ?? "",
    output: cost.cost_output_per_1m ?? "",
    markup: cost.markup ?? "1.0000",
  };
}

/** 与后端 pricing.validate_cost / validate_markup（ADR-086 R10）同口径的字段错误。 */
export function draftErrors(draft: PriceDraftValues): PriceDraftErrors {
  return {
    input: validateCostField(draft.input, "入价").error,
    output: validateCostField(draft.output, "出价").error,
    // 行内保存始终提交 markup（空串会被后端拒绝），因此空倍率在这里也必须拦截。
    markup: validateRequiredMarkupField(draft.markup).error,
  };
}

export function draftValid(draft: PriceDraftValues): boolean {
  const errors = draftErrors(draft);
  return errors.input === null && errors.output === null && errors.markup === null;
}

export function draftInvalidReasons(draft: PriceDraftValues): string[] {
  const errors = draftErrors(draft);
  return [errors.input, errors.output, errors.markup].filter(
    (reason): reason is string => reason !== null,
  );
}

/** 无效草稿不显示派生预览，避免把被拒绝的值展示成确定售价。 */
export function derivedPreview(cost: string, markup: string): number | null {
  return validateCostField(cost, "成本").error === null &&
    validateMarkupField(markup).error === null
    ? deriveSpendMicro(cost, markup)
    : null;
}

/** 任一草稿与模型现值有真实差异（草稿存在本身不算脏）。 */
export function hasDirtyPriceDrafts(
  models: readonly PriceDocumentModel[],
  drafts: Record<string, PriceDraftValues>,
): boolean {
  const byId = new Map(models.map((model) => [model.id, model] as const));
  for (const [id, draft] of Object.entries(drafts)) {
    const model = byId.get(id) ?? (draft as PriceTableDraft).base;
    if (model === undefined || priceDraftIsDirty(model, draft)) return true;
  }
  return false;
}

function sameSubmittedDraft(current: PriceDraftValues, submitted: PriceDraftValues): boolean {
  return (
    current.input === submitted.input &&
    current.output === submitted.output &&
    current.markup === submitted.markup
  );
}

/**
 * F09：单行保存成功只收敛「仍等于已提交快照」的草稿。
 * 保存期间用户继续输入时保留整份最新草稿，只把它的比较基线推进到服务端新行；这样新输入
 * 仍是相对新基线的未保存脏稿，保存失败不调用此函数、草稿原样保留。
 */
export function draftsAfterRowPriceSaved(
  current: Record<string, PriceTableDraft>,
  modelId: string,
  submitted: PriceDraftValues,
  saved: PriceDocumentModel,
): Record<string, PriceTableDraft> {
  const draft = current[modelId];
  if (draft === undefined) return current;
  if (sameSubmittedDraft(draft, submitted)) {
    const next = { ...current };
    delete next[modelId];
    return next;
  }
  return { ...current, [modelId]: { ...draft, base: saved } };
}

/** 待清空行：只统计真有改动且把已配成本清空的草稿（空白等价格式不算）。 */
export function pendingClearCount(
  models: readonly PriceDocumentModel[],
  drafts: Record<string, PriceDraftValues>,
): number {
  let count = 0;
  for (const model of models) {
    const draft = drafts[model.id];
    if (draft === undefined || !priceDraftIsDirty(model, draft)) continue;
    const cost = readCostFields(model);
    const clearsInput = draft.input.trim() === "" && (cost.cost_input_per_1m ?? "") !== "";
    const clearsOutput =
      draft.output.trim() === "" && (cost.cost_output_per_1m ?? "") !== "";
    if (clearsInput || clearsOutput) count += 1;
  }
  return count;
}

/** 非法草稿行：只统计有真实差异的行；与模型等价的格式化草稿不阻塞保存。 */
export function invalidDraftCount(
  models: readonly PriceDocumentModel[],
  drafts: Record<string, PriceDraftValues>,
): number {
  let count = 0;
  for (const model of models) {
    const draft = drafts[model.id];
    if (draft === undefined || !priceDraftIsDirty(model, draft)) continue;
    if (!draftValid(draft)) count += 1;
  }
  return count;
}

export interface PriceJsonBlockerInput {
  issues: readonly PriceDocumentIssue[];
  document: PriceDocument | null;
  models: readonly PriceDocumentModel[];
  drafts: Record<string, PriceDraftValues>;
  /** 全部已知模型 + 草稿基线算出的真实行脏标记（含翻页前留下的草稿）。 */
  rowsDirty: boolean;
}

/** JSON 保存禁用原因；null 才允许保存。顺序保证问题提示先于无改动提示。 */
export function priceJsonSaveBlocker({
  issues,
  document,
  models,
  drafts,
  rowsDirty,
}: PriceJsonBlockerInput): string | null {
  if (issues.length > 0) return "先修正 JSON 校验未通过的问题";
  if (document === null) return "JSON 尚未通过校验";
  const pendingClears = pendingClearCount(models, drafts);
  if (pendingClears > 0) {
    return (
      "表格视图有 " +
      pendingClears +
      " 行待清空价格；JSON 导入不能清空价格，请先切回表格保存"
    );
  }
  const invalidDraftRows = invalidDraftCount(models, drafts);
  if (invalidDraftRows > 0) {
    return "表格视图有 " + invalidDraftRows + " 行非法草稿；请先切回表格修正或撤销";
  }
  if (!rowsDirty && !priceDocumentHasChanges(document, models)) return "没有未保存的修改";
  return null;
}
