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
  /**
   * 即将执行离页动作前同步调用（无需确认直接放行、或用户点确认后、run 之前都会调用）。
   * 会整页跳转的调用方在这里先结算在途提示；即使 run 抛错或页面随即卸载也不会漏。
   */
  beforeRun?: () => void;
  /** 本次离页请求结算时恰好调用一次：取消、成功离开或执行失败。 */
  onSettled?: (outcome: LeaveOutcome, error?: unknown) => void;
}

export type LeaveOutcome = "left" | "cancelled" | "failed";

/** 确认框当前展示的内容；run 的结算由协调器持有，不交给视图层。 */
export interface LeavePrompt {
  title?: string;
  description: string;
}

export type LeaveRequest = (
  run: () => void | Promise<void>,
  options?: LeaveRequestOptions,
) => Promise<LeaveOutcome>;

function notifySettled(
  options: LeaveRequestOptions | undefined,
  outcome: LeaveOutcome,
  error?: unknown,
): void {
  try {
    options?.onSettled?.(outcome, error);
  } catch {
    // 结算通知本身抛错不能把离页请求卡在 pending / leaving，也不能改成未结算。
  }
}

/** 执行一次离页动作并把同步抛错、异步拒绝都归一成可结算的 failed。 */
export async function executeLeave(
  run: () => void | Promise<void>,
  options?: LeaveRequestOptions,
): Promise<LeaveOutcome> {
  try {
    options?.beforeRun?.();
    await run();
  } catch (error) {
    notifySettled(options, "failed", error);
    return "failed";
  }
  notifySettled(options, "left");
  return "left";
}

export const LeaveRequestContext = createContext<LeaveRequest>((run, options) =>
  executeLeave(run, options),
);

export interface LeaveCoordinatorHost {
  /** DirtyNavigationGuard 注入共享脏状态通道；普通 `a[href]` 无目标路径传 undefined。 */
  shouldBlock: (targetPathname?: string) => boolean;
  /** 未显式给 description 时，从脏状态通道取「丢了什么」。 */
  defaultDescription: () => string;
  /** 确认框打开/关闭；只传视图需要的标题与说明。 */
  onPendingChange: (pending: LeavePrompt | null) => void;
}

export interface LeaveCoordinator {
  request: (
    run: () => void | Promise<void>,
    targetOrOptions?: string | LeaveRequestOptions,
    options?: LeaveRequestOptions,
  ) => Promise<LeaveOutcome>;
  /** 用户取消/关闭确认框：不执行 run，结算 cancelled，可再次请求。 */
  cancel: () => void;
  /** 用户确认：先关闭 pending/置 leaving，再同步 beforeRun → run；失败释放 leaving。 */
  confirm: () => Promise<LeaveOutcome>;
  isLeaving: () => boolean;
  /** 路由 location 已变化（或离开动作失败）后释放放行标记。 */
  resetLeaving: () => void;
}

interface PendingLeave {
  prompt: LeavePrompt;
  run: () => void | Promise<void>;
  options?: LeaveRequestOptions;
  resolve: (outcome: LeaveOutcome) => void;
}

/**
 * 无 DOM 的离页确认协调器（D3）：DirtyNavigationGuard 的确认/取消/失败与普通导航共用这一份状态机。
 * pending 只在确认框确实打开期间存在，cancel/confirm/抛错都会结算并清掉；不会遗留永久锁。
 */
export function createLeaveCoordinator(host: LeaveCoordinatorHost): LeaveCoordinator {
  let pending: PendingLeave | null = null;
  let leaving = false;

  const attempt = async (
    run: () => void | Promise<void>,
    options?: LeaveRequestOptions,
  ): Promise<LeaveOutcome> => {
    const outcome = await executeLeave(run, options);
    if (outcome === "failed") leaving = false;
    return outcome;
  };

  const cancel = (): void => {
    const item = pending;
    if (!item) return;
    pending = null;
    host.onPendingChange(null);
    notifySettled(item.options, "cancelled");
    item.resolve("cancelled");
  };

  const request: LeaveCoordinator["request"] = (run, targetOrOptions, explicitOptions) => {
    const options = typeof targetOrOptions === "string" ? explicitOptions : targetOrOptions;
    const targetPathname = typeof targetOrOptions === "string" ? targetOrOptions : undefined;
    if (leaving || !host.shouldBlock(targetPathname)) return attempt(run, options);
    // 极端情况下旧提示还在途又来了新请求：先结算旧的 cancelled，绝不让它无人收尾。
    if (pending) cancel();
    const description = options?.description ?? host.defaultDescription();
    return new Promise<LeaveOutcome>((resolve) => {
      const prompt: LeavePrompt = {
        ...(options?.title === undefined ? {} : { title: options.title }),
        description,
      };
      pending = { prompt, run, options, resolve };
      host.onPendingChange(prompt);
    });
  };

  const confirm = async (): Promise<LeaveOutcome> => {
    const item = pending;
    if (!item) return "cancelled";
    pending = null;
    leaving = true;
    host.onPendingChange(null);
    // attempt 在首个 await 前同步调用 beforeRun/run：整页跳转前已清在途提示。
    const outcome = await attempt(item.run, item.options);
    item.resolve(outcome);
    return outcome;
  };

  return {
    request,
    cancel,
    confirm,
    isLeaving: () => leaving,
    resetLeaving: () => {
      leaving = false;
    },
  };
}

export function useRequestLeave(): LeaveRequest {
  return useContext(LeaveRequestContext);
}
