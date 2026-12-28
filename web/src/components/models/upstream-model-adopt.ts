/**
 * models.dev 单模型预览 → 本地表单草稿的合并规则。
 *
 * 用户 2026-12-28 明确要求：在带「保存」按钮的上游模型抽屉里，兑入/绑定/手改都只改本地草稿，
 * 只有点击保存才提交。这里不推进任何“已保存基线”，也不负责发写请求。
 */
import { sameJson } from "@/lib/dirty-fields";
import type {
  AdoptModelsDevResult,
  ModelParameters,
  ModelParamsSource,
  ModelsDevDraftOut,
  ModelTypeSource,
} from "@/types";

export interface UpstreamFormState {
  upstream_id: string;
  name: string;
  model_type: string;
  model_type_source: ModelTypeSource;
  parameters: ModelParameters;
  cost_input_per_1m: string;
  cost_output_per_1m: string;
  cache_read_per_1m: string;
  cache_write_per_1m: string;
  markup: string;
}

export type UpstreamFormField = keyof UpstreamFormState;

const SCALAR_FIELDS = [
  "upstream_id",
  "name",
  "model_type",
  "model_type_source",
  "cost_input_per_1m",
  "cost_output_per_1m",
  "cache_read_per_1m",
  "cache_write_per_1m",
  "markup",
] as const satisfies readonly Exclude<UpstreamFormField, "parameters">[];

export const UPSTREAM_FORM_FIELD_LABELS: Record<UpstreamFormField, string> = {
  upstream_id: "所属上游",
  name: "模型名",
  model_type: "模型类型",
  model_type_source: "类型来源",
  parameters: "能力参数",
  cost_input_per_1m: "输入成本",
  cost_output_per_1m: "输出成本",
  cache_read_per_1m: "缓存读取成本",
  cache_write_per_1m: "缓存写入成本",
  markup: "倍率",
};

/** models.dev 预览结果的键 → 中文标签（toast 逐键可读；成本键带后端存储后缀 `_micro`）。 */
export const ADOPT_KEY_LABELS: Record<string, string> = {
  "parameters.max_input_tokens": "最大输入词元",
  "parameters.max_output_tokens": "最大输出词元",
  "parameters.reasoning_level": "推理档位",
  "parameters.reasoning_levels": "思考档位",
  "parameters.default_reasoning_level": "默认思考档位",
  "parameters.input_types": "输入类型",
  "parameters.output_types": "输出类型",
  "parameters.tool_call": "工具调用",
  "parameters.reasoning": "推理",
  "parameters.attachment": "附件",
  "parameters.structured_output": "结构化输出",
  cost_input_per_1m: "输入成本 / 1M",
  cost_input_per_1m_micro: "输入成本 / 1M",
  cost_output_per_1m: "输出成本 / 1M",
  cost_output_per_1m_micro: "输出成本 / 1M",
  cache_read_per_1m: "缓存读取成本 / 1M",
  cache_read_per_1m_micro: "缓存读取成本 / 1M",
  cache_write_per_1m: "缓存写入成本 / 1M",
  cache_write_per_1m_micro: "缓存写入成本 / 1M",
};

/** 预览建议摘要：列出快照可提供的建议与未自动填入的字段；不声称全部已应用或已落库。 */
export function adoptSummary(result: AdoptModelsDevResult): {
  title: string;
  description: string;
} {
  const label = (key: string) => ADOPT_KEY_LABELS[key] ?? key;
  const filled = (result.filled ?? []).map(label);
  const skipped: string[] = [];
  const ambiguous: string[] = [];
  for (const [key, status] of Object.entries(result.results ?? {})) {
    if (status === "filled" || (result.filled ?? []).includes(key)) continue;
    if (status === "skipped-ambiguous") {
      ambiguous.push(label(key));
      continue;
    }
    skipped.push(status === "skipped-no-fx" ? label(key) + "（缺美元汇率）" : label(key));
  }
  return {
    title:
      filled.length > 0
        ? "models.dev 建议已合入本地草稿" +
          (ambiguous.length > 0 ? `，另有 ${ambiguous.length} 项需人工确认` : "")
        : ambiguous.length > 0
          ? `有 ${ambiguous.length} 项价格来源有歧义，需人工确认`
          : "没有可填入草稿的建议",
    description: [
      filled.length > 0 ? "快照可用建议：" + filled.join("、") : "",
      ambiguous.length > 0
        ? "价格来源有歧义，需人工确认：" + ambiguous.join("、") + "（已保留空值，未自动补齐）"
        : "",
      // 后端 skipped-manual 同时涵盖“已有值保留”和“空桶暂无正报价（含仅免费档）”，
      // 不能统称手改；具体哪些字段是等待期间的手改由合并结果 notice 说明。
      skipped.length > 0 ? "未自动填入（已有值或暂无可用正报价）：" + skipped.join("、") : "",
    ]
      .filter(Boolean)
      .join("；"),
  };
}

export interface UpstreamAdoptNotice {
  /** 面向用户的可操作提示：建议只在本地草稿，保存才提交。 */
  message: string;
  keptFields: UpstreamFormField[];
}

/** toast 尾注：强调预览/合并没有写服务端，是否修改草稿由 updatedFields 决定。 */
export function adoptDraftNote(notice: UpstreamAdoptNotice | null, draftChanged: boolean): string {
  if (!draftChanged) return "；草稿未被改动，服务端数据未变";
  if (notice === null) return "；建议只填入本地草稿，尚未保存，请核对后点「保存」提交";
  return "；新建议只填入本地草稿，尚未保存，你已手改的字段保持不变；请核对后点「保存」提交";
}

export interface UpstreamDraftMergeInput {
  /** 打开抽屉/重新加载时的已保存基线，只用于判断哪些字段已被用户手改。 */
  baseline: UpstreamFormState;
  /** 回包到达时的最新本地草稿（含请求期间继续编辑的内容）。 */
  draft: UpstreamFormState;
  /** 从只读预览结果构造出的建议值；绝不是服务端已保存行。 */
  proposal: UpstreamFormState;
  /**
   * 抽屉显式追踪的用户手改字段。提供时只保护真正由用户改过的字段，
   * 允许后续预览替换先前由 models.dev 填入、用户未手改的草稿值。
   * 省略时（纯函数独立调用）退回用 draft 与 baseline 的差异识别手改。
   */
  manualFields?: ReadonlySet<UpstreamFormField>;
  /** 同上，精确到参数键；允许换绑候选时更新之前采纳、之后未手改的参数。 */
  manualParameterKeys?: ReadonlySet<keyof ModelParameters>;
  /** 回包到达时的本地参数来源。 */
  paramsSource: ModelParamsSource;
  /** 建议值对应的参数来源（只用于比较，不直接覆盖本地手改来源）。 */
  proposalParamsSource: ModelParamsSource;
}

export interface UpstreamDraftMergeResult {
  /** 合并后的本地草稿；调用方不得把任何基线悄然前移。 */
  form: UpstreamFormState;
  paramsSource: ModelParamsSource;
  notice: UpstreamAdoptNotice | null;
  keptFields: UpstreamFormField[];
  updatedFields: UpstreamFormField[];
  /** 合并后的草稿是否真的与回包前不同（不是“快照填了多少键”的同义词）。 */
  draftChanged: boolean;
}

function sameParameterValue(left: unknown, right: unknown): boolean {
  return Object.is(left, right) || sameJson(left, right);
}

function noticeForDraft(
  keptFields: UpstreamFormField[],
  draftChanged: boolean,
): UpstreamAdoptNotice | null {
  if (keptFields.length === 0) return null;
  const keptText = keptFields.map((field) => UPSTREAM_FORM_FIELD_LABELS[field]).join("、");
  return {
    keptFields,
    message: draftChanged
      ? "models.dev 的其余建议已填入本地草稿；你已手改的" +
        keptText +
        "保持不变。所有改动尚未保存，请核对后点「保存」提交。"
      : "models.dev 未覆盖你已手改的" +
        keptText +
        "；草稿未改动，服务端数据也未改动。",
  };
}

/** 用只读预览行构造建议表单。只建议能力参数与四桶成本，不触碰名称、倍率等其他字段。 */
export function proposedFormFromPreview(
  current: UpstreamFormState,
  preview: Pick<
    ModelsDevDraftOut,
    | "parameters"
    | "cost_input_per_1m"
    | "cost_output_per_1m"
    | "cache_read_per_1m"
    | "cache_write_per_1m"
  >,
): UpstreamFormState {
  return {
    ...current,
    parameters: preview.parameters as unknown as ModelParameters,
    cost_input_per_1m: preview.cost_input_per_1m ?? "",
    cost_output_per_1m: preview.cost_output_per_1m ?? "",
    cache_read_per_1m: preview.cache_read_per_1m ?? "",
    cache_write_per_1m: preview.cache_write_per_1m ?? "",
  };
}

/**
 * 把 models.dev 建议合入本地草稿，保留用户已手改的标量字段和参数键。
 * 返回的是未保存草稿；不要修改 baseline，也不要调用任何写入接口。
 */
export function mergeModelsDevDraft(input: UpstreamDraftMergeInput): UpstreamDraftMergeResult {
  const {
    baseline,
    draft,
    proposal: remote,
    manualFields,
    manualParameterKeys,
    paramsSource,
    proposalParamsSource,
  } = input;
  const merged: UpstreamFormState = { ...draft };
  const mergedRecord = merged as unknown as Record<string, unknown>;
  const keptFields: UpstreamFormField[] = [];
  const updatedFields: UpstreamFormField[] = [];

  for (const field of SCALAR_FIELDS) {
    const before = baseline[field];
    const local = draft[field];
    const proposed = remote[field];
    const localChanged = !Object.is(local, before);
    const proposalChanged = !Object.is(proposed, before);
    // 有显式手改追踪时，之前预览写入的值不算用户手改，不能被永久锁死。
    const protectedEdit = manualFields ? manualFields.has(field) : localChanged;
    if (protectedEdit && !Object.is(local, proposed)) {
      mergedRecord[field] = local;
      keptFields.push(field);
    } else {
      mergedRecord[field] = proposed;
      if (proposalChanged) updatedFields.push(field);
    }
  }

  // 能力参数按键合并：models.dev 只补空的建议键，不能覆盖请求期间用户手改的其他键，
  // 也不能把用户手改的键覆盖成建议值。
  const mergedParams: Record<string, unknown> = {
    ...(remote.parameters as unknown as Record<string, unknown>),
  };
  let paramsKept = false;
  let paramsUpdated = false;
  for (const key of Object.keys(remote.parameters) as Array<keyof ModelParameters>) {
    const before = baseline.parameters[key];
    const local = draft.parameters[key];
    const proposed = remote.parameters[key];
    const localChanged = !sameParameterValue(local, before);
    const proposalChanged = !sameParameterValue(proposed, before);
    const protectedEdit = manualParameterKeys
      ? manualParameterKeys.has(key)
      : localChanged;
    if (protectedEdit && !sameParameterValue(local, proposed)) {
      mergedParams[key] = local;
      paramsKept = true;
    } else {
      mergedParams[key] = proposed;
      if (proposalChanged) paramsUpdated = true;
    }
  }
  merged.parameters = mergedParams as unknown as ModelParameters;
  if (paramsKept) keptFields.push("parameters");
  if (paramsUpdated) updatedFields.push("parameters");

  const draftChanged = !sameJson(merged, draft);
  return {
    form: merged,
    // 本地参数草稿仍存在时继续显示手改来源，不用建议来源掩盖未保存编辑。
    paramsSource: paramsKept
      ? paramsSource === "models.dev"
        ? "manual"
        : paramsSource
      : proposalParamsSource,
    notice: noticeForDraft(keptFields, draftChanged),
    keptFields,
    updatedFields,
    draftChanged,
  };
}
