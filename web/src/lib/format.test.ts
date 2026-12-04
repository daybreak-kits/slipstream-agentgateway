import { afterEach, describe, expect, it } from "vitest";

import {
  currencySymbol,
  fmtMoney,
  fmtMoneyAvg,
  fmtMoneyExact,
  fmtPricePerM,
  fmtSignedMicro,
  fmtThroughputRate,
  fmtUnitPriceMicro,
  parseYuanToMicro,
  parseYuanToMicroAllowZero,
} from "./format";
import { DEFAULT_REPORT_CURRENCY, setReportCurrency } from "./report-currency";

afterEach(() => {
  setReportCurrency(DEFAULT_REPORT_CURRENCY);
});

describe("金额符号只从报表币种取（W10 票 68 丁-4）", () => {
  it("已知币种按映射表给符号，未知币种用大写代码", () => {
    expect(currencySymbol("USD")).toBe("$");
    expect(currencySymbol("CNY")).toBe("¥");
    expect(currencySymbol("EUR")).toBe("€");
    expect(currencySymbol("sgd")).toBe("SGD ");
  });

  it("不传币种时跟随报表币种，切换后全站符号一起变", () => {
    setReportCurrency("USD");
    expect(fmtMoney(1_234_000)).toBe("$1.23");
    setReportCurrency("CNY");
    expect(currencySymbol()).toBe("¥");
    expect(fmtMoney(1_234_000)).toBe("¥1.23");
    // 均价/汇总固定 2 位（W11 票 79 起）；单笔精度走 fmtMoneyExact。
    expect(fmtMoneyAvg(12_000)).toBe("¥0.01");
    expect(fmtSignedMicro(-9_000_000)).toBe("−¥9.00");
    expect(fmtPricePerM("2")).toBe("¥2.00/M");
    expect(fmtUnitPriceMicro(1_200_000)).toBe("¥1.20");
  });

  it("显式传币种时不受报表币种影响（记账货币的余额/补扣用它）", () => {
    setReportCurrency("CNY");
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
    setReportCurrency("CNY");
    expect(fmtMoneyExact(13_450)).toBe("¥0.01345");
  });

  it("均价固定 2 位：单笔精度不影响汇总视图", () => {
    expect(fmtMoneyAvg(13_450, "USD")).toBe("$0.01");
    expect(fmtMoneyAvg(500_000, "USD")).toBe("$0.50");
    expect(fmtMoneyAvg(null, "USD")).toBe("-");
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
