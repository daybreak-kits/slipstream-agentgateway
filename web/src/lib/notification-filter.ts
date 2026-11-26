/** 通知类型筛选（W4 票60 乙-8）：值来自后端 type，不在前端另造分类。 */

import type { NotificationItem } from "@/lib/control-plane/operations/notifications";

export type NotificationFilter = "all" | "config" | "billing" | "runtime";

export function filterNotifications(
  items: NotificationItem[],
  filter: NotificationFilter,
): NotificationItem[] {
  return filter === "all" ? items : items.filter((item) => item.type === filter);
}
