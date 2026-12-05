/**
 * 耗时语义色（DESIGN-AUDIT §11 分位锚定 + §5 语义色条 pattern）。
 *
 * 口径随窗口动态：p75/p95 来自 /api/v1/reports/latency 的 all 块（窗口内全部
 * 事件、不过滤 ttft>0 配对，W4-F），随日志页时间窗刷新——这里不锁死任何绝对
 * 毫秒阈值。三档语义色：≤P75 绿（大部分用户的体感区间）、P75 至 P95 黄（偏慢
 * 但仍有不少同窗请求更慢）、>P95 红（最慢的尾巴）。
 *
 * 值缺失 / 0（非流式无首字、失败请求无耗时）/ 分位 null（窗口样本不足 5 条）
 * 一律回中性灰，不参与快慢评价。
 */

export type LatencyTone = "success" | "warning" | "danger" | "neutral";

/** 按当前窗口的分位锚定单个耗时值的语义色。 */
export function latencyTone(
  valueMs: number | null | undefined,
  p75: number | null | undefined,
  p95: number | null | undefined,
): LatencyTone {
  if (
    valueMs === null ||
    valueMs === undefined ||
    !Number.isFinite(valueMs) ||
    valueMs <= 0 ||
    p75 === null ||
    p75 === undefined ||
    !Number.isFinite(p75) ||
    p95 === null ||
    p95 === undefined ||
    !Number.isFinite(p95)
  ) {
    return "neutral";
  }
  if (valueMs <= p75) return "success";
  if (valueMs <= p95) return "warning";
  return "danger";
}

/** 语义色 → 竖色条底色（3px 圆角条；中性灰用 --color-faint，不抢三色语义）。 */
export const LATENCY_TONE_BAR_CLASS: Record<LatencyTone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  neutral: "bg-faint",
};

/** 语义色 → 数值文字色（首字 / 耗时两行，数字本身也要能读出快慢）。 */
export const LATENCY_TONE_TEXT_CLASS: Record<LatencyTone, string> = {
  success: "text-success-text",
  warning: "text-warning-text",
  danger: "text-danger-text",
  neutral: "text-faint",
};
