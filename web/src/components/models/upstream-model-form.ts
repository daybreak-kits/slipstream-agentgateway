import type { UpstreamModelCreate, UpstreamModelPatch } from "@/generated/contract";
import { readCostFields } from "@/lib/pricing/cost-fields";
import { validateCostField, validateRequiredMarkupField } from "@/lib/pricing/rules";
import type { ModelParamsSource, UpstreamModel } from "@/types";

import { asModelTypeSource, parametersOf } from "./model-vocab";
import type { UpstreamFormState } from "./upstream-model-adopt";

/** 上游模型行上的四桶成本字段（ADR-020 / A02）：输入、输出、缓存读取、缓存写入。 */
export const UPSTREAM_COST_KEYS = [
  "cost_input_per_1m",
  "cost_output_per_1m",
  "cache_read_per_1m",
  "cache_write_per_1m",
] as const;

export type UpstreamCostKey = (typeof UPSTREAM_COST_KEYS)[number];
export type UpstreamPriceKey = UpstreamCostKey | "markup";

export interface UpstreamCostFieldSpec {
  key: UpstreamCostKey;
  label: string;
  errorLabel: string;
  inputId: string;
  placeholder: string;
}

/** 抽屉价格区的字段顺序、可见标签与无障碍 id（单一来源，UI 与单测共用）。 */
export const UPSTREAM_COST_FIELDS: readonly UpstreamCostFieldSpec[] = [
  {
    key: "cost_input_per_1m",
    label: "输入成本 / 1M",
    errorLabel: "输入成本",
    inputId: "upstream-model-cost-input",
    placeholder: "如 2.0000",
  },
  {
    key: "cost_output_per_1m",
    label: "输出成本 / 1M",
    errorLabel: "输出成本",
    inputId: "upstream-model-cost-output",
    placeholder: "如 8.0000",
  },
  {
    key: "cache_read_per_1m",
    label: "缓存读取成本 / 1M",
    errorLabel: "缓存读取成本",
    inputId: "upstream-model-cache-read",
    placeholder: "如 0.2000",
  },
  {
    key: "cache_write_per_1m",
    label: "缓存写入成本 / 1M",
    errorLabel: "缓存写入成本",
    inputId: "upstream-model-cache-write",
    placeholder: "如 1.0000",
  },
];

/** 成本存储单位是 USD / 1M 词元（后端直存 micro-USD，不做汇率换算）。 */
export const UPSTREAM_COST_HINT = "USD / 1M 词元，留空 = 未定价，0 = 免费";

export type UpstreamPriceErrors = Record<UpstreamPriceKey, string | null>;

/** 从服务端行回填表单草稿：缺键/空白回空串；显式 0 保留为 "0"。 */
export function upstreamFormOfRow(
  row: UpstreamModel | null,
  defaultUpstreamId: string,
): UpstreamFormState {
  const cost = readCostFields(row);
  return {
    upstream_id: row?.upstream_id ?? defaultUpstreamId,
    name: row?.name ?? "",
    model_type: row?.model_type ?? "chat",
    model_type_source: asModelTypeSource(row?.model_type_source),
    parameters: parametersOf(row ?? {}),
    cost_input_per_1m: cost.cost_input_per_1m ?? "",
    cost_output_per_1m: cost.cost_output_per_1m ?? "",
    cache_read_per_1m: cost.cache_read_per_1m ?? "",
    cache_write_per_1m: cost.cache_write_per_1m ?? "",
    markup: cost.markup ?? "1.0000",
  };
}

/** 四桶成本与倍率的字段错误；无 billing:cost 时成本区不可见，也不产生校验错误。 */
export function upstreamFormErrors(
  form: Pick<UpstreamFormState, UpstreamPriceKey>,
  canCost: boolean,
): UpstreamPriceErrors {
  if (!canCost) {
    return {
      cost_input_per_1m: null,
      cost_output_per_1m: null,
      cache_read_per_1m: null,
      cache_write_per_1m: null,
      markup: null,
    };
  }
  return {
    cost_input_per_1m: validateCostField(form.cost_input_per_1m, "输入成本").error,
    cost_output_per_1m: validateCostField(form.cost_output_per_1m, "输出成本").error,
    cache_read_per_1m: validateCostField(form.cache_read_per_1m, "缓存读取成本").error,
    cache_write_per_1m: validateCostField(form.cache_write_per_1m, "缓存写入成本").error,
    markup: validateRequiredMarkupField(form.markup).error,
  };
}

/** 不可保存的原因（失焦/输入即时错误与保存拦截共用同一份错误）。 */
export function upstreamInvalidReasons(input: {
  initial: UpstreamModel | null;
  form: UpstreamFormState;
  canCost: boolean;
}): string[] {
  const { initial, form, canCost } = input;
  const errors = upstreamFormErrors(form, canCost);
  return [
    form.name.trim() === "" ? "请填写模型名" : null,
    initial === null && form.upstream_id === "" ? "请选择所属上游" : null,
    errors.cost_input_per_1m,
    errors.cost_output_per_1m,
    errors.cache_read_per_1m,
    errors.cache_write_per_1m,
    errors.markup,
  ].filter((reason): reason is string => reason !== null);
}

/** 价格区未保存计数：四桶成本 + 倍率。 */
export function upstreamPriceDirtyCount(
  dirtyFields: ReadonlySet<keyof UpstreamFormState>,
): number {
  const keys: readonly (keyof UpstreamFormState)[] = [...UPSTREAM_COST_KEYS, "markup"];
  return keys.filter((key) => dirtyFields.has(key)).length;
}

/** 单字段撤销：把草稿字段回填为基线值（其余草稿保留）。 */
export function resetUpstreamFormField<K extends keyof UpstreamFormState>(
  form: UpstreamFormState,
  baseline: UpstreamFormState,
  key: K,
): UpstreamFormState {
  return { ...form, [key]: baseline[key] };
}

/** 空白 = 未定价（PATCH 显式 null 清空）；显式 0 原样提交为 "0"（已定价免费）。 */
export function normalizeUpstreamCostForSave(value: string): string | null {
  const text = value.trim();
  return text === "" ? null : text;
}

export interface UpstreamSaveInput {
  initial: UpstreamModel | null;
  form: UpstreamFormState;
  dirtyFields: ReadonlySet<keyof UpstreamFormState>;
  canCost: boolean;
  version?: number;
  /** 本地参数来源（仅 parameters 有改动时随 PATCH 提交；新建不适用）。 */
  paramsSource?: ModelParamsSource;
  /** 本地草稿绑定；bindingDirty 时随 PATCH 一起保存，空串对表示显式解绑。 */
  binding?: { provider: string; model: string };
  bindingDirty?: boolean;
}

export type UpstreamSaveRequest =
  | { method: "create"; body: UpstreamModelCreate }
  | { method: "update"; body: UpstreamModelPatch };

/**
 * 抽屉保存载荷：
 * - 新建：显式带齐四桶成本与必填字段（空白成本发 null，显式 0 发 "0"）；
 * - 编辑：PATCH 只带相对基线有改动的字段（含四桶成本中的改动项），空白成本发 null 清空，
 *   未改字段省略以免覆盖并发改价；版本号始终携带做乐观并发。
 */
export function buildUpstreamModelSaveBody(input: UpstreamSaveInput): UpstreamSaveRequest {
  const { initial, form, dirtyFields, canCost, version, paramsSource, binding, bindingDirty } = input;
  if (initial === null) {
    const body: UpstreamModelCreate = {
      upstream_id: form.upstream_id,
      name: form.name.trim(),
      model_type: form.model_type,
      model_type_source: form.model_type_source,
      parameters: form.parameters as unknown as Record<string, unknown>,
    };
    if (canCost) {
      body.cost_input_per_1m = normalizeUpstreamCostForSave(form.cost_input_per_1m);
      body.cost_output_per_1m = normalizeUpstreamCostForSave(form.cost_output_per_1m);
      body.cache_read_per_1m = normalizeUpstreamCostForSave(form.cache_read_per_1m);
      body.cache_write_per_1m = normalizeUpstreamCostForSave(form.cache_write_per_1m);
      body.markup = form.markup.trim();
    }
    return { method: "create", body };
  }

  const body: UpstreamModelPatch = {};
  if (dirtyFields.has("name")) body.name = form.name.trim();
  if (dirtyFields.has("model_type")) body.model_type = form.model_type;
  if (dirtyFields.has("model_type_source")) body.model_type_source = form.model_type_source;
  if (dirtyFields.has("parameters")) {
    body.parameters = form.parameters as unknown as Record<string, unknown>;
    if (paramsSource !== undefined) body.params_source = paramsSource;
  }
  if (canCost) {
    if (bindingDirty && binding !== undefined) {
      // 只有手动保存才写绑定；都为空表示解除，服务端要求两字段成对。
      body.modelsdev_provider = binding.provider.trim();
      body.modelsdev_model = binding.model.trim();
    }
    if (dirtyFields.has("cost_input_per_1m")) {
      body.cost_input_per_1m = normalizeUpstreamCostForSave(form.cost_input_per_1m);
    }
    if (dirtyFields.has("cost_output_per_1m")) {
      body.cost_output_per_1m = normalizeUpstreamCostForSave(form.cost_output_per_1m);
    }
    if (dirtyFields.has("cache_read_per_1m")) {
      body.cache_read_per_1m = normalizeUpstreamCostForSave(form.cache_read_per_1m);
    }
    if (dirtyFields.has("cache_write_per_1m")) {
      body.cache_write_per_1m = normalizeUpstreamCostForSave(form.cache_write_per_1m);
    }
    if (dirtyFields.has("markup")) body.markup = form.markup.trim();
  }
  if (version !== undefined) body.version = version;
  return { method: "update", body };
}
