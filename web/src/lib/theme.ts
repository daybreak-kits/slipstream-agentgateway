import { useCallback, useEffect, useState } from "react";

export const THEME_STORAGE_KEY = "slipstream.theme";
const STORAGE_KEY = THEME_STORAGE_KEY;
/** 登录页显式选择、尚未成功写入服务端用户偏好的主题。 */
const PENDING_THEME_KEY = "slipstream.theme.pending";
/** 同一页面里多个组件各自 useTheme 时，切主题要互相通知（顶栏 / 用户设置）。 */
const THEME_EVENT = "slipstream:theme";

export type Theme = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function normalizeTheme(value: string | null): Theme | null {
  return value === "light" || value === "dark" || value === "system" ? value : null;
}

function readStored(): Theme {
  if (typeof window === "undefined") return "system";
  const stored = localStorage.getItem(STORAGE_KEY);
  return stored === "light" || stored === "dark" || stored === "system" ? stored : "system";
}

function systemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(DARK_QUERY).matches;
}

/** system 跟随操作系统；light / dark 是用户的显式选择，不再跟随系统。 */
export function resolveTheme(theme: Theme): ResolvedTheme {
  if (theme === "system") return systemPrefersDark() ? "dark" : "light";
  return theme;
}

function applyResolvedTheme(resolved: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("dark", resolved === "dark");
  document.documentElement.style.colorScheme = resolved === "dark" ? "dark" : "light";
}

/** 把主题落到 <html class="dark"> 与 color-scheme 上；无 DOM 环境（测试）直接跳过。 */
export function applyTheme(theme: Theme): void {
  applyResolvedTheme(resolveTheme(theme));
}

/** 发布主题选择：写 localStorage、落到 DOM，并广播给所有 useTheme 实例。 */
export function publishTheme(theme: Theme): void {
  if (typeof window !== "undefined") localStorage.setItem(STORAGE_KEY, theme);
  applyTheme(theme);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<Theme>(THEME_EVENT, { detail: theme }));
  }
}

/** 记录登录页的显式主题选择，等登录成功后写入服务端用户偏好。 */
export function markPendingTheme(theme: Theme): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(PENDING_THEME_KEY, theme);
  } catch {
    // localStorage 不可用时忽略：登录流程照常继续，本机主题仍然生效。
  }
}

/** 读取登录页待同步到服务端的主题选择；没有或值非法时返回 null。 */
export function readPendingTheme(): Theme | null {
  if (typeof window === "undefined") return null;
  try {
    return normalizeTheme(localStorage.getItem(PENDING_THEME_KEY));
  } catch {
    return null;
  }
}

/** 清除登录页待同步标记（保存成功，或不需要再保留这次选择时）。 */
export function clearPendingTheme(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(PENDING_THEME_KEY);
  } catch {
    // 清理失败不影响页面状态。
  }
}

export function useTheme(): {
  theme: Theme;
  resolved: ResolvedTheme;
  setTheme: (next: Theme) => void;
} {
  const [theme, setThemeState] = useState<Theme>(readStored);
  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolveTheme(readStored()));

  useEffect(() => {
    const next = resolveTheme(theme);
    setResolved(next);
    applyTheme(theme);
    if (typeof window === "undefined") return;
    localStorage.setItem(STORAGE_KEY, theme);

    // 只有「跟随系统」才需要监听；切回 light / dark 时立刻移除监听，不留悬挂回调。
    if (theme !== "system") return;
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(DARK_QUERY);
    const onChange = (event: MediaQueryListEvent) => {
      const value: ResolvedTheme = event.matches ? "dark" : "light";
      setResolved(value);
      applyResolvedTheme(value);
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [theme]);

  // 其它组件改了主题（顶栏 / 用户设置页 / 偏好同步）→ 本实例跟随，避免图标与实际主题不一致。
  useEffect(() => {
    const listener = (event: Event) => {
      const next = normalizeTheme((event as CustomEvent<Theme>).detail);
      if (next !== null) setThemeState(next);
    };
    window.addEventListener(THEME_EVENT, listener);
    return () => window.removeEventListener(THEME_EVENT, listener);
  }, []);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    publishTheme(next);
  }, []);
  return { theme, resolved, setTheme };
}
