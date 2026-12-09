import { fmtPctPoint } from "@/lib/format";
import { TONE_TEXT } from "@/lib/semantic-tone";

/**
 * 对比行的展示层（W13 票 99）：文案、语义色与方向。
 *
 * 卡片（components/stat-card.tsx）与看板（components/dashboard/comparison.ts）共用这一层：
 * 卡片是通用件，不能反向引用看板模块（规范 18.4 依赖方向 / G-10）；指标极性、变化率数学
 * 与时段文案仍留在看板（那是口径），这里只放「怎么说、用什么色、箭头朝哪」。
 */

export type ComparisonTone = "success" | "warning" | "neutral";

/**
 * 一张卡的对比行：能算就显示变化率，算不出就明说「无上期数据对比」。
 * approximate = 变化在 ±1% 以内（噪声带），卡片在行首加约等号、不给方向箭头，
 * 颜色也按中性处理，不把噪声说成涨或跌（维护者 2026-12-09 裁定）。
 */
export type MetricComparison =
  | { kind: "change"; deltaPct: number; tone: ComparisonTone; approximate: boolean }
  | { kind: "unavailable" };

const COMPARISON_TONE_CLASS: Record<ComparisonTone, string> = {
  success: TONE_TEXT.success,
  warning: TONE_TEXT.warning,
  // 量类指标只说明规模变化，不借成功/警示色给用户暗示。
  neutral: "text-faint",
};

/** 对比行文案：「较上期 +3.2%」/「较上期 -3.2%」/「无上期数据对比」。 */
export function comparisonText(comparison: MetricComparison): string {
  if (comparison.kind === "unavailable") return "无上期数据对比";
  const sign = comparison.deltaPct > 0 ? "+" : comparison.deltaPct < 0 ? "-" : "";
  return "较上期 " + sign + fmtPctPoint(Math.abs(comparison.deltaPct));
}

/** 对比行语义色类名（唯一取色处，页面不自己拼 text-success-text 等）。 */
export function comparisonToneClass(tone: ComparisonTone): string {
  return COMPARISON_TONE_CLASS[tone];
}

/**
 * 对比行的方向：决定箭头图标与读屏文案。
 * ±1% 噪声带内不给方向（行首是约等号），避免把舍入级波动说成涨跌。
 */
export function comparisonDirection(comparison: MetricComparison): "up" | "down" | null {
  if (comparison.kind === "unavailable" || comparison.approximate) return null;
  return comparison.deltaPct > 0 ? "up" : "down";
}
