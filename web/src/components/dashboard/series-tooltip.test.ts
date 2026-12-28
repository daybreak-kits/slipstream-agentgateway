import { describe, expect, it } from "vitest";

import { marginTooltipHtml, seriesTooltipHtml } from "./series-tooltip";
import type { TimeseriesReport } from "./report-types";

/**
 * F27 看板金额口径：成本是我们付给上游的钱，花费是向用户计费的钱，两者不可相加。
 * 这里直接断言最终 tooltip HTML，而不是只测内部求和助手。
 */
function escaped(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function seriesRow(html: string, label: string): string | undefined {
  const match = html.match(
    new RegExp(escaped(label) + '</span></span><span class="shrink-0 tnum tabular-nums">([^<]*)<'),
  );
  return match?.[1];
}

function marginRow(html: string, label: string): string | undefined {
  const match = html.match(
    new RegExp(escaped(label) + '</span><span class="tnum tabular-nums">([^<]*)<'),
  );
  return match?.[1];
}

function marginReport(
  points: Array<{ charge_micro?: number; cost_micro?: number }>,
  currency = "USD",
): TimeseriesReport {
  return {
    currency,
    bucket: "hour",
    points: points.map((point, index) => ({
      bucket_start_ms: index,
      label: String(index),
      total: 0,
      values: {},
      ...point,
    })),
  } as unknown as TimeseriesReport;
}

const SPEND_LABEL = "花费（向用户计费）";
const COST_LABEL = "成本（上游成本）";

describe("F27 费用趋势 tooltip：花费与成本分账，不相加", () => {
  it("花费 $3.00、成本 $1.00：分别列示，不出现 $4.00 或不存在的毛利/合计", () => {
    const html = seriesTooltipHtml(
      [
        { seriesName: "成本", value: 1_000_000, axisValueLabel: "12-28 09:00" },
        { seriesName: "花费", value: 3_000_000, axisValueLabel: "12-28 09:00" },
      ],
      "money",
      "USD",
    );
    expect(html).toContain("12-28 09:00");
    expect(seriesRow(html, SPEND_LABEL)).toBe("$3.00");
    expect(seriesRow(html, COST_LABEL)).toBe("$1.00");
    expect(html).not.toContain("$4.00");
    expect(html).not.toContain("$2.00");
    expect(html).not.toContain("合计");
    expect(html).not.toContain("毛利");
  });

  it("用报表币种格式化两条独立系列（CNY / 未知币种），负的真实差额按金额显示", () => {
    const cny = seriesTooltipHtml(
      [
        { seriesName: "花费", value: 3_000_000 },
        { seriesName: "成本", value: 1_000_000 },
      ],
      "money",
      "CNY",
    );
    expect(seriesRow(cny, SPEND_LABEL)).toBe("¥3.00");
    expect(seriesRow(cny, COST_LABEL)).toBe("¥1.00");
    expect(cny).not.toContain("¥4.00");
    expect(cny).not.toContain("合计");

    const sgd = seriesTooltipHtml(
      [
        { seriesName: "花费", value: 500_000 },
        { seriesName: "成本", value: -1_000_000 },
      ],
      "money",
      "sgd",
    );
    expect(seriesRow(sgd, SPEND_LABEL)).toBe("SGD 0.50");
    expect(seriesRow(sgd, COST_LABEL)).toBe("-SGD 1.00");
    expect(sgd).not.toContain("$");
    expect(sgd).not.toContain("¥");
  });

  it("真实零值是 -，不显示 $0.00；另一条正金额仍照常显示", () => {
    const html = seriesTooltipHtml(
      [
        { seriesName: "成本", value: 0 },
        { seriesName: "花费", value: 3_000_000 },
      ],
      "money",
      "USD",
    );
    expect(seriesRow(html, COST_LABEL)).toBe("-");
    expect(seriesRow(html, SPEND_LABEL)).toBe("$3.00");
    expect(html).not.toContain("$0.00");
    expect(html).not.toContain("该时段无数据");
  });

  it("缺系列/缺值为 -，两条都无金额时仍保留两行并提示该时段无数据，不拼合计", () => {
    const missingCharge = seriesTooltipHtml(
      [{ seriesName: "成本", value: 1_000_000, axisValueLabel: "12-28 10:00" }],
      "money",
      "USD",
    );
    expect(seriesRow(missingCharge, COST_LABEL)).toBe("$1.00");
    expect(seriesRow(missingCharge, SPEND_LABEL)).toBe("-");
    expect(missingCharge).not.toContain("合计");

    const empty = seriesTooltipHtml(
      [
        { seriesName: "成本", value: undefined, axisValueLabel: "12-28 11:00" },
        { seriesName: "花费", value: 0, axisValueLabel: "12-28 11:00" },
      ],
      "money",
      "CNY",
    );
    expect(seriesRow(empty, COST_LABEL)).toBe("-");
    expect(seriesRow(empty, SPEND_LABEL)).toBe("-");
    expect(empty).toContain("该时段无数据");
    expect(empty).not.toContain("¥0.00");
    expect(empty).not.toContain("合计");
  });
});

describe("F27 成员堆叠 tooltip 仍可按同一指标求和", () => {
  it("词元成员保留成员行、合计与千分位，不混入金额标签", () => {
    const html = seriesTooltipHtml(
      [
        { seriesName: "成员 A", value: 1_200, axisValueLabel: "12-28 09:00" },
        { seriesName: "成员 B", value: 800, axisValueLabel: "12-28 09:00" },
        { seriesName: "零值成员", value: 0, axisValueLabel: "12-28 09:00" },
      ],
      "tokens",
      "USD",
    );
    expect(html).toContain("成员 A");
    expect(html).toContain("成员 B");
    expect(html).not.toContain("零值成员");
    expect(html).toContain(">合计</span>");
    expect(html).toContain("2,000");
    expect(html).not.toContain("$");
    expect(html).not.toContain(SPEND_LABEL);
    expect(html).not.toContain(COST_LABEL);
  });

  it("请求量成员同样保留真实合计；无正值为该时段无数据", () => {
    const html = seriesTooltipHtml(
      [
        { seriesName: "成员 A", value: 3, axisValueLabel: "12-28 09:00" },
        { seriesName: "成员 B", value: 4, axisValueLabel: "12-28 09:00" },
      ],
      "requests",
      "USD",
    );
    expect(html).toContain(">合计</span>");
    expect(html).toContain("7");
    expect(seriesTooltipHtml([{ seriesName: "成员 A", value: 0 }], "requests", "USD")).toContain(
      "该时段无数据",
    );
  });
});

describe("F27 其他系列 tooltip：毛利趋势只展示真实存在的差额", () => {
  it("有花费与成本时显示准确命名的毛利、花费、成本与利润率，不显示合计", () => {
    const html = marginTooltipHtml(
      [{ axisValue: "12-28 09:00", dataIndex: 0 }],
      marginReport([{ charge_micro: 3_000_000, cost_micro: 1_000_000 }]),
    );
    expect(html).toContain("12-28 09:00");
    expect(marginRow(html, "毛利")).toBe("$2.00");
    expect(marginRow(html, SPEND_LABEL)).toBe("$3.00");
    expect(marginRow(html, COST_LABEL)).toBe("$1.00");
    expect(marginRow(html, "利润率")).toBe("66.7%");
    expect(html).not.toContain("$4.00");
    expect(html).not.toContain("合计");
  });

  it("真实零值或缺账均为 -，不以 0 充当成本伪造毛利/利润率", () => {
    const zero = marginTooltipHtml(
      [{ axisValue: "12-28 10:00", dataIndex: 0 }],
      marginReport([{ charge_micro: 0, cost_micro: 0 }]),
    );
    expect(marginRow(zero, "毛利")).toBe("-");
    expect(marginRow(zero, SPEND_LABEL)).toBe("-");
    expect(marginRow(zero, COST_LABEL)).toBe("-");
    expect(marginRow(zero, "利润率")).toBe("-");
    expect(zero).not.toContain("$0.00");

    const missingCost = marginTooltipHtml(
      [{ axisValue: "12-28 11:00", dataIndex: 0 }],
      marginReport([{ charge_micro: 3_000_000 }]),
    );
    expect(marginRow(missingCost, "毛利")).toBe("-");
    expect(marginRow(missingCost, SPEND_LABEL)).toBe("$3.00");
    expect(marginRow(missingCost, COST_LABEL)).toBe("-");
    expect(marginRow(missingCost, "利润率")).toBe("-");
    expect(missingCost).not.toContain("$0.00");

    const missingPoint = marginTooltipHtml(
      [{ axisValue: "12-28 12:00", dataIndex: 9 }],
      marginReport([{ charge_micro: 3_000_000, cost_micro: 1_000_000 }]),
    );
    expect(marginRow(missingPoint, "毛利")).toBe("-");
    expect(marginRow(missingPoint, SPEND_LABEL)).toBe("-");
    expect(marginRow(missingPoint, COST_LABEL)).toBe("-");
    expect(marginRow(missingPoint, "利润率")).toBe("-");
  });

  it("成本高于花费时如实显示负毛利与负利润率，不误当缺值", () => {
    const html = marginTooltipHtml(
      [{ axisValue: "12-28 13:00", dataIndex: 0 }],
      marginReport([{ charge_micro: 1_000_000, cost_micro: 3_000_000 }], "CNY"),
    );
    expect(marginRow(html, "毛利")).toBe("-¥2.00");
    expect(marginRow(html, SPEND_LABEL)).toBe("¥1.00");
    expect(marginRow(html, COST_LABEL)).toBe("¥3.00");
    expect(marginRow(html, "利润率")).toBe("-200.0%");
    expect(html).not.toContain("¥4.00");
  });
});
