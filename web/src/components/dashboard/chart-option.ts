import type { EChartsType } from "echarts/core";

export type EChartsOption = Parameters<EChartsType["setOption"]>[0];

/** 画布上的最小操作面：真实实例与测试替身都满足。 */
export interface ChartTarget {
  setOption: (option: EChartsOption, options?: { replaceMerge?: string[] }) => void;
  clear: () => void;
}

/**
 * 应用 option（票 149）：只做 series 的整组替换，坐标轴、tooltip、栅格与实例本身复用，
 * 换时间窗不再整图重建。序列必须带固定 id（见 trend-series.ts 的 buildTrendSeries），
 * 否则 replaceMerge 按位置匹配，成员变化时会把旧系列的名字与颜色留在新数据上。
 */
export function applyChartOption(chart: ChartTarget, option: EChartsOption | null): void {
  if (option) chart.setOption(option, { replaceMerge: ["series"] });
  else chart.clear();
}
