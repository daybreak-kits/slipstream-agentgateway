import { BarChart } from "echarts/charts";
import { GridComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { describe, expect, it } from "vitest";

import type { ChartPalette } from "./chart-theme";
import { applyChartOption } from "./chart-option";
import type { TimeseriesMember, TimeseriesPoint, TimeseriesReport } from "./report-types";
import { buildTrendSeries } from "./trend-series";

/**
 * 票 149：看板换时间窗改增量合并。
 * 1. 画布只做 series 的整组替换（replaceMerge），不用 notMerge 整图重建；
 * 2. 每个序列带固定 id，换窗后旧成员系列不残留、同 id 的系列就地更新。
 */

echarts.use([BarChart, GridComponent, SVGRenderer]);

const palette: ChartPalette = {
  series: ["#111111", "#222222"],
  grid: "#eeeeee",
  axis: "#cccccc",
  text: "#000000",
  faint: "#999999",
  surface: "#ffffff",
  border: "#dddddd",
  primary: "#111111",
  tooltipBg: "#000000",
  tooltipFg: "#ffffff",
  tooltipBorder: "#333333",
};

function member(id: string, label: string, values: number[]): TimeseriesMember {
  return {
    id,
    label,
    total: values.reduce((sum, value) => sum + value, 0),
    share: 0,
    requests: 0,
    tokens: 0,
    cost_micro: 0,
    charge_micro: 0,
  };
}

function report(labels: string[], members: TimeseriesMember[], rows: number[][]): TimeseriesReport {
  const points: TimeseriesPoint[] = labels.map((label, index) => ({
    bucket_start_ms: index,
    label,
    total: rows.reduce((sum, row) => sum + (row[index] ?? 0), 0),
    values: Object.fromEntries(members.map((item, slot) => [item.id, rows[slot]?.[index] ?? 0])),
  }));
  return {
    range: "24h",
    bucket: "hour",
    dimension: "combo",
    metric: "tokens",
    metrics: ["tokens"],
    from_ms: 0,
    to_ms: 1,
    timezone: "Asia/Shanghai",
    currency: "CNY",
    points,
    members,
    totals: {
      requests: 0,
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      cache_ratio: null,
      tokens: 0,
      cost_micro: 0,
      charge_micro: 0,
      error_count: 0,
      active_minutes: 0,
      peak_rpm: 0,
      peak_tpm: 0,
    },
    metric_total: 0,
    folded_members: 0,
    fx_missing: [],
    estimate_note: "",
  };
}

function optionFor(source: TimeseriesReport) {
  return {
    xAxis: { type: "category" as const, data: source.points.map((point) => point.label) },
    yAxis: { type: "value" as const },
    series: buildTrendSeries(source, "tokens", [], "bar", palette),
  };
}

describe("换时间窗增量合并（票 149）", () => {
  it("换窗后旧成员系列不残留，同 id 系列就地更新", () => {
    const wide = report(
      ["09:00", "10:00", "11:00"],
      [member("a", "上游 A", [1, 1, 1]), member("b", "上游 B", [2, 2, 2])],
      [
        [1, 1, 1],
        [2, 2, 2],
      ],
    );
    const narrow = report(
      ["09:00", "10:00"],
      [member("b", "上游 B", [2, 2])],
      [[2, 2]],
    );

    const chart = echarts.init(null, null, { renderer: "svg", ssr: true, width: 400, height: 200 });
    try {
      applyChartOption(chart, optionFor(wide));
      applyChartOption(chart, optionFor(narrow));

      const option = chart.getOption() as {
        series: Array<{ id?: string; name?: string; data?: number[] } | null>;
        xAxis: Array<{ data?: string[] }>;
      };
      // replaceMerge 移除的系列在 getOption 里留 null 占位；实际渲染的系列只剩一个。
      const series = option.series.filter((item) => item !== null);
      expect(series).toHaveLength(1);
      expect(series[0]?.id).toBe("member:b");
      expect(series[0]?.name).toBe("上游 B");
      expect(series[0]?.data).toEqual([2, 2]);
      expect(option.xAxis[0]?.data).toEqual(["09:00", "10:00"]);
    } finally {
      chart.dispose();
    }
  });

  it("画布只替换 series，不用 notMerge 重建整图", () => {
    const calls: unknown[] = [];
    const chart = {
      setOption: (_option: unknown, options?: unknown) => calls.push(options),
      clear: () => calls.push("clear"),
    };
    applyChartOption(chart, optionFor(report(["09:00"], [member("a", "上游 A", [1])], [[1]])));
    expect(calls).toEqual([{ replaceMerge: ["series"] }]);

    applyChartOption(chart, null);
    expect(calls[1]).toBe("clear");
  });
});
