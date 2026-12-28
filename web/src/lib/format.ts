import { formatDateTime } from "@/lib/time";

import { reportCurrency } from "./report-currency";

const intFmt = new Intl.NumberFormat("zh-CN");
// RPM 固定两位小数，整数部分仍带千分位（2572.01 → 2,572.01），与计数列对齐。
const rpmFmt = new Intl.NumberFormat("zh-CN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * 整数千分位（DESIGN.md 第 12 节 / W5-D2）：计数、词元、TPM、尝试次数、输入/输出词元一律
 * 「千分位整数」—— 先四舍五入到整数再编号，避免 565,920.4 这类小数漏出。
 * 缺值/非有限值回「—」。
 */
export function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "-";
  return intFmt.format(Math.round(n));
}

/**
 * 指标卡计数进位（DESIGN.md 第 12 节，维护者 2026-12-08 口径）：≥ 1,000 进 K，此后每档
 * 到「下一档 SI 值 ×10」才升级——10,000.00K 显示 10.00M、10,000.00M 显示 10.00B；
 * 档内固定 2 位小数并保留千分位（1,845.75K 不升 1.85M，为的是保住低位）。金额不进位
 * （fmtMoney 自己的口径），千位以内的计数退 fmtInt 千分位整数，显示与升级前完全一致。
 */
const compactFmt = new Intl.NumberFormat("zh-CN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const COMPACT_UNITS: [string, number][] = [
  ["K", 1e3],
  ["M", 1e6],
  ["B", 1e9],
  ["T", 1e12],
  ["P", 1e15],
  ["E", 1e18],
  ["Z", 1e21],
  ["Y", 1e24],
];

export function fmtCompactCount(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "-";
  const abs = Math.abs(n);
  if (abs < 1_000) return intFmt.format(Math.round(n));
  let unit = COMPACT_UNITS[0];
  for (let i = 1; unit && i < COMPACT_UNITS.length; i++) {
    const prev = COMPACT_UNITS[i - 1];
    const candidate = COMPACT_UNITS[i];
    if (!prev || !candidate) break;
    // 进位阈值 = 上一档 ×9,999.995：即「下一档 SI 值 ×10」再减 0.005×上一档——显示成
    // 上一档会在 2 位小数舍进 10,000.00 的那一刻升档，之前全部留在上一档（9,999,994
    // 仍是 9,999.99K，不会提前变成 10.00M）。
    if (abs < prev[1] * 9_999.995) break;
    unit = candidate;
  }
  if (!unit) return "-";
  return compactFmt.format(n / unit[1]) + unit[0];
}

/**
 * 图表轴紧凑计数（DESIGN.md 第 12 节：只有坐标轴可以用 K/M/B）：K/M/B 自适应但**不留小数**
 * （565920 → 566K，1.5M → 2M）；千位以内退千分位整数，999999 进位后升到 M。
 * 卡片、表格、tooltip 等用户直接读数的位置一律用 fmtInt。
 */
export function fmtCount(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "-";
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) {
    const billions = Math.round(n / 1_000_000_000);
    if (billions !== 0) return billions + "B";
  }
  if (abs >= 1_000_000) {
    const millions = Math.round(n / 1_000_000);
    if (millions !== 0) return millions + "M";
  }
  if (abs >= 1_000) {
    const thousands = Math.round(n / 1_000);
    // 999,500 一路进位到 1000K 时直接升 M，避免出现「1000K」。
    if (thousands >= 1000) return Math.round(thousands / 1000) + "M";
    return thousands + "K";
  }
  return intFmt.format(Math.round(n));
}

/**
 * 全站统一计时（DESIGN.md 第 12 节）：毫秒入，默认秒出、固定 2 位小数。
 * null / undefined / NaN / 负数统一显示破折号占位。
 */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return "-";
  // 先取 0.01s 整数再格式化，避免 75.765 一类浮点边界被舍成 75.76。
  return (Math.round(ms / 10) / 100).toFixed(2) + "s";
}

/**
 * 生成时长（看板「平均输出速度」说明用）：可跨小时，所以不写两位小数秒。
 * < 1 分用秒、< 1 小时用分、再往上用小时，都保留 1 位小数；0/空回「-」。
 */
export function fmtSpan(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) return "-";
  if (ms < 60_000) return (ms / 1000).toFixed(1) + " 秒";
  if (ms < 3_600_000) return (ms / 60_000).toFixed(1) + " 分";
  return (ms / 3_600_000).toFixed(1) + " 小时";
}

/** 兼作延迟口径（§5）：毫秒入、秒出，固定 2 位小数。 */
export function fmtSeconds(ms: number | null | undefined): string {
  return formatDuration(ms);
}

/** 通用定点小数（均价、成本倍率等派生数）；非有限值回「—」。 */
export function fmtFixed(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return "-";
  return n.toFixed(digits);
}

/**
 * RPM（DESIGN.md 第 12 节 / W5-D2）：固定 2 位小数；值域缺失回「—」。
 * TPM 属于词元计数，走 fmtInt，不要用本函数。
 */
export function fmtRpm(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "-";
  return rpmFmt.format(n);
}

/**
 * 百分比（DESIGN.md 第 12 节 / W5-D2）：入参是 0–1 的比例，固定 1 位小数。
 * 例如 0.4148 → 41.5%；缺值/非有限值回「-」。
 * 非零但小于显示精度的值写「<0.1%」（W16 票 158）：占比 0.4% 写成 0.0% 会被读成「一点没有」。
 */
export function fmtPct(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "-";
  return pctText(n * 100, n);
}

/**
 * 已是百分数的数值（如日志 cache_ratio 0–100、trend.delta 12.5）：固定 1 位小数。
 * 0–1 比例请用 fmtPct，避免重复乘 100。
 */
export function fmtPctPoint(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "-";
  return pctText(n, n);
}

/** 百分比唯一实现：到精度照常四舍五入，非零却舍成 0.0 的写「<0.1%」。 */
function pctText(pct: number, source: number): string {
  const text = pct.toFixed(1);
  if ((text !== "0.0" && text !== "-0.0") || source === 0) return text + "%";
  return (pct < 0 ? "-" : "") + "<0.1%";
}

/** 吞吐（词元/s）：≥100 取整并千分位，<100 保留 1 位小数；无输出回「—」。 */
export function fmtThroughput(tps: number | null | undefined): string {
  if (tps === null || tps === undefined || !Number.isFinite(tps) || tps <= 0) return "-";
  return tps >= 100 ? fmtInt(Math.round(tps)) : tps.toFixed(1);
}

/**
 * 日志「输出速度」列（W11 票 79）：吞吐数值 + 单位，形如 `42.3 t/s`；
 * 取整口径沿用 fmtThroughput（≥100 取整并千分位）；无可算速度（无值/零/负数）回「-」，
 * 不把占位符渲染成 0。
 */
export function fmtThroughputRate(tps: number | null | undefined): string {
  const value = fmtThroughput(tps);
  return value === "-" ? value : value + " t/s";
}

/** 毫秒时间戳按本地时区展示到秒（W11 票 85 起统一走 lib/time.formatDateTime）；0/空回「-」。 */
export function fmtMs(ms: number | null | undefined): string {
  return formatDateTime(ms, "local");
}

/** ISO 字符串（旧 mock / 部分只读字段）折成毫秒；解析失败给 undefined。 */
export function isoMs(iso: string | null | undefined): number | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? undefined : ms;
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  CNY: "¥",
  USD: "$",
  EUR: "€",
  JPY: "JP¥",
  HKD: "HK$",
};

/**
 * 全站唯一的金额符号入口（W10 票 68）：币种代码 -> 符号。
 *
 * 不传（或传空串）时取当前报表币种（lib/report-currency，来自启动接口），
 * 于是「美元 $、人民币 ¥、其它币种用大写代码」只有这一处映射；未知币种回
 * 大写代码 + 空格（GLOSSARY §5）。任何页面都不该再写死「¥」。
 */
export function currencySymbol(currency?: string | null): string {
  const code = (currency ?? "").trim().toUpperCase() || reportCurrency();
  return CURRENCY_SYMBOLS[code] ?? code + " ";
}

/** 去掉小数末尾的 0；整数不留小数点（"0.013450" → "0.01345"、"1.000000" → "1"）。 */
function trimTrailingZeros(text: string): string {
  return text.replace(/\.?0+$/, "");
}

/** 金额位数固定，formatter 按位数缓存（Intl 构造成本高，表格每格都会调）。 */
const moneyFmts = new Map<number, Intl.NumberFormat>();

function moneyFormatter(digits: number): Intl.NumberFormat {
  const cached = moneyFmts.get(digits);
  if (cached) return cached;
  // 分组与计数同一套规则（zh-CN，千分位逗号）：金额和计数同表时不能一行有逗号一行没有。
  const formatter = new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  moneyFmts.set(digits, formatter);
  return formatter;
}

/** 金额格式化唯一出口：固定小数位数（带千分位分组），或去掉末尾 0 的「精确」口径。 */
function moneyText(
  micro: number | null | undefined,
  currency: string | null | undefined,
  digits: number,
  trimZeros = false,
): string {
  if (micro === null || micro === undefined || !Number.isFinite(micro)) return "-";
  const value = micro / 1_000_000;
  const sign = value < 0 ? "-" : "";
  const text = moneyFormatter(digits).format(Math.abs(value));
  return sign + currencySymbol(currency) + (trimZeros ? trimTrailingZeros(text) : text);
}

/**
 * 金额（DESIGN.md 第 12 节 / W5-D2）：表格、汇总、KPI 一律 2 位小数并带千分位分组，
 * 负数符号在货币符号之前；缺值回「-」，不把未配置渲染成 0。
 */
export function fmtMoney(micro: number | null | undefined, currency?: string | null): string {
  return moneyText(micro, currency, 2);
}

/**
 * 单笔金额的精确口径（W11 票 79）：micro 本身就是 1e-6 精度，最多 6 位小数并去掉末尾 0，
 * 于是 $0.01345 不再被舍成 $0.01、整分金额仍是 $0.01 而不是 $0.010000。
 * 日志表格与详情抽屉的单请求金额共用它，保证两处字符串完全一致；汇总/均价仍走 fmtMoney。
 * 缺值回「—」，负数符号在货币符号之前。
 */
export function fmtMoneyExact(micro: number | null | undefined, currency?: string | null): string {
  return moneyText(micro, currency, 6, true);
}

/**
 * 均价（W11 票 79 起）：均值/汇总类金额固定 2 位小数，避免汇总视图因精度变化而晃动。
 * 单请求金额要按实际精度展示时用 fmtMoneyExact；缺值回「—」。
 */
export function fmtMoneyAvg(micro: number | null | undefined, currency?: string | null): string {
  return moneyText(micro, currency, 2);
}

/**
 * 金额的紧凑轴刻度（D1）：micro 只换算一次到主单位。
 *
 * 主单位不足 1 时保留小数（至少两位；极小的非零金额按需要增加位数，不能四舍五入成 0
 * 或挂上虚假的 K/M）。1 到 999 取整、千起沿用 K/M/B/T/P/E/Z/Y，币种符号固定在数字前，
 * 负数符号再放到币种之前，与 fmtMoney 的方向一致。
 */
export function compactMoney(micro: number | null | undefined, currency?: string | null): string {
  if (micro === null || micro === undefined || !Number.isFinite(micro)) return "-";
  const value = micro / 1_000_000;
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  let text: string;
  if (abs === 0) {
    text = "0";
  } else if (abs < 1) {
    // 2 位起步；越小给越多有效位（micro 精度最多到小数第 6 位），避免 $0.005 被吞成 $0.00。
    const digits = Math.min(12, Math.max(2, Math.ceil(-Math.log10(abs)) + 2));
    const rounded = Number(abs.toFixed(digits));
    if (rounded === 0) {
      text = abs.toExponential(1);
    } else if (rounded >= 1) {
      text = intFmt.format(Math.round(rounded));
    } else {
      text = new Intl.NumberFormat("zh-CN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: digits,
      }).format(abs);
    }
  } else {
    const rounded = Math.round(abs);
    if (rounded < 1_000) {
      text = intFmt.format(rounded);
    } else {
      let index = 0;
      while (index + 1 < COMPACT_UNITS.length) {
        const next = COMPACT_UNITS[index + 1];
        if (!next || rounded < next[1]) break;
        index += 1;
      }
      let unit = COMPACT_UNITS[index];
      if (!unit) return "-";
      let scaled = Math.round(rounded / unit[1]);
      while (scaled >= 1_000 && index + 1 < COMPACT_UNITS.length) {
        index += 1;
        unit = COMPACT_UNITS[index];
        if (!unit) return "-";
        scaled = Math.round(rounded / unit[1]);
      }
      text = intFmt.format(scaled) + unit[0];
    }
  }
  return sign + currencySymbol(currency) + text;
}

/** 账本变动：正数带 +，负数带 −（真减号，配合 .tnum 对齐）；符号跟随币种，金额同 fmtMoney 分组。 */
export function fmtSignedMicro(delta: number, currency?: string | null): string {
  const symbol = currencySymbol(currency);
  const text = moneyFormatter(2).format(Math.abs(delta) / 1_000_000);
  if (delta === 0) return symbol + text;
  return (delta > 0 ? "+" : "−") + symbol + text;
}

/** 去掉金额输入里的符号/代码：$、¥、€ 或 CNY/USD 前缀都接受，也接受不带符号。 */
function stripCurrencyPrefix(input: string): string {
  return input
    .trim()
    .replace(/^(?:CNY|USD|EUR|JPY|HKD)\s*/i, "")
    .replace(/^[¥$€]/, "")
    .replace(/[,，\s]/g, "");
}

/** 输入框按「元」收，落库前转 micro；最多 6 位小数（1 micro 精度）。 */
export function parseYuanToMicro(input: string): number | null {
  const text = stripCurrencyPrefix(input);
  if (!/^\d+(\.\d{1,6})?$/.test(text)) return null;
  const micro = Math.round(Number(text) * 1_000_000);
  if (!Number.isFinite(micro) || micro <= 0) return null;
  return micro;
}

/** 0 元也合法的场景（如初始余额），单独放开下界。 */
export function parseYuanToMicroAllowZero(input: string): number | null {
  if (input.trim() === "") return 0;
  const text = stripCurrencyPrefix(input);
  // 零的写法由数值决定，不靠字面量枚举：0、00、0.0、0.00、$0.00000000 都是零；
  // 零后补多少位小数仍是零（不涉及有效位截断）；非零仍走 parseYuanToMicro 的 6 位精度与下界。
  if (/^0+(?:\.0+)?$/.test(text)) return 0;
  return parseYuanToMicro(text);
}

/** 汇率输入框的回填文本，要 6 位小数（micro-USD 折回「1 单位该币种折合多少美元」）。 */
export function fmtFxRateInput(micro: number): string {
  return String(Number((micro / 1_000_000).toFixed(6)));
}

/**
 * 单价金额（DESIGN.md 第 12 节 / W5-D2）：2 位小数；绝对值 < 0.01 时升到 4 位，
 * 避免 0.00 掩盖真实单价（含 0 = 明示零价）；未配置回「—」。
 * 入参可以是十进制字符串（价目表）或数字（已从 micro 折算的元）。
 */
export function fmtPriceAmount(
  value: string | number | null | undefined,
  currency?: string | null,
): string {
  const text = value === null || value === undefined ? "" : String(value).trim();
  if (text === "") return "-";
  const symbol = currencySymbol(currency);
  const n = Number(text);
  if (!Number.isFinite(n)) return symbol + text;
  return symbol + n.toFixed(Math.abs(n) < 0.01 ? 4 : 2);
}

/**
 * 模型行进价文本（W4-C）：入参是十进制字符串（元 / 1M 词元），
 * 统一 2 位小数（符号 + 2.00/M）；值 < 0.01 时升到 4 位；未配置回「—」。
 */
export function fmtPricePerM(value: string | null | undefined, currency?: string | null): string {
  const amount = fmtPriceAmount(value, currency);
  return amount === "-" ? amount : amount + "/M";
}

/** 微单位单价（元 / 1M 词元，micro）按 2 位小数展示；不足 0.01 升 4 位；缺值回「—」。 */
export function fmtUnitPriceMicro(
  micro: number | null | undefined,
  currency?: string | null,
): string {
  if (micro === null || micro === undefined || !Number.isFinite(micro)) return "-";
  return fmtPriceAmount(micro / 1_000_000, currency);
}

/** 成本倍率文本（W4-C）：2 位小数（×1.20）；值 < 0.01 升 4 位；未配置回「—」。 */
export function fmtMarkup(value: string | null | undefined): string {
  const text = (value ?? "").trim();
  if (text === "") return "-";
  const n = Number(text);
  if (!Number.isFinite(n)) return "×" + text;
  return "×" + n.toFixed(n < 0.01 ? 4 : 2);
}

/** 附件大小（B/KB/MB）：KB/MB 保留 1 位小数，和表格里的等宽数字对齐。 */
export function fmtFileSize(bytes: number): string {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}
