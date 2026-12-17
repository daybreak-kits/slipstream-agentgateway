/**
 * 查询失败的按因去重（W6 票07 的去重窗口）。
 *
 * 票 69 起通知中心只读 GET /api/v1/notifications，本机不再保存通知历史；票 69 之后
 * 这里存的列表没有任何读者，2026-12-17 起只保留「同一原因 30 秒内只算一次」的判定，
 * 供查询失败、登录失败、时间区间越界复用。已读/未读只属于 notification-read.ts。
 *
 * 不要把列表态、已读态、订阅或 toast 加回来：那些是服务端通知中心与 lib/notify 的职责。
 */

export const ERROR_DEDUPE_WINDOW_MS = 30_000;

const recentErrorKeys = new Map<string, number>();

/**
 * 记一次失败；同 dedupeKey 在窗口内重复时返回 false（不再算一次失败），
 * 首次或窗口外返回 true。nowMs 仅测试注入。
 */
export function pushErrorNotificationOnce(
  input: { title: string; description?: string; dedupeKey: string },
  nowMs: number = Date.now(),
): boolean {
  for (const [key, at] of recentErrorKeys) {
    if (nowMs - at >= ERROR_DEDUPE_WINDOW_MS) recentErrorKeys.delete(key);
  }
  const lastAt = recentErrorKeys.get(input.dedupeKey);
  if (lastAt !== undefined && nowMs - lastAt < ERROR_DEDUPE_WINDOW_MS) return false;
  recentErrorKeys.set(input.dedupeKey, nowMs);
  return true;
}
