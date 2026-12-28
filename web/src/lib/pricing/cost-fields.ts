/**
 * A10 / ADR-084：无 billing:cost 时上游模型/价目响应整键省略成本与倍率字段，
 * 但生成契约仍把它们标成必填。这里集中做运行时归一，缺键按 null（未知/不可读）
 * 读取，绝不把缺键当成 0 或可编辑的空草稿。
 */

export const COST_FIELD_KEYS = [
  "cost_input_per_1m",
  "cost_output_per_1m",
  "cache_read_per_1m",
  "cache_write_per_1m",
  "markup",
] as const;

export type CostFieldKey = (typeof COST_FIELD_KEYS)[number];
export type CostFields = Record<CostFieldKey, string | null>;

/** 读取单个成本/倍率字段：缺键、显式 null、空白、非字符串数字一律安全归一。 */
export function readCostText(row: unknown, key: CostFieldKey): string | null {
  if (row === null || typeof row !== "object") return null;
  const value = (row as Record<string, unknown>)[key];
  if (typeof value === "string") {
    const text = value.trim();
    return text === "" ? null : text;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

export function readCostFields(row: unknown): CostFields {
  return {
    cost_input_per_1m: readCostText(row, "cost_input_per_1m"),
    cost_output_per_1m: readCostText(row, "cost_output_per_1m"),
    cache_read_per_1m: readCostText(row, "cache_read_per_1m"),
    cache_write_per_1m: readCostText(row, "cache_write_per_1m"),
    markup: readCostText(row, "markup"),
  };
}
