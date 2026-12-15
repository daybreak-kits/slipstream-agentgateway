import { createContext, useContext } from "react";

/**
 * 共享脏状态通道的离页请求入口（票 143）。
 *
 * 全局守卫（DirtyNavigationGuard）在 AppShell 上提供实现：没有未保存改动时直接
 * 执行，否则先弹「放弃修改？」。顶栏菜单项这类程序化跳转用它。
 *
 * 票 145 起可以带上这次离页的标题与说明：会话失效不是「用户想走」，确认框要说清
 * 原因（标题「登录状态已失效」），而不是一律「放弃修改？」。
 */
export interface LeaveRequestOptions {
  /** 确认框标题：默认「放弃修改？」。 */
  title?: string;
  /** 确认框说明：默认由脏状态通道给出「丢了什么」。 */
  description?: string;
}

export type LeaveRequest = (run: () => void, options?: LeaveRequestOptions) => void;

export const LeaveRequestContext = createContext<LeaveRequest>((run) => run());

export function useRequestLeave(): LeaveRequest {
  return useContext(LeaveRequestContext);
}
