import { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { DashboardKpis } from "@/components/dashboard/metric-cards";
import { PageHeader } from "@/components/layout/page-header";
import { HeatmapCard } from "@/components/dashboard/heatmap";
import { LatencyCards } from "@/components/dashboard/latency-cards";
import { MarginSection } from "@/components/dashboard/margin-section";
import {
  estimateNoteText,
  parseChartView,
  type ChartView,
  type TrendDimension,
  type TrendMetric,
} from "@/components/dashboard/report-types";
import { TrendPanel } from "@/components/dashboard/trend-panel";
import {
  useReportsLatency,
  useReportsOverview,
  useReportsTimeseries,
} from "@/components/dashboard/use-reports";
import {
  TimeRangePicker,
  readTimeWindow,
  withTimeWindow,
  type TimeWindow,
} from "@/components/time-range-picker";
import { Button } from "@/components/ui/button";

/**
 * 看板 v3（F1 重构）：区间选择器 → 八卡 → 趋势（柱形/面积/分流）→ 毛利（仅成本权限）→
 * 延迟分位 → 热力图。毛利块自己按 billing:cost 懒加载，无权限用户不下载也不请求。
 * 区间状态 {kind:"range",value} | {kind:"custom",fromMs,toMs} 归 TimeRangePicker 所有，
 * 进全部报表 queryKey；keepPreviousData + AbortController 保证切换平滑、连点不排队。
 * ?tab= 写 URL 与旧系统一致；桶边界与币种全部来自接口，前端不自算。
 * W6 票 17：独立「请求链路」面板已删（与分流图重复，组件留给登录页复用），
 * 「查看分流」入口移到页头，仍一键直达分流视图。
 * W11 票 84：页面贴住视口恰好一屏（票 80 地基）——页头固定，其余卡片在下方滚动区里滚；
 * 趋势指标默认词元（顺序 词元 → 请求 → 费用），右栏三块共用 260px 轨道见 trend-panel。
 */
// 默认近 24 小时（2026-12-09 用户裁定）：操作看的是当天与最近一轮，7 天把今日涨幅摊薄。
const DEFAULT_TIME_WINDOW: TimeWindow = { kind: "range", value: "24h" };

export function DashboardPage() {
  const [params, setParams] = useSearchParams();
  const view = parseChartView(params.get("tab"));
  // 时间窗进 URL（W16 票 152，规范 13 URL 即状态）：刷新、收藏与分享后还在；
  // 键名与日志页同一套（window / from / to），默认窗口不写参数，地址保持干净。
  const timeWindow = useMemo(() => readTimeWindow(params, DEFAULT_TIME_WINDOW), [params]);
  const setTimeWindow = useCallback(
    (next: TimeWindow) => {
      setParams(withTimeWindow(params, next), { replace: true });
    },
    [params, setParams],
  );
  const [dimension, setDimension] = useState<TrendDimension>("combo");
  // W11 票 84：打开看板默认看词元（用户口径：词元指标放第一位）。
  const [metric, setMetric] = useState<TrendMetric>("tokens");

  const series = useReportsTimeseries({ window: timeWindow, dimension, metric });
  // 分流只接受 requests/tokens：指标是费用时回落到请求量。
  const latency = useReportsLatency(timeWindow);
  // W13 票 99：八卡环比的上期值来自 overview 的 previous，与上面两条同一时间窗并发发出。
  const overview = useReportsOverview(timeWindow);

  const setView = useCallback(
    (next: ChartView) => {
      const copy = new URLSearchParams(params);
      copy.set("tab", next);
      setParams(copy, { replace: true });
    },
    [params, setParams],
  );

  const currency = series.data?.currency;
  const timezone = series.data?.timezone;

  return (
    // W11 票 84 一屏布局：根节点撑满 main 的可视高度，页头固定；看板内容远高于一屏，
    // 滚动留在下面这块区域里，main 本身不滚（切页签/换区间不再出现整页滚动条跳动）。
    <div className="flex h-full min-h-0 flex-col gap-4">
      <PageHeader
        className="shrink-0"
        title="数据看板"
        description={
          <>
            调用量、词元、成本与花费
            {currency ? ` · 金额币种 ${currency}` : ""}
            {timezone ? ` · 时区 ${timezone}` : ""}
            <span className="block text-2xs text-faint">
              数据随用量回流更新（默认 10 秒，可在「运营设置 › 系统参数」调整）。
            </span>
          </>
        }
        actions={
          <Button
            variant="secondary"
            size="md"
            onClick={() => {
              setView("flow");
              document
                .getElementById("trend-panel")
                ?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
          >
            查看分流
          </Button>
        }
        primaryAction={<TimeRangePicker value={timeWindow} onChange={setTimeWindow} />}
      />

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
        <DashboardKpis
          data={series.data}
          timeWindow={timeWindow}
          latency={latency.data}
          loading={series.isPending}
          error={series.isError ? series.error : undefined}
          onRetry={() => void series.refetch()}
          overview={overview.data}
          comparisonLoading={overview.isPending}
          comparisonError={overview.isError ? overview.error : undefined}
          onComparisonRetry={() => void overview.refetch()}
        />

        <div id="trend-panel">
          <TrendPanel
            window={timeWindow}
            view={view}
            onViewChange={setView}
            dimension={dimension}
            onDimensionChange={setDimension}
            metric={metric}
            onMetricChange={setMetric}
            series={series.data}
            seriesLoading={series.isPending}
            seriesError={series.isError ? series.error : undefined}
            onSeriesRetry={() => void series.refetch()}
          />
        </div>

        <MarginSection window={timeWindow} />

        <LatencyCards
          window={timeWindow}
          data={latency.data}
          loading={latency.isPending}
          error={latency.isError ? latency.error : undefined}
          onRetry={() => void latency.refetch()}
        />

        <HeatmapCard />

        <p className="text-2xs text-faint">
          {estimateNoteText(series.data?.estimate_note ?? "")}
          {" · 成本/花费仅对具备相应权限的账号展示，无权限时接口直接不返回这些字段。"}
        </p>
      </div>
    </div>
  );
}
