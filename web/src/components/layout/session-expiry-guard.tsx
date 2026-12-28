import { useEffect } from "react";

import { useRequestLeave } from "@/lib/leave-request";
import { subscribeSessionExpiredLogin } from "@/lib/session-expiry-leave";

/**
 * 会话失效的壳层处理（W15 票 145）。
 *
 * 传输层拿到 401 只广播（lib/session-expired），这里统一决定下一步：
 * 没有未保存内容直接回登录页；有未保存内容先过共享脏状态通道（票 143 的同一套
 * 确认框），确认后才走，页面不会被静默清空。整页跳转也让轮询与在途请求自然停下。
 */
export function SessionExpiryGuard() {
  const requestLeave = useRequestLeave();

  useEffect(() => subscribeSessionExpiredLogin(requestLeave), [requestLeave]);

  return null;
}
