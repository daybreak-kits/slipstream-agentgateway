import { controlPlane } from "./control-plane";

/**
 * 角色与权限注册表的页面级门面：类型与操作都归 control-plane（W4 票04），
 * 这里保留既有导出名，避免调用方一次性重写。
 */
export type {
  PermissionEntry,
  PermissionGroup,
  RoleDefinition,
} from "./control-plane/operations/roles";

import type { PermissionGroup, RoleDefinition } from "./control-plane/operations/roles";

/** 新建自定义角色的默认勾选：只认后端注册表标出的默认授予键，不硬编权限名。 */
export function defaultNewRolePermissions(groups: PermissionGroup[]): string[] {
  const keys = new Set<string>();
  for (const group of groups) {
    for (const entry of group.permissions) {
      if (entry.default_for_new_role) keys.add(entry.key);
    }
  }
  return [...keys].sort();
}

/** 更新角色时可提交的字段。 */
export interface RolePatchInput {
  name?: string;
  description?: string;
  permissions?: string[];
  /** 票 51：打开编辑抽屉时拿到的行版本号 */
  version?: number;
}

/**
 * GET /api/v1/roles 的缓存键。角色清单有两个读者（角色页、用户页的角色下拉），
 * 必须共用同一个键：此前用户页另建 ["admin-roles"] 且 staleTime 为 Infinity，
 * 改完角色名后下拉仍显示旧名（2026-12-17 合并）。
 */
export const ROLES_QUERY_KEY = ["roles"] as const;

/** GET /api/v1/permissions：分组权限注册表。 */
export function fetchPermissionGroups(): Promise<PermissionGroup[]> {
  return controlPlane.roles.permissions();
}

/** GET /api/v1/roles：内置角色在前，自定义角色在后。 */
export async function fetchRoles(): Promise<RoleDefinition[]> {
  const page = await controlPlane.roles.list();
  return page.items;
}

export function updateRole(id: string, input: RolePatchInput): Promise<RoleDefinition> {
  return controlPlane.roles.update(id, input);
}

export function deleteRole(id: string): Promise<void> {
  return controlPlane.roles.remove(id);
}
