/**
 * Playground 本地会话持久化控制器（F10/F12）：与 React 解耦，普通编辑保持 350ms 去抖；
 * 卸载/页面隐藏时同步 flush controller 持有的最新快照，不依赖卸载后的 setState。
 */

import {
  saveSessionState,
  type SessionSaveFailureReason,
  type SessionSaveResult,
  type SessionState,
} from "./sessions";

export const PLAYGROUND_SAVE_DEBOUNCE_MS = 350;

export interface SessionPersistenceOptions {
  /** 测试可注入更短窗口；生产使用 350ms。 */
  delayMs?: number;
  /** 默认落盘到 localStorage；测试可替换边界。 */
  save?: (state: SessionState) => SessionSaveResult;
  /** 仅在仍挂载的保存/重试时通知：失败给出原因，恢复成功时给 null。卸载 flush 永不回调。 */
  onStatusChange?: (failure: SessionSaveFailureReason | null) => void;
}

export interface SessionPersistenceController {
  /** 记录 React 已提交的最新状态并重置去抖定时器。 */
  update(state: SessionState): void;
  /** 立即保存尚未落盘的最新快照；没有脏数据时返回 null。 */
  flush(options?: { notify?: boolean }): SessionSaveResult | null;
  /** 用户点“重试保存”：强制重写最新快照，不受上一次失败或去抖计时影响。 */
  retry(): SessionSaveResult | null;
  /** 卸载清理：同步 flush 最终快照，取消计时器且不通知 React 状态。可重复调用。 */
  dispose(): void;
}

export function createSessionPersistence(
  options: SessionPersistenceOptions = {},
): SessionPersistenceController {
  const delayMs = options.delayMs ?? PLAYGROUND_SAVE_DEBOUNCE_MS;
  const save = options.save ?? saveSessionState;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let latest: SessionState | null = null;
  let dirty = false;

  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const persist = (notify: boolean): SessionSaveResult | null => {
    cancel();
    if (!dirty || latest === null) return null;
    const result = save(latest);
    // 失败后保持脏标记：用户重试或下一次编辑会再次写最新完整快照，不丢改过的内容。
    dirty = !result.ok;
    if (notify) options.onStatusChange?.(result.ok ? null : result.reason);
    return result;
  };

  return {
    update(state) {
      latest = state;
      dirty = true;
      cancel();
      timer = setTimeout(() => {
        timer = null;
        persist(true);
      }, delayMs);
    },
    flush(flushOptions) {
      return persist(flushOptions?.notify ?? true);
    },
    retry() {
      if (latest === null) return null;
      dirty = true;
      return persist(true);
    },
    dispose() {
      // 卸载后 setState 不会生效或会触发 React 警告：这里只写存储，notify=false。
      persist(false);
    },
  };
}
