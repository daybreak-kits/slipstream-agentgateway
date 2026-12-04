import { useCallback, useEffect, useMemo, useState } from "react";
import { BarChart, LineChart } from "echarts/charts";
import { AxisPointerComponent, GridComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";

import { Empty } from "@/components/ui/empty";
import { TabBar } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { fmtCount, fmtInt } from "@/lib/format";
import { usePermissions } from "@/lib/permissions";

import { ChartCard } from "./chart-card";
import { compactMoney, escapeHtml, fmtMoney, shortBucketLabel } from "./chart-format";
import { seriesVar, useChartPalette } from "./chart-theme";
import { EChart } from "./echart";
import { FlowChart } from "./flow-chart";
import { useReportsFlow } from "./use-reports";
import { MemberPanel } from "./member-panel";
import {
  CHART_VIEWS,
  FLOW_STAGES,
  TREND_DIMENSIONS,
  availableTrendMetrics,
  resolveTrendMetric,
  type ChartView,
  type TimeseriesReport,
  type TrendDimension,
  type TrendMetric,
} from "./report-types";
import { timeWindowKey, type TimeWindow } from "@/components/time-range-picker";

// 趋势图迁到 echarts（W5 票65）：柱形/面积共用同一份分桶数据与 16 槽色板。
// 按需注册，只把这条路径用到的东西打进 echarts chunk，不引整包。
echarts.use([
  BarChart,
  LineChart,
  AxisPointerComponent,
  GridComponent,
  TooltipComponent,
  CanvasRenderer,
]);

const CHIP =
  "h-7 rounded-control px-2 text-2xs text-body data-[state=on]:bg-primary-soft data-[state=on]:text-primary";

/** 节点数超过阈值后，搜索改走后端 q（生产上万密钥不靠前端硬算，W6 票 17）。 */
const FLOW_SERVER_SEARCH_MIN_NODES = 600;
const FLOW_SEARCH_DEBOUNCE_MS = 250;

/**
 * 右栏轨道（W11 票 84）：图形类型页签、指标块、成员列三块共用同一条 260px 轨道，
 * 右缘贴齐卡片内容区、左缘与宽度完全一致，切图型时指标芯片不再左右跳。
 * 拆分列模板与单块宽度写在同一对常量里，三处引用同一份，避免又靠 padding 凑。
 */
const RAIL_WIDTH = "lg:w-[260px]";
const RAIL_SPLIT = "lg:grid-cols-[minmax(0,1fr)_260px]";

function formatMetric(value: number, metric: TrendMetric, currency: string | undefined): string {
  // tooltip 是用户直接读数的位置（W5-D2）：计数走千分位整数；K/M/B 只留给坐标轴刻度。
  return metric === "money" ? fmtMoney(value, currency) : fmtInt(value);
}

interface AxisTooltipParam {
  seriesName?: string;
  value?: number | string;
  axisValue?: string | number;
  axisValueLabel?: string;
}

function axisTooltipParams(params: unknown): AxisTooltipParam[] {
  return (Array.isArray(params) ? params : [params]) as AxisTooltipParam[];
}

/**
 * 工具提示：固定深色（两主题同值），空桶写「该时段无数据」。
 * echarts 的 formatter 返回 HTML，这里沿用迁移前的结构类名，
 * 样式保持不变（tailwind 仍能从源码里的类名生成）。
 */
function seriesTooltipHtml(
  params: unknown,
  metric: TrendMetric,
  currency: string | undefined,
): string {
  const entries = axisTooltipParams(params);
  const label = String(entries[0]?.axisValueLabel ?? entries[0]?.axisValue ?? "");
  const rows = entries
    .map((row) => ({ key: String(row.seriesName ?? ""), value: Number(row.value ?? 0) }))
    .filter((row) => row.value > 0)
    .sort((left, right) => right.value - left.value);
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  const shown = rows.slice(0, 10);
  const rest = rows.length - shown.length;
  const head = `<div class="mb-1 font-medium">${escapeHtml(label)}</div>`;
  if (total <= 0) {
    return (
      `<div class="w-56 rounded-control border border-[var(--tooltip-border)] bg-[var(--tooltip-bg)] p-2 text-2xs text-[var(--tooltip-fg)] shadow-pop">` +
      head +
      `<div class="text-[var(--tooltip-fg-muted)]">该时段无数据</div></div>`
    );
  }
  const items = shown
    .map(
      (row) =>
        `<li class="flex items-baseline justify-between gap-2"><span class="flex min-w-0 items-baseline gap-1.5"><span aria-hidden="true" class="h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-80"></span><span class="truncate">${escapeHtml(row.key)}</span></span><span class="shrink-0 tnum tabular-nums">${escapeHtml(formatMetric(row.value, metric, currency))}</span></li>`,
    )
    .join("");
  return (
    `<div class="w-56 rounded-control border border-[var(--tooltip-border)] bg-[var(--tooltip-bg)] p-2 text-2xs text-[var(--tooltip-fg)] shadow-pop">` +
    head +
    `<ul class="space-y-0.5">${items}</ul>` +
    (rest > 0 ? `<div class="mt-1 text-[var(--tooltip-fg-muted)]">另有 ${rest} 个成员</div>` : "") +
    `<div class="mt-1 flex items-baseline justify-between gap-2 border-t border-white/10 pt-1"><span class="text-[var(--tooltip-fg-muted)]">合计</span><span class="tnum tabular-nums">${escapeHtml(formatMetric(total, metric, currency))}</span></div>` +
    `</div>`
  );
}

/** 费用双系列的图例芯片：成本/花费各占一个色板槽。 */
function MoneyLegend() {
  return (
    <div className="flex items-center gap-3 text-2xs text-faint">
      <span className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="h-2 w-2 rounded-full"
          style={{ backgroundColor: seriesVar(0) }}
        />
        成本
      </span>
      <span className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="h-2 w-2 rounded-full"
          style={{ backgroundColor: seriesVar(1) }}
        />
        花费
      </span>
    </div>
  );
}

interface TrendPlotProps {
  report: TimeseriesReport;
  metric: TrendMetric;
  hidden: string[];
  kind: "bar" | "area";
}

interface TrendSeries {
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

/** 柱形堆叠 / 面积分层：两图共用同一份分桶数据与 16 槽色板；费用指标改画成本/花费双系列。 */
function TrendPlot({ report, metric, hidden, kind }: TrendPlotProps) {
  const palette = useChartPalette();
  // 成员序号先建 Map，替代 map 内 findIndex 的 O(n²)（F1 性能修）。
  const indexById = useMemo(
    () => new Map(report.members.map((member, index) => [member.id, index] as const)),
    [report.members],
  );
  const isMoney = metric === "money";
  const hasVisibleMember = report.members.some(
    (member) => member.total > 0 && !hidden.includes(member.id),
  );

  const option = useMemo(() => {
    const line = kind === "area";
    const labels = report.points.map((point) => point.label);
    const axisFormat = (value: number) =>
      isMoney ? compactMoney(value, report.currency) : fmtCount(value);
    const series: TrendSeries[] = isMoney
      ? [
          {
            name: "成本",
            type: line ? "line" : "bar",
            data: report.points.map((point) => point.cost_micro ?? 0),
            ...(line
              ? {
                  smooth: true,
                  symbol: "none",
                  lineStyle: { width: 1.5, color: palette.series[0] ?? palette.primary },
                  areaStyle: { color: palette.series[0] ?? palette.primary, opacity: 0.16 },
                  itemStyle: { color: palette.series[0] ?? palette.primary },
                }
              : {
                  barMaxWidth: 26,
                  itemStyle: { color: palette.series[0] ?? palette.primary },
                }),
          },
          {
            name: "花费",
            type: line ? "line" : "bar",
            data: report.points.map((point) => point.charge_micro ?? 0),
            ...(line
              ? {
                  smooth: true,
                  symbol: "none",
                  lineStyle: { width: 1.5, color: palette.series[1] ?? palette.primary },
                  areaStyle: { color: palette.series[1] ?? palette.primary, opacity: 0.16 },
                  itemStyle: { color: palette.series[1] ?? palette.primary },
                }
              : {
                  barMaxWidth: 26,
                  itemStyle: { color: palette.series[1] ?? palette.primary },
                }),
          },
        ]
      : report.members
          .filter((member) => member.total > 0 && !hidden.includes(member.id))
          .map((member) => {
            const slot = indexById.get(member.id) ?? 0;
            const color =
              palette.series[slot % palette.series.length] ?? palette.series[0] ?? palette.primary;
            return {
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
        axisPointer: line
          ? { type: "line", lineStyle: { color: palette.axis, type: [3, 3] } }
          : { type: "shadow", shadowStyle: { color: palette.surface, opacity: 0.6 } },
        formatter: (params: unknown) => seriesTooltipHtml(params, metric, report.currency),
      },
      xAxis: {
        type: "category",
        data: labels,
        boundaryGap: !line,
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
          formatter: (value: number) => axisFormat(value),
        },
        splitLine: { lineStyle: { color: palette.grid, type: [3, 5] } },
      },
      series,
    };
  }, [palette, report, isMoney, kind, hidden, indexById, metric]);

  if (!isMoney && !hasVisibleMember) {
    return <Empty title="已隐藏全部成员" description="在右侧成员列点一下即可重新显示。" />;
  }

  return (
    <EChart
      option={option}
      ariaLabel={`用量趋势图（${isMoney ? "成本与花费" : "成员堆叠"} · ${kind === "bar" ? "柱形" : "面积"}）`}
      className="chart-frame w-full min-w-0"
    />
  );
}

export interface TrendPanelProps {
  window: TimeWindow;
  view: ChartView;
  onViewChange: (view: ChartView) => void;
  dimension: TrendDimension;
  onDimensionChange: (dimension: TrendDimension) => void;
  metric: TrendMetric;
  onMetricChange: (metric: TrendMetric) => void;
  series: TimeseriesReport | undefined;
  seriesLoading: boolean;
  seriesError: unknown;
  onSeriesRetry: () => void;
}

/**
 * 趋势卡片：同一张卡里切柱形/面积/分流（?tab= 写 URL）。
 * 柱形/面积右侧固定成员列（只显 名称+占比+当前指标数）；维度单选、指标 请求/词元/费用。
 * 费用 = 成本+花费双系列（metrics=cost_micro,charge_micro）；分流只接受 请求/词元。
 */
export function TrendPanel({
  window,
  view,
  onViewChange,
  dimension,
  onDimensionChange,
  metric,
  onMetricChange,
  series,
  seriesLoading,
  seriesError,
  onSeriesRetry,
}: TrendPanelProps) {
  const { can } = usePermissions();
  const [hidden, setHidden] = useState<string[]>([]);
  const [hiddenStages, setHiddenStages] = useState<string[]>([]);
  // 分流搜索：query 原样驱动输入框；小数据前端闭包高亮，大数据（>阈值）防抖后
  // 走后端 q 过滤（返回的已是链路子图）。「仅显示搜索目标」只作用于前端模式。
  const [flowQuery, setFlowQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [onlyChain, setOnlyChain] = useState(false);
  const [fullNodeCount, setFullNodeCount] = useState(0);
  const windowKey = timeWindowKey(window).join("|");

  // 换维度/区间后成员集合、分流轴的隐藏集合与搜索状态都没有意义，一并重置。
  useEffect(() => {
    setHidden([]);
    setHiddenStages([]);
    setFlowQuery("");
    setDebouncedQuery("");
    setOnlyChain(false);
  }, [dimension, windowKey]);

  // 分流五段轴的隐藏集合：换区间后重置，点击节点/右侧阶段轴都可切换。
  // 至少保留两个可见阶段：状态层再兜一次底，任何入口都不能把可见段减到两段以下。
  const toggleStage = useCallback((stageId: string) => {
    setHiddenStages((prev) => {
      if (prev.includes(stageId)) return prev.filter((item) => item !== stageId);
      if (FLOW_STAGES.length - prev.length <= 2) return prev;
      return [...prev, stageId];
    });
  }, []);

  useEffect(() => {
    // 组件的 window prop 遮蔽全局 window：这里只能用裸计时器全局。
    const timer = setTimeout(() => setDebouncedQuery(flowQuery), FLOW_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [flowQuery]);

  const isFlow = view === "flow";
  // 服务端窄化判定依据「最近一次无 q 全图」的规模，避免被搜索结果的小图误判。
  const serverSearch = fullNodeCount > FLOW_SERVER_SEARCH_MIN_NODES;
  const serverQuery = serverSearch ? debouncedQuery.trim() : "";
  const flow = useReportsFlow({
    window,
    metric: metric === "tokens" ? "tokens" : "requests",
    collapse: hiddenStages,
    q: serverQuery,
    enabled: isFlow && FLOW_STAGES.length - hiddenStages.length >= 2,
  });
  useEffect(() => {
    if (!serverQuery && flow.data) setFullNodeCount(flow.data.nodes.length);
  }, [serverQuery, flow.data]);
  const serverNarrowed = serverSearch && serverQuery !== "";
  const metricOptions = availableTrendMetrics(can, view);
  const effectiveMetric = resolveTrendMetric(metric, metricOptions);
  useEffect(() => {
    if (effectiveMetric !== metric) onMetricChange(effectiveMetric);
  }, [effectiveMetric, metric, onMetricChange]);

  const subtitle = isFlow
    ? "五段流向：用户 → 连接密钥 → 公开模型 → 上游模型 → 上游渠道；链路宽度按所选指标加权"
    : view === "bar"
      ? "按成员堆叠；柱形只画可叠加指标，P95 分位见下方「延迟分位」"
      : "按成员分层不堆叠；费用指标为成本/花费双系列，P95 分位见下方「延迟分位」卡片";

  const hasSeries = Boolean(series && series.members.length > 0);
  const hasFlow = Boolean(flow.data && flow.data.links.length > 0);
  const loading = isFlow ? flow.isPending : seriesLoading;
  const error = isFlow ? flow.error : seriesError;
  const onRetry = isFlow ? () => void flow.refetch() : onSeriesRetry;
  const emptyText =
    !loading && !error && !(isFlow ? hasFlow : hasSeries)
      ? isFlow && serverNarrowed
        ? `没有匹配「${serverQuery}」的节点`
        : isFlow
          ? "所选区间还没有调用链：先在「上游渠道」与「公开模型」保存一次配置，再发起真实调用"
          : "所选区间还没有调用记录：换一个时间范围，或先发起一次真实调用"
      : null;

  const toggleMember = (id: string) => {
    setHidden((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  return (
    <ChartCard
      title="用量趋势"
      subtitle={subtitle}
      actions={
        // W11 票 84：页签条自己撑满 260px 轨道，下边框就是右栏轨道的可见尺子。
        <TabBar
          items={CHART_VIEWS.map((item) => ({ key: item.value, label: item.label }))}
          value={view}
          onValueChange={(key) => onViewChange(key as ChartView)}
          ariaLabel="图表类型"
          className="-mb-px w-full [&>[role=tab]]:flex-1"
          scrollable={false}
        />
      }
      actionsClassName={RAIL_WIDTH}
      loading={loading}
      error={error}
      onRetry={onRetry}
      emptyText={emptyText}
    >
      {isFlow ? (
        <div className="space-y-3">
          {/* 分流视图没有成员列，但指标块仍落在 260px 右栏轨道上：切图型时芯片不横跳。 */}
          <div className={`grid items-center gap-2 ${RAIL_SPLIT}`}>
            <div className="hidden lg:flex lg:items-center lg:justify-end">
              <span className="text-2xs text-faint">指标</span>
            </div>
            <ToggleGroup
              type="single"
              value={effectiveMetric}
              aria-label="分流指标"
              className="w-full"
              onValueChange={(value) => {
                if (value) onMetricChange(value as TrendMetric);
              }}
            >
              {metricOptions.map((item) => (
                <ToggleGroupItem
                  key={item.value}
                  value={item.value}
                  className={`${CHIP} flex-1`}
                  title={item.hint}
                >
                  {item.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
          <FlowChart
            data={flow.data}
            hiddenStages={hiddenStages}
            onToggleStage={toggleStage}
            query={flowQuery}
            onQueryChange={setFlowQuery}
            onlyChain={onlyChain}
            onOnlyChainChange={setOnlyChain}
            serverNarrowed={serverNarrowed}
          />
        </div>
      ) : (
        <div className="space-y-3">
          {/* W11 票 84：维度在左、指标块落在 260px 右栏轨道（与页签条/成员列同左缘）。 */}
          <div className={`grid items-center gap-2 ${RAIL_SPLIT}`}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-2xs text-faint">维度</span>
              <ToggleGroup
                type="single"
                value={dimension}
                aria-label="维度"
                onValueChange={(value) => {
                  if (value) onDimensionChange(value as TrendDimension);
                }}
              >
                {TREND_DIMENSIONS.map((item) => (
                  <ToggleGroupItem key={item.value} value={item.value} className={CHIP}>
                    {item.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              {/* 「指标」小标签贴在指标块左边（不放进右栏轨道），芯片左缘才和页签条、成员列齐平。 */}
              <span className="ml-auto text-2xs text-faint">指标</span>
            </div>
            <ToggleGroup
              type="single"
              value={effectiveMetric}
              aria-label="指标"
              className="w-full"
              onValueChange={(value) => {
                if (value) onMetricChange(value as TrendMetric);
              }}
            >
              {metricOptions.map((item) => (
                <ToggleGroupItem
                  key={item.value}
                  value={item.value}
                  className={`${CHIP} flex-1`}
                  title={item.hint}
                >
                  {item.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>

          {series && effectiveMetric === "money" && <MoneyLegend />}
          {series && (
            <div className={`grid gap-4 ${RAIL_SPLIT}`}>
              <TrendPlot report={series} metric={effectiveMetric} hidden={hidden} kind={view} />
              <MemberPanel
                members={series.members}
                metric={effectiveMetric}
                currency={series.currency}
                hidden={hidden}
                interactive={effectiveMetric !== "money"}
                onToggle={toggleMember}
                onShowAll={() => setHidden([])}
              />
            </div>
          )}
          {series && series.folded_members > 0 && (
            <p className="text-2xs text-faint">
              指标前十名之外还有 {series.folded_members} 个成员，已折叠为「其他」
            </p>
          )}
        </div>
      )}
    </ChartCard>
  );
}
