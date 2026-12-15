import { useMemo } from "react";
import { LineChart } from "echarts/charts";
import { AxisPointerComponent, GridComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";

import { usePermissions } from "@/lib/permissions";
import { compactMoney, fmtMoney, fmtPct } from "@/lib/format";
import type { MarginReport } from "@/lib/control-plane/operations/reports";

import { ChartCard } from "./chart-card";
import { escapeHtml, shortBucketLabel } from "./chart-format";
import { useChartPalette } from "./chart-theme";
import { EChart } from "./echart";
import type { TimeseriesReport } from "./report-types";
import { useReportsMargin, useReportsTimeseries } from "./use-reports";
import type { TimeWindow } from "@/components/time-range-picker";

// 毛利块独立成按需 chunk（票65）：只有 billing:cost 的看板会渲染/下载它；
// echarts 的线图组件在这里再注册一次，避免依赖趋势图模块的执行顺序。
echarts.use([LineChart, AxisPointerComponent, GridComponent, TooltipComponent, CanvasRenderer]);

/** 看板里的毛利卡片：报表币种总额 + 花费/成本/利润率；缺汇率时如实说明。 */
function MarginSummary({ report }: { report: MarginReport }) {
  const margin = report.report_currency_margin_micro;
  const charge = report.report_currency_charge_micro;
  const cost = report.report_currency_cost_micro;
  const rate = margin !== null && charge !== null && charge > 0 ? margin / charge : null;
  const currencies = Object.entries(report.by_currency).sort(([left], [right]) =>
    left.localeCompare(right),
  );

  return (
    <div className="space-y-3" data-slot="dashboard-margin-summary">
      <div>
        <div className="text-2xs text-faint">毛利</div>
        <div className="tnum text-metric font-semibold leading-tight text-title">
          {fmtMoney(margin, report.report_currency)}
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-2 text-2xs">
        <div>
          <dt className="text-faint">花费</dt>
          <dd className="tnum text-body">{fmtMoney(charge, report.report_currency)}</dd>
        </div>
        <div>
          <dt className="text-faint">成本</dt>
          <dd className="tnum text-body">{fmtMoney(cost, report.report_currency)}</dd>
        </div>
        <div>
          <dt className="text-faint">利润率</dt>
          <dd className="tnum text-body">{fmtPct(rate)}</dd>
        </div>
      </dl>
      {report.fx_missing.length > 0 && (
        <p className="text-2xs text-warning-text">
          缺汇率：{report.fx_missing.join("、")}；总额只按报表币种折算。
        </p>
      )}
      {currencies.length > 1 && (
        <ul className="space-y-1 border-t border-border pt-2 text-2xs">
          {currencies.map(([code, row]) => (
            <li key={code} className="flex items-baseline justify-between gap-2">
              <span className="text-faint">{code}</span>
              <span className="tnum text-body">
                {fmtMoney(row.margin_micro, code)}
                <span className="ml-1 text-faint">
                  （花费 {fmtMoney(row.charge_micro, code)} · 成本 {fmtMoney(row.cost_micro, code)}
                  ）
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface MarginTooltipParam {
  axisValue?: string;
  dataIndex?: number;
}

/** 毛利趋势的 tooltip：同时给出该桶的毛利/花费/成本与利润率。 */
function marginTooltipHtml(params: unknown, report: TimeseriesReport): string {
  const first = (Array.isArray(params) ? params[0] : params) as MarginTooltipParam | undefined;
  const index = Number(first?.dataIndex ?? 0);
  const point = report.points[index];
  const charge = point?.charge_micro ?? 0;
  const cost = point?.cost_micro ?? 0;
  const margin = charge - cost;
  const rate = charge > 0 ? margin / charge : null;
  const rows: Array<[string, string]> = [
    ["毛利", fmtMoney(margin, report.currency)],
    ["花费", fmtMoney(charge, report.currency)],
    ["成本", fmtMoney(cost, report.currency)],
    ["利润率", fmtPct(rate)],
  ];
  const items = rows
    .map(
      ([label, value]) =>
        `<li class="flex items-baseline justify-between gap-2"><span class="text-[var(--tooltip-fg-muted)]">${escapeHtml(label)}</span><span class="tnum tabular-nums">${escapeHtml(value)}</span></li>`,
    )
    .join("");
  return (
    `<div class="w-56 rounded-control border border-[var(--tooltip-border)] bg-[var(--tooltip-bg)] p-2 text-2xs text-[var(--tooltip-fg)] shadow-md">` +
    `<div class="mb-1 font-medium">${escapeHtml(String(first?.axisValue ?? ""))}</div>` +
    `<ul class="space-y-0.5">${items}</ul></div>`
  );
}

/** 毛利趋势：每桶 花费 − 成本 的面积线；无权限时这个组件根本不会挂载。 */
function MarginTrendChart({ report }: { report: TimeseriesReport }) {
  const palette = useChartPalette();
  const option = useMemo(() => {
    const color = palette.series[0] ?? palette.primary;
    const margins = report.points.map(
      (point) => (point.charge_micro ?? 0) - (point.cost_micro ?? 0),
    );
    return {
      animation: false,
      backgroundColor: "transparent",
      textStyle: { fontFamily: "inherit" },
      grid: { left: 56, right: 8, top: 8, bottom: 24 },
      tooltip: {
        trigger: "axis",
        confine: true,
        backgroundColor: "transparent",
        borderWidth: 0,
        padding: 0,
        extraCssText: "box-shadow:none;",
        axisPointer: {
          type: "line",
          lineStyle: { color: palette.axis, type: [3, 3] },
        },
        formatter: (params: unknown) => marginTooltipHtml(params, report),
      },
      xAxis: {
        type: "category",
        data: report.points.map((point) => point.label),
        boundaryGap: false,
        axisLine: { lineStyle: { color: palette.axis } },
        axisTick: { show: false },
        axisLabel: {
          fontSize: 12,
          color: palette.faint,
          margin: 8,
          hideOverlap: true,
          formatter: (value: string) => shortBucketLabel(value, report.bucket),
        },
      },
      yAxis: {
        type: "value",
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          fontSize: 12,
          color: palette.faint,
          formatter: (value: number) => compactMoney(value, report.currency),
        },
        splitLine: { lineStyle: { color: palette.grid, type: [3, 5] } },
      },
      series: [
        {
          // 固定 id：换时间窗时按 id 就地更新，不整图重建（票 149）。
          id: "margin",
          name: "毛利",
          type: "line",
          data: margins,
          smooth: true,
          symbol: "none",
          lineStyle: { width: 1.5, color },
          areaStyle: { color, opacity: 0.16 },
          itemStyle: { color },
        },
      ],
    };
  }, [palette, report]);

  return (
    <EChart
      option={option}
      ariaLabel="毛利趋势图：按时间桶的花费减成本"
      className="chart-frame w-full min-w-0"
    />
  );
}

function hasMoney(report: TimeseriesReport): boolean {
  return report.points.some(
    (point) => (point.charge_micro ?? 0) !== 0 || (point.cost_micro ?? 0) !== 0,
  );
}

/**
 * 看板的毛利块（票65）：左侧一张汇总卡，右侧一张按时间窗的毛利趋势。
 * 只有在 billing:cost 下由 margin-section 动态 import，无权限用户不下载这个 chunk、
 * 也不会发出 /reports/margin 或毛利趋势的 timeseries 请求。
 */
export function MarginPanel({ window }: { window: TimeWindow }) {
  const { can } = usePermissions();
  const canSpend = can("billing:spend");
  const margin = useReportsMargin(window);
  // 趋势复用费用双系列（cost_micro + charge_micro）：后端要求同时具备成本与花费权限。
  const trend = useReportsTimeseries({
    window,
    dimension: "combo",
    metric: "money",
    enabled: canSpend,
  });
  const report = margin.data;
  const marginEmpty =
    report !== undefined && !margin.isPending && Object.keys(report.by_currency).length === 0
      ? "所选区间还没有金额数据：先发起一次真实调用。"
      : null;
  const trendEmpty = !canSpend
    ? "毛利趋势需要「查看己方花费」权限；当前只显示毛利卡片。"
    : trend.data && !trend.isPending && !hasMoney(trend.data)
      ? "所选区间还没有成本/花费数据：先发起一次真实调用。"
      : null;

  return (
    <section
      className="grid gap-3 lg:grid-cols-[minmax(0,280px)_minmax(0,1fr)]"
      data-slot="dashboard-margin"
      aria-label="毛利"
    >
      <ChartCard
        title="毛利"
        subtitle="所选区间 · 花费 − 成本 · 仅成本权限可见"
        loading={margin.isPending}
        error={margin.error}
        onRetry={() => void margin.refetch()}
        emptyText={marginEmpty}
      >
        {report && <MarginSummary report={report} />}
      </ChartCard>
      <ChartCard
        title="毛利趋势"
        subtitle="按时间桶：花费 − 成本"
        loading={canSpend && trend.isPending}
        error={canSpend ? trend.error : undefined}
        onRetry={canSpend ? () => void trend.refetch() : undefined}
        emptyText={trendEmpty}
      >
        {canSpend && trend.data ? <MarginTrendChart report={trend.data} /> : null}
      </ChartCard>
    </section>
  );
}
