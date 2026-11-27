/**
 * 启动预取（W10 票 66 丙-3）：打开界面时页面模块与启动请求一起开始下载。
 *
 * 改前：先等 GET /api/v1/auth/me 回来、守卫放行、AppShell 挂上，路由才第一次
 * 触发 lazy()，用户盯着 300ms 左右的白屏等脚本分片。改后：main.tsx 在渲染之前
 * 就按当前地址把页面模块的 chunk 发出去，启动接口并行跑，两边都回来就能直接画。
 *
 * 路由解析与 web/src/routes.ts 用同一份事实（matchRoutes 只看 path），
 * 不会出现「预取的页面和真正渲染的页面不是一个」。
 */

import { matchRoutes } from "react-router-dom";

import { ROUTES, type PageModule } from "@/routes";

import { preloadPageModule } from "./page-modules";

const MATCHABLE = ROUTES.map((route) => ({ path: route.path, id: route.page }));

/** 当前地址应该渲染哪个页面模块；没有匹配时回落到 * 的 not-found。 */
export function pageForPath(pathname: string): PageModule | null {
  const matches = matchRoutes(MATCHABLE, pathname);
  const deepest = matches?.[matches.length - 1];
  return (deepest?.route.id as PageModule | undefined) ?? null;
}

/** 启动即预取：同一个 pathname 只会取一次（动态 import 自身会缓存）。 */
export function preloadInitialRoute(pathname: string): void {
  const page = pageForPath(pathname);
  if (page) preloadPageModule(page);
}
