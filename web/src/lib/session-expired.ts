/**
 * 会话失效广播（W15 票 145）：传输层拿到 401 不再整页跳登录页。
 *
 * 整页跳转会让正在填的表单当场清空，15 秒与 60 秒轮询也会跟着触发；所以 401
 * 只在传输层登记一次，由壳层的 SessionExpiryGuard 统一处理：没有未保存内容
 * 直接回登录页，有未保存内容先问一句（与票 143 共用同一份脏状态通道）。
 *
 * 被踢下线的原因文案与票 150 一致；后端给出可区分的 401 原因码后，用 code 分流，
 * 现在只透传不解释。
 */
export interface SessionEndedEvent {
  /** 后端 401 响应体的 code（没有信封时是 http_401）。 */
  code: string;
}

export const SESSION_ENDED_MESSAGE =
  "登录状态已失效：可能已过期，或在其他设备登录后被顶下线。请重新登录。";

let pending: SessionEndedEvent | null = null;
const listeners = new Set<(event: SessionEndedEvent) => void>();

export function notifySessionEnded(code = ""): void {
  if (typeof window === "undefined") return;
  // 登录页自己就是失效后的终点：再广播会同旧的整页跳转一样自跳成环。
  if (window.location.pathname === "/login") return;
  // 轮询会连着拿到 401：同一轮失效只广播第一次，确认框不叠成一片。
  if (pending !== null) return;
  pending = { code };
  for (const listener of [...listeners]) listener({ code });
}

export function sessionEndedPending(): SessionEndedEvent | null {
  return pending;
}

/** 处理完（确认回登录页或用户取消）清空；取消后下一次 401 会再问一次。 */
export function clearSessionEnded(): void {
  pending = null;
}

export function subscribeSessionEnded(listener: (event: SessionEndedEvent) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 失效文案：登录页与确认框共用同一句，避免两处口径漂移（票 150 接手细化）。 */
export function sessionEndedMessage(): string {
  return SESSION_ENDED_MESSAGE;
}
