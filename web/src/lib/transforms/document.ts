/**
 * 变换规则文档（wire schema v2 的单一事实源）：中文展示词表、空白占位行、逐条校验与
 * JSON 文档解析/序列化。可视化与 JSON 两个视图都读写同一份 UpstreamTransforms 文档，
 * 这里不引入第二套规则模型——只把 docs/contracts/transforms-compiler.md §5 的 wire
 * 形状原样描述出来（动作值保持英文枚举，仅展示用中文 label）。
 *
 * canonical wire 字段（与后端 transforms_codec.py 对齐）：
 * - 头规则：op / name / value / source_name / target_name / regex / replacement / conditions
 * - 体规则：op / path / value / source_path / target_path / regex / replacement / conditions
 * - 直通键（票 211）：request_body_raw / response_body_raw，顶层独立键，值为整段表达式；
 *   空则不写键（与后端同口径），同段与结构化行二选一。
 * 注意后端 copy 的源/目标字段在头与体上不同名；旧前端把头 copy 写成 source_path、
 * 体 copy 只写 path，后端要么 422 要么编译成空目标，这里统一收敛到 canonical 形状。
 */

import type {
  ConditionMode,
  ParamExpression,
  RewriteCondition,
  TransformOp,
  TransformRule,
  TransformSection,
  UpstreamTransforms,
} from "@/types";
import type { GlobalRulesConfig, TransformRuleConfig } from "@/generated/contract";
import { isPlainObject } from "@/lib/plain-object";

export interface TransformOpMeta {
  value: TransformOp;
  /** 仅展示；wire 值仍是 value 的英文枚举 */
  label: string;
  hint: string;
}

/** 契约 v2：头与体共用同一套动作词表（ADR-009），顺序即下拉顺序。 */
export const TRANSFORM_OPS: readonly TransformOpMeta[] = [
  { value: "create", label: "创建字段", hint: "不存在才写，已存在保持不变" },
  { value: "update", label: "更新字段", hint: "存在才覆盖，不存在保持不变（请求头同理）" },
  { value: "overwrite", label: "覆盖字段", hint: "不存在则创建，存在则替换（upsert）" },
  // W9：操作菜单用「动词 + 字段」的完整说法，避免「删除/复制」与行操作（删除本行/复制规则）混淆。
  { value: "delete", label: "删除字段", hint: "删除该字段；不存在视为成功" },
  { value: "copy", label: "复制字段", hint: "从源字段复制到目标字段（头填源头名 / 体填源路径）" },
  { value: "prepend", label: "头部添加", hint: "字符串开头插入" },
  { value: "append", label: "尾部添加", hint: "字符串结尾追加" },
  {
    value: "regex_replace",
    label: "正则替换",
    hint: "按正则替换；填写正则与替换文本（CEL regexReplaceAll）",
  },
  { value: "to_upper", label: "全部大写", hint: "转大写" },
  { value: "to_lower", label: "全部小写", hint: "转小写" },
];

const OP_VALUES = TRANSFORM_OPS.map((op) => op.value);

export function isTransformOp(value: unknown): value is TransformOp {
  return typeof value === "string" && (OP_VALUES as readonly string[]).includes(value);
}

export function transformOpLabel(op: TransformOp): string {
  return TRANSFORM_OPS.find((item) => item.value === op)?.label ?? op;
}

export interface ConditionModeMeta {
  value: ConditionMode;
  label: string;
}

export const CONDITION_MODES: readonly ConditionModeMeta[] = [
  { value: "full", label: "等于" },
  { value: "regex", label: "正则匹配" },
  { value: "gt", label: "大于" },
  { value: "gte", label: "大于等于" },
  { value: "lt", label: "小于" },
  { value: "lte", label: "小于等于" },
];

const CONDITION_MODE_VALUES = CONDITION_MODES.map((mode) => mode.value);

export function isConditionMode(value: unknown): value is ConditionMode {
  return typeof value === "string" && (CONDITION_MODE_VALUES as readonly string[]).includes(value);
}

export interface TransformSectionMeta {
  section: TransformSection;
  title: string;
  kind: "header" | "body";
  fixedNotice?: string;
}

export const TRANSFORM_SECTIONS: readonly TransformSectionMeta[] = [
  { section: "request_headers", title: "请求头改写", kind: "header" },
  { section: "request_body", title: "请求体改写", kind: "body" },
  { section: "response_headers", title: "响应头改写", kind: "header" },
  {
    section: "response_body",
    title: "响应体改写",
    kind: "body",
    fixedNotice: "仅非流式生效：流式请求跳过改写并记录 rewrite_skipped=stream",
  },
];

/** 契约不变量 1：保护头 UI 侧直接拦截，不等后端报错。 */
const PROTECTED_HEADERS = new Set([
  "authorization",
  "api-key",
  "x-api-key",
  "cookie",
  "set-cookie",
  "content-type",
  "content-length",
  "host",
  "x-request-id",
]);

export function isProtectedHeader(name: string): boolean {
  return PROTECTED_HEADERS.has(name.trim().toLowerCase());
}

export function sectionKind(section: TransformSection): "header" | "body" {
  return section.endsWith("_headers") ? "header" : "body";
}

/** 新建规则行＝空白占位行：不算无效，也不参与预览/保存。 */
export function emptyTransformRule(kind: "header" | "body"): TransformRule {
  return kind === "header"
    ? { op: "update", name: "", conditions: [] }
    : { op: "update", path: "", conditions: [] };
}

const RULE_TEXT_FIELDS = [
  "name",
  "path",
  "value",
  "source_path",
  "source_name",
  "target_path",
  "target_name",
  "regex",
  "replacement",
] as const satisfies readonly (keyof TransformRule)[];

/** 空白占位行：没有规则内容（op 缺省或仍是默认 update）且没有条件。 */
export function isBlankRule(rule: Partial<TransformRule> | null | undefined): boolean {
  if (!rule) return true;
  if ((rule.conditions ?? []).length > 0) return false;
  if (rule.op && rule.op !== "update") return false;
  return RULE_TEXT_FIELDS.every((field) => String(rule[field] ?? "").trim() === "");
}

/** 票 211 / 217：直通段的段名 → 顶层独立键；请求体段两层级可用，响应体段只在全局级可用。 */
export const RAW_PASSTHROUGH_KEYS = {
  request_body: "request_body_raw",
  response_body: "response_body_raw",
} as const satisfies Record<string, "request_body_raw" | "response_body_raw">;

/**
 * 段级二选一的入口判定（票 211 / 217）：直通开关只出现在允许的段上。
 * 头两段永不直通（保护头拦截因此天然成立）；请求体段两层级都提供；
 * 响应体段只在全局级提供（模型级渲染不出响应体，上游详情页隐藏开关并写明生效位置）。
 */
export function rawPassthroughEnabled(
  section: TransformSection,
  level: "upstream" | "global",
): boolean {
  if (section === "request_body") return level === "upstream" || level === "global";
  if (section === "response_body") return level === "global";
  return false;
}

/** 直通文本是否已配置（空白视为未配置，与后端「空则不写键」同口径）。 */
export function rawPassthroughText(
  document: UpstreamTransforms,
  section: TransformSection,
): string {
  if (section === "request_body") return String(document.request_body_raw ?? "").trim();
  if (section === "response_body") return String(document.response_body_raw ?? "").trim();
  return "";
}

/** 预览/保存前按段过滤空白占位行；不改动传入的文档。 */
export function withoutBlankRules(document: UpstreamTransforms): UpstreamTransforms {
  const next = {} as UpstreamTransforms;
  for (const meta of TRANSFORM_SECTIONS) {
    next[meta.section] = (document[meta.section] ?? []).filter((rule) => !isBlankRule(rule));
  }
  next.request_params = (document.request_params ?? []).filter((row) => !isBlankParamRow(row));
  for (const section of ["request_body", "response_body"] as const) {
    const text = rawPassthroughText(document, section);
    if (text) next[RAW_PASSTHROUGH_KEYS[section]] = text;
  }
  return next;
}

/** 参数表达式的一行是否仍是空白占位（不校验、不下发）。 */
export function isBlankParamRow(row: Partial<ParamExpression> | null | undefined): boolean {
  if (!row) return true;
  return !String(row.field ?? "").trim() && !String(row.expression ?? "").trim();
}

/** 新建一行的占位：两个输入都空，保存前被过滤。 */
export function emptyParamRow(): ParamExpression {
  return { field: "", expression: "" };
}

/** 网关把 transformation 的键当字面量：只接受顶层字段名，点号/方括号不会形成嵌套。 */
const PARAM_FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 一行参数表达式的校验；空串表示合法（空白占位行由调用方先跳过）。 */
export function paramValidation(row: ParamExpression): string {
  const field = row.field.trim();
  if (!field) return "缺字段名";
  if (!PARAM_FIELD_RE.test(field)) {
    return "字段名不是顶层字段：点号与方括号不会形成嵌套，请填 temperature、max_tokens、model 这类顶层字段";
  }
  if (!row.expression.trim()) return "缺表达式";
  return "";
}

export interface RuleValidation {
  /** 非条件问题；空串表示这一行没有错误。 */
  message: string;
  /** 与 rule.conditions 一一对应；null 表示该条件合法。 */
  conditionMessages: Array<string | null>;
}

function conditionMessage(
  condition: Partial<RewriteCondition> | null | undefined,
  index: number,
): string | null {
  const prefix = "第 " + String(index + 1) + " 条条件：";
  if (!condition || typeof condition !== "object") return prefix + "缺字段";
  if (!String(condition.field ?? "").trim()) return prefix + "缺字段";
  if (!isConditionMode(condition.mode)) return prefix + "模式无效";
  if (!String(condition.value ?? "").trim()) return prefix + "缺值";
  return null;
}

/** 体 copy 的目标是 target_path（path 不参与编译）；其余体动作的目标是 path。 */
function ruleTarget(rule: TransformRule, kind: "header" | "body"): string {
  if (kind === "header") return rule.name ?? "";
  return rule.op === "copy" ? (rule.target_path ?? "") : (rule.path ?? "");
}

function ruleSource(rule: TransformRule, kind: "header" | "body"): string {
  return kind === "header" ? (rule.source_name ?? "") : (rule.source_path ?? "");
}

/** 纯数字片段：后端把它编译成列表下标（条件字段支持，动作路径不支持）。 */
function hasIndexSegment(path: string): boolean {
  return path.split(".").some((part) => /^\d+$/.test(part));
}

/** 四段全空的规则文档。 */
const EMPTY_TRANSFORMS_DOCUMENT: UpstreamTransforms = {
  request_headers: [],
  request_body: [],
  response_headers: [],
  response_body: [],
  request_params: [],
};

/** 契约行 → 编辑态文档：null 收敛为空串，未配置的段给空数组。 */
export function documentFromRules(raw: GlobalRulesConfig | null | undefined): UpstreamTransforms {
  const document: UpstreamTransforms = { ...EMPTY_TRANSFORMS_DOCUMENT, request_params: [] };
  for (const meta of TRANSFORM_SECTIONS) {
    document[meta.section] = (raw?.[meta.section] ?? []).map((row) => ({
      op: isTransformOp(row.op) ? row.op : "update",
      name: row.name ?? "",
      path: row.path ?? "",
      value: row.value ?? "",
      regex: row.regex ?? "",
      replacement: row.replacement ?? "",
      source_name: row.source_name ?? "",
      target_name: row.target_name ?? "",
      source_path: row.source_path ?? "",
      target_path: row.target_path ?? "",
      conditions: (row.conditions ?? []).map((condition) => ({
        field: condition.field ?? "",
        mode: isConditionMode(condition.mode) ? condition.mode : "full",
        value: condition.value ?? "",
      })),
    }));
  }
  // 票 211：直通文本与结构化行走同一份文档（JSON 视图与可视化都读写它）。
  for (const section of ["request_body", "response_body"] as const) {
    const key = RAW_PASSTHROUGH_KEYS[section];
    const value = String(raw?.[key] ?? "").trim();
    if (value) document[key] = value;
  }
  return document;
}

/** 编辑态文档 → 契约行：丢弃空白占位行，只带上当前动作用到的字段。 */
export function rulesFromDocument(document: UpstreamTransforms): GlobalRulesConfig | null {
  const normalized = withoutBlankRules(document);
  if (
    TRANSFORM_SECTIONS.every((meta) => normalized[meta.section].length === 0) &&
    !hasRawPassthrough(normalized)
  ) {
    return null;
  }
  const payload: GlobalRulesConfig = {};
  for (const meta of TRANSFORM_SECTIONS) {
    payload[meta.section] = normalized[meta.section].map((rule) => {
      const row: TransformRuleConfig = {
        op: rule.op,
        conditions: (rule.conditions ?? []).map(({ field, mode, value }) => ({
          field,
          mode,
          value,
        })),
      };
      if (rule.value) row.value = rule.value;
      if (rule.regex) row.regex = rule.regex;
      if (rule.replacement) row.replacement = rule.replacement;
      if (meta.kind === "header") {
        if (rule.name) row.name = rule.name;
        if (rule.source_name) row.source_name = rule.source_name;
        if (rule.target_name) row.target_name = rule.target_name;
      } else {
        if (rule.path) row.path = rule.path;
        if (rule.source_path) row.source_path = rule.source_path;
        if (rule.target_path) row.target_path = rule.target_path;
      }
      return row;
    });
  }
  for (const section of ["request_body", "response_body"] as const) {
    const text = rawPassthroughText(normalized, section);
    if (text) payload[RAW_PASSTHROUGH_KEYS[section]] = text;
  }
  return payload;
}

/** 逐条校验一行规则（含每个 condition），预览/保存/JSON 三个入口共用。 */
export function ruleValidation(rule: TransformRule, section: TransformSection): RuleValidation {
  const kind = sectionKind(section);
  const conditionMessages = (rule.conditions ?? []).map((condition, index) =>
    conditionMessage(condition, index),
  );
  if (isBlankRule(rule)) return { message: "", conditionMessages };
  if (kind === "header" && isProtectedHeader(rule.name ?? "")) {
    return { message: "保护头禁止改写", conditionMessages };
  }
  if (!ruleTarget(rule, kind).trim()) {
    return { message: kind === "header" ? "缺头名称" : "缺目标路径", conditionMessages };
  }
  // 票 124 实测：AG 1.7 的 CEL 没有按下标写列表元素的函数，含下标的动作路径运行期必然失败。
  if (
    kind === "body" &&
    [rule.path, rule.source_path, rule.target_path].some(
      (path) => typeof path === "string" && hasIndexSegment(path),
    )
  ) {
    return {
      message: "动作路径不支持数组下标：网关只能按内容改写列表元素，下标请写进条件字段",
      conditionMessages,
    };
  }
  if (rule.op === "copy") {
    return ruleSource(rule, kind).trim()
      ? { message: "", conditionMessages }
      : { message: kind === "header" ? "缺源头名" : "缺源路径", conditionMessages };
  }
  if (rule.op === "regex_replace") {
    // replacement 允许为空（删除匹配）；regex 必填。
    return (rule.regex ?? "").trim()
      ? { message: "", conditionMessages }
      : { message: "缺正则", conditionMessages };
  }
  if (rule.op === "delete" || rule.op === "to_upper" || rule.op === "to_lower") {
    return { message: "", conditionMessages };
  }
  return (rule.value ?? "").length > 0
    ? { message: "", conditionMessages }
    : { message: "缺值", conditionMessages };
}

/** 是否含带条件的行（空白占位行不计）。 */
export function hasConditionalRows(document: UpstreamTransforms): boolean {
  return TRANSFORM_SECTIONS.some((meta) =>
    (document[meta.section] ?? []).some((rule) => (rule.conditions ?? []).length > 0),
  );
}

/** 是否含不带条件的非空白行。 */
export function hasUnconditionalRows(document: UpstreamTransforms): boolean {
  return TRANSFORM_SECTIONS.some((meta) =>
    (document[meta.section] ?? []).some(
      (rule) => !isBlankRule(rule) && (rule.conditions ?? []).length === 0,
    ),
  );
}

/** 是否配了直通文本（票 211）：直通文本占着该相位的 body 挂载键，算无条件行。 */
export function hasRawPassthrough(document: UpstreamTransforms): boolean {
  return (
    rawPassthroughText(document, "request_body") !== "" ||
    rawPassthroughText(document, "response_body") !== ""
  );
}

/** 全局改写规则混用条件行与无条件行：AG 1.7 的 llm.policies.transformations 是 untagged enum，只能二选一。
 * 票 211：直通文本占同一相位的 body 挂载键，与条件行同块即混用（沿用这一条判据）。 */
export function globalRulesMixed(document: UpstreamTransforms): boolean {
  return hasConditionalRows(document) && (hasUnconditionalRows(document) || hasRawPassthrough(document));
}

/** 本级有没有请求体改写（结构化行或直通文本）——票 214 互斥提示的判据，与后端
 * transforms_codec.request_body_rewrite_in 同口径。 */
export function hasRequestBodyRewrite(document: UpstreamTransforms): boolean {
  const rows = (document.request_body ?? []).some((rule) => !isBlankRule(rule));
  return rows || rawPassthroughText(document, "request_body") !== "";
}

/**
 * 票 214：注入开启时请求体改写与模型级注入共用模型级唯一的请求体挂载键，
 * 保存会被后端拒（文案同款「请先移除其一」，与 transforms_codec 的互斥判定
 * 同一条规则）。文档模型先给提示，不等保存报错；注入状态由调用方传入
 * （策略页知道自己草稿的挡位），这里不做取数，不新增异步区域。
 */
export function injectionConflictIssues(
  document: UpstreamTransforms,
  injectionOn: boolean,
  location = "当前改写规则",
): TransformIssue[] {
  if (!injectionOn || !hasRequestBodyRewrite(document)) return [];
  return [
    {
      section: "request_body",
      message:
        "请求体改写与提示词注入共用同一个请求体挂载键，只能保留其一：" +
        "请先移除其一（冲突位置：" +
        location +
        "）",
    },
  ];
}

export interface TransformIssue {
  /** 文档级问题没有段；规则级问题带段与原始行号（0-based，含空白行）。 */
  section?: TransformSection;
  index?: number;
  message: string;
}

/** 整份文档校验：忽略空白占位行，返回所有非空白行的问题。 */
export function documentIssues(
  document: UpstreamTransforms,
  options?: { injectionOn?: boolean; injectionLocation?: string },
): TransformIssue[] {
  const issues: TransformIssue[] = [];
  for (const meta of TRANSFORM_SECTIONS) {
    (document[meta.section] ?? []).forEach((rule, index) => {
      if (isBlankRule(rule)) return;
      const validation = ruleValidation(rule, meta.section);
      if (validation.message)
        issues.push({ section: meta.section, index, message: validation.message });
      validation.conditionMessages.forEach((message) => {
        if (message) issues.push({ section: meta.section, index, message });
      });
    });
    // 票 211：同一段的结构化行与直通文本同时非空，保存会被后端拒；前端同规则先行拦下。
    const raw = rawPassthroughText(document, meta.section);
    const structuredRows = (document[meta.section] ?? []).filter((rule) => !isBlankRule(rule));
    if (raw !== "" && structuredRows.length > 0) {
      issues.push({
        section: meta.section,
        message:
          "该段只能二选一：结构化规则行与原始改写直通文本同时非空；清空其一后再保存" +
          "（直通文本是整段表达式，不能与结构化行叠加）",
      });
    }
  }
  // 票 214：注入开启时请求体改写与模型级注入共用同一个请求体挂载键。
  issues.push(
    ...injectionConflictIssues(document, options?.injectionOn === true, options?.injectionLocation),
  );
  const seen = new Set<string>();
  (document.request_params ?? []).forEach((row) => {
    if (isBlankParamRow(row)) return;
    const message = paramValidation(row);
    if (message) issues.push({ message: "参数表达式：" + message });
    const field = row.field.trim();
    if (!field) return;
    if (seen.has(field)) {
      issues.push({
        message: "参数表达式：" + field + " 重复，同一字段只能写一条；分支请写进表达式",
      });
    }
    seen.add(field);
  });
  return issues;
}

const SEGMENT_KEYS = TRANSFORM_SECTIONS.map((meta) => meta.section);
const PARAM_KEY = "request_params";
/** 票 211：两个直通键在 JSON 视图有承载位（顶层独立键，不是段、不是未知字段）。 */
const RAW_KEY_SET = new Set<string>(Object.values(RAW_PASSTHROUGH_KEYS));
const PARAM_ROW_KEYS = new Set(["field", "expression"]);

const HEADER_RULE_KEYS = new Set([
  "op",
  "name",
  "value",
  "source_name",
  "target_name",
  "regex",
  "replacement",
  "conditions",
]);
const BODY_RULE_KEYS = new Set([
  "op",
  "path",
  "value",
  "source_path",
  "target_path",
  "regex",
  "replacement",
  "conditions",
]);
const CONDITION_KEYS = new Set(["field", "mode", "value"]);

const HEADER_TEXT_FIELDS = [
  "name",
  "value",
  "source_name",
  "target_name",
  "regex",
  "replacement",
] as const;
const BODY_TEXT_FIELDS = [
  "path",
  "value",
  "source_path",
  "target_path",
  "regex",
  "replacement",
] as const;

export interface ParseTransformsResult {
  /** 有任何问题时为 null：视图继续保留上一份合法文档，不把半截数据写进共用状态。 */
  document: UpstreamTransforms | null;
  issues: TransformIssue[];
}

interface JsonIssueSink {
  issues: TransformIssue[];
  push: (message: string, section?: TransformSection, index?: number) => void;
}

function parseConditions(
  raw: unknown,
  sink: JsonIssueSink,
  section: TransformSection,
  index: number,
): RewriteCondition[] {
  if (raw === undefined) return [];
  const prefix = TRANSFORM_SECTIONS.find((meta) => meta.section === section)?.title ?? section;
  const at = prefix + "第 " + String(index + 1) + " 条：";
  if (!Array.isArray(raw)) {
    sink.push(at + "conditions 必须是数组", section, index);
    return [];
  }
  const conditions: RewriteCondition[] = [];
  raw.forEach((item, conditionIndex) => {
    const conditionAt = at + "条件 " + String(conditionIndex + 1) + " ";
    if (!isPlainObject(item)) {
      sink.push(conditionAt + "必须是对象", section, index);
      return;
    }
    for (const key of Object.keys(item)) {
      if (!CONDITION_KEYS.has(key)) sink.push(conditionAt + "未知字段 " + key, section, index);
    }
    if (typeof item.field !== "string" || item.field.trim() === "") {
      sink.push(conditionAt + "字段 field 必填", section, index);
      return;
    }
    if (!isConditionMode(item.mode)) {
      sink.push(conditionAt + "模式 mode 无效", section, index);
      return;
    }
    if (typeof item.value !== "string" || item.value.trim() === "") {
      sink.push(conditionAt + "值 value 必填", section, index);
      return;
    }
    conditions.push({ field: item.field, mode: item.mode, value: item.value });
  });
  return conditions;
}

function parseRule(
  raw: unknown,
  section: TransformSection,
  index: number,
  sink: JsonIssueSink,
): TransformRule | null {
  const meta = TRANSFORM_SECTIONS.find((item) => item.section === section);
  const kind = meta?.kind ?? "header";
  const prefix = (meta?.title ?? section) + "第 " + String(index + 1) + " 条：";
  if (!isPlainObject(raw)) {
    sink.push(prefix + "规则必须是对象", section, index);
    return null;
  }
  const allowed = kind === "header" ? HEADER_RULE_KEYS : BODY_RULE_KEYS;
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      sink.push(prefix + "未知字段 " + key, section, index);
    }
  }
  // 与可视化视图一致：JSON 里粘贴的空白占位行（{} 或默认 update 空行）静默丢弃。
  if (isBlankRule(raw as Partial<TransformRule>)) return null;
  const textFields = kind === "header" ? HEADER_TEXT_FIELDS : BODY_TEXT_FIELDS;
  for (const field of textFields) {
    const value = raw[field];
    if (value !== undefined && typeof value !== "string") {
      sink.push(prefix + field + " 必须是字符串", section, index);
    }
  }
  const conditions = parseConditions(raw.conditions, sink, section, index);
  if (!isTransformOp(raw.op)) {
    sink.push(prefix + (raw.op === undefined ? "动作 op 必填" : "动作 op 无效"), section, index);
    return null;
  }
  const rule: TransformRule = { op: raw.op, conditions };
  for (const field of textFields) {
    const value = raw[field];
    if (typeof value === "string" && value !== "") {
      rule[field] = value;
    }
  }
  if (isBlankRule(rule)) return null;
  const validation = ruleValidation(rule, section);
  if (validation.message) {
    sink.push(prefix + validation.message, section, index);
    return null;
  }
  validation.conditionMessages.forEach((message) => {
    if (message) sink.push(prefix + message, section, index);
  });
  return rule;
}

function parseParams(raw: unknown, sink: JsonIssueSink): ParamExpression[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    sink.push("参数表达式必须是数组");
    return [];
  }
  const rows: ParamExpression[] = [];
  const seen = new Set<string>();
  raw.forEach((item, index) => {
    const at = "参数表达式第 " + String(index + 1) + " 行：";
    if (!isPlainObject(item)) {
      sink.push(at + "必须是对象");
      return;
    }
    for (const key of Object.keys(item)) {
      if (!PARAM_ROW_KEYS.has(key)) sink.push(at + "未知字段 " + key);
    }
    if (item.field !== undefined && typeof item.field !== "string") {
      sink.push(at + "field 必须是字符串");
      return;
    }
    if (item.expression !== undefined && typeof item.expression !== "string") {
      sink.push(at + "expression 必须是字符串");
      return;
    }
    const row: ParamExpression = {
      field: typeof item.field === "string" ? item.field : "",
      expression: typeof item.expression === "string" ? item.expression : "",
    };
    if (isBlankParamRow(row)) return;
    const message = paramValidation(row);
    if (message) {
      sink.push(at + message);
      return;
    }
    const field = row.field.trim();
    if (seen.has(field)) {
      sink.push(at + field + " 重复，同一字段只能写一条");
      return;
    }
    seen.add(field);
    rows.push({ field, expression: row.expression });
  });
  return rows;
}

/**
 * 解析 JSON 视图文本：schema（顶层/段/规则/条件键）、必填（op、目标、条件字段与值）、
 * 类型（字符串字段）与保护头都在这里校验；空白占位行静默丢弃，与可视化视图一致。
 */
export function parseTransformsJson(text: string): ParseTransformsResult {
  const issues: TransformIssue[] = [];
  const sink: JsonIssueSink = {
    issues,
    push: (message, section, index) => issues.push({ section, index, message }),
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    return {
      document: null,
      issues: [
        { message: "JSON 解析失败：" + (error instanceof Error ? error.message : String(error)) },
      ],
    };
  }
  if (!isPlainObject(parsed)) {
    return { document: null, issues: [{ message: "JSON 顶层必须是对象" }] };
  }
  for (const key of Object.keys(parsed)) {
    if (key !== PARAM_KEY && !(SEGMENT_KEYS as readonly string[]).includes(key) && !RAW_KEY_SET.has(key)) {
      sink.push("未知字段：" + key);
    }
  }
  const document = {} as UpstreamTransforms;
  for (const meta of TRANSFORM_SECTIONS) {
    const segment = parsed[meta.section];
    if (segment === undefined) {
      document[meta.section] = [];
      continue;
    }
    if (!Array.isArray(segment)) {
      sink.push(meta.title + "必须是数组", meta.section);
      document[meta.section] = [];
      continue;
    }
    const rules: TransformRule[] = [];
    segment.forEach((raw, index) => {
      const rule = parseRule(raw, meta.section, index, sink);
      if (rule) rules.push(rule);
    });
    document[meta.section] = rules;
  }
  document.request_params = parseParams(parsed[PARAM_KEY], sink);
  // 直通键：值必须是字符串；空白视为未配置（与后端「空则不写键」同口径）。
  for (const section of ["request_body", "response_body"] as const) {
    const key = RAW_PASSTHROUGH_KEYS[section];
    const value = parsed[key];
    if (value === undefined) continue;
    if (typeof value !== "string") {
      sink.push(key + " 必须是字符串：整段变换表达式原文（不是结构化行数组）", section);
      continue;
    }
    const text = value.trim();
    if (text) document[key] = text;
  }
  return issues.length > 0 ? { document: null, issues } : { document, issues };
}

function canonicalRule(rule: TransformRule, kind: "header" | "body"): Record<string, unknown> {
  const out: Record<string, unknown> = { op: rule.op };
  if (kind === "header") out.name = rule.name ?? "";
  const conditions = (rule.conditions ?? []).map((condition) => ({
    field: condition.field,
    mode: condition.mode,
    value: condition.value,
  }));
  out.conditions = conditions;
  if (kind === "header") {
    if (rule.value) out.value = rule.value;
    if (rule.source_name) out.source_name = rule.source_name;
    if (rule.target_name) out.target_name = rule.target_name;
  } else {
    if (rule.path) out.path = rule.path;
    if (rule.value) out.value = rule.value;
    if (rule.source_path) out.source_path = rule.source_path;
    if (rule.target_path) out.target_path = rule.target_path;
  }
  if (rule.regex) out.regex = rule.regex;
  if (rule.replacement) out.replacement = rule.replacement;
  return out;
}

/** 文档 → JSON 视图文本：丢掉空白占位行，按 wire 形状与稳定 key 顺序输出。 */
export function formatTransformsJson(document: UpstreamTransforms): string {
  const normalized = withoutBlankRules(document);
  const payload: Record<string, unknown> = {};
  for (const meta of TRANSFORM_SECTIONS) {
    payload[meta.section] = normalized[meta.section].map((rule) => canonicalRule(rule, meta.kind));
  }
  const params = (normalized.request_params ?? []).map((row) => ({
    field: row.field.trim(),
    expression: row.expression,
  }));
  // 与后端 transforms_to_json 同口径：没有参数表达式时不写这个键，旧文档字节不变。
  if (params.length > 0) payload[PARAM_KEY] = params;
  // 直通键同口径：空则不写键；非空时输出整段表达式原文。
  for (const section of ["request_body", "response_body"] as const) {
    const text = rawPassthroughText(normalized, section);
    if (text) payload[RAW_PASSTHROUGH_KEYS[section]] = text;
  }
  return JSON.stringify(payload, null, 2);
}
