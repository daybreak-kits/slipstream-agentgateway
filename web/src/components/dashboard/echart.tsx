import { useEffect, useRef, useState } from "react";
import * as echarts from "echarts/core";

import { applyChartOption, type EChartsOption } from "./chart-option";

type EChartsInstance = ReturnType<typeof echarts.init>;

export interface EChartProps {
  /** echarts option；null 表示清空画布（如分流图隐藏到不足两段）。 */
  option: EChartsOption | null;
  ariaLabel: string;
  className?: string;
}

/**
 * 看板共用的 echarts 画布（W5 票65）：只负责实例生命周期与尺寸，不碰 option。
 * - 容器挂载时 init，ResizeObserver 跟着卡片宽度变化 resize；
 * - option 变化只按固定 id 替换 series（replaceMerge），换时间窗不整图重建；
 * - 卸载 dispose，主题切换由调用方把 palette 读出的具体颜色放进 option。
 */
export function EChart({ option, ariaLabel, className }: EChartProps) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const chartRef = useRef<EChartsInstance | null>(null);

  useEffect(() => {
    if (!element) return;
    const chart =
      echarts.getInstanceByDom(element) ?? echarts.init(element, undefined, { renderer: "canvas" });
    chartRef.current = chart;
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(element);
    chart.resize();
    return () => {
      observer.disconnect();
      chart.dispose();
      if (chartRef.current === chart) chartRef.current = null;
    };
  }, [element]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || chart.isDisposed()) return;
    applyChartOption(chart, option);
  }, [element, option]);

  return <div ref={setElement} className={className} role="img" aria-label={ariaLabel} />;
}
