import type { OverviewPeriodOut } from "@/generated/contract";
import { cacheHitFraction } from "@/components/logs/format";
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
 * 2. 变化率数学（上期为 0 不硬算）；
 * 3. 极性（费用涨是警示、缓存命中率涨是成功）。展示层的文案、语义色与方向在
 *    `web/src/lib/comparison.ts`——卡片与看板共用，卡片因此不再反向引用本模块。
 */

/** 看板八张指标卡的稳定标识；顺序与 metric-cards 的卡片顺序无关。 */
export type DashboardMetricKey =
  | "requests"
  | "tokens"
  | "cacheHitRate"
  | "charge"
  | "marginRate"
  | "outputSpeed"
  | "rpm"
  | "tpm";

/** 指标涨了是好事还是坏事。量类指标只描述规模，不做价值判断。 */
export type MetricPolarity = "higher-is-better" | "lower-is-better" | "neutral";

/** 指标的涨跌语义（唯一登记处）：费用涨是警示；缓存命中率、毛利率与输出速度涨是成功。 */
export const COMPARISON_POLARITY: Record<DashboardMetricKey, MetricPolarity> = {
  requests: "neutral",
  tokens: "neutral",
  cacheHitRate: "higher-is-better",
  charge: "lower-is-better",
  marginRate: "higher-is-better",
  outputSpeed: "higher-is-better",
  rpm: "neutral",
  tpm: "neutral",
};

/** 一张卡在当前时段与上一时段的八个口径（比例用 0–1 小数，金额用 micro）。 */
export interface ComparisonFigures {
  requests: number | null;
  tokens: number | null;
  cacheHitRate: number | null;
  charge: number | null;
  marginRate: number | null;
  outputSpeed: number | null;
  rpm: number | null;
  tpm: number | null;
}

const METRIC_ORDER: readonly DashboardMetricKey[] = [
  "requests",
  "tokens",
  "cacheHitRate",
  "charge",
  "marginRate",
  "outputSpeed",
  "rpm",
  "tpm",
];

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
 * 词元=入+出；缓存命中率=缓÷入；毛利率=(花费−成本)÷花费；速率=量÷活跃分钟；
 * 平均输出速度走 latency.output_speed.tps（后端 token 加权的流式口径）。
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
    outputSpeed: finiteOrNull(previous.latency?.output_speed?.tps),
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
