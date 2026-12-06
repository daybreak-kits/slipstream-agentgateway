/**
 * 有限集合筛选的命中数量（W13 票 103 / ADR-053 / 规范 6.7）。
 *
 * 每个列表一个独立计数接口：数字回答「只选这一项、其余筛选不变时会返回几行」，
 * 和列表分开请求，因此既不阻塞列表，也不会被分页影响。数字由后端按目标维度
 * 分组、一次查询算出；前端只做展示，不在本地统计（规范 6.7：拿不到时不显示，
 * 不显示估出来的数）。
 */

import type { FilterCountsOut } from "@/generated/contract";

/** 计数响应：每个维度一组「选项值 → 命中条数」。 */
export type FilterCounts = FilterCountsOut;
export type FilterCountsGroup = FilterCountsOut["groups"][number];

/** 上游渠道：其余筛选只有关键词。 */
export interface UpstreamFilterCountsQuery {
  q?: string;
}

/** 连接密钥：关键词与归属用户是其余筛选。 */
export interface ClientKeyFilterCountsQuery {
  q?: string;
  userId?: string;
}

/** 上游模型：关键词、渠道、是否配价、类型是其余筛选。 */
export interface UpstreamModelFilterCountsQuery {
  q?: string;
  upstreamId?: string;
  priced?: boolean;
  modelType?: string;
}

/** 公开模型：其余筛选只有关键词；手工与自动两组同屏，故按合集计数。 */
export interface PublicModelFilterCountsQuery {
  q?: string;
}

/** 用户：关键词、上级、另一维度（状态/角色）是其余筛选。 */
export interface UserFilterCountsQuery {
  q?: string;
  parentUserId?: string;
  role?: string;
  status?: string;
}

/** 日志：关键词与时间范围是其余筛选；状态与结果分类同属一个维度。 */
export interface LogFilterCountsQuery {
  query: string;
  fromMs?: number;
  toMs?: number;
}
