import { describe, expect, it } from "vitest";

import type { TimeseriesReportOut } from "@/generated/contract";

import { normalizeTimeseries } from "./report-types";

/** F27 上游映射核对：跨成员只能在各口径内部汇总，不得把成本与花费混为一列。 */
describe("F27 timeseries 双口径归一化", () => {
  const raw = {
    range: "24h",
    bucket: "hour",
    dimension: "combo",
    metric: "cost_micro",
    metrics: ["cost_micro", "charge_micro"],
    from_ms: 0,
    to_ms: 1,
    timezone: "Asia/Shanghai",
    currency: "CNY",
    points: [
      {
        bucket_start_ms: 0,
        label: "10:00",
        total: 123,
        values: {
          a: { cost_micro: 1_000_000, charge_micro: 3_000_000 },
          b: { cost_micro: 2_000_000, charge_micro: 1_000_000 },
        },
      },
      {
        bucket_start_ms: 1,
        label: "11:00",
        total: 0,
        values: { a: { cost_micro: 0, charge_micro: 0 } },
      },
    ],
    members: [],
    totals: {},
    metric_total: 0,
    folded_members: 0,
    fx_missing: [],
    estimate_note: "",
  } as unknown as TimeseriesReportOut;

  it("桶内分别汇总各成员成本与各成员花费，保留报表币种，不相加两种口径", () => {
    const report = normalizeTimeseries(raw, "money");
    expect(report.currency).toBe("CNY");
    expect(report.points[0]).toMatchObject({
      cost_micro: 3_000_000,
      charge_micro: 4_000_000,
      values: {},
    });
    expect(report.points[0]?.cost_micro).not.toBe(7_000_000);
    expect(report.points[0]?.charge_micro).not.toBe(7_000_000);
    expect(report.points[1]).toMatchObject({ cost_micro: 0, charge_micro: 0 });
  });
});
