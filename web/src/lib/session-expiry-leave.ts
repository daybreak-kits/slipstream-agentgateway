import { dirtyDescription } from "./dirty-state";
import type { LeaveOutcome, LeaveRequest } from "./leave-request";
import {
  clearSessionEnded,
  sessionEndedMessage,
  subscribeSessionEnded,
  type SessionEndedEvent,
} from "./session-expired";

/** 失效后回登录页的地址：带回跳地址与原因标记，登录完回到原页（票 150 接手细化文案）。 */
function loginHref(): string {
  const next = window.location.pathname + window.location.search;
  return "/login?next=" + encodeURIComponent(next) + "&session=expired";
}

/**
 * 一次 401 的壳层动作，也是结算边界（D3）：
 * - 取消/关闭确认框：保留编辑，结算 cancelled，立即清 pending；下一次 401 会再提示。
 * - 确认后、整页 assign 之前：beforeRun 同步清 pending，不依赖卸载时机。
 * - 无脏标记直接跳转：同样先 beforeRun 再 assign；每次新 401 都能处理。
 * - run 抛错/异步拒绝：onSettled(failed) 再结算一次（幂等且按事件身份），不永久锁 pending。
 */
export function requestSessionExpiredLogin(
  requestLeave: LeaveRequest,
  event: SessionEndedEvent,
  assign: (href: string) => void = (href) => window.location.assign(href),
): Promise<LeaveOutcome> {
  const settle = (): void => clearSessionEnded(event);
  return requestLeave(() => assign(loginHref()), {
    title: "登录状态已失效",
    description:
      sessionEndedMessage() + " " + (dirtyDescription() ?? "当前页未保存的修改") + "会丢失。",
    beforeRun: settle,
    onSettled: () => settle(),
  });
}

/**
 * 订阅会话失效广播并接入共享离页通道；返回退订函数供 SessionExpiryGuard 的 effect 清理。
 * 传输层的并发 401 由 session-expired 的 pending 去重；这里每个在途事件只发起一次确认。
 */
export function subscribeSessionExpiredLogin(
  requestLeave: LeaveRequest,
  assign?: (href: string) => void,
): () => void {
  return subscribeSessionEnded((event) => {
    void requestSessionExpiredLogin(requestLeave, event, assign);
  });
}
