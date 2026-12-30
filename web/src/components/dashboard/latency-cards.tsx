import { fmtInt, fmtSeconds } from "@/lib/format";

import { seriesVar } from "./chart-theme";
import { ChartCard } from "./chart-card";
import type { LatencyBlockOut, LatencyReportOut } from "@/generated/contract";
import { timeWindowLabel, type TimeWindow } from "@/components/time-range-picker";

interface LatencyCardsProps {
  window: TimeWindow;
  data: LatencyReportOut | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
}

const QUANTILES = [
  { key: "p50_ms", label: "P50" },
  { key: "p75_ms", label: "P75" },
  { key: "p95_ms", label: "P95" },
  { key: "p99_ms", label: "P99" },
] as const;

type QuantileKey = (typeof QUANTILES)[number]["key"];

/**
 * 桌面网格模板（表头与两行共用同一模板，列天然对齐）。
 * 票 177：只在 md 及以上生效——375 下首列 110–170px 加四列等分每列只剩约 7px，
 * 数值与「样本不足」会互相压字、末列被卡片右缘裁掉。窄屏改用两行两列（见下方渲染）。
 */
const DESKTOP_COLUMNS = "md:grid-cols-[minmax(110px,170px)_repeat(4,minmax(0,1fr))]";

function quantileOf(block: LatencyBlockOut | undefined, key: QuantileKey): number | null {
  if (!block) return null;
  return block[key];
}

/**
 * 延迟分位卡（F1 定案，参考旧系统横条图样式）：两行（首字延迟 TTFT / 请求耗时）×
 * 四列（P50/P75/P95/P99）。每格 = 数值（秒，2 位小数）+ 横条（两行共用请求耗时 P99 比例尺）；
 * 配对样本 < min_samples 时后端给 null，界面显示「样本不足」。
 */
export function LatencyCards({ window, data, loading, error, onRetry }: LatencyCardsProps) {
  const rows: Array<{
    key: string;
    label: string;
    hint: string;
    block: LatencyBlockOut | undefined;
    color: string;
  }> = [
    {
      key: "ttft",
      label: "首字延迟 TTFT",
      hint: "请求到首个词元",
      block: data?.ttft,
      color: seriesVar(0),
    },
    {
      key: "total",
      label: "请求耗时",
      hint: "请求到响应结束",
      block: data?.total,
      color: seriesVar(1),
    },
  ];

  const visibleMax = Math.max(
    0,
    ...rows.flatMap((row) => QUANTILES.map((quantile) => quantileOf(row.block, quantile.key) ?? 0)),
  );
  const scaleMax = Math.max(data?.total?.p99_ms ?? 0, visibleMax);

  return (
    <ChartCard
      title="延迟分位"
      subtitle={`${timeWindowLabel(window)} · 只统计 chat 类型的成对样本 ${fmtInt(data?.paired_samples ?? 0)} 条；每桶样本 < ${data?.min_samples ?? 5} 条时不出分位`}
      loading={loading}
      error={error}
      hasData={data !== undefined}
      onRetry={onRetry}
    >
      <div
        role="group"
        aria-label="延迟分位横条图：首字延迟与请求耗时的 P50 / P75 / P95 / P99，比例尺为请求耗时 P99"
        className="space-y-3"
      >
        <div className={`hidden gap-x-5 md:grid ${DESKTOP_COLUMNS}`}>
          <span aria-hidden="true" />
          {QUANTILES.map((quantile) => (
            <span key={quantile.key} className="text-2xs text-faint">
              {quantile.label}
            </span>
          ))}
        </div>
        {rows.map((row) => {
          const values = QUANTILES.map((quantile) => quantileOf(row.block, quantile.key));
          return (
            <div key={row.key} className={`grid gap-x-5 gap-y-2 ${DESKTOP_COLUMNS}`}>
              <div className="min-w-0">
                <span className="block truncate text-2sm text-body">{row.label}</span>
                <span className="block text-2xs text-faint">{row.hint}</span>
              </div>
              {/* 窄屏：四个分位合成两行两列，每格自带分位标签（表头行窄屏收起）；
                  md 起 md:contents 让四格重新落回五列网格，桌面布局不变。 */}
              <div className="grid grid-cols-2 gap-x-4 gap-y-2 md:contents">
                {QUANTILES.map((quantile, index) => {
                  const value = values[index] ?? null;
                  return (
                    <div
                      key={quantile.key}
                      data-slot="latency-quantile"
                      className="min-w-0 space-y-1"
                    >
                      <span className="block text-2xs text-faint md:hidden">{quantile.label}</span>
                      {value === null ? (
                        <span
                          data-slot="latency-quantile-value"
                          className="text-2xs text-faint"
                          title={`样本不足（${row.block?.samples ?? 0}/${data?.min_samples ?? 5}），暂不展示分位`}
                        >
                          样本不足
                        </span>
                      ) : (
                        <span
                          data-slot="latency-quantile-value"
                          className="tnum text-2sm text-title"
                        >
                          {fmtSeconds(value)}
                        </span>
                      )}
                      <div data-slot="latency-scale" className="h-1.5 rounded-control bg-surface-2">
                        {value !== null && scaleMax > 0 && (
                          <div
                            className="h-full rounded-control"
                            style={{
                              width: `${Math.min(100, Math.max(2, Math.round((value / scaleMax) * 100)))}%`,
                              backgroundColor: row.color,
                            }}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-2xs text-faint">
        {`分位只统计 chat 类型的成对样本（model_type 为 chat、ttft > 0 且 duration > 0，共 ${fmtInt(data?.paired_samples ?? 0)} 条）：embedding、rerank、image_generation 等其它模型类型与判不出类型的样本都不进任何分位，避免把非对话模型与失败/空响应算进延迟`}
      </p>
    </ChartCard>
  );
}
