import {
  dayStartMs,
  TIME_WINDOW_RANGES,
  timeWindowEquals,
  type TimeWindow,
  type TimeWindowRange,
} from "@/components/time-range-picker";
import { SELECT_ALL_VALUE } from "@/lib/select-sentinels";

import {
  isLogResultKind,
  RESULT_KIND_LABELS,
  RESULT_KINDS,
  type LogResultKind,
} from "./result-kind";

/** 表头可排序的字段：后端 /api/v1/logs sort 白名单的子集（费用列需 billing:spend）。 */
export type LogSortField = "started_at" | "duration_ms" | "total_tokens" | "charge_micro";
export type LogSortOrder = "asc" | "desc";

export interface LogSort {
  field: LogSortField;
  order: LogSortOrder;
}

/** 默认排序：时间倒序；表头排序「取消」回到这里。 */
export const DEFAULT_LOG_SORT: LogSort = { field: "started_at", order: "desc" };

/**
 * 状态下拉：响应状态五态（全部错误 / 全部成功走 has_error，2XX·4XX·5XX 走 status:）
 * 加三类结果分类（result: token，见 result-kind.ts）。
 */
export type LogStatusFilter =
  | typeof SELECT_ALL_VALUE
  | "error"
  | "ok"
  | "2xx"
  | "4xx"
  | "5xx"
  | LogResultKind;

export interface LogStatusOption {
  value: LogStatusFilter;
  label: string;
}

/** 首项「全部状态」：不筛响应状态，也不筛结果分类。 */
export const STATUS_ALL_OPTION: LogStatusOption = { value: SELECT_ALL_VALUE, label: "全部状态" };

/** 响应状态组：全部错误含三类结果分类（含最终成功但过程失败的行），由后端 has_error 兜底。 */
export const HTTP_STATUS_OPTIONS: LogStatusOption[] = [
  { value: "error", label: "全部错误" },
  { value: "ok", label: "全部成功" },
  { value: "2xx", label: "2XX 成功" },
  { value: "4xx", label: "4XX 客户端错误" },
  { value: "5xx", label: "5XX 服务端错误" },
];

/** 结果分类组：ADR-053 的三类互斥根因，走 result: token。 */
export const RESULT_STATUS_OPTIONS: LogStatusOption[] = RESULT_KINDS.map((kind) => ({
  value: kind,
  label: RESULT_KIND_LABELS[kind],
}));

/** 下拉分组（规范 7.9：分组下拉由 Select 原语一次实现，页面不手写）。 */
export const STATUS_GROUPS: Array<{ label: string; options: LogStatusOption[] }> = [
  { label: "响应状态", options: HTTP_STATUS_OPTIONS },
  { label: "结果分类", options: RESULT_STATUS_OPTIONS },
];

/** 拍平后的全部选项：首项「全部状态」，其后按组顺序。 */
export const STATUS_OPTIONS: LogStatusOption[] = [
  STATUS_ALL_OPTION,
  ...HTTP_STATUS_OPTIONS,
  ...RESULT_STATUS_OPTIONS,
];

/** 筛选标签等处用的选项文案；未知值原样返回。 */
export function statusOptionLabel(value: string): string {
  return STATUS_OPTIONS.find((option) => option.value === value)?.label ?? value;
}

/** 页面草稿：改动不立即请求，点「查询」后才写入 applied。 */
export interface LogFilterDraft {
  window: TimeWindow;
  /** 公开模型名（model: token）；空串 = 不限。 */
  model: string;
  /** 上游渠道 id（upstream: token 匹配事件里的 provider=上游 id）；空串 = 不限。 */
  upstream: string;
  /** 用户 id（user: token 匹配 id 或名称）；空串 = 不限。 */
  user: string;
  status: LogStatusFilter;
  /** 关键词 / 查询语法原文。 */
  keyword: string;
}

const DAY_MS = 24 * 3_600_000;

/**
 * 时间窗 → from_ms/to_ms。预设枚举沿用旧口径（相对窗口以 now 收尾、
 * 「今天」尾部留 1 小时余量防刚产生的日志漏行）；自定义窗直接用显式毫秒。
 */
export function logWindowBounds(
  window: TimeWindow,
  now = Date.now(),
): { start?: number; end?: number } {
  if (window.kind === "custom") return { start: window.fromMs, end: window.toMs };
  if (window.value === "24h") return { start: now - DAY_MS, end: now };
  if (window.value === "7d") return { start: now - 7 * DAY_MS, end: now };
  if (window.value === "30d") return { start: now - 30 * DAY_MS, end: now };
  if (window.value === "today") return { start: dayStartMs(now), end: now + 3_600_000 };
  return {};
}

export function createDefaultLogFilters(): LogFilterDraft {
  return {
    // W9：日志默认窗口改为「今天」（本地 00:00 → 现在），不再默认近 24 小时。
    window: { kind: "range", value: "today" },
    model: "",
    upstream: "",
    user: "",
    status: SELECT_ALL_VALUE,
    keyword: "",
  };
}

/** 与后端一致的语法校验：非法 token 后端返回 422，这里先给出提示，避免白跑一次请求。 */
export function validateLogQuery(query: string): string | null {
  const tokens = query.trim().split(/\s+/).filter(Boolean);
  for (const token of tokens) {
    if (token.startsWith("model:")) {
      if (token.length <= 6) return "model: 后需要模型关键词，例如 model:glm";
      continue;
    }
    if (token.startsWith("upstream:")) {
      if (token.length <= 9) return "upstream: 后需要上游关键词，例如 upstream:zai";
      continue;
    }
    if (token.startsWith("user:")) {
      if (token.length <= 5) return "user: 后需要用户 ID 或名称，例如 user:alice";
      continue;
    }
    if (token.startsWith("key:")) {
      if (token.length <= 4) return "key: 后需要密钥后缀或前缀，例如 key:WXYZ";
      continue;
    }
    if (token.startsWith("status:")) {
      const value = token.slice(7);
      if (!/^([1-5]\d\d|[1-5]xx)$/.test(value)) {
        return "status: 只支持 3 位状态码（如 200）或 1xx 至 5xx";
      }
      continue;
    }
    if (token.startsWith("latency>") || token.startsWith("latency<")) {
      const value = token.slice(8);
      if (!/^\d+$/.test(value)) {
        return "latency> / latency< 后需要毫秒整数，例如 latency>500";
      }
      continue;
    }
    if (token.startsWith("ttft>")) {
      const value = token.slice(5);
      if (!/^\d+$/.test(value)) return "ttft> 后需要毫秒整数，例如 ttft>300";
      continue;
    }
    if (token.startsWith("cache>")) {
      const value = token.slice(6);
      const ratio = Number(value);
      if (!/^\d+(\.\d+)?$/.test(value) || ratio > 100) {
        return "cache> 后需要 0 至 100 的百分比，例如 cache>30";
      }
      continue;
    }
    if (token.startsWith("result:")) {
      const value = token.slice(7);
      if (!isLogResultKind(value)) {
        return "result: 只接受 timeout、client_abort 或 upstream_error";
      }
      continue;
    }
    if (token.startsWith("stream:")) {
      const value = token.slice(7).toLowerCase();
      if (value !== "true" && value !== "false")
        return "stream: 只接受 true / false，例如 stream:true";
    }
  }
  return null;
}

/** 把筛选控件拼成后端参数；空格分隔的 token 之间是 AND。 */
export function buildLogQuery(draft: LogFilterDraft): {
  query: string;
  hasError: boolean | undefined;
  error: string | null;
} {
  const model = draft.model.trim();
  const upstream = draft.upstream.trim();
  const user = draft.user.trim();
  if (/\s/.test(model))
    return { query: "", hasError: undefined, error: "模型过滤值不能包含空格，请换一个公开模型" };
  if (/\s/.test(upstream))
    return { query: "", hasError: undefined, error: "上游过滤值不能包含空格" };
  if (/\s/.test(user)) return { query: "", hasError: undefined, error: "用户过滤值不能包含空格" };

  const parts: string[] = [];
  if (model) parts.push("model:" + model);
  if (upstream) parts.push("upstream:" + upstream);
  if (user) parts.push("user:" + user);
  if (draft.status === "2xx" || draft.status === "4xx" || draft.status === "5xx") {
    parts.push("status:" + draft.status);
  }
  if (isLogResultKind(draft.status)) parts.push("result:" + draft.status);
  if (draft.keyword.trim()) parts.push(draft.keyword.trim());

  const query = parts.join(" ");
  const error = validateLogQuery(query);
  if (error) return { query: "", hasError: undefined, error };
  const hasError = draft.status === "error" ? true : draft.status === "ok" ? false : undefined;
  return { query, hasError, error: null };
}

/** 已应用的日志筛选：查询语法 + 本次解析出的绝对时间边界（相对窗在解析时按 now 固化）。 */
export interface AppliedLogFilters {
  draft: LogFilterDraft;
  query: string;
  hasError: boolean | undefined;
  from_ms?: number;
  to_ms?: number;
}

/**
 * 筛选草稿 → 实际请求参数。相对窗（今天/近 24 小时/7 天/30 天）按传入的 now 解析边界；
 * 自定义绝对窗忽略 now，原样使用显式 fromMs/toMs（F30）。
 */
export function makeApplied(draft: LogFilterDraft, now = Date.now()): AppliedLogFilters {
  const built = buildLogQuery(draft);
  const bounds = logWindowBounds(draft.window, now);
  return {
    draft: { ...draft },
    query: built.query,
    hasError: built.hasError,
    from_ms: bounds.start,
    to_ms: bounds.end,
  };
}

export interface LogRefreshPlan {
  /** 按本次刷新时刻重算后的请求参数。 */
  applied: AppliedLogFilters;
  /** 时间边界是否变化（变化会进入新的 queryKey；未变化如自定义窗或同一毫秒则按同一参数 refetch）。 */
  changed: boolean;
  /** 本次刷新使用的时刻。 */
  now: number;
}

/**
 * 刷新/手动拉取成功后的时间窗计划（F30）：相对滚动窗重算 now 边界，
 * 新日志不再被进页时固化的旧 to_ms 挡住；自定义绝对区间保持不变。
 */
export function planLogRefresh(
  draft: LogFilterDraft,
  previous: AppliedLogFilters,
  now = Date.now(),
): LogRefreshPlan {
  const applied = makeApplied(draft, now);
  return {
    applied,
    changed: applied.from_ms !== previous.from_ms || applied.to_ms !== previous.to_ms,
    now,
  };
}

/** 常用筛选（票 53）：当前只做「失败请求」——等价于「全部错误」（has_error=true）。 */
export type LogQuickFilter = "failed";

/**
 * 一键筛选：返回新的草稿。失败请求用后端 has_error 过滤（错误文本非空）；
 * 与状态下拉「全部错误」同一口径，避免两条筛选路径给出不同结果。
 */
export function applyLogQuickFilter(draft: LogFilterDraft, filter: LogQuickFilter): LogFilterDraft {
  if (filter === "failed") return { ...draft, status: "error" };
  return draft;
}

export function filterDraftEqual(a: LogFilterDraft, b: LogFilterDraft): boolean {
  return (
    timeWindowEquals(a.window, b.window) &&
    a.model === b.model &&
    a.upstream === b.upstream &&
    a.user === b.user &&
    a.status === b.status &&
    a.keyword === b.keyword
  );
}

/** 草稿里是否有起作用的筛选（不含时间窗）：用于区分「无数据 / 无匹配」空态。 */
export function hasActiveLogFilters(draft: LogFilterDraft): boolean {
  return (
    draft.model !== "" ||
    draft.upstream !== "" ||
    draft.user !== "" ||
    draft.status !== SELECT_ALL_VALUE ||
    draft.keyword.trim() !== ""
  );
}

// ---------- URL 筛选状态（W13 票 102：筛选、排序、页码写进 URL） ----------

/**
 * 日志页的 URL 筛选状态：键就是 URL 参数名，等于默认值时 URL 省略（lib/list-url-state）。
 * 自定义时间窗用 window=custom + from/to 毫秒记录。
 */
export type LogFilterValues = Record<
  "window" | "from" | "to" | "model" | "upstream" | "user" | "status" | "keyword",
  string
>;

export const LOG_FILTER_DEFAULTS: LogFilterValues = {
  window: "today",
  from: "",
  to: "",
  model: "",
  upstream: "",
  user: "",
  status: SELECT_ALL_VALUE,
  keyword: "",
};

/** 时间窗筛选的合法取值：四个预设加自定义。 */
export const LOG_FILTER_WINDOW_VALUES: readonly string[] = [
  ...TIME_WINDOW_RANGES.map((range) => range.value),
  "custom",
];

/** 状态下拉的合法取值（含首项「全部状态」）。 */
export const LOG_FILTER_STATUS_VALUES: readonly string[] = [
  SELECT_ALL_VALUE,
  ...HTTP_STATUS_OPTIONS.map((option) => option.value),
  ...RESULT_KINDS,
];

export const LOG_FILTER_MODEL_SORT_COLUMNS: readonly string[] = [
  "started_at",
  "duration_ms",
  "total_tokens",
  "charge_micro",
];

function isTimeWindowRange(value: string): value is TimeWindowRange {
  return TIME_WINDOW_RANGES.some((range) => range.value === value);
}

/** URL 筛选状态 → 时间窗；自定义窗的 from/to 缺失或非法时回落「今天」。 */
export function filterValuesToWindow(filters: LogFilterValues): TimeWindow {
  if (filters.window === "custom") {
    const fromMs = Number(filters.from);
    const toMs = Number(filters.to);
    if (Number.isFinite(fromMs) && Number.isFinite(toMs) && fromMs > 0 && toMs > fromMs) {
      return { kind: "custom", fromMs, toMs };
    }
  }
  if (isTimeWindowRange(filters.window)) return { kind: "range", value: filters.window };
  return { kind: "range", value: "today" };
}

/** URL 筛选状态 → 页面草稿（筛选项都是合法值；非法值已在 parseListUrlState 回落）。 */
export function filterValuesToDraft(filters: LogFilterValues): LogFilterDraft {
  const status = STATUS_OPTIONS.some((option) => option.value === filters.status)
    ? (filters.status as LogStatusFilter)
    : SELECT_ALL_VALUE;
  return {
    window: filterValuesToWindow(filters),
    model: filters.model,
    upstream: filters.upstream,
    user: filters.user,
    status,
    keyword: filters.keyword,
  };
}

/** 页面草稿 → URL 筛选状态（自定义时间窗写毫秒字符串，预设窗清空 from/to）。 */
export function draftToFilterValues(draft: LogFilterDraft): LogFilterValues {
  const common = {
    model: draft.model,
    upstream: draft.upstream,
    user: draft.user,
    status: draft.status,
    keyword: draft.keyword,
  };
  if (draft.window.kind === "custom") {
    return {
      ...common,
      window: "custom",
      from: String(draft.window.fromMs),
      to: String(draft.window.toMs),
    };
  }
  return { ...common, window: draft.window.value, from: "", to: "" };
}
