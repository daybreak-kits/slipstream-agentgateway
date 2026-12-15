import { useEffect } from "react";

import { dirtyDescription } from "@/lib/dirty-state";
import { useRequestLeave } from "@/lib/leave-request";
import { sessionEndedMessage, subscribeSessionEnded } from "@/lib/session-expired";

/** 失效后回登录页的地址：带回跳地址与原因标记，登录完回到原页（票 150 接手细化文案）。 */
function loginHref(): string {
  const next = window.location.pathname + window.location.search;
  return "/login?next=" + encodeURIComponent(next) + "&session=expired";
}

/**
 * 会话失效的壳层处理（W15 票 145）。
 *
 * 传输层拿到 401 只广播（lib/session-expired），这里统一决定下一步：
 * 没有未保存内容直接回登录页；有未保存内容先过共享脏状态通道（票 143 的同一套
 * 确认框），确认后才走，页面不会被静默清空。整页跳转也让轮询与在途请求自然停下。
 */
export function SessionExpiryGuard() {
  const requestLeave = useRequestLeave();

  useEffect(
    () =>
      subscribeSessionEnded(() => {
        requestLeave(() => window.location.assign(loginHref()), {
          title: "登录状态已失效",
          description:
            sessionEndedMessage() +
            " " +
            (dirtyDescription() ?? "当前页未保存的修改") +
            "会丢失。",
        });
      }),
    [requestLeave],
  );

  return null;
}
