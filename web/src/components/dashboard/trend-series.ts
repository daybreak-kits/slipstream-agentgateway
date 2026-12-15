import type { ChartPalette } from "./chart-theme";
import type { TimeseriesReport, TrendMetric } from "./report-types";

export interface TrendSeries {
  /** 固定 id：换时间窗时 replaceMerge 按 id 就地更新，成员增减不残留旧系列（票 149）。 */
  id: string;
  name: string;
  type: "bar" | "line";
  data: number[];
  stack?: string;
  barMaxWidth?: number;
  smooth?: boolean;
  symbol?: string;
  itemStyle: { color: string };
  lineStyle?: { width: number; color: string };
  areaStyle?: { color: string; opacity: number };
}

/**
 * 趋势图序列（票 149）：费用指标画成本/花费双系列，其余按成员堆叠。
 * id 只与系列身份绑定、不含时间窗，换窗时同一成员复用同一序列；
 * 通道（柱形/面积）也不进 id，type 变化由 echarts 就地更新。
 */
export function buildTrendSeries(
  report: TimeseriesReport,
  metric: TrendMetric,
  hidden: string[],
  kind: "bar" | "area",
  palette: ChartPalette,
): TrendSeries[] {
  // 成员序号先建 Map，替代 map 内 findIndex 的 O(n²)（F1 性能修）。
  const indexById = new Map(report.members.map((member, index) => [member.id, index] as const));
  const line = kind === "area";
  if (metric === "money") {
    const seriesFor = (id: string, name: string, data: number[], color: string): TrendSeries =>
      line
        ? {
            id,
            name,
            type: "line",
            data,
            smooth: true,
            symbol: "none",
            lineStyle: { width: 1.5, color },
            areaStyle: { color, opacity: 0.16 },
            itemStyle: { color },
          }
        : { id, name, type: "bar", data, barMaxWidth: 26, itemStyle: { color } };
    return [
      seriesFor(
        "money:cost",
        "成本",
        report.points.map((point) => point.cost_micro ?? 0),
        palette.series[0] ?? palette.primary,
      ),
      seriesFor(
        "money:charge",
        "花费",
        report.points.map((point) => point.charge_micro ?? 0),
        palette.series[1] ?? palette.primary,
      ),
    ];
  }
  return report.members
    .filter((member) => member.total > 0 && !hidden.includes(member.id))
    .map((member) => {
      const slot = indexById.get(member.id) ?? 0;
      const color =
        palette.series[slot % palette.series.length] ?? palette.series[0] ?? palette.primary;
      return {
        id: `member:${member.id}`,
        name: member.label,
        type: line ? "line" : "bar",
        data: report.points.map((point) => point.values[member.id] ?? 0),
        ...(line
          ? {
              smooth: true,
              symbol: "none",
              lineStyle: { width: 1.5, color },
              areaStyle: { color, opacity: 0.16 },
              itemStyle: { color },
            }
          : { stack: "all", barMaxWidth: 26, itemStyle: { color } }),
      };
    });
}
