/**
 * Slipstream 管理台唯一页面清单（唯一事实来源）。
 *
 * 三处消费同一张表：
 *   1. web/src/app.tsx                       —— <Route> 的 path / 权限守卫 / 页面组件
 *   2. components/layout/nav-items.ts        —— 侧栏分组、图标、可见权限、页头标题
 *   3. web/scripts/routes.json（npm run routes:json）—— route-audit 与 interaction_audit
 *      读它，不再从 JSX 正则抠路由、也不再手抄审计路径
 *
 * 因此本文件只放「数据」：不 import React / 图标 / 页面模块，保证 Node 侧能直接
 * 把它转成 JSON。组件映射在 app.tsx（PAGE_MODULES），图标映射在 nav-items.ts
 * （NAV_ICONS），两边的键都取自这里的类型，写错会被 tsc 挡住。
 *
 * 新增页面 = 这里加一条 + app.tsx 的 PAGE_MODULES 加一个 loader（tsc 强制）+ nav-items 无需改。
 */

/**
 * 权限表达：一个键，或一组键（任一满足即通过）。
 *
 * 票 155：模型管理页的页签权限本来就是「公开模型读或上游模型读」，
 * 路由与侧栏却只认公开模型读，只有上游模型读的账号进不了页面。
 * 这里把「任一满足」做成一种可传的类型，路由、侧栏与命令面板共用同一判定。
 */
export type PermissionSpec = string | readonly string[];

/** 权限判定的唯一实现：缺省放行；字符串按键判，数组任一满足即放行。 */
export function permissionAllows(
  spec: PermissionSpec | undefined,
  can: (permission: string) => boolean,
): boolean {
  if (spec === undefined) return true;
  if (typeof spec === "string") return can(spec);
  return spec.some((permission) => can(permission));
}

/** 权限的展示写法（守卫的「没有访问权限」提示用）。 */
export function permissionText(spec: PermissionSpec): string {
  return typeof spec === "string" ? spec : spec.join(" 或 ");
}

/** 侧栏图标名（nav-items.ts 的 NAV_ICONS 必须几何级覆盖）。 */
export type NavIconName =
  | "FlaskConical"
  | "KeyRound"
  | "Layers"
  | "LayoutDashboard"
  | "LayoutGrid"
  | "Plug"
  | "ScrollText"
  | "Server"
  | "Settings"
  | "ShieldCheck"
  | "Users";

/** web/src/pages/<page>.tsx 的模块名（app.tsx 的 PAGE_MODULES 必须全覆盖）。 */
export type PageModule =
  | "login"
  | "not-found"
  | "quick-start"
  | "dashboard"
  | "logs"
  | "playground"
  | "models"
  | "upstreams"
  | "upstream_detail"
  | "client_keys"
  | "audits"
  | "gateway-policies"
  | "mcp-services"
  | "users"
  | "settings"
  | "ops_settings";

/**
 * 页签：页签 key 进地址（?tab=<key>），可直接跳到某一页签（W10 票62）。
 * permission 缺省表示跟着路由权限走；有权限键时页签本身按该权限显隐，
 * 无权限的深链回落到第一个可见页签（lib/page-tabs.ts）。
 */
export interface PageTabDef {
  key: string;
  label: string;
  permission?: string;
}

/** 参数化路由的可枚举实例：导航二级项、审计路径、标题都从这里来。 */
export interface RouteVariant {
  /** 实例路径，如 /settings/:section 的 /settings/profile */
  path: string;
  /** 实例标题：导航子项用它；审计标签用「父 title·实例 title」 */
  title: string;
  /** 二级导航图标（只有作为导航子项时才需要） */
  icon?: NavIconName;
}

/** 侧栏位置。可见权限与路由守卫是两件事：/ 的路由不设守卫，导航却要求 reports:read。 */
export interface NavPlacement {
  /** 分组标题，顺序见 NAV_SECTION_ORDER */
  section: string;
  icon: NavIconName;
  /** 导航文案，缺省用 route.title */
  label?: string;
  /** 导航指向的路径；参数化路由（/ops-settings/:section）指向父路径 /ops-settings */
  path?: string;
  /** 侧栏可见所需权限（可传多个键，任一满足即显示）；缺省表示登录即可见 */
  permission?: PermissionSpec;
  /** 同组内排序（升序） */
  order: number;
}

export interface RouteDef {
  path: string;
  /** public：未登录可访问（登录页）；app：ProtectedRoute + AppShell 内 */
  layout: "public" | "app";
  /** web/src/pages/<page>.tsx */
  page: PageModule;
  /** 该模块的具名导出；app.tsx 的 loader 与 route-audit 都用它核对 */
  component: string;
  /** 固定 props（旧入口重定向页的 section） */
  props?: Record<string, string>;
  /** 路由级权限守卫（RequirePermission）：一个键或一组键，任一满足即放行；缺省不守，后端仍是最终裁决者 */
  permission?: PermissionSpec;
  /** 页面标题：导航文案 / 页头 / 审计标签的默认值 */
  title: string;
  nav?: NavPlacement;
  /** 页面内页签（合并进同一条路由的旧页面）；第一个带权限的可用项是默认页签。 */
  tabs?: PageTabDef[];
  /**
   * 不占侧栏、但仍是页面（入口在顶栏头像菜单等别处）：AppShell 据此补页头标题，
   * 否则撤掉导航后 /settings 会落成「页面不存在」（route-audit 也按它核对标题）。
   */
  offNavHeading?: boolean;
  variants?: RouteVariant[];
  /** 审计报告里的自定义名称（默认 title，或「title·variant.title」） */
  auditLabel?: string;
  /** 交互审计不遍历（登录页由 auditLogin 单独覆盖） */
  audit?: false;
  note?: string;
}

/** 侧栏分组顺序（与设计稿的四组一致）。 */
export const NAV_SECTION_ORDER: string[] = ["常规", "配置", "工具", "系统"];

/**
 * 顺序 = 管理台的「页面盘点顺序」：主要页面 -> 二级实参 -> 旧入口重定向 -> 404。
 * app.tsx 直接按这个顺序声明路由（React Router 7 按结构打分，声明顺序不影响匹配）。
 * 交互审计的页面清单也从这里派生，所以这里的顺序就是报告里的顺序。
 */
export const ROUTES: RouteDef[] = [
  {
    path: "/login",
    layout: "public",
    page: "login",
    component: "LoginPage",
    title: "登录",
    audit: false,
    note: "未登录可访问；交互审计由 auditLogin 单独覆盖",
  },
  {
    path: "/",
    layout: "app",
    page: "quick-start",
    component: "OverviewPage",
    title: "快速上手",
    nav: { section: "常规", icon: "LayoutGrid", order: 1, permission: "reports:read" },
    note: "ADR-023：全局概览改名快速上手，页面族「内容页」；页面内容重写归 F2 工位",
  },
  {
    path: "/dashboard",
    layout: "app",
    page: "dashboard",
    component: "DashboardPage",
    title: "数据看板",
    nav: { section: "常规", icon: "LayoutDashboard", order: 2, permission: "reports:read" },
  },
  {
    path: "/logs",
    layout: "app",
    page: "logs",
    component: "LogsPage",
    title: "使用日志",
    permission: "logs:read",
    nav: { section: "常规", icon: "ScrollText", order: 3, permission: "logs:read" },
  },
  {
    path: "/upstreams",
    layout: "app",
    page: "upstreams",
    component: "UpstreamsPage",
    title: "上游渠道",
    nav: { section: "配置", icon: "Server", order: 1, permission: "upstreams:read" },
    note: "ADR-023 术语：上游管理 → 上游渠道",
  },
  {
    path: "/upstreams/:id",
    layout: "app",
    page: "upstream_detail",
    component: "UpstreamDetailPage",
    title: "上游详情",
    permission: "upstreams:read",
  },
  {
    path: "/models",
    layout: "app",
    page: "models",
    component: "ModelsPage",
    title: "模型管理",
    // 票 155：路由与侧栏跟着页签走——公开模型读或上游模型读任一满足即可进页面。
    permission: ["public_models:read", "upstream_models:read"],
    nav: {
      section: "配置",
      icon: "Layers",
      order: 2,
      permission: ["public_models:read", "upstream_models:read"],
    },
    // W11 票82：公开模型排第一并成为默认页签（最常用），旧书签 ?tab=upstream / ?tab=pricing 继续可用。
    tabs: [
      { key: "public", label: "公开模型", permission: "public_models:read" },
      { key: "upstream", label: "上游模型", permission: "upstream_models:read" },
      // 价目看的是同一批上游模型行（W2 起价目就在上游模型行上），没有上游模型读权限就看不到。
      { key: "pricing", label: "价目", permission: "upstream_models:read" },
    ],
    note: "ticket 10：上游模型 / 公开模型两个 Tab；W10 票44 客户只渲染公开模型页签（售价随公开模型读）；W10 票62 价目并入第三个页签（?tab=pricing）；W11 票82 顺序改为 公开模型 → 上游模型 → 价目，默认公开模型；票155 路由与侧栏改为任一模型读权限即可进页面（默认页签随权限落到第一个可见项）",
  },
  {
    path: "/models/public/:id",
    layout: "app",
    page: "models",
    component: "ModelsPage",
    title: "编辑公开模型",
    permission: "public_models:write",
    note: "W4-C：公开模型整页编辑器（编辑+成员合并入口，ADR-025）；PAGE_MODULES 按页面文件懒加载，ModelsPage 内按路径分流",
  },
  {
    path: "/playground",
    layout: "app",
    page: "playground",
    component: "PlaygroundPage",
    title: "模型试验",
    permission: "playground:use",
    nav: { section: "工具", icon: "FlaskConical", order: 1, permission: "playground:use" },
  },
  {
    path: "/client-keys",
    layout: "app",
    page: "client_keys",
    component: "ClientKeysPage",
    title: "密钥管理",
    permission: "apikeys:read",
    nav: { section: "系统", icon: "KeyRound", order: 1, permission: "apikeys:read" },
  },
  {
    path: "/users",
    layout: "app",
    page: "users",
    component: "UsersPage",
    title: "用户管理",
    permission: "users:read",
    nav: { section: "系统", icon: "Users", order: 2, permission: "users:read" },
    tabs: [
      { key: "users", label: "用户" },
      // ADR-023：角色管理（角色 + 权限矩阵）并进用户管理；页签用角色读权限显隐。
      { key: "roles", label: "角色", permission: "roles:read" },
    ],
    note: "W10 票62：角色管理并进本页「角色」页签（?tab=roles），不再有独立路由",
  },
  {
    path: "/gateway-policies",
    layout: "app",
    page: "gateway-policies",
    component: "GatewayPoliciesPage",
    title: "网关策略",
    permission: "policies:read",
    nav: { section: "系统", icon: "ShieldCheck", order: 3, permission: "policies:read" },
    tabs: [
      { key: "policies", label: "流量策略" },
      { key: "guardrails", label: "护栏" },
      // ticket 02：旧 MCP 裸定义通道已退场，mcp:manage 不再控制任何页面页签。
      { key: "reminders", label: "提示词注入" },
      // W10 票62：配置版本并进本页（?tab=revisions），回滚反馈在这一页里完成。
      { key: "revisions", label: "配置版本", permission: "config:read" },
    ],
    note: "ADR-023：流量策略/护栏两表单页签 + 提示词注入 + 配置版本（?tab=policies|guardrails|reminders|revisions）；旧 MCP 裸定义管理与 MCP 页签已退场（ticket 02）",
  },
  {
    path: "/mcp-services",
    layout: "app",
    page: "mcp-services",
    component: "McpUpstreamsPage",
    title: "MCP 服务",
    permission: "mcp:manage",
    nav: { section: "配置", icon: "Plug", order: 3, permission: "mcp:manage" },
    note: "仅 mcp:manage：普通 MCP 配置，客户端经 /v1/mcp/{service_name} 调用；网关连接远程 HTTP MCP 或在隔离运行器执行本地 stdio 组件；导航归配置组。旧受管来源/草稿模块保留供历史测试，不再由本路由加载",
  },
  {
    path: "/audits",
    layout: "app",
    page: "audits",
    component: "AuditLogsPage",
    title: "审计日志",
    // F34：深链与导航同一读权限；页面内「认证失败」视图另需 auth_failures:read。
    permission: "audits:read",
    nav: { section: "系统", icon: "ScrollText", order: 5, permission: "audits:read" },
  },
  {
    path: "/settings/:section",
    layout: "app",
    page: "settings",
    component: "SettingsPage",
    title: "用户设置",
    variants: [
      { path: "/settings/profile", title: "个人资料" },
      { path: "/settings/theme", title: "主题" },
      { path: "/settings/spend", title: "我的花费" },
    ],
  },
  {
    path: "/ops-settings/:section",
    layout: "app",
    page: "ops_settings",
    component: "OpsSettingsPage",
    title: "运营设置",
    permission: "settings:read",
    nav: {
      section: "系统",
      icon: "Settings",
      order: 4,
      path: "/ops-settings",
      permission: "settings:read",
    },
    note: "ticket 16：页面内子导航；侧栏不重复挂二级项（2026-11-20 全站修复）",
  },
  {
    path: "/settings",
    layout: "app",
    page: "settings",
    component: "SettingsPage",
    title: "用户设置",
    // W10 票62：用户设置从侧栏撤下（走顶栏头像菜单，ADR-041），侧栏保持 11 项；
    // 仍是页面：页头标题由 offNavHeading 补齐。
    offNavHeading: true,
    auditLabel: "旧设置入口重定向",
  },
  {
    path: "/ops-settings",
    layout: "app",
    page: "ops_settings",
    component: "OpsSettingsPage",
    title: "运营设置",
    permission: "settings:read",
    auditLabel: "旧运营设置入口重定向",
  },
  {
    path: "*",
    layout: "app",
    page: "not-found",
    component: "NotFoundPage",
    title: "404",
    variants: [{ path: "/not-exists-audit", title: "404" }],
    note: "通配 404：无导航入口；审计用 /not-exists-audit 实例覆盖",
  },
];
