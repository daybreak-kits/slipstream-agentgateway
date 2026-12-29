import { afterEach, describe, expect, it } from "vitest";

import type { BootstrapOut, SettingsSavedOut } from "@/generated/contract";

import { BOOTSTRAP_QUERY_KEY } from "./bootstrap";
import { currencySymbol, fmtMoney, fmtSignedMicro } from "./format";
import { queryClient } from "./query-client";
import {
  DEFAULT_REPORT_CURRENCY,
  commitReportCurrency,
  normalizeReportCurrency,
  reportCurrency,
  savedReportCurrency,
} from "./report-currency";

const BOOTSTRAP = {
  report_currency: "CNY",
  user: { id: "u-1", permissions: ["settings:write"] },
  preferences: { theme: "system" },
} as unknown as BootstrapOut;

function savedSettings(values: Record<string, string>, itemCurrency?: string): SettingsSavedOut {
  return {
    values,
    items: itemCurrency
      ? [
          {
            key: "report_currency",
            value: itemCurrency,
            label: "报表币种",
            updated_at: "2026-12-29T00:00:00Z",
          },
        ]
      : [],
  } as SettingsSavedOut;
}

afterEach(() => {
  queryClient.clear();
});

describe("报表币种只读唯一的 bootstrap Query 缓存", () => {
  it("没有启动数据时用默认 USD，缓存大写规范化不产生第二份状态", () => {
    expect(reportCurrency()).toBe(DEFAULT_REPORT_CURRENCY);
    queryClient.setQueryData(BOOTSTRAP_QUERY_KEY, { ...BOOTSTRAP, report_currency: " cny " });
    expect(reportCurrency()).toBe("CNY");
    expect(normalizeReportCurrency(" eur ")).toBe("EUR");
    expect(normalizeReportCurrency("")).toBe(DEFAULT_REPORT_CURRENCY);
  });

  it("默认金额格式化随 Query 缓存中的币种变化，显式币种仍不受影响", () => {
    queryClient.setQueryData(BOOTSTRAP_QUERY_KEY, BOOTSTRAP);
    expect(currencySymbol()).toBe("¥");
    expect(fmtMoney(1_234_000)).toBe("¥1.23");
    expect(fmtSignedMicro(-9_000_000)).toBe("−¥9.00");

    commitReportCurrency("usd");
    expect(reportCurrency()).toBe("USD");
    expect(fmtMoney(1_234_000)).toBe("$1.23");
    expect(fmtMoney(1_234_000, "CNY")).toBe("¥1.23");
  });

  it("保存成功只原地更新 bootstrap 的币种，保留其他字段且不触碰其他查询", () => {
    queryClient.setQueryData(BOOTSTRAP_QUERY_KEY, BOOTSTRAP);
    queryClient.setQueryData(["reports", "overview"], { currency: "CNY", total: 123 });

    commitReportCurrency("EUR");

    expect(queryClient.getQueryData(BOOTSTRAP_QUERY_KEY)).toEqual({
      ...BOOTSTRAP,
      report_currency: "EUR",
    });
    expect(queryClient.getQueryData(["reports", "overview"])).toEqual({
      currency: "CNY",
      total: 123,
    });
  });

  it("没有已加载的启动数据时保存成功不会凭空造一份 bootstrap 缓存", () => {
    commitReportCurrency("EUR");
    expect(queryClient.getQueryData(BOOTSTRAP_QUERY_KEY)).toBeUndefined();
    expect(reportCurrency()).toBe(DEFAULT_REPORT_CURRENCY);
  });
});

describe("设置保存返回的币种", () => {
  it("成功响应带保存后的值：以服务端响应为准", () => {
    expect(
      savedReportCurrency(savedSettings({ report_currency: "EUR" }), { report_currency: "EUR" }),
    ).toBe("EUR");
    expect(savedReportCurrency(savedSettings({}, "CNY"), { report_currency: "CNY" })).toBe("CNY");
  });

  it("保存的是其他设置：不返回新币种，现有缓存与金额符号保持原值", () => {
    queryClient.setQueryData(BOOTSTRAP_QUERY_KEY, BOOTSTRAP);
    expect(
      savedReportCurrency(savedSettings({ timezone: "UTC" }, "USD"), { timezone: "UTC" }),
    ).toBeUndefined();
    expect(queryClient.getQueryData(BOOTSTRAP_QUERY_KEY)).toEqual(BOOTSTRAP);
    expect(fmtMoney(1_234_000)).toBe("¥1.23");
  });
});
