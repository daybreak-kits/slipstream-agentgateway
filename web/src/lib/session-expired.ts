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

/**
 * 失效原因（票 150）：后端 401 只有 UNAUTHORIZED 一个码，区分不了「过期」与
 * 「在别处登录」；所以先说可能的原因，再说下一步，不假装确定。
 */
export const SESSION_ENDED_MESSAGE =
  "登录状态已失效：可能是你的账号在别处登录后被顶下线，也可能是登录状态已过期。请重新登录。";

/** 单会话策略（票 150）：登录页与顶栏用户菜单共用同一句，后端见 auth.create_session。 */
export const SINGLE_SESSION_POLICY =
  "同一账号只允许一处登录：在别处登录会把这里的登录顶下线。";

let pending: SessionEndedEvent | null = null;
const listeners = new Set<(event: SessionEndedEvent) => void>();

export function notifySessionEnded(code = ""): void {
  if (typeof window === "undefined") return;
  // 登录页自己就是失效后的终点：再广播会同旧的整页跳转一样自跳成环。
  if (window.location.pathname === "/login") return;
  // 轮询会连着拿到 401：同一轮失效只广播第一次，确认框不叠成一片。
  if (pending !== null) return;
  const event: SessionEndedEvent = { code };
  pending = event;
  // 广播同一个事件对象：监听方在取消/确认/失败时按对象身份结算，不会误清后继 401。
  for (const listener of [...listeners]) listener(event);
}

export function sessionEndedPending(): SessionEndedEvent | null {
  return pending;
}

/**
 * 处理完（确认/整页跳转/用户取消/跳转失败）清空；取消后下一次 401 会再问一次。
 * 传入 event 时只在它仍是当前在途提示时清除，旧会话的迟到结算不会误清新提示；
 * 不传时无条件清空，供登录页重置与测试清理使用。
 */
export function clearSessionEnded(event?: SessionEndedEvent): void {
  if (event === undefined || pending === event) pending = null;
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
