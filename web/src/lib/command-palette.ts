/**
 * 命令面板的动作、跳页面与本地过滤（票 96 / 票 153，规范 8.1 / 7.10）。
 *
 * 放在 lib 而不是组件文件：组件文件只导出组件（react-refresh/only-export-components），
 * 纯函数留在这里给页面和单测共用。动作组与各列表页页头的新建入口一一对应；
 * 运维组与那一处的真实运维入口一一对应；跳页面组与侧栏可见页面一一对应。
 */
import { listFocusPath } from "@/lib/list-focus";
import { NAV_SECTION_ORDER, permissionAllows, ROUTES } from "@/routes";

/** 命令面板的一条命中：对象或动作。detail 是右侧的类型标注。 */
export interface SearchHit {
  id: string;
  label: string;
  detail: string;
  path: string;
  keywords: string;
}

/** 本地过滤：名称或关键词包含输入即命中；中文按子串匹配，不依赖模糊打分。 */
export function filterHits(hits: SearchHit[], query: string): SearchHit[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return hits;
  return hits.filter((hit) => (hit.label + " " + hit.keywords).toLowerCase().includes(needle));
}

interface PaletteAction extends SearchHit {
  /** 与对应页面上的真实入口一致：这些权限全部具备才出现（规范 7.10）。 */
  permissions: string[];
  /** 任一具备即可（与 permissions 同时成立才出现）：同一处两种改法共用一条入口时用。 */
  anyPermissions?: string[];
}

/** 入口可见性：permissions 全具备，且 anyPermissions（若给）至少具备一项。 */
function actionVisible(action: PaletteAction, can: (permission: string) => boolean): boolean {
  return (
    action.permissions.every((permission) => can(permission)) &&
    (action.anyPermissions === undefined ||
      action.anyPermissions.some((permission) => can(permission)))
  );
}

function actionHit(action: PaletteAction): SearchHit {
  return {
    id: action.id,
    label: action.label,
    detail: action.detail,
    path: action.path,
    keywords: action.keywords,
  };
}

/**
 * 命令面板「动作」一组（规范 8.1）：与各列表页页头的新建入口一一对应。
 * 入口只看权限（规范 7.10）：没有新建权限的动作不渲染，也不占位。
 * 列表页目标带 ?new=1，由票 92/93/94 落在页面里的分派打开各自的新建入口；公开模型是
 * 独立整页编辑器，直接落到 /models/public/new，让仅 public_models:write 的账号无需读权限
 * 也能无 targets 创建（F31）。
 */
const PALETTE_ACTIONS: PaletteAction[] = [
  {
    id: "action-new-upstream",
    label: "新建上游渠道",
    detail: "上游渠道",
    path: "/upstreams?new=1",
    keywords: "新建 创建 添加 上游渠道 上游 供应商 upstream",
    permissions: ["upstreams:read", "upstreams:write"],
  },
  {
    id: "action-new-public-model",
    label: "新建公开模型",
    detail: "模型管理 · 公开模型",
    path: "/models/public/new",
    keywords: "新建 创建 添加 公开模型 模型 model",
    permissions: ["public_models:write"],
  },
  {
    id: "action-register-upstream-model",
    label: "登记上游模型",
    detail: "模型管理 · 上游模型",
    path: "/models?tab=upstream&new=1",
    keywords: "登记 新建 创建 添加 上游模型 模型 model",
    // 页面要求能打开 /models（任一模型读权限，票 155）且能登记上游模型（upstream_models:write）。
    permissions: ["upstream_models:write"],
    anyPermissions: ["public_models:read", "upstream_models:read"],
  },
  {
    id: "action-new-user",
    label: "新建用户",
    detail: "用户管理",
    path: "/users?new=1",
    keywords: "新建 创建 添加 用户 user",
    permissions: ["users:read", "users:create"],
  },
  {
    id: "action-new-role",
    label: "新建角色",
    detail: "用户管理 · 角色",
    path: "/users?tab=roles&new=1",
    keywords: "新建 创建 添加 角色 role",
    // 角色页签本身按 roles:read 显隐，入口权限是 roles:write。
    permissions: ["users:read", "roles:read", "roles:write"],
  },
  {
    id: "action-new-client-key",
    label: "新建密钥",
    detail: "密钥管理",
    path: "/client-keys?new=1",
    keywords: "新建 签发 添加 密钥 连接密钥 key apikey",
    permissions: ["apikeys:read", "apikeys:write"],
  },
];

/**
 * 命令面板「运维」一组（票 153）：运维动作各自按权限键显形，无权限整条不出现（规范 7.10）。
 * 权限取该动作所在页面的真实入口，不另立口径：充值=users:update、改价=价目页签的写权限、
 * 回滚=配置版本页签、手动下发=系统状态页的操作。
 */
const PALETTE_OPS: PaletteAction[] = [
  {
    id: "op-topup",
    label: "充值",
    detail: "用户管理 · 余额",
    path: "/users?view=list",
    keywords: "充值 入账 余额 加钱 topup balance",
    permissions: ["users:read", "users:update"],
  },
  {
    id: "op-reprice",
    label: "改价",
    detail: "模型管理 · 价目",
    path: "/models?tab=pricing",
    keywords: "改价 价格 成本价 售价 调价 price pricing",
    // 价目页签按 upstream_models:read 显隐；成本价要 upstream_models:write，售价要 public_models:write。
    permissions: ["public_models:read", "upstream_models:read"],
    anyPermissions: ["upstream_models:write", "public_models:write"],
  },
  {
    id: "op-rollback-config",
    label: "回滚配置版本",
    detail: "网关策略 · 配置版本",
    path: "/gateway-policies?tab=revisions",
    keywords: "回滚 配置 版本 发布 rollback revision",
    permissions: ["policies:read", "config:read", "config:write"],
  },
  {
    id: "op-apply-config",
    label: "手动下发配置",
    detail: "运营设置 · 系统状态",
    path: "/ops-settings/runtime",
    keywords: "下发 应用 重试 配置 apply dispatch",
    permissions: ["settings:read", "config:write"],
  },
];

/** 命令面板的一组结果。 */
export interface PaletteGroup {
  heading: string;
  items: SearchHit[];
}

/**
 * 命令面板对象命中的落地地址（票 153）：有详情路由且权限够就直达对象页，
 * 否则落到列表页并带上定位参数（lib/list-focus）。
 * 单测直接断言这六个函数，不必渲染面板（SSR 打不开弹层）。
 */
export const paletteObjectPath = {
  /** 上游渠道：有详情路由，读权限即可直达。 */
  upstream: (id: string) => "/upstreams/" + id,
  /** 上游模型：没有详情路由，落到上游模型页签并定位。 */
  upstreamModel: (id: string) => listFocusPath("/models?tab=upstream", id),
  /** 公开模型：有详情路由，但详情要求写权限；没有写权限不得深链，退回页签定位（规范 7.10）。 */
  publicModel: (id: string, canWrite: boolean) =>
    canWrite ? "/models/public/" + id : listFocusPath("/models?tab=public", id),
  /** 连接密钥：没有详情路由（行内抽屉），落到列表页并定位。 */
  clientKey: (id: string) => listFocusPath("/client-keys", id),
  /** 用户：树视图没有行，落到列表视图并定位。 */
  user: (id: string) => listFocusPath("/users?view=list", id),
  /** 角色：并进用户管理的角色页签，落页签并定位。 */
  role: (id: string) => listFocusPath("/users?tab=roles", id),
};

/** 三个固定组的标题（规范 8.1：按对象类型分组）。 */
export const ACTION_GROUP_HEADING = "动作";
export const OPS_GROUP_HEADING = "运维";
export const PAGE_GROUP_HEADING = "跳到页面";

/** 当前账号可用的动作（按页面入口的权限条件过滤，规范 7.10）。 */
export function paletteActions(can: (permission: string) => boolean): SearchHit[] {
  return PALETTE_ACTIONS.filter((action) => actionVisible(action, can)).map(actionHit);
}

/** 当前账号可用的运维动作（票 153）；没权限的整条不出现，也不占位。 */
export function paletteOpsActions(can: (permission: string) => boolean): SearchHit[] {
  return PALETTE_OPS.filter((action) => actionVisible(action, can)).map(actionHit);
}

/** 侧栏排序：分组按 NAV_SECTION_ORDER，组内按 nav.order，与侧栏从上到下一致。 */
function navRankIndex(section: string): number {
  const index = NAV_SECTION_ORDER.indexOf(section);
  return index === -1 ? NAV_SECTION_ORDER.length : index;
}

/**
 * 「跳到页面」组（票 153）：与侧栏可见页面一一对应，同一套 nav 数据、同一套权限过滤。
 * 参数化路由指向父路径（/ops-settings/:section -> /ops-settings），与侧栏同一规则。
 */
export function palettePageLinks(can: (permission: string) => boolean): SearchHit[] {
  return ROUTES.filter((route) => route.nav !== undefined)
    .filter((route) => permissionAllows(route.nav?.permission, can))
    .sort((a, b) => {
      const left = a.nav!;
      const right = b.nav!;
      return navRankIndex(left.section) - navRankIndex(right.section) || left.order - right.order;
    })
    .map((route) => {
      const nav = route.nav!;
      const label = nav.label ?? route.title;
      return {
        id: "page-" + route.path,
        label,
        detail: "页面",
        // 兜底与侧栏同一条规则：参数化路由的导航指向父路径。
        path: nav.path ?? route.path.replace(/\/:[^/]+$/, ""),
        keywords: label + " " + route.title + " 页面 跳转 打开",
      };
    });
}

/**
 * 全局搜索快捷键（规范 8.1）：`⌘K` / `Ctrl+K` 开关面板，`/` 打开面板并聚焦搜索。
 * 在输入框、文本域、下拉与可编辑区域里 `/` 是打字，不抢；`⌘K` 哪里都能用。
 * 纯函数，单测直接喂事件字段，不需要 jsdom。
 */
export function paletteShortcut(
  event: {
    key: string;
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
  },
  target: { tagName?: string; isContentEditable?: boolean } | null,
): "toggle" | "focus" | null {
  if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey) && !event.altKey) {
    return "toggle";
  }
  if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return null;
  const tag = target?.tagName?.toLowerCase();
  const editing =
    target?.isContentEditable === true || tag === "input" || tag === "textarea" || tag === "select";
  return editing ? null : "focus";
}

/**
 * 命令面板的完整分组：动作、运维、跳页面三组固定在最前（回车直接执行），后面是对象分组。
 * 每组按 query 本地过滤；组为空时保留空组，渲染层会跳过（规范 7.10 无权限整组不渲染）。
 */
export function composePaletteGroups(
  query: string,
  can: (permission: string) => boolean,
  objectGroups: readonly PaletteGroup[],
): PaletteGroup[] {
  return [
    { heading: ACTION_GROUP_HEADING, items: paletteActions(can) },
    { heading: OPS_GROUP_HEADING, items: paletteOpsActions(can) },
    { heading: PAGE_GROUP_HEADING, items: palettePageLinks(can) },
    ...objectGroups,
  ].map((group) => ({
    heading: group.heading,
    items: filterHits(group.items, query),
  }));
}
