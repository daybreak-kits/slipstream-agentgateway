import type { OverviewPeriodOut } from "@/generated/contract";
import type { ComparisonTone, MetricComparison } from "@/lib/comparison";
import { formatDateTimeParts } from "@/lib/time";

/**
 * 看板八卡环比（W13 票 99）。
 *
 * 数据源只有一个：`GET /api/v1/reports/overview` 的 `previous`（票 98 已上线）。
 * 对比时段是同一时间窗的「上一个等长时段」，由后端算好回显 previous_from_ms/to_ms；
 * 前端不扩 timeseries 接口、不改后端，也不自己减时间戳。
 *
 * 这里集中三件事，页面与卡片不再各写一份：
 * 1. 指标语义（涨了好还是坏）；
 * 2. 变化率数学（上期为 0 不硬算；±1% 以内算噪声，不给方向）；
 * 3. 极性（费用与成本涨是警示、输出速度涨是成功，量类中性）。展示层的文案、语义色
 *    与方向在 `web/src/lib/comparison.ts`——卡片与看板共用，卡片因此不再反向引用本模块。
 *
 * 比较行一律对比卡面的大数字（W13 票 117，维护者 2026-12-09 批注）：缓存卡比缓存词元数、
 * 成本卡比成本金额，不再比较命中率与毛利率；没有上期数据时比较行仍然渲染，写
 * 「无上期数据对比」，不隐藏。
 */

/** 看板八张指标卡的稳定标识；顺序与 metric-cards 的卡片顺序无关。 */
export type DashboardMetricKey =
  | "requests"
  | "tokens"
  | "cacheTokens"
  | "charge"
  | "cost"
  | "outputSpeed"
  | "rpm"
  | "tpm";

/** 指标涨了是好事还是坏事。量类指标只描述规模，不做价值判断。 */
export type MetricPolarity = "higher-is-better" | "lower-is-better" | "neutral";

/**
 * 指标的涨跌语义（唯一登记处）：费用与成本涨是警示、跌是成功；
 * 平均输出速度涨是成功、跌是警示；请求量、词元、缓存词元、RPM、TPM 是量类，中性。
 */
export const COMPARISON_POLARITY: Record<DashboardMetricKey, MetricPolarity> = {
  requests: "neutral",
  tokens: "neutral",
  cacheTokens: "neutral",
  charge: "lower-is-better",
  cost: "lower-is-better",
  outputSpeed: "higher-is-better",
  rpm: "neutral",
  tpm: "neutral",
};

/** 一张卡在当前时段与上一时段的八个口径（金额用 micro，词元为个数）。 */
export interface ComparisonFigures {
  requests: number | null;
  tokens: number | null;
  cacheTokens: number | null;
  charge: number | null;
  cost: number | null;
  outputSpeed: number | null;
  rpm: number | null;
  tpm: number | null;
}

const METRIC_ORDER: readonly DashboardMetricKey[] = [
  "requests",
  "tokens",
  "cacheTokens",
  "charge",
  "cost",
  "outputSpeed",
  "rpm",
  "tpm",
];

/**
 * 噪声带（百分点）：变化在 ±1% 以内视为舍入级波动。
 * 这一带里行首用约等号、不给方向箭头，颜色按中性（维护者 2026-12-09 裁定）。
 */
export const APPROXIMATE_BAND_PCT = 1;

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** 相对变化率：保留一位小数后判断符号，四舍五入到 0 就是「没变化」。 */
function changeRate(current: number, previous: number): number {
  const raw = ((current - previous) / previous) * 100;
  const rounded = Math.round(raw * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

/** 涨跌语义 → 颜色：中性恒中性，其余按指标极性定。 */
export function comparisonTone(polarity: MetricPolarity, deltaPct: number): ComparisonTone {
  if (polarity === "neutral" || deltaPct === 0) return "neutral";
  if (polarity === "higher-is-better") return deltaPct > 0 ? "success" : "warning";
  return deltaPct > 0 ? "warning" : "success";
}

/**
 * 算一张卡的对比。
 * - 当期该指标不可得（卡被隐藏或没有样本）→ undefined，整行不渲染；
 * - 上期该指标为 0 或缺失 → unavailable（显示「无上期数据对比」，不硬算百分比）；
 * - 变化在 ±1% 以内 → 仍给百分比，但标 approximate 且颜色按中性。
 */
export function makeComparison(
  current: number | null | undefined,
  previous: number | null | undefined,
  polarity: MetricPolarity,
): MetricComparison | undefined {
  const now = finiteOrNull(current);
  if (now === null) return undefined;
  const before = finiteOrNull(previous);
  if (before === null || before <= 0) return { kind: "unavailable" };
  const deltaPct = changeRate(now, before);
  const approximate = Math.abs(deltaPct) <= APPROXIMATE_BAND_PCT;
  return {
    kind: "change",
    deltaPct,
    tone: approximate ? "neutral" : comparisonTone(polarity, deltaPct),
    approximate,
  };
}

/**
 * 上一时段口径换算：字段全部取 overview 的 previous，与当前卡面的大数字一一对应。
 * 词元=入+出；缓存词元=缓读+缓写；成本=cost_micro；速率=量÷活跃分钟；
 * 平均输出速度走 latency.output_speed.tps（后端 token 加权的流式口径）。
 */
export function previousFigures(previous: OverviewPeriodOut): ComparisonFigures {
  const inputTokens = finiteOrNull(previous.input_tokens) ?? 0;
  const outputTokens = finiteOrNull(previous.output_tokens) ?? 0;
  const tokens = inputTokens + outputTokens;
  const activeMinutes = finiteOrNull(previous.active_minutes) ?? 0;
  const requests = finiteOrNull(previous.requests);
  return {
    requests,
    tokens,
    cacheTokens:
      (finiteOrNull(previous.cache_read_tokens) ?? 0) +
      (finiteOrNull(previous.cache_write_tokens) ?? 0),
    charge: finiteOrNull(previous.charge_micro),
    cost: finiteOrNull(previous.cost_micro),
    outputSpeed: finiteOrNull(previous.latency?.output_speed?.tps),
    rpm: requests !== null && activeMinutes > 0 ? requests / activeMinutes : null,
    tpm: activeMinutes > 0 ? tokens / activeMinutes : null,
  };
}

/**
 * 八卡一次算全。区分「还没取到」与「取到了但没有上期」：
 * - previous === undefined（overview 还没回来，或调用方根本没传）→ 空表，行不渲染；
 * - previous === null（接口明说这个窗口没有上期）→ 每张有本期值的卡都给 unavailable，
 *   比较行照常渲染「无上期数据对比」（W13 票 117）。
 */
export function buildComparisons({
  current,
  previous,
}: {
  current: ComparisonFigures;
  previous: OverviewPeriodOut | null | undefined;
}): Partial<Record<DashboardMetricKey, MetricComparison>> {
  const result: Partial<Record<DashboardMetricKey, MetricComparison>> = {};
  if (previous === undefined) return result;
  const before = previous ? previousFigures(previous) : null;
  for (const key of METRIC_ORDER) {
    const comparison = makeComparison(
      current[key],
      before ? before[key] : null,
      COMPARISON_POLARITY[key],
    );
    if (comparison) result[key] = comparison;
  }
  return result;
}

/**
 * 说明里写清对比时段：`11-29 17:45 至 12-06 17:45`。
 * 没有上期时段（全时段查询）回空串，调用方就不追加。
 */
export function comparisonPeriodText(
  fromMs: number | null | undefined,
  toMs: number | null | undefined,
): string {
  const from = formatDateTimeParts(fromMs, "local");
  const to = formatDateTimeParts(toMs, "local");
  if (!from || !to) return "";
  const compact = (parts: { date: string; time: string }) =>
    parts.date.slice(5) + " " + parts.time.slice(0, 5);
  return compact(from) + " 至 " + compact(to);
}

/** 追加到卡片说明末尾的对比时段后缀；没有区间时返回空串。 */
export function comparisonPeriodSuffix(
  fromMs: number | null | undefined,
  toMs: number | null | undefined,
): string {
  const period = comparisonPeriodText(fromMs, toMs);
  return period ? " · 对比 " + period : "";
}
