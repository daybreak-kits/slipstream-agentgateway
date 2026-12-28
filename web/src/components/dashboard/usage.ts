/**
 * 看板词元展示派生（ADR-075 / A02 单一口径）：
 * - cached = cache_read_tokens + cache_write_tokens；
 * - input_tokens >= cached（folded，输入已含缓存）→ 净输入 = max(input - cached, 0)；
 * - input_tokens < cached（供应商并行上报，输入本身不含缓存）→ 净输入保持原 input；
 * - 总词元与缓存命中率优先用后端已归一字段（totals.tokens / totals.cache_ratio），
 *   不另算第二套命中率；仅输入词元为本展示派生。
 */

export interface UsageTokenTotals {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_tokens?: number | null;
  cache_write_tokens?: number | null;
  tokens?: number | null;
  cache_ratio?: number | null;
}

export interface UsageTokens {
  /** 净输入词元（folded 扣缓存；parallel 保持供应商上报的输入）。 */
  inputTokens: number;
  cacheTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheRatio: number | null;
}

function countOrZero(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/** 净输入展示值，与后端 pricing.cost_numerator 的 folded/parallel 判定一致。 */
export function netInputTokens(
  inputTokens: number | null | undefined,
  cacheReadTokens: number | null | undefined,
  cacheWriteTokens: number | null | undefined,
): number {
  const input = countOrZero(inputTokens);
  const cached = countOrZero(cacheReadTokens) + countOrZero(cacheWriteTokens);
  if (input >= cached) return Math.max(input - cached, 0);
  return input;
}

export function deriveUsageTokens(totals: UsageTokenTotals | null | undefined): UsageTokens {
  const cacheTokens =
    countOrZero(totals?.cache_read_tokens) + countOrZero(totals?.cache_write_tokens);
  const inputTokens = netInputTokens(
    totals?.input_tokens,
    totals?.cache_read_tokens,
    totals?.cache_write_tokens,
  );
  const outputTokens = countOrZero(totals?.output_tokens);
  const totalTokens =
    typeof totals?.tokens === "number" && Number.isFinite(totals.tokens) && totals.tokens >= 0
      ? totals.tokens
      : inputTokens + cacheTokens + outputTokens;
  const cacheRatio =
    typeof totals?.cache_ratio === "number" && Number.isFinite(totals.cache_ratio)
      ? totals.cache_ratio
      : null;
  return { inputTokens, cacheTokens, outputTokens, totalTokens, cacheRatio };
}
