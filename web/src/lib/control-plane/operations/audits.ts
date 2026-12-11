/**
 * 审计域的 typed operations（W4 票04）：分页列表 + actor/action 子串筛选。
 *
 * 审计行的响应来自生成契约（web/src/types.ts 的 AuditLogList = ListEnvelope_AuditLogOut_）。
 */

import type { FilterCounts } from "./filter-counts";
import type { AuditLogList } from "@/types";

import type { OperationOptions } from "../types";

/**
 * GET /api/v1/audit-logs 的查询参数；actor/action 是子串筛选，空串表示不过滤。
 * pageSize 走统一口径 page_size（票 52：审计日志的 limit 参数并入列表信封）。
 */
export interface AuditQuery {
  pageSize: number;
  offset: number;
  actor?: string;
  action?: string;
  /** 分类（l05_service.audit.CATEGORIES 的键）；缺省不过滤。 */
  category?: string;
}

/** GET /api/v1/audit-logs/filter-counts：分类维度的命中条数（其余筛选照旧）。 */
export interface AuditFilterCountsQuery {
  actor?: string;
  action?: string;
}

export interface AuditsOperations {
  /** GET /api/v1/audit-logs：最新在前。 */
  list(query: AuditQuery, options?: OperationOptions): Promise<AuditLogList>;
  /** GET /api/v1/audit-logs/filter-counts：每个分类各有多少条（票 129 / 规范 6.7）。 */
  filterCounts(query?: AuditFilterCountsQuery, options?: OperationOptions): Promise<FilterCounts>;
}
