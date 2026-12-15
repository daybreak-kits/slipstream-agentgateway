import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { MetricCard } from "@/components/stat-card";
import { cacheHitFraction } from "@/components/logs/format";
import {
  fmtCompactCount,
  fmtFixed,
  fmtInt,
  fmtMoney,
  fmtPct,
  fmtRpm,
  fmtSpan,
  fmtThroughputRate,
} from "@/lib/format";
import { METRIC_ICONS } from "@/lib/metric-icons";
import { usePermissions } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { type TimeWindow } from "@/components/time-range-picker";

import type { LatencyReportOut, ReportsOverviewOut } from "@/generated/contract";

import { buildComparisons, comparisonPeriodSuffix, type ComparisonFigures } from "./comparison";
import { logsDrilldownPath } from "./drilldown";
import type { TimeseriesReport } from "./report-types";

interface DashboardKpisProps {
  data: TimeseriesReport | undefined;
  latency: LatencyReportOut | undefined;
  /**
   * 当前时间窗（W16 票 152）：八卡都是这个窗口的汇总，点开落到同一窗口的日志列表。
   * 无 logs:read 时不渲染链接，卡片保持不可点，不把人送到 403。
   */
  timeWindow: TimeWindow;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  /**
   * 环比数据（W13 票 99）：同一时间窗的 overview，只取 previous/previous_from_ms/to_ms，
   * 不拿它当本期数字（本期仍以趋势接口 totals 为准）。
   */
  overview?: ReportsOverviewOut;
  /** 环比值加载中：卡内给占位骨架；本期数字照常显示。 */
  comparisonLoading?: boolean;
  /** 环比值加载失败：卡片区上方给一条带重试的提示，本期数字不受影响。 */
  comparisonError?: unknown;
  onComparisonRetry?: () => void;
}

/**
 * 看板八卡（DESIGN.md 第 11 节「只拆不加」，本文件是 check-ui-foundation 门禁钉住的
 * 「看板指标条」文件）：请求量 / 词元 / 缓存 / 费用 / 成本·毛利率 / 平均输出速度 / RPM / TPM，
 * 列数按 Tailwind 断点四档：2 列（<sm）→ 3 列（sm）→ 4 列（lg）→ 6 列（2xl，8 卡铺成 6+2）。
 * 本期数据源 = 趋势接口的 totals（含 error_count/active_minutes/peak_rpm/peak_tpm 与缓存词元）
 * + 延迟/速度接口（同一个 /reports/latency 响应）；环比对比值 = overview 接口的 previous（W13 票 99），与本期同一个时间窗、
 * 同一个查询并发发出。overview 只吃 from_ms/to_ms，时间窗换算在 use-reports 的 hook 里做。
 * 词元口径（GLOSSARY §5）：入 = input − cache、缓 = cache_read + cache_write、总 = 入 + 缓 + 出；
 * 缓存字段待后端 H 合入前为 undefined，按 0 降级（缓存卡显示「无缓存」），不报错。
 * 速率口径（GLOSSARY §5）：RPM = 请求 ÷ 活跃分钟、TPM = 词元 ÷ 活跃分钟（分母是活跃分钟，
 * 不是时间窗长度）；「最高峰」= totals.peak_rpm/peak_tpm，字段缺位（旧后端/mock 未合入）降级「—」。
 * 环比口径（票 99 / 117）：上期是同一时间窗的上一等长时段；比较行一律对比卡面的大数字
 * （缓存卡比缓存词元数、成本卡比成本金额）；上期为 0/该指标上期不可得写「无上期数据对比」，
 * 没有上期数据时比较行照常渲染；涨跌语义见 comparison.ts（费用与成本涨是警示、输出速度涨是成功，
 * 量类中性；变化在 ±1% 以内按噪声处理，行首用约等号）。
 * 图标口径（W5 ticket 10）：八卡八形 + 分类 tint 双编码——请求 Activity、词元 Layers、
 * 缓存 Database、费用 Receipt、成本 CircleDollarSign、输出速度 Gauge、RPM Timer、TPM Zap；
 * 同类账目同色（flow/token/cache/cost/brand/latency），不再四张卡共用 primary。
 */
export function DashboardKpis({
  data,
  latency,
  timeWindow,
  loading,
  error,
  onRetry,
  overview,
  comparisonLoading = false,
  comparisonError,
  onComparisonRetry,
}: DashboardKpisProps) {
  const { can } = usePermissions();
  const showCost = can("billing:cost");
  const showSpend = can("billing:spend");
  // 下钻目标：卡面是整窗汇总，八卡同一目标（该窗口的日志列表），筛选与时间窗由 URL 带过去。
  const drilldownHref = can("logs:read") ? logsDrilldownPath(timeWindow) : null;

  if (error) {
    return (
      <div className="space-y-2">
        <Alert variant="destructive">
          <AlertDescription>
            {error instanceof Error ? error.message : "指标加载失败，请稍后重试"}
          </AlertDescription>
        </Alert>
        <Button variant="secondary" size="sm" onClick={onRetry}>
          重试
        </Button>
      </div>
    );
  }

  const totals = data?.totals;
  const currency = data?.currency;
  const requests = totals?.requests ?? 0;
  const errorCount = totals?.error_count ?? 0;
  const cacheTokens = (totals?.cache_read_tokens ?? 0) + (totals?.cache_write_tokens ?? 0);
  const inputTokens = Math.max(0, (totals?.input_tokens ?? 0) - cacheTokens);
  const outputTokens = totals?.output_tokens ?? 0;
  const totalTokens = totals?.tokens ?? inputTokens + cacheTokens + outputTokens;
  const activeMinutes = totals?.active_minutes ?? 0;
  // 缓存命中率 = 缓 ÷（入 + 缓）＝ 缓 ÷ 折算 input（GLOSSARY §5，复用 logs 口径公式）
  const cacheFraction = cacheHitFraction(
    totals?.input_tokens ?? 0,
    totals?.cache_read_tokens ?? 0,
    totals?.cache_write_tokens ?? 0,
  );

  const charge = totals?.charge_micro;
  const cost = totals?.cost_micro;
  const marginRate =
    showCost && charge !== undefined && cost !== undefined && charge > 0
      ? (charge - cost) / charge
      : null;
  // 均价（元/百万词元）= charge_micro ÷ totalTokens：charge 是 micro（每词元 ×1e-6 元），
  // 与「每百万词元」的 ×1e6 恰好相消，不能再乘 1e6（W4-B 前先算出的是百万倍均价）。
  const avgPerMillion = charge !== undefined && totalTokens > 0 ? charge / totalTokens : null;
  // 平均输出速度（W14）：区间内流式样本的输出词元 ÷ 生成秒数，后端按 token 加权算好
  // （aggregates._SPEED_PREDICATE，与日志页「输出速度」同一口径）；没有可算样本时为 null。
  const outputSpeed = latency?.output_speed ?? null;
  const speedTps = outputSpeed?.tps ?? null;
  const rpm = activeMinutes > 0 ? requests / activeMinutes : null;
  const tpm = activeMinutes > 0 ? totalTokens / activeMinutes : null;
  const peakRpm = totals?.peak_rpm;
  const peakTpm = totals?.peak_tpm;

  const currentFigures: ComparisonFigures = {
    requests,
    tokens: totalTokens,
    cacheTokens,
    charge: charge ?? null,
    cost: cost ?? null,
    outputSpeed: speedTps,
    rpm,
    tpm,
  };
  const comparisons = buildComparisons({ current: currentFigures, previous: overview?.previous });
  // 对比时段只在上期确实存在时写进说明；没有上期就不提「对比」二字。
  const comparisonPeriod = overview?.previous
    ? comparisonPeriodSuffix(overview.previous_from_ms, overview.previous_to_ms)
    : "";
  // 同一窗口重取（如手动刷新）时保留已有对比值，只有换窗口/首次加载才出骨架。
  const comparisonPending = comparisonLoading && !overview;
  const comparisonErrorMessage =
    comparisonError === undefined || comparisonError === null
      ? null
      : comparisonError instanceof Error
        ? comparisonError.message
        : "请稍后重试";

  return (
    <div className="space-y-2">
      {comparisonErrorMessage && (
        <Alert variant="warning">
          <AlertDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>环比对比值加载失败：{comparisonErrorMessage}。本期数字不受影响。</span>
            {onComparisonRetry && (
              <Button
                variant="link"
                onClick={onComparisonRetry}
                className="h-auto p-0 text-2xs underline underline-offset-2"
              >
                重试
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      <div
        className={cn(
          // 八卡列数（DESIGN.md 第 11 节 / 规范 14.2）：2 → 3 → 4 → 6，
          // 断点 sm / lg / 2xl 各一档；权限裁剪只影响卡片数量，不换栅格模板。
          "grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6",
        )}
      >
        <MetricCard
          href={drilldownHref ?? undefined}
          label="请求量"
          value={loading ? undefined : fmtCompactCount(requests)}
          hint={`错误 ${fmtCompactCount(errorCount)} 次 · 错误率 ${requests > 0 ? fmtPct(errorCount / requests) : "-"}${comparisonPeriod}`}
          icon={METRIC_ICONS.requests.icon}
          tone={METRIC_ICONS.requests.tone}
          loading={loading}
          comparison={comparisons.requests}
          comparisonPending={comparisonPending}
        />
        <MetricCard
          href={drilldownHref ?? undefined}
          label="词元"
          value={loading ? undefined : fmtCompactCount(totalTokens)}
          hint={`入 ${fmtCompactCount(inputTokens)}/出 ${fmtCompactCount(outputTokens)}${comparisonPeriod}`}
          icon={METRIC_ICONS.tokens.icon}
          tone={METRIC_ICONS.tokens.tone}
          loading={loading}
          comparison={comparisons.tokens}
          comparisonPending={comparisonPending}
        />
        <MetricCard
          href={drilldownHref ?? undefined}
          label="缓存"
          value={loading ? undefined : cacheTokens > 0 ? fmtCompactCount(cacheTokens) : "无缓存"}
          hint={
            loading
              ? undefined
              : (cacheFraction === null ? "无缓存" : `命中率 ${fmtPct(cacheFraction)}`) +
                comparisonPeriod
          }
          icon={METRIC_ICONS.cache.icon}
          tone={METRIC_ICONS.cache.tone}
          loading={loading}
          comparison={comparisons.cacheTokens}
          comparisonPending={comparisonPending}
        />
        {showSpend && (
          <MetricCard
            href={drilldownHref ?? undefined}
            label="费用"
            value={loading || charge === undefined ? undefined : fmtMoney(charge, currency)}
            hint={
              (avgPerMillion === null
                ? "平均 - 元/百万词元"
                : `平均 ${fmtFixed(avgPerMillion)} 元/百万词元`) + comparisonPeriod
            }
            icon={METRIC_ICONS.charge.icon}
            tone={METRIC_ICONS.charge.tone}
            loading={loading}
            comparison={comparisons.charge}
            comparisonPending={comparisonPending}
          />
        )}
        {showCost && (
          <MetricCard
            href={drilldownHref ?? undefined}
            label="成本 · 毛利率"
            value={loading || cost === undefined ? undefined : fmtMoney(cost, currency)}
            hint={
              (marginRate === null
                ? "毛利率 -（缺花费账或暂无金额）"
                : `毛利率 ${fmtPct(marginRate)}`) + comparisonPeriod
            }
            icon={METRIC_ICONS.cost.icon}
            tone={METRIC_ICONS.cost.tone}
            loading={loading}
            comparison={comparisons.cost}
            comparisonPending={comparisonPending}
          />
        )}
        <MetricCard
          href={drilldownHref ?? undefined}
          label="平均输出速度"
          value={loading ? undefined : fmtThroughputRate(speedTps)}
          hint={
            (loading
              ? "统计中"
              : speedTps === null
                ? "样本不足（区间内没有带首字时刻的流式请求）"
                : `${fmtCompactCount(outputSpeed?.tokens ?? 0)} 词元 / ${fmtSpan(
                    outputSpeed?.generation_ms ?? 0,
                  )} · ${fmtInt(outputSpeed?.samples ?? 0)} 条流式请求`) + comparisonPeriod
          }
          icon={METRIC_ICONS.latency.icon}
          tone={METRIC_ICONS.latency.tone}
          loading={loading}
          comparison={comparisons.outputSpeed}
          comparisonPending={comparisonPending}
        />
        <MetricCard
          href={drilldownHref ?? undefined}
          label="RPM 请求/分"
          value={loading ? undefined : fmtRpm(rpm)}
          hint={`活跃 ${fmtInt(activeMinutes)} 分钟 · 最高峰 ${fmtRpm(peakRpm)}${comparisonPeriod}`}
          icon={METRIC_ICONS.rpm.icon}
          tone={METRIC_ICONS.rpm.tone}
          loading={loading}
          comparison={comparisons.rpm}
          comparisonPending={comparisonPending}
        />
        <MetricCard
          href={drilldownHref ?? undefined}
          label="TPM 词元/分"
          value={loading ? undefined : fmtCompactCount(tpm)}
          hint={`最高峰 ${fmtCompactCount(peakTpm)} 词元/分${comparisonPeriod}`}
          icon={METRIC_ICONS.tpm.icon}
          tone={METRIC_ICONS.tpm.tone}
          loading={loading}
          comparison={comparisons.tpm}
          comparisonPending={comparisonPending}
        />
      </div>
    </div>
  );
}
