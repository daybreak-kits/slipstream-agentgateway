import type { OverviewPeriodOut } from "@/generated/contract";
import { cacheHitFraction } from "@/components/logs/format";
import { TONE_TEXT } from "@/lib/semantic-tone";
import { formatDateTimeParts } from "@/lib/time";

import { fmtPctPoint } from "@/lib/format";

/**
 * 看板八卡环比（W13 票 99）。
 *
 * 数据源只有一个：`GET /api/v1/reports/overview` 的 `previous`（票 98 已上线）。
 * 对比时段是同一时间窗的「上一个等长时段」，由后端算好回显 previous_from_ms/to_ms；
 * 前端不扩 timeseries 接口、不改后端，也不自己减时间戳。
 *
 * 这里集中三件事，页面与卡片不再各写一份：
 * 1. 指标语义（涨了好还是坏）；
 * 2. 变化率数学（上期为 0 不硬算）；
 * 3. 文案与语义色（费用涨是警示、缓存命中率涨是成功）。
 */

/** 看板八张指标卡的稳定标识；顺序与 metric-cards 的卡片顺序无关。 */
export type DashboardMetricKey =
  | "requests"
  | "tokens"
  | "cacheHitRate"
  | "charge"
  | "marginRate"
  | "p50"
  | "rpm"
  | "tpm";

/** 指标涨了是好事还是坏事。量类指标只描述规模，不做价值判断。 */
export type MetricPolarity = "higher-is-better" | "lower-is-better" | "neutral";

/** 指标的涨跌语义（唯一登记处）：费用与延迟涨是警示，缓存命中率与毛利率涨是成功。 */
export const COMPARISON_POLARITY: Record<DashboardMetricKey, MetricPolarity> = {
  requests: "neutral",
  tokens: "neutral",
  cacheHitRate: "higher-is-better",
  charge: "lower-is-better",
  marginRate: "higher-is-better",
  p50: "lower-is-better",
  rpm: "neutral",
  tpm: "neutral",
};

export type ComparisonTone = "success" | "warning" | "neutral";

/** 一张卡的对比行：能算就显示变化率，算不出就明说「上期无数据」。 */
export type MetricComparison =
  | { kind: "change"; deltaPct: number; tone: ComparisonTone }
  | { kind: "unavailable" };

/** 一张卡在当前时段与上一时段的八个口径（比例用 0–1 小数，金额用 micro）。 */
export interface ComparisonFigures {
  requests: number | null;
  tokens: number | null;
  cacheHitRate: number | null;
  charge: number | null;
  marginRate: number | null;
  p50: number | null;
  rpm: number | null;
  tpm: number | null;
}

const METRIC_ORDER: readonly DashboardMetricKey[] = [
  "requests",
  "tokens",
  "cacheHitRate",
  "charge",
  "marginRate",
  "p50",
  "rpm",
  "tpm",
];

const COMPARISON_TONE_CLASS: Record<ComparisonTone, string> = {
  success: TONE_TEXT.success,
  warning: TONE_TEXT.warning,
  // 量类指标只说明规模变化，不借成功/警示色给用户暗示。
  neutral: "text-faint",
};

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
 * - 上期该指标为 0 或缺失 → unavailable（显示「上期无数据」，不硬算百分比）。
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
  return { kind: "change", deltaPct, tone: comparisonTone(polarity, deltaPct) };
}

/**
 * 上一时段口径换算：字段全部取 overview 的 previous，与当前卡的口径一一对应。
 * 词元=入+出；缓存命中率=缓÷入；毛利率=(花费−成本)÷花费；速率=量÷活跃分钟；P50 走配对样本。
 */
export function previousFigures(previous: OverviewPeriodOut): ComparisonFigures {
  const inputTokens = finiteOrNull(previous.input_tokens) ?? 0;
  const outputTokens = finiteOrNull(previous.output_tokens) ?? 0;
  const tokens = inputTokens + outputTokens;
  const activeMinutes = finiteOrNull(previous.active_minutes) ?? 0;
  const requests = finiteOrNull(previous.requests);
  const charge = finiteOrNull(previous.charge_micro);
  const cost = finiteOrNull(previous.cost_micro);
  return {
    requests,
    tokens,
    cacheHitRate: cacheHitFraction(
      inputTokens,
      finiteOrNull(previous.cache_read_tokens) ?? 0,
      finiteOrNull(previous.cache_write_tokens) ?? 0,
    ),
    charge,
    marginRate: charge !== null && charge > 0 && cost !== null ? (charge - cost) / charge : null,
    p50: finiteOrNull(previous.latency?.total?.p50_ms),
    rpm: requests !== null && activeMinutes > 0 ? requests / activeMinutes : null,
    tpm: activeMinutes > 0 ? tokens / activeMinutes : null,
  };
}

/** 八卡一次算全：没有上期数据就返回空表（整行都不显示）。 */
export function buildComparisons({
  current,
  previous,
}: {
  current: ComparisonFigures;
  previous: OverviewPeriodOut | null | undefined;
}): Partial<Record<DashboardMetricKey, MetricComparison>> {
  const result: Partial<Record<DashboardMetricKey, MetricComparison>> = {};
  if (!previous) return result;
  const before = previousFigures(previous);
  for (const key of METRIC_ORDER) {
    const comparison = makeComparison(current[key], before[key], COMPARISON_POLARITY[key]);
    if (comparison) result[key] = comparison;
  }
  return result;
}

/** 对比行文案：「较上期 +3.2%」/「较上期 -3.2%」/「上期无数据」。 */
export function comparisonText(comparison: MetricComparison): string {
  if (comparison.kind === "unavailable") return "上期无数据";
  const sign = comparison.deltaPct > 0 ? "+" : comparison.deltaPct < 0 ? "-" : "";
  return "较上期 " + sign + fmtPctPoint(Math.abs(comparison.deltaPct));
}

/** 对比行语义色类名（唯一取色处，页面不自己拼 text-success-text 等）。 */
export function comparisonToneClass(tone: ComparisonTone): string {
  return COMPARISON_TONE_CLASS[tone];
}

/** 对比行的方向：决定箭头图标与读屏文案。 */
export function comparisonDirection(comparison: MetricComparison): "up" | "down" | "flat" | null {
  if (comparison.kind === "unavailable") return null;
  if (comparison.deltaPct > 0) return "up";
  if (comparison.deltaPct < 0) return "down";
  return "flat";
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
