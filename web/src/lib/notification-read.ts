import { useSyncExternalStore } from "react";

/**
 * 通知中心的已读状态（票 69）：只存在当前浏览器，不写服务端。
 *
 * 后端每次按事实重新派生通知，条目 id 稳定；前端用 id 记「看过」，
 * 未读数只算「本次接口返回、且本地没标过」的条目。成功提示不写这里。
 */
export const NOTIFICATION_READ_STORAGE_KEY = "slipstream.notification-read.v1";
export const MAX_READ_IDS = 500;

/** 解析本机已读 id；损坏或旧格式一律当空，不能让坏数据挡住通知中心。 */
export function parseReadIds(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const item of parsed) {
      if (typeof item !== "string" || item === "" || seen.has(item)) continue;
      seen.add(item);
      ids.push(item);
      if (ids.length >= MAX_READ_IDS) break;
    }
    return ids;
  } catch {
    return [];
  }
}

export function serializeReadIds(ids: readonly string[]): string {
  return JSON.stringify(ids.slice(0, MAX_READ_IDS));
}

/** 标一条已读：放最前，超出上限丢最旧；重复标不变。 */
export function markRead(ids: readonly string[], id: string): string[] {
  if (id === "") return [...ids];
  const next = [id, ...ids.filter((item) => item !== id)];
  return next.slice(0, MAX_READ_IDS);
}

/** 全部标为已读：本批 id 放前，保留旧 id，合并去重后截断。 */
export function markAllRead(ids: readonly string[], itemIds: readonly string[]): string[] {
  const seen = new Set<string>();
  const next: string[] = [];
  for (const id of [...itemIds, ...ids]) {
    if (id === "" || seen.has(id)) continue;
    seen.add(id);
    next.push(id);
    if (next.length >= MAX_READ_IDS) break;
  }
  return next;
}

/**
 * 未读数：只算本次接口返回、且本地没标过已读的条目（W10 乙-4）。
 *
 * 不再接后端的 unread_count：那是全库未读数，与本页条目对不上，
 * 减去本页已读会算出负数或虚高；已读 id 也被上限裁过，老 id 早已不在。
 */
export function unreadNotificationCount(
  items: readonly { id: string }[],
  readIds: readonly string[],
): number {
  const read = new Set(readIds);
  return items.reduce((count, item) => (read.has(item.id) ? count : count + 1), 0);
}

/**
 * 未读数（W16 票146）：徽章拿的是 id 列表，不必为了一个数字拉整份列表。
 *
 * 与 unreadNotificationCount 同口径——接口返回的 id 去掉本地已读的——所以
 * 面板关闭（只有 count 请求）和打开（列表也到了）算出来的数字一致，不会跳变。
 */
export function unreadIdsNotRead(ids: readonly string[], readIds: readonly string[]): number {
  const read = new Set(readIds);
  return ids.reduce((count, id) => (read.has(id) ? count : count + 1), 0);
}

export interface NotificationUnreadSummary {
  kind: "list" | "count" | "unavailable" | "loading";
  unreadIds: readonly string[];
  unread: number;
  header: string;
  stale: boolean;
}

/**
 * 未读数何时可以采用列表：必须面板打开、列表查询最近一次已成功且没有错误，
 * 并完成于本次打开之后（不是关闭后留在 observer 的上一次旧缓存）。
 * live 档 staleTime=0，因此不能拿 isStale 判新鲜；refetch 在途或失败时回退 count。
 */
export function freshNotificationListIds(input: {
  open: boolean;
  openedAt: number;
  status: "pending" | "error" | "success";
  isFetching: boolean;
  dataUpdatedAt: number;
  items: readonly { id: string }[] | undefined;
}): readonly string[] | undefined {
  if (
    !input.open ||
    input.openedAt <= 0 ||
    input.status !== "success" ||
    input.isFetching ||
    input.items === undefined ||
    input.dataUpdatedAt < input.openedAt
  ) {
    return undefined;
  }
  return input.items.map((item) => item.id);
}

/** 未读数与面板头部只说同一件事实：先新鲜的列表，再计数；失败就是未知，不能当 0。 */
export function notificationUnreadSummary(input: {
  countIds: readonly string[] | undefined;
  countFailed: boolean;
  countPending: boolean;
  countStale: boolean;
  listIds: readonly string[] | undefined;
  readIds: readonly string[];
}): NotificationUnreadSummary {
  if (input.listIds !== undefined) {
    const unread = unreadIdsNotRead(input.listIds, input.readIds);
    return {
      kind: "list",
      unreadIds: input.listIds,
      unread,
      header: unread > 0 ? unread + " 条未读" : "没有待处理",
      stale: false,
    };
  }
  if (input.countIds !== undefined) {
    const unread = unreadIdsNotRead(input.countIds, input.readIds);
    return {
      kind: "count",
      unreadIds: input.countIds,
      unread,
      header:
        unread > 0
          ? unread + " 条未读" + (input.countStale ? "（可能已过期）" : "")
          : input.countStale
            ? "未读数可能已过期"
            : "没有待处理",
      stale: input.countStale,
    };
  }
  if (input.countFailed) {
    return {
      kind: "unavailable",
      unreadIds: [],
      unread: 0,
      header: "未读数量暂不可用",
      stale: false,
    };
  }
  if (input.countPending) {
    return { kind: "loading", unreadIds: [], unread: 0, header: "正在读取未读数…", stale: false };
  }
  return {
    kind: "unavailable",
    unreadIds: [],
    unread: 0,
    header: "未读数量暂不可用",
    stale: false,
  };
}
function load(): string[] {
  if (typeof window === "undefined") return [];
  try {
    return parseReadIds(localStorage.getItem(NOTIFICATION_READ_STORAGE_KEY));
  } catch {
    return [];
  }
}

let readIds: string[] = load();
const listeners = new Set<() => void>();

function emit(): void {
  if (typeof window !== "undefined") {
    try {
      localStorage.setItem(NOTIFICATION_READ_STORAGE_KEY, serializeReadIds(readIds));
    } catch {
      // 存储写满/被禁用时只保留内存状态，不影响通知展示。
    }
  }
  for (const listener of listeners) listener();
}

export function markNotificationRead(id: string): void {
  const next = markRead(readIds, id);
  if (next.length === readIds.length && next.every((item, index) => item === readIds[index]))
    return;
  readIds = next;
  emit();
}

export function markAllNotificationsRead(itemIds: readonly string[]): void {
  const next = markAllRead(readIds, itemIds);
  if (next.length === readIds.length && next.every((item, index) => item === readIds[index]))
    return;
  readIds = next;
  emit();
}

export function subscribeReadNotifications(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getReadNotificationsSnapshot(): string[] {
  return readIds;
}

export function useReadNotificationIds(): string[] {
  return useSyncExternalStore(
    subscribeReadNotifications,
    getReadNotificationsSnapshot,
    getReadNotificationsSnapshot,
  );
}
