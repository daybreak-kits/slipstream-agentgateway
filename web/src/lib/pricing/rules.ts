/**
 * 定价写入口径（ADR-086 / R10）的十进制精确实现：与后端 pricing.validate_cost /
 * validate_markup / spend_micro 同一套边界与 HALF_UP 量化，预览不再走 Number 浮点。
 *
 * 不变量：成本先量化到整数 micro（1e-6），倍率先量化到整数 bp（1e-4），派生售价 =
 * HALF_UP(cost_micro × markup_bp / 10000)。所有中间计算用 BigInt / 十进制字符串。
 */

export const MIN_MARKUP_RATIO = "0.00005";
export const MAX_MARKUP_RATIO = "100";
export const MAX_COST_USD_PER_1M = "92233720368.547758";
export const MAX_COST_MICRO = 92_233_720_368_547_758n;
export const MAX_MARKUP_BP = 1_000_000n;

const TOO_SMALL_MARKUP = "markup 过小：四舍五入后不足 1 个基点（0.0001），最小为 0.00005";
const MARKUP_NOT_POSITIVE = "markup 必须大于 0（花费 = 成本 × 倍率）";
const MARKUP_TOO_LARGE = "markup 不能超过 100";
const MAX_EXPONENT = 1_000_000;

interface ParsedDecimal {
  sign: -1 | 0 | 1;
  /** 去掉前导/尾随零后的有效数字。 */
  digits: string;
  /** value = sign × digits × 10^exp10。 */
  exp10: number;
}

const DECIMAL_PATTERN = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/;
const NON_FINITE_PATTERN = /^[+-]?(?:inf(?:inity)?|nan|snan)$/i;

function parseDecimalText(text: string): ParsedDecimal | null {
  const match = DECIMAL_PATTERN.exec(text);
  if (match === null) return null;
  const signText = match[1] ?? "";
  const intPart = match[2] ?? "";
  const fracPart = match[3] ?? match[4] ?? "";
  let digits = (intPart + fracPart).replace(/^0+/, "");
  if (digits === "") return { sign: 0, digits: "0", exp10: 0 };
  let exp = 0;
  const expText = match[5];
  if (expText !== undefined) {
    const negative = expText.startsWith("-");
    const magnitudeText = expText.replace(/^[+-]/, "").replace(/^0+/, "");
    if (magnitudeText.length > 6) exp = MAX_EXPONENT;
    else exp = Math.min(Number(magnitudeText || "0"), MAX_EXPONENT);
    if (negative) exp = -exp;
  }
  let exp10 = exp - fracPart.length;
  const trimmed = digits.replace(/0+$/, "");
  exp10 += digits.length - trimmed.length;
  digits = trimmed;
  return { sign: signText === "-" ? -1 : 1, digits, exp10 };
}

interface InputText {
  text: string | null;
  invalid: boolean;
  nonFinite: boolean;
}

function inputText(value: unknown): InputText {
  if (value === null || value === undefined)
    return { text: null, invalid: false, nonFinite: false };
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return { text: null, invalid: false, nonFinite: true };
    return { text: String(value), invalid: false, nonFinite: false };
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return { text: null, invalid: false, nonFinite: false };
    if (NON_FINITE_PATTERN.test(trimmed)) {
      return { text: null, invalid: false, nonFinite: true };
    }
    return { text: trimmed, invalid: false, nonFinite: false };
  }
  return { text: null, invalid: true, nonFinite: false };
}

function compareAbsolute(a: ParsedDecimal, b: ParsedDecimal): -1 | 0 | 1 {
  const magnitudeA = a.digits.length + a.exp10;
  const magnitudeB = b.digits.length + b.exp10;
  if (magnitudeA !== magnitudeB) return magnitudeA < magnitudeB ? -1 : 1;
  const width = Math.max(a.digits.length, b.digits.length);
  const left = a.digits.padEnd(width, "0");
  const right = b.digits.padEnd(width, "0");
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function compareDecimal(a: ParsedDecimal, b: ParsedDecimal): -1 | 0 | 1 {
  if (a.sign !== b.sign) return a.sign < b.sign ? -1 : 1;
  if (a.sign === 0) return 0;
  const absolute = compareAbsolute(a, b);
  return a.sign === 1 ? absolute : (-absolute as -1 | 0 | 1);
}

/** 对非负十进制做 HALF_UP（五入）到整数：value × 10^scale，四舍五入到个位。 */
function quantizeHalfUp(parsed: ParsedDecimal, scale: number): bigint | null {
  if (parsed.sign === 0) return 0n;
  if (parsed.sign < 0) return null;
  const shift = parsed.exp10 + scale;
  const magnitude = BigInt(parsed.digits);
  let result: bigint;
  if (shift >= 0) {
    if (shift > 400) return null;
    result = magnitude * 10n ** BigInt(shift);
  } else {
    const places = -shift;
    if (places > parsed.digits.length) {
      result = 0n;
    } else {
      const divisor = 10n ** BigInt(places);
      const quotient = magnitude / divisor;
      const remainder = magnitude % divisor;
      result = remainder * 2n >= divisor ? quotient + 1n : quotient;
    }
  }
  return parsed.sign < 0 ? -result : result;
}

const MAX_COST_DECIMAL = parseDecimalText(MAX_COST_USD_PER_1M) as ParsedDecimal;
const MAX_MARKUP_DECIMAL = parseDecimalText(MAX_MARKUP_RATIO) as ParsedDecimal;
const MIN_MARKUP_DECIMAL = parseDecimalText(MIN_MARKUP_RATIO) as ParsedDecimal;

export interface PriceFieldResult {
  /** 规范化后的十进制文本；空值为 null。 */
  value: string | null;
  /** 可操作的中文原因；合法或空值时为 null。 */
  error: string | null;
}

function parsedInput(
  value: unknown,
  field: string,
  noun: string,
):
  | { parsed: ParsedDecimal; value: string; error: null }
  | { parsed: null; value: null; error: string | null } {
  const input = inputText(value);
  if (input.text === null) {
    if (input.nonFinite) return { parsed: null, value: null, error: noun + " 必须是有限数字" };
    if (input.invalid) return { parsed: null, value: null, error: noun + " 必须是数字" };
    return { parsed: null, value: null, error: null };
  }
  const parsed = parseDecimalText(input.text);
  if (parsed === null) return { parsed: null, value: null, error: field + " 必须是数字" };
  return { parsed, value: input.text, error: null };
}

/** 成本字段：空值 = 不改/未定价；合法范围 [0, 92233720368.547758] USD/1M。 */
export function validateCostField(value: unknown, field: string): PriceFieldResult {
  const input = parsedInput(value, field, field);
  if (input.parsed === null) return { value: null, error: input.error };
  const parsed = input.parsed;
  const tooLarge = field + " 超出支持范围（最多 " + MAX_COST_USD_PER_1M + " USD/1M 词元）";
  if (parsed.sign < 0) return { value: null, error: field + " 不能为负数" };
  if (compareDecimal(parsed, MAX_COST_DECIMAL) > 0) return { value: null, error: tooLarge };
  const micro = quantizeHalfUp(parsed, 6);
  if (micro === null || micro > MAX_COST_MICRO) return { value: null, error: tooLarge };
  return { value: input.value, error: null };
}

/** 倍率字段：空值 = 不改；合法区间 [0.00005, 100]，量化后必须至少 1 bp。 */
export function validateMarkupField(value: unknown): PriceFieldResult {
  const input = parsedInput(value, "markup", "markup");
  if (input.parsed === null) return { value: null, error: input.error };
  const parsed = input.parsed;
  if (parsed.sign <= 0) return { value: null, error: MARKUP_NOT_POSITIVE };
  if (compareDecimal(parsed, MAX_MARKUP_DECIMAL) > 0) {
    return { value: null, error: MARKUP_TOO_LARGE };
  }
  if (compareDecimal(parsed, MIN_MARKUP_DECIMAL) < 0) {
    return { value: null, error: TOO_SMALL_MARKUP };
  }
  const bp = quantizeHalfUp(parsed, 4);
  if (bp === null) return { value: null, error: "markup 数值精度过高或超出可计算范围" };
  if (bp <= 0n) return { value: null, error: TOO_SMALL_MARKUP };
  if (bp > MAX_MARKUP_BP) return { value: null, error: MARKUP_TOO_LARGE };
  return { value: input.value, error: null };
}

export const REQUIRED_MARKUP_EMPTY_ERROR =
  "markup 不能为空：请填写 0.00005 至 100 的倍率";

/**
 * 始终会提交 markup 的表单（上游模型抽屉、行内价目保存）：空串是漏填，不是「不改」。
 * 与 validateMarkupField 共用数值边界，仅把空值从「省略」改为可操作的必填原因。
 */
export function validateRequiredMarkupField(value: unknown): PriceFieldResult {
  if (
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim() === "")
  ) {
    return { value: null, error: REQUIRED_MARKUP_EMPTY_ERROR };
  }
  return validateMarkupField(value);
}

/** 合法成本 → 整数 micro（HALF_UP）；非法或空值返回 null。 */
export function costMicroOf(value: unknown): bigint | null {
  const checked = validateCostField(value, "cost");
  if (checked.error !== null || checked.value === null) return null;
  const parsed = parseDecimalText(checked.value);
  return parsed === null ? null : quantizeHalfUp(parsed, 6);
}

/** 合法倍率 → 整数基点（HALF_UP，至少 1 bp）；非法或空值返回 null。 */
export function markupBpOf(value: unknown): bigint | null {
  const checked = validateMarkupField(value);
  if (checked.error !== null || checked.value === null) return null;
  const parsed = parseDecimalText(checked.value);
  return parsed === null ? null : quantizeHalfUp(parsed, 4);
}

function roundHalfUpDiv(numerator: bigint, denominator: bigint): bigint {
  if (numerator >= 0n) return (numerator + denominator / 2n) / denominator;
  return -((-numerator + denominator / 2n) / denominator);
}

/**
 * 派生售价（micro/1M）的精确值：先与存库一致地量化成本到 micro、倍率到 bp，再按
 * 后端 round_micro 做一次 HALF_UP。返回 null 表示输入不合法/未配置。
 */
export function deriveSpendMicroExact(cost: unknown, markup: unknown): bigint | null {
  const costMicro = costMicroOf(cost);
  const markupBp = markupBpOf(markup);
  if (costMicro === null || markupBp === null) return null;
  return roundHalfUpDiv(costMicro * markupBp, 10_000n);
}
