import { timeWindowQuery, type TimeWindow } from "@/components/time-range-picker/window";

/**
 * 看板下钻目标（W16 票 152，规范 8.1 点击预算 / 13 URL 即状态）。
 *
 * 只拼 URL，不改看板的筛选与列数：时间窗沿用日志页的参数名（window / from / to，见
 * components/logs/query.ts），成员按维度落到能真正筛到它的页面：
 * - 公开模型 → 日志页 model=（后端 model: 匹配公开模型名）；
 * - 上游渠道 → 日志页 upstream=（后端 upstream: 匹配上游标识或上游模型名）；
 * - 上游模型 → 模型管理页 tab=upstream&q=（日志页的 upstream 指的是渠道，筛不到上游模型的行情）。
 *
 * 折叠成员（「其他（N）」）是多成员合并出来的，没有单一来源，不给目标；
 * 目标页读权限不足时也不给，避免把用户送到 403。
 */

/** 与后端 aggregates.py 的 _OTHER_PREFIX 同口径：折叠成员 id 以 other: 开头。 */
const OTHER_MEMBER_PREFIX = "other:";

export type DrilldownDimension = "combo" | "upstream" | "channel";

export interface DrilldownMember {
  id: string;
  label: string;
}

interface DrilldownOptions {
  window: TimeWindow;
  can: (permission: string) => boolean;
}

function withQuery(path: string, params: Array<[string, string]>): string {
  return `${path}?${new URLSearchParams(params).toString()}`;
}

/** 日志页目标；filter 给定时作为筛选 token（model / upstream）追加在时间窗之后。 */
export function logsDrilldownPath(
  window: TimeWindow,
  filter?: { model?: string; upstream?: string },
): string {
  const params = timeWindowQuery(window);
  if (filter?.model) params.push(["model", filter.model]);
  if (filter?.upstream) params.push(["upstream", filter.upstream]);
  return withQuery("/logs", params);
}

/**
 * 趋势成员 → 下钻目标；null = 该成员没有够格的目标（折叠成员、无读权限、名称筛不准）。
 *
 * 名称含空白时不给目标：日志页把筛选条件拼成以空格分隔的 token，带空格的名字会直接报错
 * 「模型过滤值不能包含空格」，给了也只是个必错的入口。
 */
export function memberDrilldownPath(
  member: DrilldownMember,
  dimension: DrilldownDimension,
  { window, can }: DrilldownOptions,
): string | null {
  const name = member.label.trim();
  if (!name || /\s/.test(name)) return null;
  if (member.id.startsWith(OTHER_MEMBER_PREFIX)) return null;

  switch (dimension) {
    case "combo":
      return can("logs:read") ? logsDrilldownPath(window, { model: name }) : null;
    case "channel":
      return can("logs:read") ? logsDrilldownPath(window, { upstream: name }) : null;
    case "upstream":
      return can("upstream_models:read")
        ? withQuery("/models", [
            ["tab", "upstream"],
            ["q", name],
          ])
        : null;
  }
}
