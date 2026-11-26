/**
 * 通知中心的只读数据源（W4 票60 乙-8）：GET /api/v1/notifications。
 *
 * 通知由后端按现有事实即时派生，没有本地存储；unread_count 目前等于 total，
 * 已读状态等票 69 再补。类型筛选在前端按后端 type 字段过滤。
 */

import type { ListEnvelope, OperationOptions } from "../types";

export interface NotificationItem {
  id: string;
  /** 后端类型：config | billing | runtime（未来可能扩展，未知值原样保留）。 */
  type: string;
  title: string;
  summary: string;
  at_ms: number;
  link: string;
}

export interface NotificationList extends ListEnvelope<NotificationItem> {
  unread_count: number;
}

export interface NotificationListQuery {
  pageSize?: number;
  offset?: number;
}

export interface NotificationsOperations {
  list(query?: NotificationListQuery, options?: OperationOptions): Promise<NotificationList>;
}
