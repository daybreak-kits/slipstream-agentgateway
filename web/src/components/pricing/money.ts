import { costMicroOf, deriveSpendMicroExact } from "@/lib/pricing/rules";

/**
 * 价目字段的换算（W5-D2）：展示函数统一在 lib/format（fmtPriceAmount / fmtPricePerM /
 * fmtUnitPriceMicro），本文件只保留「十进制字符串 ↔ 整数 micro」的转换与单位文案。
 * 数值口径统一委托 lib/pricing/rules（R10 十进制/BigInt 精确量化）。
 */

export { deriveSpendMicroExact };

/** 单价单位：进价/派生售价/缓存价都按每 1M 词元计（item=request 的按次价除外）。 */
export const UNIT_HINT = "单价 / 1M 词元";

/**
 * 进价/售价的十进制字符串 → 整数微单位（1e-6 元），与后端账本的 micro 口径对齐；
 * 空串/非法值回 null，展示层用 lib/format 的金额函数渲染成「—」。
 */
export function priceMicro(text: string | null | undefined): number | null {
  const micro = costMicroOf(text);
  return micro === null ? null : Number(micro);
}

/**
 * 派生售价 = 成本 × 倍率，整数微单位（与后端 pricing.unit_prices / spend_micro 同口径）：
 * 先把成本 HALF_UP 到 micro、倍率 HALF_UP 到 bp，再相乘并一次 HALF_UP，全用 BigInt。
 * 输入不合法/未配置时回 null（渲染「—」，不硬凑 0）。
 */
export function deriveSpendMicro(
  cost: string | null | undefined,
  markup: string | null | undefined,
): number | null {
  const exact = deriveSpendMicroExact(cost, markup);
  return exact === null ? null : Number(exact);
}
