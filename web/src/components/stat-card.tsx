import { ArrowDown, ArrowUp, EqualApproximately, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import {
  comparisonDirection,
  comparisonText,
  comparisonToneClass,
  type MetricComparison,
} from "@/lib/comparison";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { HoverInfo } from "@/components/ui/hover-info";
import { IconBadge } from "@/components/ui/icon-badge";
import { Skeleton } from "@/components/ui/skeleton";
import { fmtPctPoint } from "@/lib/format";
import type { MetricTone } from "@/lib/metric-icons";
import { cn } from "@/lib/utils";

export interface MetricCardProps {
  label: string;
  value: ReactNode | undefined;
  /** 副文案：11px 单行截断，超出部分靠 title 兜底 */
  hint?: string;
  /** 图标语义统一取自 lib/metric-icons.ts 的 METRIC_ICONS */
  icon?: LucideIcon;
  tone?: MetricTone;
  /** 环比趋势：↑/↓ + 百分比（正数 success、负数 danger） */
  trend?: { delta: number; label?: string };
  /** 与上一等长时段的对比（W13 票 99）：语义色、文案与方向取自 lib/comparison，卡片不自己定色 */
  comparison?: MetricComparison;
  /** 对比值加载中：给一行占位骨架，避免数字先到、对比后到造成跳动 */
  comparisonPending?: boolean;
  loading?: boolean;
  /** 请求失败信息；非空时显示错误+重试，骨架不再永挂 */
  error?: string | null;
  onRetry?: () => void;
  onClick?: () => void;
  /**
   * 下钻目标（W16 票 152）：给定时整张卡是一个站内链接（真 <a>，可新标签打开、
   * 焦点环与键盘行为都由浏览器给），与 onClick 互斥——导航就是链接，不要用 role=button 冒充。
   */
  href?: string;
  active?: boolean;
  className?: string;
}

/**
 * 全站唯一指标卡（ticket 22）：彩色图标方块 + 19px 数值 + 12px 标签 + 11px 说明。
 * 图标/底色只认 tone，页面不再自己拼颜色。
 */
export function MetricCard({
  label,
  value,
  hint,
  icon,
  tone = "neutral",
  trend,
  comparison,
  comparisonPending = false,
  loading = false,
  error,
  onRetry,
  onClick,
  href,
  active = false,
  className,
}: MetricCardProps) {
  const Icon = icon;
  const clickable = typeof onClick === "function";
  const interactive = clickable || href !== undefined;
  const cardClass = cn(
    "min-w-0",
    interactive && "cursor-pointer transition-colors hover:border-border-strong",
    active && "border-primary/40 ring-1 ring-primary/30",
    className,
  );

  const body = (
    <div data-slot="metric-card-body" className="flex items-start gap-3 p-4">
      {Icon && (
        // 图标方块 = ui/icon-badge 的轻盈分类 tint（--badge-*-bg/fg）；
        // 形状由 icon 决定、颜色由分类 tone 决定，配合右侧标签文字双编码。
        <IconBadge icon={Icon} tone={tone} size="md" className="rounded-control" />
      )}
      <div className="min-w-0 flex-1 space-y-1">
        <div className="truncate text-xs text-muted-foreground">{label}</div>
        {error ? (
          <div className="flex items-center gap-2">
            <span className="text-2sm text-danger-text">加载失败</span>
            {onRetry && (
              <Button
                variant="link"
                onClick={onRetry}
                className="h-auto p-0 text-2xs underline underline-offset-2"
              >
                重试
              </Button>
            )}
          </div>
        ) : loading || value === undefined ? (
          <Skeleton className="h-6 w-24" />
        ) : (
          <div className="flex min-w-0 items-baseline gap-2">
            {typeof value === "string" ? (
              // 窄屏 2 列时数值会被 truncate 成「164.8…」：给一份完整详情，
              // 鼠标悬停、键盘聚焦、触屏轻点都能看全（票 177 观察、维护者 2026-12-15 裁定保留 2 列）。
              // 类名留在子元素上：HoverInfo 合并类名走 tailwind-merge，会与 text-title 打架把
              // text-metric 吃掉（两者同属 text-* 组），数值就退回默认字号。
              <HoverInfo content={label + "：" + value}>
                <div className="tnum truncate text-metric font-semibold leading-tight text-title">
                  {value}
                </div>
              </HoverInfo>
            ) : (
              <div className="tnum truncate text-metric font-semibold leading-tight text-title">
                {value}
              </div>
            )}
            {trend && <TrendChip trend={trend} />}
          </div>
        )}
        {!error && !loading && value !== undefined && (comparisonPending || comparison) && (
          <div data-slot="metric-card-comparison">
            {comparisonPending ? (
              <Skeleton className="h-3 w-24" />
            ) : (
              comparison && <ComparisonLine comparison={comparison} />
            )}
          </div>
        )}
        {hint !== undefined && (
          // 说明文字两行截断：完整文案走统一悬浮详情（hover/键盘/触屏都能读，
          // 原生 title 只有鼠标能用，键盘与触屏读不到）。
          <HoverInfo content={hint}>
            <div className="tnum line-clamp-2 text-2xs leading-snug text-faint">{hint}</div>
          </HoverInfo>
        )}
      </div>
    </div>
  );

  if (href !== undefined) {
    return (
      <Card size="compact" className={cardClass}>
        <Link to={href} className="block">
          {body}
        </Link>
      </Card>
    );
  }

  return (
    <Card
      size="compact"
      className={cardClass}
      onClick={onClick}
      role={clickable ? "button" : undefined}
      tabIndex={clickable ? 0 : undefined}
      onKeyDown={
        clickable
          ? (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onClick?.();
              }
            }
          : undefined
      }
    >
      {body}
    </Card>
  );
}

/**
 * 对比行：方向看涨跌数字，颜色看指标语义（费用涨是警示、输出速度跌是警示）。
 * ±1% 以内（approximate）行首换成约等号、不给箭头，颜色也按中性：
 * 舍入级波动不冒充涨跌（维护者 2026-12-09 裁定）。
 */
function ComparisonLine({ comparison }: { comparison: MetricComparison }) {
  const direction = comparisonDirection(comparison);
  const approximate = comparison.kind === "change" && comparison.approximate;
  const Icon = direction === "up" ? ArrowUp : direction === "down" ? ArrowDown : null;
  const toneClass =
    comparison.kind === "unavailable" ? "text-faint" : comparisonToneClass(comparison.tone);
  return (
    <div className={cn("flex min-w-0 items-center gap-1 text-2xs leading-snug", toneClass)}>
      {Icon && <Icon aria-hidden="true" className="h-3 w-3 shrink-0" />}
      {approximate && (
        <>
          <EqualApproximately aria-hidden="true" className="h-3 w-3 shrink-0" />
          <span className="sr-only">约等于</span>
        </>
      )}
      <HoverInfo content={comparisonText(comparison)} className="tnum truncate">
        <span>{comparisonText(comparison)}</span>
      </HoverInfo>
    </div>
  );
}

function TrendChip({ trend }: { trend: NonNullable<MetricCardProps["trend"]> }) {
  const up = trend.delta >= 0;
  const Icon = up ? ArrowUp : ArrowDown;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 text-2xs font-medium",
        up ? "text-success-text" : "text-danger-text",
      )}
    >
      <Icon className="h-3 w-3" aria-hidden="true" />
      {fmtPctPoint(Math.abs(trend.delta))}
      <span className="sr-only">{up ? "上升" : "下降"}</span>
      {trend.label !== undefined && <span className="text-faint">· {trend.label}</span>}
    </span>
  );
}
