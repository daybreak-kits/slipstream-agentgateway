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
 * 未读数：接口返回的总数（分页时可能是后端 unread_count）减去本页已读。
 * 不传总数时按当前页条目算；旧已读 id 不会让计数变负。
 */
export function unreadNotificationCount(
  items: readonly { id: string }[],
  readIds: readonly string[],
  reportedUnreadCount?: number,
): number {
  const read = new Set(readIds);
  const readShown = items.reduce((count, item) => (read.has(item.id) ? count + 1 : count), 0);
  const total = reportedUnreadCount ?? items.length;
  return Math.max(0, total - readShown);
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
