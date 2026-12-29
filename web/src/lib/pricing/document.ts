import type { PriceImportFile } from "@/lib/control-plane/operations/prices";
import { ApiError, isUncertainWriteError } from "@/lib/control-plane/errors";
import { isApplyStateInconsistent } from "@/lib/save-feedback/state";
import { isPlainObject } from "@/lib/plain-object";
import { readCostText } from "@/lib/pricing/cost-fields";
import {
  costMicroOf,
  markupBpOf,
  validateCostField,
  validateMarkupField,
} from "@/lib/pricing/rules";

/**
 * 价目 JSON 文档（ADR-020，W8 ticket 07）：在浏览器里直接编辑整份价目文件的纯 codec。
 *
 * 形状与 GET /api/v1/prices/export 完全一致，保存走 POST /api/v1/prices/import；本模块在
 * 发请求前逐字段校验，不把明显非法的整批交给后端。校验口径尽量与后端
 * l05_service/pricing.py 的 import_model_prices / validate_cost / validate_markup 对齐：
 * - 行按 id 优先、name 兜底定位现有上游模型；未知 id、重名歧义、重复条目都是整批错误；
 * - 成本必须是非负有限 Decimal 且 micro 取整后不超过 R10 上限，倍率必须在
 *   [0.00005, 100] 且 HALF_UP 量化到至少 1 bp（ADR-086）；null/空串表示「不改该字段」；
 * - 行与顶层都不接受未知字段（与后端 extra="forbid" 一致）。
 *
 * 纯函数、不碰 DOM/fetch，便于 node 环境单测；页面只消费 parse/format/错误归一结果。
 */

export const PRICE_DOCUMENT_SCHEMA_VERSION = 1;
/** 缓存价与输入/输出价同在上游模型行上（与后端 pricing.CACHE_PRICES_SCOPE 一致）。 */
export const CACHE_PRICES_SCOPE = "on_model_row";

const TOP_LEVEL_FIELDS = ["schema_version", "exported_at_ms", "meta", "upstream_models"] as const;
const ROW_FIELDS = [
  "id",
  "name",
  "model_type",
  // W10 乙-6：行版本号（带上才做版本冲突保护），后端导入接口已接受。
  "version",
  "cost_input_per_1m",
  "cost_output_per_1m",
  "cache_read_per_1m",
  "cache_write_per_1m",
  "markup",
] as const;

/** 定位价目行用的上游模型标识（id 优先、name 兜底）。 */
export interface PriceModelRef {
  id: string;
  name: string;
}

/** 规范化后的价目行：数值字段统一为字符串（后端 Decimal 走字符串 wire 形状）。 */
export interface PriceDocumentRow {
  id: string | null;
  name: string | null;
  model_type: string | null;
  /** 行版本号：缺省 = 不带版本号（无条件写；跨页勾选的批量改价就是这样）。 */
  version?: number;
  cost_input_per_1m: string | null;
  cost_output_per_1m: string | null;
  cache_read_per_1m: string | null;
  cache_write_per_1m: string | null;
  markup: string | null;
}

/** 校验通过的价目文档：可直接作为 importPrices 的入参。 */
export interface PriceDocument extends PriceImportFile {
  schema_version: number;
  upstream_models: PriceDocumentRow[];
}

/**
 * 导入文件的顶层形状守卫（只认对象 + upstream_models 数组；逐行字段交给后端 422）。
 * ImportDialog 用它代替 JSON.parse 后的 as：行的合法性与业务校验由 parsePriceDocument
 * 和导入接口负责，这里只挡「明显不是价目文件」的输入。
 */
export function isPriceImportFile(value: unknown): value is PriceImportFile {
  return isPlainObject(value) && Array.isArray(value.upstream_models);
}

export interface PriceDocumentIssue {
  /** 0 起的行号；顶层问题时缺省。 */
  index?: number;
  id?: string | null;
  name?: string | null;
  message: string;
}

export interface ParsePriceDocumentResult {
  document: PriceDocument | null;
  issues: PriceDocumentIssue[];
}

/** 后端逐行校验错误（422 details.errors 的一项），用于表格展示。 */
export interface PriceImportErrorRow {
  index: number;
  id: string | null;
  name: string | null;
  message: string;
}

function isKnownField(field: string, allowed: readonly string[]): boolean {
  return allowed.includes(field);
}

/** 把 null/空白归一为空值；非字符串类型报错。 */
function optionalText(value: unknown, field: string, problems: string[]): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    problems.push(field + " 必须是字符串或 null");
    return null;
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/** 成本字段：null/空白 = 不改；否则按 ADR-086 R10 范围与精度校验。 */
function costValue(value: unknown, field: string, problems: string[]): string | null {
  const checked = validateCostField(value, field);
  if (checked.error !== null) problems.push(checked.error);
  return checked.value;
}

/** 行版本号（W10 乙-6）：null/缺省 = 不带；否则必须是正整数。 */
function versionValue(value: unknown, problems: string[]): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    problems.push("version 必须是正整数");
    return null;
  }
  return value;
}

/** 倍率：null/空白 = 不改；否则按 ADR-086 R10 区间与 bp 量化校验。 */
function markupValue(value: unknown, problems: string[]): string | null {
  const checked = validateMarkupField(value);
  if (checked.error !== null) problems.push(checked.error);
  return checked.value;
}

type LocateResult = { target: PriceModelRef; error: null } | { target: null; error: string };

/** 与后端 _locate_import_target 同规则：id 优先（未知 id 不回落 name），name 兜底且歧义报错。 */
function locateRow(
  id: string | null,
  name: string | null,
  models: readonly PriceModelRef[],
): LocateResult {
  if (id !== null) {
    const byId = models.find((model) => model.id === id);
    return byId ? { target: byId, error: null } : { target: null, error: "未知上游模型 id: " + id };
  }
  if (name !== null) {
    const matches = models.filter((model) => model.name === name);
    if (matches.length > 1) {
      return {
        target: null,
        error: "模型名重名歧义: " + name + "（" + matches.length + " 条同名模型，请改用 id 定位）",
      };
    }
    if (matches.length === 0) return { target: null, error: "未知上游模型: " + name };
    const first = matches[0];
    return first
      ? { target: first, error: null }
      : { target: null, error: "未知上游模型: " + name };
  }
  return { target: null, error: "缺少 id 或 name，无法定位上游模型" };
}

function parseDocumentBody(
  raw: Record<string, unknown>,
  models: readonly PriceModelRef[],
): {
  document: PriceDocument | null;
  issues: PriceDocumentIssue[];
} {
  const issues: PriceDocumentIssue[] = [];
  for (const field of Object.keys(raw)) {
    if (!isKnownField(field, TOP_LEVEL_FIELDS)) {
      issues.push({ message: "未知顶层字段：" + field });
    }
  }

  let schemaVersion = PRICE_DOCUMENT_SCHEMA_VERSION;
  if (raw.schema_version !== undefined && raw.schema_version !== null) {
    if (typeof raw.schema_version !== "number" || !Number.isInteger(raw.schema_version)) {
      issues.push({ message: "schema_version 必须是整数" });
    } else if (raw.schema_version !== PRICE_DOCUMENT_SCHEMA_VERSION) {
      issues.push({
        message: "不支持的 schema_version，当前仅支持 " + PRICE_DOCUMENT_SCHEMA_VERSION,
      });
    } else {
      schemaVersion = raw.schema_version;
    }
  }

  let exportedAt: number | undefined;
  if (raw.exported_at_ms !== undefined && raw.exported_at_ms !== null) {
    if (typeof raw.exported_at_ms !== "number" || !Number.isInteger(raw.exported_at_ms)) {
      issues.push({ message: "exported_at_ms 必须是整数毫秒时间戳" });
    } else {
      exportedAt = raw.exported_at_ms;
    }
  }

  let meta: Record<string, unknown> | undefined;
  if (raw.meta !== undefined && raw.meta !== null) {
    if (!isPlainObject(raw.meta)) {
      issues.push({ message: "meta 必须是对象或 null" });
    } else {
      meta = raw.meta;
    }
  }

  const rawRows = raw.upstream_models;
  let rows: unknown[] = [];
  if (rawRows === undefined) {
    issues.push({ message: "缺少 upstream_models 数组" });
  } else if (!Array.isArray(rawRows)) {
    issues.push({ message: "upstream_models 必须是数组" });
  } else if (rawRows.length === 0) {
    issues.push({ message: "upstream_models 不能为空（至少一行）" });
  } else {
    rows = rawRows;
  }

  const normalizedRows: PriceDocumentRow[] = [];
  const claimed = new Set<string>();
  rows.forEach((item, index) => {
    if (!isPlainObject(item)) {
      issues.push({ index, message: "行必须是对象" });
      return;
    }
    const problems: string[] = [];
    for (const field of Object.keys(item)) {
      if (!isKnownField(field, ROW_FIELDS)) problems.push("未知字段：" + field);
    }

    const locatorProblems: string[] = [];
    const id = optionalText(item.id, "id", locatorProblems);
    const name = optionalText(item.name, "name", locatorProblems);
    const modelType = optionalText(item.model_type, "model_type", problems);
    const version = versionValue(item.version, problems);
    const costInput = costValue(item.cost_input_per_1m, "cost_input_per_1m", problems);
    const costOutput = costValue(item.cost_output_per_1m, "cost_output_per_1m", problems);
    const cacheRead = costValue(item.cache_read_per_1m, "cache_read_per_1m", problems);
    const cacheWrite = costValue(item.cache_write_per_1m, "cache_write_per_1m", problems);
    const markup = markupValue(item.markup, problems);

    const context = { index, id, name };
    if (locatorProblems.length > 0) {
      issues.push({ ...context, message: locatorProblems.join("；") });
      return;
    }
    let target: PriceModelRef;
    if (models.length === 0) {
      // 仅做字段/形状校验（如导入弹窗选文件）：不查模型目录，用 id/name 占位检测批内重复。
      if (id === null && name === null) {
        issues.push({ ...context, message: "缺少 id 或 name，无法定位上游模型" });
        return;
      }
      target = { id: id ?? name ?? "", name: name ?? id ?? "" };
    } else {
      const located = locateRow(id, name, models);
      if (located.error !== null) {
        issues.push({ ...context, message: located.error });
        return;
      }
      if (located.target === null) {
        issues.push({ ...context, message: "缺少 id 或 name，无法定位上游模型" });
        return;
      }
      target = located.target;
    }
    if (claimed.has(target.id)) {
      issues.push({
        ...context,
        message: "重复条目：模型 " + target.id + "（" + target.name + "）在本批中出现多次",
      });
      return;
    }
    if (problems.length > 0) {
      issues.push({ ...context, message: problems.join("；") });
      return;
    }
    claimed.add(target.id);
    normalizedRows.push({
      id,
      name,
      model_type: modelType,
      ...(version !== null ? { version } : {}),
      cost_input_per_1m: costInput,
      cost_output_per_1m: costOutput,
      cache_read_per_1m: cacheRead,
      cache_write_per_1m: cacheWrite,
      markup,
    });
  });

  if (issues.length > 0) return { document: null, issues };
  return {
    document: {
      schema_version: schemaVersion,
      ...(exportedAt !== undefined ? { exported_at_ms: exportedAt } : {}),
      ...(meta !== undefined ? { meta } : {}),
      upstream_models: normalizedRows,
    },
    issues: [],
  };
}

/**
 * 解析价目 JSON 文本并逐行校验；models 传入时按后端定位规则检查未知模型/歧义/重复。
 * 任何一处错误都返回 document=null，页面据此禁用保存并把 issues 逐行展示。
 */
export function parsePriceDocumentJson(
  text: string,
  models: readonly PriceModelRef[] = [],
): ParsePriceDocumentResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return {
      document: null,
      issues: [
        {
          message: "JSON 解析失败：" + (error instanceof Error ? error.message : String(error)),
        },
      ],
    };
  }
  if (!isPlainObject(raw)) {
    return { document: null, issues: [{ message: "JSON 顶层必须是对象" }] };
  }
  return parseDocumentBody(raw, models);
}

/** 行内编辑草稿：空串表示「未配置」（保存时清空为 null），与 upstream-prices 的 Draft 同形。 */
export interface PriceDraftValues {
  input: string;
  output: string;
  markup: string;
}

/** 价目行对应的上游模型（除定位外还提供持久值，供 JSON→表格回填）。 */
export interface PriceDocumentModel extends PriceModelRef {
  model_type?: string | null;
  cost_input_per_1m?: string | null;
  cost_output_per_1m?: string | null;
  cache_read_per_1m?: string | null;
  cache_write_per_1m?: string | null;
  markup?: string | null;
}

function draftText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value.trim() === "" ? null : value;
}

type NormalizedCost =
  | { kind: "empty" }
  | { kind: "valid"; micro: bigint }
  | { kind: "invalid"; text: string };

/** 按存库的整数 micro 归一：空白/指数/尾零/量化后等值都落到同一枚 BigInt。 */
function normalizedCost(value: string | null | undefined): NormalizedCost {
  const text = value === null || value === undefined ? "" : value.trim();
  if (text === "") return { kind: "empty" };
  const checked = validateCostField(text, "cost");
  const micro = checked.error === null ? costMicroOf(checked.value) : null;
  return micro === null ? { kind: "invalid", text } : { kind: "valid", micro };
}

function sameCostValue(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const a = normalizedCost(left);
  const b = normalizedCost(right);
  if (a.kind === "empty" || b.kind === "empty") return a.kind === b.kind;
  if (a.kind === "valid" && b.kind === "valid") return a.micro === b.micro;
  return a.kind === "invalid" && b.kind === "invalid" && a.text === b.text;
}

function markupBpOrDefault(value: string | null | undefined): bigint | null {
  const text = value === null || value === undefined ? "" : value.trim();
  return markupBpOf(text === "" ? "1.0000" : text);
}

/** 倍率按存库 bp 比较；模型空值取默认 1.0000，草稿空串非法、不算等于默认值。 */
function sameModelMarkup(
  draftOrDocumentValue: string,
  modelValue: string | null | undefined,
): boolean {
  const left = markupBpOf(draftOrDocumentValue);
  const right = markupBpOrDefault(modelValue);
  return left !== null && right !== null && left === right;
}

/** 行内草稿（成本入/出 + 倍率）与模型现值是否有真实存储差异。 */
export function priceDraftIsDirty(
  model: PriceDocumentModel,
  draft: PriceDraftValues,
): boolean {
  return !(
    sameCostValue(draft.input, readCostText(model, "cost_input_per_1m")) &&
    sameCostValue(draft.output, readCostText(model, "cost_output_per_1m")) &&
    sameModelMarkup(draft.markup, readCostText(model, "markup"))
  );
}

function sameDraftValues(a: PriceDraftValues, b: PriceDraftValues): boolean {
  return a.input === b.input && a.output === b.output && a.markup === b.markup;
}

/** 两个草稿是否表示同一份待保存值（允许空白/指数/尾零等写法差异）。 */
function sameDraftSemantics(a: PriceDraftValues, b: PriceDraftValues): boolean {
  if (sameDraftValues(a, b)) return true;
  const leftMarkup = markupBpOf(a.markup);
  const rightMarkup = markupBpOf(b.markup);
  const sameMarkup =
    leftMarkup !== null && rightMarkup !== null
      ? leftMarkup === rightMarkup
      : a.markup.trim() === b.markup.trim();
  return (
    sameCostValue(a.input, b.input) &&
    sameCostValue(a.output, b.output) &&
    sameMarkup
  );
}

function modelDraftBaseline(model: PriceDocumentModel | undefined): PriceDraftValues {
  if (model === undefined) return { input: "", output: "", markup: "1.0000" };
  return {
    input: readCostText(model, "cost_input_per_1m") ?? "",
    output: readCostText(model, "cost_output_per_1m") ?? "",
    markup: readCostText(model, "markup") ?? "1.0000",
  };
}

function effectiveDraftForRow(
  row: PriceDocumentRow,
  model: PriceDocumentModel | undefined,
  existing: PriceDraftValues | undefined,
): PriceDraftValues {
  const baseline = modelDraftBaseline(model);
  const pick = (
    rowValue: string | null,
    existingValue: string | undefined,
    baselineValue: string,
  ): string => {
    if (rowValue !== null && rowValue.trim() !== "") return rowValue;
    if (existingValue !== undefined) return existingValue;
    return baselineValue;
  };
  return {
    input: pick(row.cost_input_per_1m, existing?.input, baseline.input),
    output: pick(row.cost_output_per_1m, existing?.output, baseline.output),
    markup: pick(row.markup, existing?.markup, baseline.markup),
  };
}

/**
 * 由模型列表 + 未保存草稿生成导出文件形状的价目文档；草稿优先于持久值。
 * 空白草稿输出 null（后端语义「不改」），非法草稿保留原文以便 JSON 校验暴露。
 */
export function priceDocumentFromModels(
  models: readonly PriceDocumentModel[],
  drafts: Record<string, PriceDraftValues> = {},
): PriceDocument {
  return {
    schema_version: PRICE_DOCUMENT_SCHEMA_VERSION,
    exported_at_ms: Date.now(),
    meta: { cache_prices: CACHE_PRICES_SCOPE },
    upstream_models: models.map((model) => {
      const draft = drafts[model.id];
      return {
        id: model.id,
        name: model.name,
        model_type: model.model_type ?? null,
        cost_input_per_1m: draftText(draft ? draft.input : model.cost_input_per_1m),
        cost_output_per_1m: draftText(draft ? draft.output : model.cost_output_per_1m),
        // 缓存价不在表格里编辑，导出时原样带出持久值，保证「导出→改→导入」不丢。
        cache_read_per_1m: draftText(model.cache_read_per_1m),
        cache_write_per_1m: draftText(model.cache_write_per_1m),
        markup: draftText(draft ? draft.markup : model.markup) ?? "1.0000",
      };
    }),
  };
}

/** 生成可在页面内直接编辑的价目 JSON 文本（与导出文件同形状）。 */
export function formatPriceDocument(
  models: readonly PriceDocumentModel[],
  drafts: Record<string, PriceDraftValues> = {},
): string {
  return JSON.stringify(priceDocumentFromModels(models, drafts), null, 2);
}

/**
 * 把校验通过的 JSON 文档回写成表格草稿：非空字段覆盖草稿，null/空白字段不改动
 * （保留已有草稿，否则回填持久值）——导入语义是「不改」，这样切换视图不丢未保存编辑。
 */
export function draftsFromPriceDocument(
  document: PriceDocument,
  models: readonly PriceDocumentModel[],
  current: Record<string, PriceDraftValues> = {},
): Record<string, PriceDraftValues> {
  const drafts: Record<string, PriceDraftValues> = {};
  for (const row of document.upstream_models) {
    const located = locateRow(row.id ?? null, row.name ?? null, models);
    if (located.error !== null) continue;
    const target = located.target;
    const existing = current[target.id];
    const model = models.find((item) => item.id === target.id);
    const draft = effectiveDraftForRow(row, model, existing);
    // 与模型现值等价的文档行不产生草稿（仅查看 / 等价格式往返不能把页面标脏）。
    if (model === undefined || priceDraftIsDirty(model, draft)) drafts[target.id] = draft;
  }
  return drafts;
}

/**
 * JSON 文本应用后的完整草稿表：文档覆盖到的行以最新有效值为准（回到模型现值就删掉
 * 该行草稿）；文档里没出现的行保留原草稿。无任何净变化时返回原对象，不触发状态更新。
 */
export function draftsAfterPriceDocumentEdit(
  current: Record<string, PriceDraftValues>,
  document: PriceDocument,
  models: readonly PriceDocumentModel[],
): Record<string, PriceDraftValues> {
  let next: Record<string, PriceDraftValues> | null = null;
  for (const row of document.upstream_models) {
    const located = locateRow(row.id ?? null, row.name ?? null, models);
    if (located.error !== null) continue;
    const target = located.target;
    const existing = current[target.id];
    const model = models.find((item) => item.id === target.id);
    const draft = effectiveDraftForRow(row, model, existing);
    const dirty = model === undefined || priceDraftIsDirty(model, draft);
    const existingDirty =
      existing !== undefined && (model === undefined || priceDraftIsDirty(model, existing));
    if (dirty) {
      if (existing !== undefined && sameDraftSemantics(existing, draft)) continue;
      if (next === null) next = { ...current };
      next[target.id] = draft;
    } else if (existingDirty) {
      // 只有曾经真实脏、现在被 JSON 写回现值的草稿才失效删除；本来等价的输入保留原样。
      if (next === null) next = { ...current };
      delete next[target.id];
    }
  }
  return next ?? current;
}

/** 单字段「不会写库」判定：文档里该字段为 null（不改），但表格草稿与模型现值有真实差异。 */
function unmappedDraftField(
  kind: "cost" | "markup",
  documentValue: string | null,
  draftValue: string,
  modelValue: string | null | undefined,
): boolean {
  if (documentValue !== null && documentValue.trim() !== "") return false;
  return kind === "markup"
    ? !sameModelMarkup(draftValue, modelValue)
    : !sameCostValue(draftValue, modelValue);
}

/**
 * 导入 / 保存 JSON 成功后的表格草稿（W8 复审 B3）：
 * - 文档显式覆盖的字段已落库，对应行的草稿可丢弃（丢弃后表格显示服务端新值）；
 * - 文档里为 null（不改）的字段若仍有表格待保存改动，保留整行草稿，避免静默丢稿；
 * - 不在文档里的行草稿原样保留（JSON 不映射的草稿）。
 */
export function draftsAfterPriceImport(
  document: PriceDocument,
  models: readonly PriceDocumentModel[],
  current: Record<string, PriceDraftValues>,
): Record<string, PriceDraftValues> {
  const next: Record<string, PriceDraftValues> = {};
  const mapped = new Set<string>();
  for (const row of document.upstream_models) {
    const located = locateRow(row.id ?? null, row.name ?? null, models);
    if (located.error !== null) continue;
    const id = located.target.id;
    mapped.add(id);
    const draft = current[id];
    if (!draft) continue;
    const model = models.find((item) => item.id === id);
    if (model !== undefined && !priceDraftIsDirty(model, draft)) continue;
    const keep =
      unmappedDraftField(
        "cost",
        row.cost_input_per_1m,
        draft.input,
        model?.cost_input_per_1m,
      ) ||
      unmappedDraftField(
        "cost",
        row.cost_output_per_1m,
        draft.output,
        model?.cost_output_per_1m,
      ) ||
      unmappedDraftField("markup", row.markup, draft.markup, model?.markup);
    if (keep) next[id] = draft;
  }
  for (const [id, draft] of Object.entries(current)) {
    if (mapped.has(id)) continue;
    const model = models.find((item) => item.id === id);
    if (model === undefined || priceDraftIsDirty(model, draft)) next[id] = draft;
  }
  return next;
}

function documentCostChanged(
  documentValue: string | null,
  modelValue: string | null | undefined,
): boolean {
  if (documentValue === null || documentValue.trim() === "") return false;
  return !sameCostValue(documentValue, modelValue);
}

function documentMarkupChanged(
  documentValue: string | null,
  modelValue: string | null | undefined,
): boolean {
  if (documentValue === null || documentValue.trim() === "") return false;
  return !sameModelMarkup(documentValue, modelValue);
}

/** 文档是否含会实际写库的改动（五项价目任一与模型现值不同；按存储 micro/bp 比较）。 */
export function priceDocumentHasChanges(
  document: PriceDocument,
  models: readonly PriceDocumentModel[],
): boolean {
  for (const row of document.upstream_models) {
    const located = locateRow(row.id ?? null, row.name ?? null, models);
    if (located.error !== null) continue;
    const model = models.find((item) => item.id === located.target.id);
    if (!model) continue;
    if (
      documentCostChanged(row.cost_input_per_1m, model.cost_input_per_1m) ||
      documentCostChanged(row.cost_output_per_1m, model.cost_output_per_1m) ||
      documentCostChanged(row.cache_read_per_1m, model.cache_read_per_1m) ||
      documentCostChanged(row.cache_write_per_1m, model.cache_write_per_1m) ||
      documentMarkupChanged(row.markup, model.markup)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * JSON 保存的请求体（POST /prices/import）：只带真实改动行的真实改动字段，其余置 null/
 * 省略行（后端 null = 不改），不再把零改动行当成 changed 计数，也不重复写未变的列。
 */
export function priceDocumentForImport(
  document: PriceDocument,
  models: readonly PriceDocumentModel[],
): PriceDocument {
  const rows: PriceDocumentRow[] = [];
  for (const row of document.upstream_models) {
    const located = locateRow(row.id ?? null, row.name ?? null, models);
    if (located.error !== null) {
      // 无法定位的行原样留给后端做整批校验，不能在前端悄悄吞掉它。
      rows.push(row);
      continue;
    }
    const model = models.find((item) => item.id === located.target.id);
    if (model === undefined) {
      rows.push(row);
      continue;
    }
    const inputChanged = documentCostChanged(row.cost_input_per_1m, model.cost_input_per_1m);
    const outputChanged = documentCostChanged(row.cost_output_per_1m, model.cost_output_per_1m);
    const cacheReadChanged = documentCostChanged(
      row.cache_read_per_1m,
      model.cache_read_per_1m,
    );
    const cacheWriteChanged = documentCostChanged(
      row.cache_write_per_1m,
      model.cache_write_per_1m,
    );
    const markupChanged = documentMarkupChanged(row.markup, model.markup);
    if (!inputChanged && !outputChanged && !cacheReadChanged && !cacheWriteChanged && !markupChanged) {
      continue;
    }
    rows.push({
      ...row,
      cost_input_per_1m: inputChanged ? row.cost_input_per_1m : null,
      cost_output_per_1m: outputChanged ? row.cost_output_per_1m : null,
      cache_read_per_1m: cacheReadChanged ? row.cache_read_per_1m : null,
      cache_write_per_1m: cacheWriteChanged ? row.cache_write_per_1m : null,
      markup: markupChanged ? row.markup : null,
    });
  }
  return { ...document, upstream_models: rows };
}

/** 保存成功后的本地模型快照（document 非 null 字段已落库）：用于立即清除真实脏标记，不等重拉。 */
export function modelsAfterPriceDocument<T extends PriceDocumentModel>(
  models: readonly T[],
  document: PriceDocument,
): T[] {
  const byId = new Map<string, PriceDocumentRow>();
  for (const row of document.upstream_models) {
    const located = locateRow(row.id ?? null, row.name ?? null, models);
    if (located.error === null) byId.set(located.target.id, row);
  }
  return models.map((model) => {
    const row = byId.get(model.id);
    if (row === undefined) return model;
    const updated = {
      ...model,
      ...(row.cost_input_per_1m !== null ? { cost_input_per_1m: row.cost_input_per_1m } : {}),
      ...(row.cost_output_per_1m !== null ? { cost_output_per_1m: row.cost_output_per_1m } : {}),
      ...(row.cache_read_per_1m !== null ? { cache_read_per_1m: row.cache_read_per_1m } : {}),
      ...(row.cache_write_per_1m !== null ? { cache_write_per_1m: row.cache_write_per_1m } : {}),
      ...(row.markup !== null ? { markup: row.markup } : {}),
    };
    return updated;
  });
}

/**
 * 从表格切回 JSON 时用：表格草稿只承载成本入/出与倍率；上一次合法 JSON 里尚未保存的
 * 缓存价改动（真实差异）合并进新生成的文档，避免切换视图静默丢失。
 */
export function carryForwardCachedPrices(
  generated: PriceDocument,
  previous: PriceDocument | null,
  previousModels: readonly PriceDocumentModel[],
): PriceDocument {
  if (previous === null) return generated;
  const carry = new Map<string, { read?: string; write?: string }>();
  for (const row of previous.upstream_models) {
    const located = locateRow(row.id ?? null, row.name ?? null, previousModels);
    if (located.error !== null) continue;
    const model = previousModels.find((item) => item.id === located.target.id);
    if (model === undefined) continue;
    const override: { read?: string; write?: string } = {};
    if (
      row.cache_read_per_1m !== null &&
      documentCostChanged(row.cache_read_per_1m, model.cache_read_per_1m)
    ) {
      override.read = row.cache_read_per_1m;
    }
    if (
      row.cache_write_per_1m !== null &&
      documentCostChanged(row.cache_write_per_1m, model.cache_write_per_1m)
    ) {
      override.write = row.cache_write_per_1m;
    }
    if (override.read !== undefined || override.write !== undefined) {
      carry.set(model.id, override);
    }
  }
  if (carry.size === 0) return generated;
  return {
    ...generated,
    upstream_models: generated.upstream_models.map((row) => {
      let id = row.id;
      if (id === null) {
        const located = locateRow(null, row.name ?? null, previousModels);
        if (located.error === null) id = located.target.id;
      }
      const override = id === null ? undefined : carry.get(id);
      if (override === undefined) return row;
      return {
        ...row,
        ...(override.read !== undefined ? { cache_read_per_1m: override.read } : {}),
        ...(override.write !== undefined ? { cache_write_per_1m: override.write } : {}),
      };
    }),
  };
}

/** 确认文案只需这五列的非空状态，兼容 PriceDocument 与导入前的 PriceImportFile。 */
export interface PriceImportConfirmRow {
  cost_input_per_1m?: string | number | null;
  cost_output_per_1m?: string | number | null;
  cache_read_per_1m?: string | number | null;
  cache_write_per_1m?: string | number | null;
  markup?: string | number | null;
}

/** 导入 / 保存 JSON 前的确认文案（W8 复审）：两个入口共用，并显示将覆盖的行数（null = 不改）。 */
export function priceImportConfirmDescription(document: {
  upstream_models: readonly PriceImportConfirmRow[];
}): string {
  const total = document.upstream_models.length;
  const overwrite = document.upstream_models.filter(
    (row) =>
      row.cost_input_per_1m !== null ||
      row.cost_output_per_1m !== null ||
      row.cache_read_per_1m !== null ||
      row.cache_write_per_1m !== null ||
      row.markup !== null,
  ).length;
  return (
    "文件含 " +
    total +
    " 个上游模型条目，其中 " +
    overwrite +
    " 行将覆盖对应模型的现行成本（含缓存读取/写入）与倍率；新请求立即按新价计费，待补价事件按新价补算，已入账历史不重算；任一行校验失败则整批不生效。"
  );
}

/** 后端 422 details.errors 归一为逐行错误；形状不符时返回空数组。 */
export function normalizePriceImportErrors(error: ApiError): PriceImportErrorRow[] {
  const raw = error.details.errors;
  if (!Array.isArray(raw)) return [];
  return raw.map((item, position) => {
    const row = isPlainObject(item) ? item : {};
    return {
      index: typeof row.index === "number" ? row.index : position,
      id: row.id === null || row.id === undefined ? null : String(row.id),
      name: row.name === null || row.name === undefined ? null : String(row.name),
      message: String(row.message ?? "未知错误"),
    };
  });
}

export type PricingWriteErrorKind = "none" | "uncertain" | "conflict" | "validation" | "failed";

/**
 * 价目写失败的统一分流（FB-04）：只有传输层没拿到完整响应、或后端明确报告下发状态
 * 不一致时才归为 uncertain；收到明确 409/422/5xx 必须按可确定失败处理，不能误锁，也不能
 * 把不确定说成“这次没有生效”。只复用控制面与 save-feedback 的既有错误口径。
 */
export function pricingWriteErrorKind(error: unknown): PricingWriteErrorKind {
  if (error === null || error === undefined) return "none";
  if (isUncertainWriteError(error) || isApplyStateInconsistent(error)) return "uncertain";
  if (error instanceof ApiError) {
    if (error.status === 409) return "conflict";
    if (error.status === 422) return "validation";
  }
  return "failed";
}
