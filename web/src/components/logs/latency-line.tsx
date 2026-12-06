import { LATENCY_TONE_BAR_CLASS, LATENCY_TONE_TEXT_CLASS, latencyTone } from "@/components/logs/latency-tone";
import { fmtSeconds } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * 语义色条行（DESIGN.md 第 13 节）：竖色条 3px 圆角 + 标签 + 数值。
 * 色条颜色由 latencyTone 按当前窗口分位动态判定（首字用 all.ttft、耗时用 all.total）。
 */
export function LatencyLine({
  label,
  value,
  p75,
  p95,
}: {
  label: string;
  value: number;
  p75: number | null | undefined;
  p95: number | null | undefined;
}) {
  const tone = latencyTone(value, p75, p95);
  return (
    <p className="flex items-center gap-1.5 text-2xs leading-4">
      <span
        aria-hidden="true"
        className={cn("h-3.5 w-[3px] shrink-0 rounded-full", LATENCY_TONE_BAR_CLASS[tone])}
      />
      <span className="text-faint">{label}</span>
      <span className={cn("tnum font-medium", LATENCY_TONE_TEXT_CLASS[tone])}>
        {fmtSeconds(value)}
      </span>
    </p>
  );
}
