import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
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
import { LeaveRequestContext, type LeaveRequestOptions } from "@/lib/leave-request";

type PendingLeave = { title?: string; description: string; run: () => void };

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
  const [pending, setPending] = useState<PendingLeave | null>(null);
  // 用户已经确认放弃：本次离页不再重复拦截（location 变化后重置）。
  const leavingRef = useRef(false);

  useEffect(() => {
    leavingRef.current = false;
    previous = { url: currentUrl(), state: window.history.state };
  }, [location]);

  useEffect(() => {
    blockedHandler = (target) =>
      setPending({
        description: dirtyDescription() ?? DIRTY_GUARD_DESCRIPTION,
        run: () => window.location.assign(target),
      });
    return () => {
      blockedHandler = null;
    };
  }, []);

  // 第二个参数既可以是目标路径（票 144：分量级守卫按前缀放行），
  // 也可以是确认框文案（票 145：会话失效要说明原因）。
  const requestLeave = useCallback(
    (run: () => void, target?: string | LeaveRequestOptions) => {
      const targetPathname = typeof target === "string" ? target : undefined;
      const options = typeof target === "string" ? undefined : target;
      if (leavingRef.current || !blocksLeave(targetPathname)) {
        run();
        return;
      }
      setPending({
        title: options?.title,
        description: options?.description ?? dirtyDescription() ?? DIRTY_GUARD_DESCRIPTION,
        run,
      });
    },
    [],
  );

  // 刷新/关闭标签页：浏览器自己的确认框，文案由浏览器决定，这里只负责触发。
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!isDirty() || leavingRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  // 应用内链接（侧栏、返回链接、面包屑）：捕获阶段拦下，确认后再整页跳。
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (!isDirty() || leavingRef.current) return;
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
        setPending({
          description: dirtyDescription() ?? DIRTY_GUARD_DESCRIPTION,
          run: () => window.location.assign(href),
        });
      }, 0);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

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
            if (!open) setPending(null);
          }}
          title={pending?.title ?? DIRTY_GUARD_TITLE}
          description={pending?.description ?? DIRTY_GUARD_DESCRIPTION}
          confirmLabel={DIRTY_GUARD_CONFIRM_LABEL}
          destructive
          initialFocus="cancel"
          onConfirm={() => {
            const leave = pending;
            leavingRef.current = true;
            setPending(null);
            leave?.run();
          }}
        />
      </LeaveRequestContext.Provider>
    </UNSAFE_NavigationContext.Provider>
  );
}
