/**
 * 通知中心的只读数据源（W4 票60 乙-8）：GET /api/v1/notifications。
 *
 * 通知由后端按现有事实即时派生，没有本地存储；类型筛选在前端按后端 type 字段过滤。
 *
 * W16 票146：拆成两条读——`list` 只在面板打开时拉（首屏不再请求整份列表），
 * `count` 由铃铛徽章低频轮询。`count` 返回 id 列表而不只是数字，因为已读状态
 * 存在浏览器本地：光有数字扣不掉用户刚清掉的条目。
 */

import type {
  NotificationCountOut,
  NotificationListOut,
  NotificationOut,
} from "@/generated/contract";

import type { OperationOptions } from "../types";

export type NotificationItem = NotificationOut;

export type NotificationList = NotificationListOut;

export type NotificationCount = NotificationCountOut;

export interface NotificationListQuery {
  pageSize?: number;
  offset?: number;
}

export interface NotificationsOperations {
  list(query?: NotificationListQuery, options?: OperationOptions): Promise<NotificationList>;
  count(options?: OperationOptions): Promise<NotificationCount>;
}
