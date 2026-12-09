import { fmtPct } from "@/lib/format";

export type LogBadgeTone = "neutral" | "success" | "warning" | "danger" | "info";

// 吞吐（fmtThroughput）与缓存比例（fmtPctPoint）已上收 lib/format（W5-D2 单一来源），
// 本文件只保留日志域的标签/口径 helper，不再实现数字 formatter。

export function statusTone(status: number): LogBadgeTone {
  if (status >= 200 && status < 300) return "success";
  if (status >= 500 || status === 0) return "danger";
  if (status >= 400) return "warning";
  return "neutral";
}

/** 上游列：优先展示上游模型名，并用 P{n} 标出该目标在公开模型里的层。 */
export function upstreamLabel(row: {
  upstream_model: string;
  target_priority: number | null;
}): string {
  if (row.target_priority === null) return row.upstream_model || "-";
  return (row.upstream_model || "-") + " · P" + row.target_priority;
}

/**
 * 缓存比例 = 缓 ÷（净输入 + 缓）（0–1 区间小数，展示走 fmtPct）；
 * input_tokens 为 0（embedding 等）或缓存皆 0 时回 null（显示「无缓存」）。
 */
export function cacheHitFraction(
  input: number,
  cacheRead: number,
  cacheWrite: number,
): number | null {
  const cache = Math.max(0, cacheRead) + Math.max(0, cacheWrite);
  if (cache <= 0 || input <= 0) return null;
  return cache / input;
}

/**
 * 上游模型名带渠道前缀：`qianxin/deepseek-flash-internal`、`nvidia/z-ai/glm-5.3-flash`。
 * 渠道为空、或模型本身已以同名渠道开头时原样返回，避免 `qianxin/qianxin/x`。
 */
export function channelModelLabel(
  provider: string | null | undefined,
  model: string | null | undefined,
): string {
  const name = (model ?? "").trim();
  const channel = (provider ?? "").trim();
  if (name === "") return "-";
  if (channel === "" || name.toLowerCase().startsWith(channel.toLowerCase() + "/")) return name;
  return channel + "/" + name;
}

/** 缓存比例的次行文本：无缓存时返回「无缓存」，否则「比例 xx.xx%」。 */
export function cacheRatioText(fraction: number | null): string {
  if (fraction === null || !Number.isFinite(fraction)) return "无缓存";
  return "比例 " + fmtPct(fraction);
}

/** 毛利率 =（花费−成本）÷ 花费（0–1 区间小数）；花费缺失或为 0 时回 null。 */
export function marginFraction(
  marginMicro: number | null | undefined,
  chargeMicro: number | null | undefined,
): number | null {
  if (marginMicro === null || marginMicro === undefined) return null;
  if (chargeMicro === null || chargeMicro === undefined || chargeMicro === 0) return null;
  return marginMicro / chargeMicro;
}
