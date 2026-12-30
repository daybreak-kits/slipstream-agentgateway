/**
 * 页面模块的懒加载表（W10 票 66 丙-3）。
 *
 * 一张表两种用法：
 *  - React.lazy 按需加载（路由切到哪个页面才下载哪个 chunk，18 条路由的分包不变）；
 *  - 启动时的预取（main.tsx 在发出启动请求的同一刻开始下载当前页面的模块，
 *    不再等启动接口回来才开始，见 route-preload.ts）。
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
  "mcp-services": () =>
    import("@/pages/mcp-upstreams").then((m) => ({ default: m.McpUpstreamsPage })),
  users: () => import("@/pages/users").then((m) => ({ default: m.UsersPage })),
  settings: () => import("@/pages/settings").then((m) => ({ default: m.SettingsPage })),
  ops_settings: () => import("@/pages/ops_settings").then((m) => ({ default: m.OpsSettingsPage })),
};

/**
 * React.lazy 版页面表（首帧仍由 Suspense 兜底）。
 *
 * 逐页显式登记，不用 Object.fromEntries 批量生成：页面清单要能被静态审阅，
 * 但 loader 仍是动态 import，路由分包不变。
 */
export const PAGE_MODULES = {
  login: lazy(PAGE_LOADERS.login),
  "not-found": lazy(PAGE_LOADERS["not-found"]),
  "quick-start": lazy(PAGE_LOADERS["quick-start"]),
  dashboard: lazy(PAGE_LOADERS.dashboard),
  logs: lazy(PAGE_LOADERS.logs),
  playground: lazy(PAGE_LOADERS.playground),
  models: lazy(PAGE_LOADERS.models),
  upstreams: lazy(PAGE_LOADERS.upstreams),
  upstream_detail: lazy(PAGE_LOADERS.upstream_detail),
  client_keys: lazy(PAGE_LOADERS.client_keys),
  audits: lazy(PAGE_LOADERS.audits),
  "gateway-policies": lazy(PAGE_LOADERS["gateway-policies"]),
  "mcp-services": lazy(PAGE_LOADERS["mcp-services"]),
  users: lazy(PAGE_LOADERS.users),
  settings: lazy(PAGE_LOADERS.settings),
  ops_settings: lazy(PAGE_LOADERS.ops_settings),
} satisfies Record<PageModule, LazyExoticComponent<PageComponent>>;

/**
 * 预取一个页面模块：与启动请求并发发出。失败不打扰用户——真正的 lazy 加载
 * 还会再取一次，取不到就由该页自己的错误边界显示「重新加载」。
 */
export function preloadPageModule(page: PageModule): void {
  void PAGE_LOADERS[page]().catch(() => undefined);
}
