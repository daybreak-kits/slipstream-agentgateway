/**
 * 命令面板的动作与本地过滤（票 96 第二段，规范 8.1 / 7.10）。
 *
 * 放在 lib 而不是组件文件：组件文件只导出组件（react-refresh/only-export-components），
 * 纯函数留在这里给页面和单测共用。动作组与各列表页页头的新建入口一一对应。
 */
import { permissionAllows, type PermissionSpec } from "@/routes";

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
  /**
   * 与对应列表页页头上的新建入口一致：每一项都要满足，字符串按键判、
   * 数组里任一满足即可（票 155：页面入口本身就是「任一模型读」）。
   */
  permissions: readonly PermissionSpec[];
}

/**
 * 命令面板「动作」一组（规范 8.1）：与各列表页页头的新建入口一一对应。
 * 入口只看权限（规范 7.10）：没有新建权限的动作不渲染，也不占位。
 * 目标是列表页 + ?new=1，由票 92/93/94 落在页面里的分派打开各自的新建入口。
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
    path: "/models?new=1",
    keywords: "新建 创建 添加 公开模型 模型 model",
    permissions: ["public_models:read", "public_models:write", "upstream_models:read"],
  },
  {
    id: "action-register-upstream-model",
    label: "登记上游模型",
    detail: "模型管理 · 上游模型",
    path: "/models?tab=upstream&new=1",
    keywords: "登记 新建 创建 添加 上游模型 模型 model",
    // 页面要求能打开 /models（任一模型读权限，票 155）且能登记上游模型（upstream_models:write）。
    permissions: [["public_models:read", "upstream_models:read"], "upstream_models:write"],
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
    detail: "连接密钥",
    path: "/client-keys?new=1",
    keywords: "新建 签发 添加 密钥 连接密钥 key apikey",
    permissions: ["apikeys:read", "apikeys:write"],
  },
];

/** 命令面板的一组结果。 */
export interface PaletteGroup {
  heading: string;
  items: SearchHit[];
}

/** 「动作」组的标题（规范 8.1：按对象类型分组）。 */
export const ACTION_GROUP_HEADING = "动作";

/** 当前账号可用的动作（按页面入口的权限条件过滤，规范 7.10）。 */
export function paletteActions(can: (permission: string) => boolean): SearchHit[] {
  return PALETTE_ACTIONS.filter((action) =>
    action.permissions.every((permission) => permissionAllows(permission, can)),
  ).map((action) => ({
    id: action.id,
    label: action.label,
    detail: action.detail,
    path: action.path,
    keywords: action.keywords,
  }));
}

/**
 * 命令面板的完整分组：动作组固定在最前（回车直接执行），后面是对象分组。
 * 每组按 query 本地过滤；动作组为空时保留空组，渲染层会跳过（规范 7.10 无权限整组不渲染）。
 */
export function composePaletteGroups(
  query: string,
  can: (permission: string) => boolean,
  objectGroups: readonly PaletteGroup[],
): PaletteGroup[] {
  return [{ heading: ACTION_GROUP_HEADING, items: paletteActions(can) }, ...objectGroups].map(
    (group) => ({
      heading: group.heading,
      items: filterHits(group.items, query),
    }),
  );
}
