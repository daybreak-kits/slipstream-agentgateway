import { fmtInt } from "@/lib/format";
import { REASONING_LEVEL_LABELS } from "@/lib/chat";
import type { ModelParameters, ModelParamsSource, ModelTypeSource, RoutingMode } from "@/types";

/** 路由策略词表：标签 + 说明（列表策略列、编辑弹窗与整页编辑器共用）。 */
export const ROUTING_LABELS: Record<RoutingMode, { label: string; desc: string }> = {
  failover: {
    label: "failover · 故障转移",
    desc: "按优先级层级顺序选择；优先级数值小优先，同层由基座网关按健康与延迟选择",
  },
  weighted: {
    label: "weighted · 加权分流",
    desc: "按权重整数相对比例分配（1 与 3 = 1:3）；该模式没有跨层兜底",
  },
  conditional: {
    label: "conditional · 条件路由",
    desc: "按条件表达式匹配成员，只有末位成员可以留空；该模式没有跨层兜底",
  },
};

/** 旧系统 catalog 的七种模型类型（l02_domain/models.ModelType）。 */
export const MODEL_TYPES: Array<{ value: string; label: string }> = [
  { value: "chat", label: "chat · 对话" },
  { value: "embedding", label: "embedding · 向量化" },
  { value: "rerank", label: "rerank · 重排" },
  { value: "image_generation", label: "image_generation · 图像生成" },
  { value: "audio_tts", label: "audio_tts · 语音合成" },
  { value: "audio_transcription", label: "audio_transcription · 语音转写" },
  { value: "video", label: "video · 视频生成" },
];

/** 旧系统 model_type_source 三值；auto 是指令，不是存储值。 */
export const TYPE_SOURCE_LABELS: Record<ModelTypeSource, string> = {
  default: "默认（按类型推断）",
  upstream: "上游声明",
  manual: "人工指定",
};

export const DEFAULT_PARAMETERS: ModelParameters = {
  max_input_tokens: 0,
  max_output_tokens: 0,
  reasoning_level: "",
  reasoning_levels: [],
  default_reasoning_level: "",
  input_types: ["text"],
  output_types: ["text"],
  tool_call: false,
  reasoning: false,
  attachment: false,
  structured_output: false,
};

/** 自由输入收成非负整数；空/非法回 0（0 = 未声明）。 */
export function toInt(raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.trunc(n));
}

/**
 * 契约里路由策略是 string 列（后端存的就是字符串）；界面词表是三档字面量联合，
 * 在边界收窄一次，未知值回落到后端默认 failover。
 */
export function asRoutingMode(value: string | null | undefined): RoutingMode {
  return value === "weighted" || value === "conditional" ? value : "failover";
}

/** 同上：契约里 model_type_source 是 string 列，界面按三档词表分支。 */
export function asModelTypeSource(value: string | null | undefined): ModelTypeSource {
  return value === "upstream" || value === "manual" ? value : "default";
}

/** 契约里 params_source 是 string 列；界面只区分「models.dev 兑入」与「人手录入」。 */
export function asParamsSource(value: string | null | undefined): ModelParamsSource {
  return value === "models.dev" ? "models.dev" : "manual";
}

/** 带参数块的行：契约是 Record<string, unknown>（后端 parameters_json），旧行可能缺键。 */
export interface ModelParametersSource {
  parameters?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function strOr(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function strListOr(value: unknown, fallback: string[]): string[] {
  return Array.isArray(value) ? value.map(String) : fallback;
}

/**
 * 参数块窄化：后端 parameters_json 是任意键值（契约里为 Record<string, unknown>），
 * 界面按 ModelParameters 消费；缺键的旧行逐键回落到 DEFAULT_PARAMETERS。
 */
export function asModelParameters(raw: unknown): ModelParameters {
  const source = isRecord(raw) ? raw : {};
  return {
    max_input_tokens: numOr(source.max_input_tokens, DEFAULT_PARAMETERS.max_input_tokens),
    max_output_tokens: numOr(source.max_output_tokens, DEFAULT_PARAMETERS.max_output_tokens),
    reasoning_level: strOr(source.reasoning_level, DEFAULT_PARAMETERS.reasoning_level),
    reasoning_levels: strListOr(source.reasoning_levels, DEFAULT_PARAMETERS.reasoning_levels ?? []),
    default_reasoning_level: strOr(
      source.default_reasoning_level,
      DEFAULT_PARAMETERS.default_reasoning_level ?? "",
    ),
    input_types: strListOr(source.input_types, DEFAULT_PARAMETERS.input_types),
    output_types: strListOr(source.output_types, DEFAULT_PARAMETERS.output_types),
    tool_call: boolOr(source.tool_call, DEFAULT_PARAMETERS.tool_call),
    reasoning: boolOr(source.reasoning, DEFAULT_PARAMETERS.reasoning),
    attachment: boolOr(source.attachment, DEFAULT_PARAMETERS.attachment),
    structured_output: boolOr(source.structured_output, DEFAULT_PARAMETERS.structured_output),
  };
}

export function parametersOf(row: ModelParametersSource): ModelParameters {
  return asModelParameters(row.parameters);
}

/**
 * 切换声明的思考档位（W8 票06）：上游模型只声明能力，默认档由公开模型/模型试验决定。
 * 默认档不在抽屉里编辑，但取消勾选当前默认档时必须一并清空——后端校验
 * default_reasoning_level 必须属于 reasoning_levels（api/src/l05_service/model_params.py）。
 */
export function toggleReasoningLevel(parameters: ModelParameters, level: string): ModelParameters {
  const declared = parameters.reasoning_levels ?? [];
  const next = declared.includes(level)
    ? declared.filter((item) => item !== level)
    : [...declared, level];
  const currentDefault = parameters.default_reasoning_level ?? "";
  const defaultLevel = currentDefault !== "" && next.includes(currentDefault) ? currentDefault : "";
  return { ...parameters, reasoning_levels: next, default_reasoning_level: defaultLevel };
}

/** 参数列只显示输入/输出上限（W7 t09 · D9）：0 = 未声明 → 明确写「未配置」，不留空也不画成输入框。 */
export const PARAM_MISSING = "未配置";

/** 参数列两行文本的取值（W9）：输入/输出上限分开，各自一行；千分位走 fmtInt 统一口径。
 * 大数（1,000,000 级）不再挤在一行里被列宽截断，也不需要 K/M 缩写（DESIGN-AUDIT §5）。 */
export function parameterLimitPairs(
  row: ModelParametersSource,
): Array<{ label: string; value: string }> {
  const p = parametersOf(row);
  return [
    { label: "输入", value: p.max_input_tokens > 0 ? fmtInt(p.max_input_tokens) : PARAM_MISSING },
    { label: "输出", value: p.max_output_tokens > 0 ? fmtInt(p.max_output_tokens) : PARAM_MISSING },
  ];
}

/** 参数列文本（单行拼接，悬浮标题等场景用）：「输入 200,000 / 输出 128,000」。 */
export function parameterLimitsText(row: ModelParametersSource): string {
  return parameterLimitPairs(row)
    .map((item) => item.label + " " + item.value)
    .join(" / ");
}

/** 档位原值 → 展示文案（与编辑抽屉同一张档位表；未知值原样透出）。 */
function levelLabel(level: string): string {
  return REASONING_LEVEL_LABELS[level as keyof typeof REASONING_LEVEL_LABELS] ?? level;
}

/**
 * 完整参数明细（悬浮详情用）：字段名与编辑抽屉「能力与参数」块一致，
 * 缺失值一律写「未配置」——省略会让「没配」和「配成 0」看起来一样。
 */
export function parameterDetailRows(
  row: ModelParametersSource,
): Array<{ label: string; value: string }> {
  const p = parametersOf(row);
  const capabilities: string[] = [];
  if (p.tool_call) capabilities.push("工具调用");
  if (p.reasoning) capabilities.push("推理");
  if (p.attachment) capabilities.push("附件");
  if (p.structured_output) capabilities.push("结构化输出");
  const levels = p.reasoning_levels ?? [];
  return [
    {
      label: "最大输入词元",
      value: p.max_input_tokens > 0 ? fmtInt(p.max_input_tokens) : PARAM_MISSING,
    },
    {
      label: "最大输出词元",
      value: p.max_output_tokens > 0 ? fmtInt(p.max_output_tokens) : PARAM_MISSING,
    },
    {
      label: "输入类型",
      value: p.input_types.length > 0 ? p.input_types.join(" / ") : PARAM_MISSING,
    },
    {
      label: "输出类型",
      value: p.output_types.length > 0 ? p.output_types.join(" / ") : PARAM_MISSING,
    },
    { label: "能力", value: capabilities.length > 0 ? capabilities.join(" / ") : "无" },
    { label: "推理档位", value: p.reasoning_level ? levelLabel(p.reasoning_level) : PARAM_MISSING },
    {
      label: "思考档位",
      value:
        levels.length > 0
          ? levels.map(levelLabel).join(" / ") +
            (p.default_reasoning_level
              ? "（默认 " + levelLabel(p.default_reasoning_level) + "）"
              : "")
          : PARAM_MISSING,
    },
  ];
}

/** image 类型在 AG 侧不记词元，无法计费（E14b 实测）。 */
export function isImageType(modelType: string): boolean {
  return modelType.startsWith("image");
}

/** 名称相似度：子串优先，其次子序列；用于创建公开模型时提示相似上游模型。 */
export function similarity(needle: string, candidate: string): number {
  if (!needle) return 0;
  const normalized = candidate.toLowerCase();
  if (normalized === needle) return 200;
  const index = normalized.indexOf(needle);
  if (index >= 0) return 120 - index + needle.length * 2;
  let pos = 0;
  let gaps = 0;
  for (const ch of needle) {
    if (ch === "-" || ch === "_" || ch === "." || ch === "/") continue;
    const found = normalized.indexOf(ch, pos);
    if (found < 0) return 0;
    gaps += found - pos;
    pos = found + 1;
  }
  return Math.max(1, 60 - gaps - needle.length);
}
