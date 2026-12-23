import { useMemo } from "react";
import type { LucideIcon } from "lucide-react";
import { Link } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { fmtInt, fmtPct } from "@/lib/format";
import { cn } from "@/lib/utils";

import { fmtMoney } from "./chart-format";
import { seriesVar } from "./chart-theme";
import type { TimeseriesMember, TrendMetric } from "./report-types";

/**
 * 成员行的下钻入口（W16 票 152）：行尾一个纯图标链接，跳到能筛到该成员的页面。
 * 行本身仍是「隐藏/显示」开关，两个动作分开，不把导航塞进开关按钮里。
 */
export interface MemberDrilldown {
  /** 入口的无障碍名（动词短语），后接成员名，如「在使用日志中查看 gpt-4」。 */
  label: string;
  /** 目标页图标（与 routes.ts 登记的页面图标同一个，侧栏认得出）。 */
  icon: LucideIcon;
  /** 成员 → 目标地址；null = 该成员没有目标（折叠成员、无权限、名称筛不准）。 */
  hrefFor: (member: TimeseriesMember) => string | null;
}

interface MemberPanelProps {
  members: TimeseriesMember[];
  metric: TrendMetric;
  currency: string | undefined;
  hidden: string[];
  /** 费用双系列模式下图上没有成员序列，行不可点（不提供隐藏）。 */
  interactive?: boolean;
  onToggle: (id: string) => void;
  onShowAll: () => void;
  /** 成员下钻入口；不给则只有隐藏/显示。 */
  drilldown?: MemberDrilldown;
}

function memberValue(
  member: TimeseriesMember,
  metric: TrendMetric,
  currency: string | undefined,
): string {
  if (metric === "money") {
    // 费用口径：优先显示花费（charge），缺花费账再退成本；占比由后端首序列（成本）驱动。
    const value =
      member.totals?.charge_micro ??
      member.charge_micro ??
      member.totals?.cost_micro ??
      member.cost_micro;
    return value === undefined ? "-" : fmtMoney(value, currency);
  }
  return fmtInt(member.total);
}

/**
 * 右侧成员列（F1 精简后只显 名称 + 占比% + 当前指标数，不再每成员铺花费/成本全套）：
 * 颜色按成员在完整列表中的位置分配，隐藏成员只从图上移除，不重排颜色（R5）。
 */
export function MemberPanel({
  members,
  metric,
  currency,
  hidden,
  interactive = true,
  onToggle,
  onShowAll,
  drilldown,
}: MemberPanelProps) {
  // 成员序号先建 Map，避免每行 findIndex 的 O(n²)（F1 性能修）。
  const indexById = useMemo(
    () => new Map(members.map((member, index) => [member.id, index])),
    [members],
  );
  const visible = members.filter((member) => member.total > 0);
  if (visible.length === 0) {
    return <div className="text-2xs text-faint">所选区间没有成员数据</div>;
  }
  // 八行以内让成员列表自然展开，和固定高度图表并排时不再多一条无意义的滚动条；
  // 超过八行才启用固定高度 + 内部滚动，避免大列表把整张卡片拉长。
  const scrollable = visible.length > 8;
  return (
    // W11 票 84：这块与图形类型页签、指标块共用同一条 260px 右栏轨道，
    // role+aria-label 让「成员列」有稳定名字（无障碍 + 布局回归都可断言）。
    <div
      role="group"
      aria-label="成员列"
      className={cn("flex min-w-0 flex-col", scrollable && "chart-frame")}
    >
      <div className="flex items-center justify-between gap-2 pb-1">
        <span className="text-2xs font-medium text-muted-foreground">成员（{visible.length}）</span>
        {hidden.length > 0 && (
          <Button variant="link" size="sm" onClick={onShowAll} className="h-auto px-0 text-2xs">
            全部显示
          </Button>
        )}
      </div>
      {/* 滚动时四边留 6px：行按钮与下钻链接的焦点描边（2px + 2px 偏移）不被 overflow-y-auto 裁掉（规范 15.2、6.2）。 */}
      <ul
        className={cn(
          "min-h-0 flex-1 space-y-0.5",
          scrollable ? "overflow-y-auto p-1.5" : "pr-1",
        )}
      >
        {visible.map((member) => {
          const index = indexById.get(member.id) ?? 0;
          const isHidden = hidden.includes(member.id);
          const row = (
            <>
              <span
                aria-hidden="true"
                className="mt-1 h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: seriesVar(index) }}
              />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2">
                  {/* W11 票 84：名字列宽有限会截断，悬停给出完整成员名（行按钮的操作提示不受影响）。 */}
                  <span className="truncate text-2xs text-body" title={member.label}>
                    {member.label}
                  </span>
                  <span className="shrink-0 text-2xs tnum text-title">
                    {memberValue(member, metric, currency)}
                  </span>
                </span>
                <span className="block text-2xs tnum text-faint">占比 {fmtPct(member.share)}</span>
              </span>
            </>
          );
          const href = drilldown?.hrefFor(member) ?? null;
          const DrillIcon = drilldown?.icon;
          const drillLink =
            drilldown && href && DrillIcon ? (
              <Link
                to={href}
                aria-label={`${drilldown.label}${member.label}`}
                title={`${drilldown.label}${member.label}`}
                className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-control text-faint transition-colors hover:bg-surface-2 hover:text-body"
              >
                <DrillIcon className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            ) : null;
          if (!interactive) {
            return (
              <li key={member.id} className="flex items-start gap-0.5">
                <div className="flex h-auto min-w-0 flex-1 items-start justify-start gap-1.5 px-1.5 py-1 text-left whitespace-normal">
                  {row}
                </div>
                {drillLink}
              </li>
            );
          }
          return (
            <li key={member.id} className="flex items-start gap-0.5">
              <Button
                variant="ghost"
                onClick={() => onToggle(member.id)}
                aria-pressed={!isHidden}
                title={isHidden ? "点击显示该成员" : "点击隐藏该成员"}
                className={cn(
                  "h-auto min-w-0 flex-1 items-start justify-start gap-1.5 px-1.5 py-1 text-left font-normal whitespace-normal transition-opacity",
                  isHidden && "opacity-40",
                )}
              >
                {row}
              </Button>
              {drillLink}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
