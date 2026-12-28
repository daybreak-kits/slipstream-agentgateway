import type { ConfigRevisionDiffOut, ConfigRevisionOut } from "@/generated/contract";
import type { ConfigRevision } from "@/types";

import type { ListEnvelope, ListQuery, OperationOptions } from "../types";

/** 下发结果：完整配置版本行（含状态与 artifact 摘要）。 */
export type ApplyRevision = ConfigRevisionOut;

/** 配置版本与下发操作：列表 / 文字对比 / 回滚 / 下发留档。 */
export interface ConfigOperations {
  /** GET /api/v1/config/revisions：版本列表（新→旧），服务端分页与筛选。 */
  revisions(query?: ListQuery, options?: OperationOptions): Promise<ListEnvelope<ConfigRevision>>;
  /**
   * GET /api/v1/config/revisions/diff：两侧逐行对比。
   * 每边给版本编号或 "current"（磁盘上正在生效的配置）；只留摘要的版本会 422。
   */
  diff(left: string, right: string, options?: OperationOptions): Promise<ConfigRevisionDiffOut>;
  /** POST /api/v1/config/rollback/{id}：回滚生成新版本，不原地改。 */
  rollback(id: string): Promise<ConfigRevision>;
  /** POST /api/v1/config/apply：失败后的手动重试/运维显式重新下发（不是常规保存后的第二步）；渲染/校验/下发后留档，返回新版本摘要。 */
  apply(reason?: string): Promise<ApplyRevision>;
}
