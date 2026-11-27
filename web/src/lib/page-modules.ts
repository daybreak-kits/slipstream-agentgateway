/**
 * 页面模块的懒加载表（W10 票 66 丙-3）。
 *
 * 一张表两种用法：
 *  - React.lazy 按需加载（路由切到哪个页面才下载哪个 chunk，18 条路由的分包不变）；
 *  - 启动时的预取（main.tsx 在发出启动请求的同一刻开始下载当前页面的模块，
 *    不再等启动接口回来才开始，见 lib/route-preload.ts）。
 *
 * 键受 PageModule 联合类型约束：routes.ts 新增页面而这里漏加 loader 会直接 tsc 报错。
 */

import { lazy, type ComponentType, type LazyExoticComponent } from "react";

import type { PageModule } from "@/routes";

export type PageComponent = ComponentType<Record<string, string>>;

/** 每个页面的动态 import 函数：页面仍各自成一个 chunk。 */
export const PAGE_LOADERS: Record<PageModule, () => Promise<{ default: PageComponent }>> = {
  login: () => import("@/pages/login").then((m) => ({ default: m.LoginPage })),
  "not-found": () => import("@/pages/not-found").then((m) => ({ default: m.NotFoundPage })),
  "quick-start": () => import("@/pages/quick-start").then((m) => ({ default: m.OverviewPage })),
  dashboard: () => import("@/pages/dashboard").then((m) => ({ default: m.DashboardPage })),
  logs: () => import("@/pages/logs").then((m) => ({ default: m.LogsPage })),
  playground: () => import("@/pages/playground").then((m) => ({ default: m.PlaygroundPage })),
  models: () => import("@/pages/models").then((m) => ({ default: m.ModelsPage })),
  upstreams: () => import("@/pages/upstreams").then((m) => ({ default: m.UpstreamsPage })),
  upstream_detail: () =>
    import("@/pages/upstream_detail").then((m) => ({ default: m.UpstreamDetailPage })),
  client_keys: () => import("@/pages/client_keys").then((m) => ({ default: m.ClientKeysPage })),
  audits: () => import("@/pages/audits").then((m) => ({ default: m.AuditLogsPage })),
  "gateway-policies": () =>
    import("@/pages/gateway-policies").then((m) => ({ default: m.GatewayPoliciesPage })),
  users: () => import("@/pages/users").then((m) => ({ default: m.UsersPage })),
  settings: () => import("@/pages/settings").then((m) => ({ default: m.SettingsPage })),
  ops_settings: () => import("@/pages/ops_settings").then((m) => ({ default: m.OpsSettingsPage })),
};

/** React.lazy 版页面表（首帧仍由 Suspense 兜底）。 */
export const PAGE_MODULES = Object.fromEntries(
  Object.entries(PAGE_LOADERS).map(([page, load]) => [page, lazy(load)]),
) as Record<PageModule, LazyExoticComponent<PageComponent>>;

/**
 * 预取一个页面模块：与启动请求并发发出。失败不打扰用户——真正的 lazy 加载
 * 还会再取一次，取不到就由该页自己的错误边界显示「重新加载」。
 */
export function preloadPageModule(page: PageModule): void {
  void PAGE_LOADERS[page]().catch(() => undefined);
}
