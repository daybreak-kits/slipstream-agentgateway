import { afterEach, describe, expect, it } from "vitest";

import {
  currencySymbol,
  fmtMoney,
  fmtMoneyAvg,
  fmtPricePerM,
  fmtSignedMicro,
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
    expect(fmtMoneyAvg(12_000)).toBe("¥0.0120");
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
