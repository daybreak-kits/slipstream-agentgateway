import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import type { BootstrapOut } from "@/generated/contract";

import * as formatModule from "./format";
import {
  compactMoney,
  currencySymbol,
  fmtCompactCount,
  fmtInt,
  fmtMoney,
  fmtMoneyAvg,
  fmtMoneyExact,
  fmtMs,
  fmtPct,
  fmtPctPoint,
  fmtPricePerM,
  fmtSignedMicro,
  fmtSpan,
  fmtThroughputRate,
  fmtUnitPriceMicro,
  isoMs,
  parseYuanToMicro,
  parseYuanToMicroAllowZero,
} from "./format";
import { BOOTSTRAP_QUERY_KEY } from "./bootstrap";
import { queryClient } from "./query-client";
import { formatDateTime } from "./time";

function seedReportCurrency(code: string): void {
  queryClient.setQueryData<BootstrapOut>(BOOTSTRAP_QUERY_KEY, {
    report_currency: code,
  } as BootstrapOut);
}

afterEach(() => {
  queryClient.clear();
});

describe("金额紧凑轴刻度 compactMoney（D1：micro 只换算一次）", () => {
  it("主单位小额不被整数四舍五入成 0，也不追加虚假单位", () => {
    expect(compactMoney(500_000, "USD")).toBe("$0.50");
    expect(compactMoney(125_000, "USD")).toBe("$0.125");
    expect(compactMoney(5_000, "USD")).toBe("$0.005");
    expect(compactMoney(1_000, "USD")).toBe("$0.001");
    expect(compactMoney(1, "USD")).toBe("$0.000001");
  });

  it("1 主单位起用整数，千起 K/M/B/T 紧凑，与 fmtMoney 同量级", () => {
    expect(compactMoney(0, "USD")).toBe("$0");
    expect(compactMoney(1_000_000, "USD")).toBe("$1");
    expect(compactMoney(5_000_000, "USD")).toBe("$5");
    expect(compactMoney(123_456_789, "USD")).toBe("$123");
    // fmtMoney 是 $123.46；轴可以更紧凑，但绝不能变成 $123K。
    expect(fmtMoney(123_456_789, "USD")).toBe("$123.46");
    expect(compactMoney(1_000_000_000, "USD")).toBe("$1K");
    expect(compactMoney(1_000_000_000_000, "USD")).toBe("$1M");
    expect(compactMoney(1_000_000_000_000_000, "USD")).toBe("$1B");
    expect(compactMoney(1_000_000_000_000_000_000, "USD")).toBe("$1T");
    expect(compactMoney(1_250_000_000_000, "USD")).toBe("$1M");
  });

  it("负数符号在币种之前，-0 不写成负号", () => {
    expect(compactMoney(-500_000, "USD")).toBe("-$0.50");
    expect(compactMoney(-1_000_000, "USD")).toBe("-$1");
    expect(compactMoney(-1_000_000_000, "USD")).toBe("-$1K");
    expect(compactMoney(-1_000_000_000_000, "USD")).toBe("-$1M");
    expect(compactMoney(-0, "USD")).toBe("$0");
  });

  it("沿用 currencySymbol：人民币、未知币种、缺值与显式币种", () => {
    seedReportCurrency("CNY");
    expect(compactMoney(500_000)).toBe("¥0.50");
    expect(compactMoney(1_230_000_000, "USD")).toBe("$1K");
    expect(compactMoney(500_000, "SGD")).toBe("SGD 0.50");
    expect(compactMoney(-500_000, "SGD")).toBe("-SGD 0.50");
    expect(compactMoney(Number.NaN, "USD")).toBe("-");
    expect(compactMoney(Number.POSITIVE_INFINITY, "USD")).toBe("-");
    expect(compactMoney(null, "USD")).toBe("-");
    expect(compactMoney(undefined, "USD")).toBe("-");
  });
});

/** 前端源码根（web/src）：fmtTime 清除断言按全目录扫描，等同一次 grep。 */
const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

describe("金额符号只从报表币种取（W10 票 68 丁-4）", () => {
  it("已知币种按映射表给符号，未知币种用大写代码", () => {
    expect(currencySymbol("USD")).toBe("$");
    expect(currencySymbol("CNY")).toBe("¥");
    expect(currencySymbol("EUR")).toBe("€");
    expect(currencySymbol("sgd")).toBe("SGD ");
  });

  it("不传币种时跟随报表币种，切换后全站符号一起变", () => {
    seedReportCurrency("USD");
    expect(fmtMoney(1_234_000)).toBe("$1.23");
    seedReportCurrency("CNY");
    expect(currencySymbol()).toBe("¥");
    expect(fmtMoney(1_234_000)).toBe("¥1.23");
    // 均价/汇总固定 2 位（W11 票 79 起）；单笔精度走 fmtMoneyExact。
    expect(fmtMoneyAvg(12_000)).toBe("¥0.01");
    expect(fmtSignedMicro(-9_000_000)).toBe("−¥9.00");
    expect(fmtPricePerM("2")).toBe("¥2.00/M");
    expect(fmtUnitPriceMicro(1_200_000)).toBe("¥1.20");
  });

  it("显式传币种时不受报表币种影响（记账货币的余额/补扣用它）", () => {
    seedReportCurrency("CNY");
    expect(fmtMoney(9_000_000, "USD")).toBe("$9.00");
    expect(fmtMoney(9_000_000, "SGD")).toBe("SGD 9.00");
  });

  it("负数符号在货币符号之前，缺值不渲染成 0", () => {
    expect(fmtMoney(-1_500_000, "USD")).toBe("-$1.50");
    expect(fmtMoney(null)).toBe("-");
    expect(fmtSignedMicro(0, "USD")).toBe("$0.00");
    expect(fmtSignedMicro(2_000_000, "USD")).toBe("+$2.00");
  });

  it("金额输入接受 $、¥、币种代码或裸数字（充值/调账框共用）", () => {
    expect(parseYuanToMicro("$12.34")).toBe(12_340_000);
    expect(parseYuanToMicro("¥12.34")).toBe(12_340_000);
    expect(parseYuanToMicro("CNY 12.34")).toBe(12_340_000);
    expect(parseYuanToMicro("12.34")).toBe(12_340_000);
    expect(parseYuanToMicro("1,234.5")).toBe(1_234_500_000);
    expect(parseYuanToMicro("")).toBeNull();
    expect(parseYuanToMicro("0")).toBeNull();
    expect(parseYuanToMicroAllowZero("$0")).toBe(0);
  });

  it("F19：允许零的入口接受全部合法零写法（前导零/补零/币种前缀），不靠裸 0 字面量", () => {
    for (const zero of [
      "",
      "   ",
      "0",
      "00",
      "000",
      "0.0",
      "0.00",
      "00.00",
      "0.000000",
      "0.00000000",
      "000.000000000",
      "$0",
      "$0.00",
      "$ 0.00000000",
      "¥0.00",
      "CNY 0.00",
      "USD0.000",
      "0,000.00",
    ]) {
      expect(parseYuanToMicroAllowZero(zero), JSON.stringify(zero)).toBe(0);
    }
    // 普通入口的语义不变：正数才收；合法零写法仍由 allow-zero 专用入口处理。
    expect(parseYuanToMicro("00.50")).toBe(500_000);
    expect(parseYuanToMicro("$0.00")).toBeNull();
  });

  it("F19：零入口仍拒绝负数、非法文本、非零超精度与只有货币符号", () => {
    for (const invalid of [
      "-0",
      "-0.00",
      "$-0.00",
      "-1",
      "0.0000001",
      "00.0000001",
      "1.0000000",
      "0.00abc",
      "abc",
      "NaN",
      "Infinity",
      "1e-1",
      ".00",
      "0.",
      "+0",
      "$",
      "CNY",
    ]) {
      expect(parseYuanToMicroAllowZero(invalid), JSON.stringify(invalid)).toBeNull();
    }
    // 非零合法写法保持原精度与上限边界。
    expect(parseYuanToMicroAllowZero("000.000001")).toBe(1);
    expect(parseYuanToMicroAllowZero("0.000001")).toBe(1);
    expect(parseYuanToMicroAllowZero("$12.34")).toBe(12_340_000);
  });
});

describe("日志单笔金额按实际精度显示（W11 票 79）", () => {
  it("单笔最多 6 位小数并去掉末尾 0", () => {
    // 13450 micro = $0.01345：旧口径 2 位会显示成 $0.01，小额成本差异被吞掉。
    expect(fmtMoneyExact(13_450, "USD")).toBe("$0.01345");
    expect(fmtMoneyExact(1_234_000, "USD")).toBe("$1.234");
    // 整分金额不拖末尾零。
    expect(fmtMoneyExact(10_000, "USD")).toBe("$0.01");
    expect(fmtMoneyExact(1_234_500, "USD")).toBe("$1.2345");
    expect(fmtMoneyExact(20_000, "USD")).toBe("$0.02");
    expect(fmtMoneyExact(1_000_000, "USD")).toBe("$1");
    expect(fmtMoneyExact(0, "USD")).toBe("$0");
  });

  it("负数符号在货币符号之前，缺值不渲染成 0", () => {
    expect(fmtMoneyExact(-13_450, "USD")).toBe("-$0.01345");
    expect(fmtMoneyExact(null, "USD")).toBe("-");
    expect(fmtMoneyExact(undefined, "USD")).toBe("-");
    expect(fmtMoneyExact(Number.NaN, "USD")).toBe("-");
  });

  it("不传币种时跟随报表币种（全站唯一符号入口）", () => {
    seedReportCurrency("CNY");
    expect(fmtMoneyExact(13_450)).toBe("¥0.01345");
  });

  it("均价固定 2 位：单笔精度不影响汇总视图", () => {
    expect(fmtMoneyAvg(13_450, "USD")).toBe("$0.01");
    expect(fmtMoneyAvg(500_000, "USD")).toBe("$0.50");
    expect(fmtMoneyAvg(null, "USD")).toBe("-");
  });
});

describe("数字口径统一（W16 票 158：金额千分位、非零小占比、缺失值）", () => {
  it("金额与计数同一套千分位分组规则", () => {
    expect(fmtMoney(1_234_567_890_000, "USD")).toBe("$1,234,567.89");
    expect(fmtMoney(1_234_567_000, "USD")).toBe("$1,234.57");
    expect(fmtMoneyAvg(1_234_567_890_000, "USD")).toBe("$1,234,567.89");
    // 去尾零与分组共存：整数部分分组、小数部分该去的零照去。
    expect(fmtMoneyExact(1_234_567_890_001, "USD")).toBe("$1,234,567.890001");
    expect(fmtMoneyExact(1_234_567_890_000, "USD")).toBe("$1,234,567.89");
    // 账本变动同属金额，同一套分组。
    expect(fmtSignedMicro(-9_000_000_000, "USD")).toBe("−$9,000.00");
  });

  it("小于显示精度的非零占比写「<0.1%」，精确 0 仍是「0.0%」", () => {
    expect(fmtPct(0.0004)).toBe("<0.1%");
    expect(fmtPctPoint(0.04)).toBe("<0.1%");
    expect(fmtPct(0)).toBe("0.0%");
    expect(fmtPctPoint(0)).toBe("0.0%");
    // 到达显示精度的值照常四舍五入。
    expect(fmtPct(0.004)).toBe("0.4%");
    expect(fmtPctPoint(12.34)).toBe("12.3%");
  });

  it("缺失值统一显示短横线，不渲染成 0 / NaN / 空串", () => {
    expect(fmtInt(undefined)).toBe("-");
    expect(fmtInt(null)).toBe("-");
    expect(fmtMoney(undefined, "USD")).toBe("-");
    expect(fmtPct(undefined)).toBe("-");
    expect(fmtPctPoint(Number.NaN)).toBe("-");
  });
});

describe("输出速度（W11 票 79）", () => {
  it("按 42.3 t/s 形显示，沿用 fmtThroughput 的取整口径", () => {
    expect(fmtThroughputRate(42.3)).toBe("42.3 t/s");
    expect(fmtThroughputRate(42.34)).toBe("42.3 t/s");
    expect(fmtThroughputRate(5)).toBe("5.0 t/s");
    expect(fmtThroughputRate(1_234)).toBe("1,234 t/s");
  });

  it("没有可算速度时回占位符，不把占位符误读成真实速度", () => {
    expect(fmtThroughputRate(null)).toBe("-");
    expect(fmtThroughputRate(undefined)).toBe("-");
    expect(fmtThroughputRate(Number.NaN)).toBe("-");
    expect(fmtThroughputRate(0)).toBe("-");
    expect(fmtThroughputRate(-1)).toBe("-");
  });
});

describe("生成时长（W14 看板输出速度卡）", () => {
  it("按时长换挡：不足 1 分用秒、不足 1 小时用分、再往上用小时", () => {
    expect(fmtSpan(9_400)).toBe("9.4 秒");
    expect(fmtSpan(375_000)).toBe("6.3 分");
    expect(fmtSpan(5_420_000)).toBe("1.5 小时");
  });

  it("缺值与零回占位符", () => {
    expect(fmtSpan(null)).toBe("-");
    expect(fmtSpan(0)).toBe("-");
    expect(fmtSpan(Number.NaN)).toBe("-");
  });
});

describe("时间格式化收敛（W11 票 85）", () => {
  it("fmtMs 与 formatDateTime(ms, \"local\") 同一实现、同一结果", () => {
    const samples = [1_760_000_000_000, 1, Date.UTC(2026, 11, 4, 22, 7, 3)];
    for (const ms of samples) expect(fmtMs(ms)).toBe(formatDateTime(ms, "local"));
    // 0 / null / undefined 都回占位符，与原 fmtMs 的 !ms 语义一致。
    for (const empty of [0, null, undefined]) expect(fmtMs(empty)).toBe("-");
    expect(fmtMs(1_760_000_000_000)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  it("审计页口径：UTC ISO 先折毫秒再按本地时区显示", () => {
    const iso = "2026-12-04T22:07:03.871Z";
    expect(isoMs(iso)).toBe(Date.parse(iso));
    // UTC 模式还原后端原始时刻；旧 fmtTime 的裸字符串切片只在 UTC 下碰巧正确。
    expect(formatDateTime(isoMs(iso), "utc")).toBe("2026-12-04 22:07:03");
  });

  it("fmtTime 已彻底不存在：模块无此导出，src 里也没有引用", () => {
    expect(Object.prototype.hasOwnProperty.call(formatModule, "fmtTime")).toBe(false);
    const offenders = sourceFiles(SRC_DIR).filter((file) =>
      /\bfmtTime\b/.test(readFileSync(file, "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});

describe("指标卡计数进位 fmtCompactCount（维护者 2026-12-08 口径）", () => {
  it("千位以内与 fmtInt 一致，缺值回 -", () => {
    expect(fmtCompactCount(999)).toBe("999");
    expect(fmtCompactCount(0)).toBe("0");
    expect(fmtCompactCount(null)).toBe("-");
  });

  it("K 档 2 位小数千分位，1,845.75K 不升 M", () => {
    expect(fmtCompactCount(1_000)).toBe("1.00K");
    expect(fmtCompactCount(1_845_750)).toBe("1,845.75K");
    expect(fmtCompactCount(9_999_994)).toBe("9,999.99K");
  });

  it("到下一档 SI×10 才升级：10,000.00K → 10.00M、10,000.00M → 10.00B", () => {
    expect(fmtCompactCount(10_000_000)).toBe("10.00M");
    expect(fmtCompactCount(9_999_995)).toBe("10.00M");
    expect(fmtCompactCount(10_000_000_000)).toBe("10.00B");
    expect(fmtCompactCount(1e12)).toBe("1,000.00B");
  });

  it("负数与超大值走同一档位", () => {
    expect(fmtCompactCount(-1_845_750)).toBe("-1,845.75K");
    expect(fmtCompactCount(1e24 * 10)).toBe("10.00Y");
  });
});
