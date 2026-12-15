import { createContext, useContext } from "react";

/**
 * 共享脏状态通道的离页请求入口（票 143）。
 *
 * 全局守卫（DirtyNavigationGuard）在 AppShell 上提供实现：没有未保存改动时直接
 * 执行，否则先弹「放弃修改？」。顶栏菜单项这类程序化跳转用它。
 */
export const LeaveRequestContext = createContext<(run: () => void) => void>((run) => run());

export function useRequestLeave(): (run: () => void) => void {
  return useContext(LeaveRequestContext);
}
