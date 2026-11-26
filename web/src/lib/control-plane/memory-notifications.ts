/** 通知中心的内存实现：演示模式没有待处理事项，返回空信封。 */

import type { NotificationsOperations } from "./operations/notifications";

export function createMemoryNotifications(): NotificationsOperations {
  return {
    list: async () => ({
      items: [],
      total: 0,
      total_capped: false,
      next_offset: null,
      unread_count: 0,
    }),
  };
}
