import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { UNSAFE_NavigationContext, parsePath, useLocation } from "react-router-dom";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DIRTY_GUARD_CONFIRM_LABEL,
  DIRTY_GUARD_DESCRIPTION,
  DIRTY_GUARD_TITLE,
  blocksLeave,
  dirtyDescription,
  isDirty,
} from "@/lib/dirty-state";
import {
  LeaveRequestContext,
  createLeaveCoordinator,
  type LeavePrompt,
  type LeaveRequestOptions,
} from "@/lib/leave-request";

/** 浏览器地址（含查询与哈希）。 */
function currentUrl(): string {
  return window.location.pathname + window.location.search + window.location.hash;
}

/** 站内链接的目标路径；站外链接没有可比对的目标，按「离开本页」处理。 */
function linkPathname(href: string): string | undefined {
  if (!href.startsWith("/")) return undefined;
  return parsePath(href).pathname;
}

/**
 * 浏览器前进/后退兜底（票 143）。
 *
 * 应用用的是不带阻塞器的 <BrowserRouter>，useBlocker 不可用。后退/前进时浏览器
 * 已经把地址换掉了，React Router 随后会按新地址卸载页面；所以这个监听在模块加载
 * 时就挂上（早于 BrowserRouter 的 layout effect），脏状态下先把地址与 history.state
 * 原样推回去，再把目标地址交给确认框。没有改动时不介入，后退照常。
 */
let previous: { url: string; state: unknown } | null =
  typeof window === "undefined" ? null : { url: currentUrl(), state: window.history.state };
let blockedHandler: ((target: string) => void) | null = null;

if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    const target = currentUrl();
    const restored = previous;
    if (!blocksLeave(parsePath(target).pathname) || restored === null || restored.url === target) {
      previous = { url: target, state: window.history.state };
      return;
    }
    window.history.pushState(restored.state ?? null, "", restored.url);
    blockedHandler?.(target);
  });
}

export interface DirtyNavigationGuardProps {
  children: ReactNode;
}

/**
 * 全局脏守卫（票 143，挂在 AppShell）：<a> 点击、刷新/关闭、浏览器前进后退与
 * 程序化跳转都先过共享脏状态通道；确认文案与页面级守卫、弹窗草稿守卫同一套。
 * 分量级守卫可以放行同页地址前缀（票 144），这类跳转不弹确认。
 */
export function DirtyNavigationGuard({ children }: DirtyNavigationGuardProps) {
  const location = useLocation();
  const navigation = useContext(UNSAFE_NavigationContext);
  const [pending, setPending] = useState<LeavePrompt | null>(null);
  // D3：pending/leaving 与确认/取消/失败的结算由同一个协调器持有，视图只渲染提示。
  const coordinator = useMemo(
    () =>
      createLeaveCoordinator({
        shouldBlock: (targetPathname) => blocksLeave(targetPathname),
        defaultDescription: () => dirtyDescription() ?? DIRTY_GUARD_DESCRIPTION,
        onPendingChange: (next) => setPending(next),
      }),
    [],
  );

  useEffect(() => {
    coordinator.resetLeaving();
    previous = { url: currentUrl(), state: window.history.state };
  }, [location, coordinator]);

  useEffect(() => {
    blockedHandler = (target) => {
      void coordinator.request(() => window.location.assign(target), {
        description: dirtyDescription() ?? DIRTY_GUARD_DESCRIPTION,
      });
    };
    return () => {
      blockedHandler = null;
    };
  }, [coordinator]);

  // 第二个参数既可以是目标路径（票 144：分量级守卫按前缀放行），
  // 也可以是确认框文案（票 145：会话失效要说明原因）。
  const requestLeave = useCallback(
    (run: () => void | Promise<void>, target?: string | LeaveRequestOptions) =>
      coordinator.request(run, target),
    [coordinator],
  );

  // 刷新/关闭标签页：浏览器自己的确认框，文案由浏览器决定，这里只负责触发。
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!isDirty() || coordinator.isLeaving()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [coordinator]);

  // 应用内链接（侧栏、返回链接、面包屑）：捕获阶段拦下，确认后再整页跳。
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (!isDirty() || coordinator.isLeaving()) return;
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as HTMLElement | null)?.closest("a[href]");
      if (!anchor) return;
      if (anchor.getAttribute("target") === "_blank") return;
      const href = anchor.getAttribute("href") ?? "";
      if (href === "" || href.startsWith("#")) return;
      if (!blocksLeave(linkPathname(href))) return;
      event.preventDefault();
      event.stopPropagation();
      // 延后到本次点击事件派发结束再挂确认框：Radix AlertDialog 在打开它的那次
      // pointerdown 派发过程中同步挂载会被自己的 interactOutside 判定立即关掉。
      window.setTimeout(() => {
        void coordinator.request(() => window.location.assign(href), {
          description: dirtyDescription() ?? DIRTY_GUARD_DESCRIPTION,
        });
      }, 0);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [coordinator]);

  // 程序化跳转：换掉 NavigationContext 里的 navigator，navigate()/Link 都先过通道。
  // 同一路径的跳转（切页签、改查询参数）不算离开页面，直接放行；分区级守卫放行
  // 的地址前缀（同页其它页签）也直接放行。
  const guardedNavigation = useMemo(() => {
    const navigator = navigation.navigator;
    const guard = (to: Parameters<typeof navigator.push>[0], run: () => void) => {
      const targetPathname = typeof to === "string" ? parsePath(to).pathname : to.pathname;
      if (targetPathname === undefined || targetPathname === window.location.pathname) {
        run();
        return;
      }
      requestLeave(run, targetPathname);
    };
    return {
      ...navigation,
      navigator: {
        ...navigator,
        push: (...args: Parameters<typeof navigator.push>) => {
          guard(args[0], () => navigator.push(...args));
        },
        replace: (...args: Parameters<typeof navigator.replace>) => {
          guard(args[0], () => navigator.replace(...args));
        },
      },
    };
  }, [navigation, requestLeave]);

  return (
    <UNSAFE_NavigationContext.Provider value={guardedNavigation}>
      <LeaveRequestContext.Provider value={requestLeave}>
        {children}
        <ConfirmDialog
          open={pending !== null}
          onOpenChange={(open) => {
            if (!open) coordinator.cancel();
          }}
          title={pending?.title ?? DIRTY_GUARD_TITLE}
          description={pending?.description ?? DIRTY_GUARD_DESCRIPTION}
          confirmLabel={DIRTY_GUARD_CONFIRM_LABEL}
          destructive
          initialFocus="cancel"
          onConfirm={async () => {
            await coordinator.confirm();
          }}
        />
      </LeaveRequestContext.Provider>
    </UNSAFE_NavigationContext.Provider>
  );
}
